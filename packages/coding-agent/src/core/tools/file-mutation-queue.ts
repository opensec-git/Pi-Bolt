import { readlink, realpath, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { getPathComparisonKey } from "../../utils/paths.ts";
import { followPath } from "./path-utils.ts";

const fileMutationQueues = new Map<string, Promise<void>>();
let registrationQueue = Promise.resolve();
let activeMutations = 0;
let activeSingle:
	| {
			filePaths: readonly string[];
			done: Promise<void>;
			promoted: boolean;
	  }
	| undefined;

// A key, not a lookup (path-utils' `isAbsence`): a path under a file (ENOTDIR) has no real path either.
function isMissingPathError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error.code === "ENOENT" || error.code === "ENOTDIR")
	);
}

/**
 * The queues of one file: its real path, and what else its other names share. Platform casing too: a file that does not
 * exist yet has no real path, so on Windows `a.txt` and `A.txt` would otherwise get separate queues for one file.
 */
async function getPathQueueKeys(filePath: string): Promise<string[]> {
	const resolvedPath = resolve(filePath);
	try {
		const key = getPathComparisonKey(await realpath(resolvedPath));
		const { nlink, dev, ino } = await stat(resolvedPath, { bigint: true });
		return nlink > 1n ? [key, `${dev}:${ino}`] : [key]; // (Hard links: each name is a real path of its own.)
	} catch (error) {
		if (isMissingPathError(error)) {
			const key = getPathComparisonKey(await realPlaceOfMissing(resolvedPath));
			return process.platform === "darwin" ? [key, key.toLowerCase()] : [key];
		}
		throw error;
	}
}

/**
 * Where `missing` will be once it is created: in the real path of its closest folder, so its queue stays the same then. A
 * link whose target does not exist yet is followed there: writing through it creates the target.
 */
async function realPlaceOfMissing(missing: string, linksLeft = 40): Promise<string> {
	for (let folder = dirname(missing); folder !== dirname(folder); folder = dirname(folder)) {
		let real: string;
		try {
			real = await realpath(folder);
		} catch (error) {
			if (!isMissingPathError(error)) break;
			continue;
		}
		const [name, ...below] = relative(folder, missing).split(sep);
		const place = join(real, name);
		const target = linksLeft > 0 ? await readlink(place).catch(() => undefined) : undefined;
		if (target === undefined) return join(place, ...below);
		return realPlaceOfMissing(join(followPath(target, real), ...below), linksLeft - 1);
	}
	return missing;
}

/** The queues of `filePaths` (see withFileMutationQueues): only the first, the path as written, must resolve. */
async function getMutationQueueKeys(filePaths: readonly string[]): Promise<readonly string[]> {
	const [written, ...others] = filePaths;
	const keys = await Promise.all([getPathQueueKeys(written), ...others.map(getLenientQueueKeys)]);
	return [...new Set(keys.flat())];
}

function getLenientQueueKeys(filePath: string): Promise<string[]> {
	return getPathQueueKeys(filePath).catch(() => [getPathComparisonKey(resolve(filePath))]);
}

/**
 * Serialize file mutation operations targeting the same file.
 * Operations for different files still run in parallel.
 */
export function withFileMutationQueue<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
	return withFileMutationQueues([filePath], fn);
}

/**
 * Serialize a mutation with every mutation of any of `filePaths` requested before it, in request order: for a tool
 * that picks its file among a path's spellings (`readCandidates`) inside `fn`. The first is the path as written; the
 * others are places the lookup may pick, and one that doesn't resolve (a link loop, a name too long) is queued by its
 * lexical place, so it never fails the mutation: the lookup reports what is wrong with the place it picks. Operations
 * whose files share none of these still run in parallel.
 */
export async function withFileMutationQueues<T>(filePaths: readonly string[], fn: () => Promise<T>): Promise<T> {
	// Uncontended fast path: when no other mutation is in flight, skip realpath() and
	// registrationQueue hops. If a concurrent call arrives before fn() finishes, this
	// operation is lazily promoted into fileMutationQueues before the newcomer runs.
	if (activeMutations === 0 && fileMutationQueues.size === 0) {
		activeMutations = 1;
		let releaseSingle!: () => void;
		const done = new Promise<void>((resolveDone) => {
			releaseSingle = resolveDone;
		});
		const single = { filePaths, done, promoted: false };
		activeSingle = single;
		try {
			return await fn();
		} finally {
			releaseSingle();
			if (activeSingle === single) activeSingle = undefined;
			activeMutations--;
		}
	}

	activeMutations++;
	try {
		// Resolve realpath() concurrently outside registrationQueue so parallel edits to distinct files
		// don't serialize their filesystem metadata lookups behind each other.
		const keysPromise = getMutationQueueKeys(filePaths);
		keysPromise.catch(() => {});
		const registration = registrationQueue.then(async () => {
			if (activeSingle && !activeSingle.promoted) {
				const single = activeSingle;
				single.promoted = true;
				// (Leniently: a path of the running mutation that does not resolve must not fail the newcomer.)
				for (const prevKey of new Set((await Promise.all(single.filePaths.map(getLenientQueueKeys))).flat())) {
					const prevCurrent = fileMutationQueues.get(prevKey);
					const prevChain = prevCurrent ? prevCurrent.then(() => single.done) : single.done.then(() => {});
					fileMutationQueues.set(prevKey, prevChain);
					void prevChain.finally(() => {
						if (fileMutationQueues.get(prevKey) === prevChain) {
							fileMutationQueues.delete(prevKey);
						}
					});
				}
			}

			const keys = await keysPromise;
			const currentQueue = Promise.all(keys.map((key) => fileMutationQueues.get(key)));

			let releaseNext!: () => void;
			const nextQueue = new Promise<void>((resolveQueue) => {
				releaseNext = resolveQueue;
			});
			const chainedQueue = currentQueue.then(() => nextQueue);
			for (const key of keys) fileMutationQueues.set(key, chainedQueue);

			return { keys, currentQueue, chainedQueue, releaseNext };
		});
		registrationQueue = registration.then(
			() => undefined,
			() => undefined,
		);

		const { keys, currentQueue, chainedQueue, releaseNext } = await registration;
		await currentQueue;
		try {
			return await fn();
		} finally {
			releaseNext();
			for (const key of keys) {
				if (fileMutationQueues.get(key) === chainedQueue) {
					fileMutationQueues.delete(key);
				}
			}
		}
	} finally {
		activeMutations--;
	}
}
