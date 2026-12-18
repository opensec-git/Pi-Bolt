import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { getPathComparisonKey } from "../../utils/paths.ts";

const fileMutationQueues = new Map<string, Promise<void>>();
let registrationQueue = Promise.resolve();
let activeMutations = 0;
let activeSingle:
	| {
			filePath: string;
			done: Promise<void>;
			promoted: boolean;
	  }
	| undefined;

function isMissingPathError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error.code === "ENOENT" || error.code === "ENOTDIR")
	);
}

// Platform casing too: a file that does not exist yet has no real path, so on
// Windows `a.txt` and `A.txt` would otherwise get separate queues for one file.
async function getMutationQueueKey(filePath: string): Promise<string> {
	const resolvedPath = resolve(filePath);
	try {
		return getPathComparisonKey(await realpath(resolvedPath));
	} catch (error) {
		if (isMissingPathError(error)) {
			return getPathComparisonKey(resolvedPath);
		}
		throw error;
	}
}

/**
 * Serialize file mutation operations targeting the same file.
 * Operations for different files still run in parallel.
 */
export async function withFileMutationQueue<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
	// Uncontended fast path: when no other mutation is in flight, skip realpath() and
	// registrationQueue hops. If a concurrent call arrives before fn() finishes, this
	// operation is lazily promoted into fileMutationQueues before the newcomer runs.
	if (activeMutations === 0 && fileMutationQueues.size === 0) {
		activeMutations = 1;
		let releaseSingle!: () => void;
		const done = new Promise<void>((resolveDone) => {
			releaseSingle = resolveDone;
		});
		const single = { filePath, done, promoted: false };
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
		const keyPromise = getMutationQueueKey(filePath);
		keyPromise.catch(() => {});
		const registration = registrationQueue.then(async () => {
			if (activeSingle && !activeSingle.promoted) {
				const single = activeSingle;
				single.promoted = true;
				const prevKey = await getMutationQueueKey(single.filePath);
				const prevCurrent = fileMutationQueues.get(prevKey);
				const prevChain = prevCurrent ? prevCurrent.then(() => single.done) : single.done;
				fileMutationQueues.set(prevKey, prevChain);
				void prevChain.finally(() => {
					if (fileMutationQueues.get(prevKey) === prevChain) {
						fileMutationQueues.delete(prevKey);
					}
				});
			}

			const key = await keyPromise;
			const currentQueue = fileMutationQueues.get(key) ?? Promise.resolve();

			let releaseNext!: () => void;
			const nextQueue = new Promise<void>((resolveQueue) => {
				releaseNext = resolveQueue;
			});
			const chainedQueue = currentQueue.then(() => nextQueue);
			fileMutationQueues.set(key, chainedQueue);

			return { key, currentQueue, chainedQueue, releaseNext };
		});
		registrationQueue = registration.then(
			() => undefined,
			() => undefined,
		);

		const { key, currentQueue, chainedQueue, releaseNext } = await registration;
		await currentQueue;
		try {
			return await fn();
		} finally {
			releaseNext();
			if (fileMutationQueues.get(key) === chainedQueue) {
				fileMutationQueues.delete(key);
			}
		}
	} finally {
		activeMutations--;
	}
}
