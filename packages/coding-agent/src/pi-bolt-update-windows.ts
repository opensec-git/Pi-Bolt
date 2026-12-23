/**
 * `pi-bolt update` on Windows, without PowerShell.
 *
 * Updates used to start the installer as `powershell -Command "irm https://.../install.ps1 | iex"`. A program that starts
 * PowerShell to download a script and run it with iex is what a malware "download cradle" does, and behavior-based antivirus
 * stops it as such: Kaspersky's System Watcher reports PDM:Trojan.Win32.Generic for pi-bolt.exe during `pi-bolt update`
 * (#82). So Pi-Bolt updates itself here, doing what install.ps1 does for an update (PIBOLT_YES, PIBOLT_NO_PATH: no questions,
 * no PATH, no extensions): the signed SHA256SUMS, the release's .zip from npm or else GitHub, checked against them, unpacked
 * by Windows' own tar.exe, the build it replaces kept as <folder>.previous for `pi-bolt update --rollback`, and the new files
 * renamed into place the way install.ps1 does it, the executable last.
 *
 * An installation outside the user's profile still goes through the installer: install.ps1 checks and sets who may change
 * such a folder (Windows ACLs), which is not done here. That is the release's own install.ps1, checked against the same signed
 * SHA256SUMS before it runs (pi-bolt-installer.ts).
 */
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { gunzipSync } from "node:zlib";
import { PIBOLT_RELEASE_KEY, piBoltReleaseTag } from "./pi-bolt.ts";
import { downloadWithRetry, SMALL_FILE_MAX_BYTES } from "./pi-bolt-download.ts";
import { chalk } from "./utils/lazy-packages.ts";

const REPO = "https://github.com/opensec-git/Pi-Bolt";
const ASIDE = /\.pibolt-(old|new)$/;

/** Whether `dir` is under the user's profile (%USERPROFILE% or %LOCALAPPDATA%), as install.ps1's Test-PiBoltInProfile. */
export function isInProfile(dir: string, env: NodeJS.ProcessEnv = process.env): boolean {
	const lower = dir.toLowerCase();
	return [env.USERPROFILE, env.LOCALAPPDATA].some(
		(root) => !!root && lower.startsWith(`${root.replace(/[\\/]+$/, "").toLowerCase()}\\`),
	);
}

/** Whether the signed checksums' signature verifies with the release key (an Ed25519 public key in PEM). */
export function sumsSignatureValid(
	sums: Buffer,
	signature: Buffer,
	publicKeyPem: string = PIBOLT_RELEASE_KEY,
): boolean {
	try {
		// (node:crypto looked up, not imported: evaluating it at every start costs about 2 M instructions.)
		const { createPublicKey, verify } = process.getBuiltinModule("node:crypto");
		return verify(null, sums, createPublicKey(publicKeyPem), signature);
	} catch {
		return false;
	}
}

/** The release SHA256SUMS says it is ("# pi-bolt 0.9.6" on its first line), or undefined. */
export function sumsVersion(sums: string): string | undefined {
	return /^# pi-bolt (\d+\.\d+\.\d+)\r?$/.exec(sums.split("\n", 1)[0] ?? "")?.[1];
}

/** The SHA-256 SHA256SUMS lists for `name` (lowercase hex), or undefined. */
export function sumsEntry(sums: string, name: string): string | undefined {
	for (const line of sums.split(/\r?\n/)) {
		const match = /^([0-9a-fA-F]{64}) [ *]?(.+)$/.exec(line);
		if (match && match[2] === name) return match[1].toLowerCase();
	}
	return undefined;
}

export function sha256(data: Buffer): string {
	return process.getBuiltinModule("node:crypto").createHash("sha256").update(data).digest("hex");
}

/**
 * One file, by its path in the archive, from a .tgz (what npm publishes); undefined if it is not there or the archive is not
 * one. Only what that file needs is read: the tarball itself is not verified, the file in it is (by the signed checksums).
 */
export function tgzEntry(tgz: Buffer, path: string): Buffer | undefined {
	let tar: Buffer;
	try {
		tar = gunzipSync(tgz);
	} catch {
		return undefined;
	}
	let offset = 0;
	let longName: string | undefined;
	while (offset + 512 <= tar.length) {
		const header = tar.subarray(offset, offset + 512);
		if (header.every((byte) => byte === 0)) return undefined;
		const field = (start: number, length: number) =>
			header
				.subarray(start, start + length)
				.toString("utf8")
				.replace(/\0.*$/s, "");
		const size = Number.parseInt(field(124, 12).trim() || "0", 8);
		const type = field(156, 1);
		const prefix = field(345, 155);
		const name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
		longName = undefined;
		const body = offset + 512;
		if (!Number.isFinite(size) || size < 0 || body + size > tar.length) return undefined;
		if (type === "L")
			longName = tar
				.subarray(body, body + size)
				.toString("utf8")
				.replace(/\0.*$/s, "");
		else if ((type === "0" || type === "") && name === path) return tar.subarray(body, body + size);
		offset = body + Math.ceil(size / 512) * 512;
	}
	return undefined;
}

/** Every file below `dir`, relative to it. */
function filesIn(dir: string): string[] {
	const files: string[] = [];
	const walk = (folder: string): void => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const path = join(folder, entry.name);
			if (entry.isDirectory()) walk(path);
			else files.push(relative(dir, path));
		}
	};
	walk(dir);
	return files;
}

/**
 * Deletes `path` if it can be. A file a running Pi-Bolt has mapped (its executable, a native module) can be renamed on Windows
 * but not deleted until that process exits, which may be days: it stays for a later install to delete, and never stops this one
 * (#316).
 */
function removeIfPossible(path: string, options: { recursive?: boolean } = {}): void {
	try {
		rmSync(path, { force: true, ...options });
	} catch {
		// Still in use: a later install deletes it.
	}
}

/** Moves a file, copying it when it is on another drive (as %TEMP% may be). */
function moveFile(from: string, to: string): void {
	try {
		renameSync(from, to);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
		copyFileSync(from, to);
		// (The copy is in place; the temporary folder it came from is removed after the update.)
		removeIfPossible(from);
	}
}

/**
 * Moves the new build in `from` into place over the one in `to`, as install.ps1's Install-PiBoltFiles: a running Pi-Bolt keeps
 * its executable and DLLs open, and Windows lets those be renamed but not replaced or deleted. All new files are first moved
 * next to their targets; then each old one is renamed aside and the new one into place, pi-bolt.exe last, so that until it is
 * in place the one that runs is the old one. If a file cannot be put in place, those before it are put back: the folder does not
 * keep files of two builds (#360). What was renamed aside is deleted once all are in place if it can be, or by the next install:
 * what an earlier install left aside and an older Pi-Bolt still has open is left for a later one, and does not stop this install
 * (#316). Only a file that cannot be put in place stops it.
 */
export function installFiles(from: string, to: string, stamp: number = Date.now()): void {
	if (existsSync(to)) {
		for (const file of filesIn(to)) if (ASIDE.test(file)) removeIfPossible(join(to, file));
	}
	mkdirSync(to, { recursive: true });
	const files = filesIn(from).sort(
		(a, b) => Number(/(^|[\\/])pi-bolt\.exe$/i.test(a)) - Number(/(^|[\\/])pi-bolt\.exe$/i.test(b)),
	);
	const stagedOf = (file: string) => join(to, `${file}.${stamp}.pibolt-new`);
	const asideOf = (file: string) => join(to, `${file}.${stamp}.pibolt-old`);
	/** The files whose replacement was begun, in order. */
	const begun: string[] = [];
	let current = "";
	try {
		for (const file of files) {
			current = file;
			mkdirSync(dirname(join(to, file)), { recursive: true });
			moveFile(join(from, file), stagedOf(file));
		}
		for (const file of files) {
			current = file;
			const target = join(to, file);
			begun.push(file);
			if (existsSync(target)) renameSync(target, asideOf(file));
			renameSync(stagedOf(file), target);
		}
	} catch (error) {
		let restored = true;
		for (const file of begun.reverse()) {
			const target = join(to, file);
			try {
				if (!existsSync(stagedOf(file))) renameSync(target, stagedOf(file));
				if (!existsSync(target) && existsSync(asideOf(file))) renameSync(asideOf(file), target);
			} catch {
				restored = false;
			}
		}
		// (A .pibolt-new left behind is deleted by the next install: the error says which file could not be put in place.)
		for (const file of files) removeIfPossible(stagedOf(file));
		throw new Error(
			`could not put ${join(to, current)} in place (${(error as Error).message}). ${restored ? "The build that was there is unchanged. " : ""}Close Pi-Bolt and anything that has its files open, then run \`pi-bolt update\` again.`,
		);
	}
	// (Still running, this executable or an older Pi-Bolt: the next install deletes it.)
	for (const file of files) removeIfPossible(asideOf(file));
	// No build ships the mobile UI skill: the copy an earlier build left in this folder goes (when a file of it is open, at a
	// later install: the new build is in place by now).
	if (!existsSync(join(from, "skills", "pibolt-mobile-ui")))
		removeIfPossible(join(to, "skills", "pibolt-mobile-ui"), { recursive: true });
}

/**
 * Keeps the build in `dir` as <dir>.previous for `pi-bolt update --rollback`, unless the incoming build is the same one (the same
 * pi-bolt.txt). Copied, since the running Pi-Bolt keeps its folder from being renamed. A note, not an error, if it cannot be.
 */
export function keepPrevious(dir: string, incoming: string, note: (text: string) => void = () => {}): void {
	if (!existsSync(join(dir, "pi-bolt.exe"))) return;
	const read = (folder: string) => {
		try {
			return readFileSync(join(folder, "pi-bolt.txt"), "utf8");
		} catch {
			return undefined;
		}
	};
	const current = read(dir);
	if (current !== undefined && current === read(incoming)) return;
	const previous = `${dir}.previous`;
	try {
		rmSync(previous, { recursive: true, force: true });
		cpSync(dir, previous, { recursive: true, filter: (source) => !ASIDE.test(source) });
	} catch (error) {
		// (Part of a copy would pass for a build to go back to.)
		removeIfPossible(previous, { recursive: true });
		note(
			`the build this replaces was not kept (${(error as Error).message}): pi-bolt update --rollback has none to go back to`,
		);
	}
}

/**
 * A file over HTTPS, or undefined if it could not be downloaded whole; with `what`, a progress line on a terminal. A dropped
 * connection, a timeout or a 5xx is tried again, from where it stopped when the server can, with a line that says so
 * (pi-bolt-download.ts); a 404 is not.
 */
export async function download(
	url: string,
	what: string | undefined,
	options: { retryDelayMs?: number; maxBytes?: number } = {},
): Promise<Buffer | undefined> {
	let shown = 0;
	const clear = () => {
		if (what && process.stdout.isTTY) process.stdout.write("\r\x1b[K");
	};
	try {
		return await downloadWithRetry(url, {
			headers: { "user-agent": "pi-bolt-updater" },
			retryDelayMs: options.retryDelayMs,
			maxBytes: options.maxBytes,
			onProgress: (got, total) => {
				if (!what || !process.stdout.isTTY || Date.now() - shown < 100) return;
				shown = Date.now();
				const mb = (n: number) => (n / 1048576).toFixed(1);
				process.stdout.write(`\r\x1b[K  ${chalk.dim(`${what} ${mb(got)}${total ? ` / ${mb(total)}` : ""} MB`)}`);
			},
			onRetry: (line) => {
				clear();
				console.log(chalk.yellow(`  ${url}: ${line}`));
			},
		});
	} catch {
		return undefined;
	} finally {
		clear();
	}
}

/** Where release `version`'s files are downloaded from. */
export function releaseDownloadBase(version: string): string {
	return `${REPO}/releases/download/${piBoltReleaseTag(version)}`;
}

/**
 * Release `version`'s SHA256SUMS, once its signature (SHA256SUMS.sig) verifies with the release key and its first line names
 * that version. Throws otherwise: nothing else is looked at in a release whose checksums are not Pi-Bolt's.
 */
export async function fetchSignedSums(version: string, publicKeyPem: string = PIBOLT_RELEASE_KEY): Promise<string> {
	const base = releaseDownloadBase(version);
	const sumsBytes = await download(`${base}/SHA256SUMS`, undefined, { maxBytes: SMALL_FILE_MAX_BYTES });
	if (!sumsBytes) throw new Error(`download failed: ${base}/SHA256SUMS`);
	const signature = await download(`${base}/SHA256SUMS.sig`, undefined, { maxBytes: SMALL_FILE_MAX_BYTES });
	if (!signature)
		throw new Error(
			"the release has no signature (SHA256SUMS.sig), and every release since 0.6.0 is signed. Nothing was installed.",
		);
	if (!sumsSignatureValid(sumsBytes, signature, publicKeyPem)) {
		throw new Error("the release's signature does not verify: the download is not Pi-Bolt's. Nothing was installed.");
	}
	// The first line says which release the signed files are: an older release (signed all the same) is not taken for a newer one.
	const sums = sumsBytes.toString("utf8");
	const signedVersion = sumsVersion(sums);
	if (signedVersion !== version) {
		throw new Error(
			`the download is Pi-Bolt ${signedVersion ?? "(unknown)"}, not ${version}. Nothing was installed.`,
		);
	}
	return sums;
}

/** Updates the installation in `installDir` (its `variant` folder) to release `version`. Throws with what went wrong. */
export async function updatePiBoltWindows(version: string, installDir: string, variant: string): Promise<void> {
	const name = `pi-bolt-win32-${variant}`;
	const archive = `${name}.zip`;
	const dir = join(installDir, name);
	const base = releaseDownloadBase(version);
	const sums = await fetchSignedSums(version);
	const expected = sumsEntry(sums, archive);
	if (!expected)
		throw new Error(`this release has no build for this installation (${archive} is not in its SHA256SUMS)`);
	// From npm (its package of this build is a .tgz with the release's .zip in it), else from GitHub, as install.ps1 does.
	let zip: Buffer | undefined;
	let from = "npm";
	const registry = (process.env.PIBOLT_NPM_REGISTRY || "https://registry.npmjs.org").replace(/\/+$/, "");
	const tgz = await download(`${registry}/@kushalkhemka/${name}/-/${name}-${version}.tgz`, "downloading");
	const fromNpm = tgz ? tgzEntry(tgz, `package/${archive}`) : undefined;
	if (fromNpm && sha256(fromNpm) === expected) zip = fromNpm;
	if (!zip) {
		console.log(chalk.dim("  not available from npm; downloading from GitHub instead"));
		from = "GitHub";
		zip = await download(`${base}/${archive}`, "downloading");
		if (!zip) throw new Error(`download failed: ${base}/${archive}`);
		if (sha256(zip) !== expected) throw new Error("checksum mismatch: the download is corrupt or incomplete");
	}
	const tmp = mkdtempSync(join(tmpdir(), "pi-bolt-update-"));
	try {
		const zipFile = join(tmp, archive);
		writeFileSync(zipFile, zip);
		const unpacked = join(tmp, "unpacked");
		mkdirSync(unpacked);
		// Windows' own tar (bsdtar, in System32 since Windows 10 1803) reads .zip.
		const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
		const extracted = spawnSync(tar, ["-xf", zipFile, "-C", unpacked], { encoding: "utf8" });
		if (extracted.status !== 0)
			throw new Error(`could not unpack ${archive}: ${(extracted.stderr || String(extracted.error ?? "")).trim()}`);
		const build = join(unpacked, name);
		const exe = join(build, "pi-bolt.exe");
		if (!existsSync(exe)) throw new Error(`${archive} does not have ${name}\\pi-bolt.exe`);
		if (spawnSync(exe, ["--version"], { stdio: "ignore" }).status !== 0)
			throw new Error("the downloaded executable does not run on this system");
		keepPrevious(dir, build, (text) => console.log(chalk.dim(`  ${text}`)));
		installFiles(build, dir);
		console.log(
			`  ${chalk.green("ok")} install complete ${chalk.dim(`(win32-${variant}, ${(statSync(zipFile).size / 1048576).toFixed(1)} MB from ${from}, signature verified)`)}`,
		);
	} finally {
		// (A temporary folder that cannot be removed yet, a file in it still being scanned, does not fail an update that is done.)
		removeIfPossible(tmp, { recursive: true });
	}
	// Pi-Bolt keeps the packages only it runs out of Pi's list as it starts: once now, as install.ps1 does after an install.
	spawnSync(join(dir, "pi-bolt.exe"), ["list"], { cwd: dir, stdio: "ignore" });
	// A remote control service that runs is restarted, so it runs this version (as install.ps1 does); its result is ignored.
	spawnSync(join(dir, "pi-bolt.exe"), ["service", "restart"], { cwd: dir, stdio: "ignore" });
}
