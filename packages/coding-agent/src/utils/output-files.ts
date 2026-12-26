/**
 * Output files: files pi writes so the model can use output it was not shown in full, such as the
 * full text of truncated tool output, binary MCP resources, and images shown by codemode scripts.
 * Every output file is created here, so where they are stored can change in one place. They go to a
 * directory of this process inside the OS temp directory.
 */

import { closeSync, existsSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Output can carry private data, so only the user may read the files. */
const OUTPUT_FILE_MODE = 0o600;

/**
 * Bytes an output file keeps. A command that prints without end (`yes`, a log follower, a runaway loop) would
 * otherwise fill the disk: the output file is written as fast as the command prints, until the disk is full.
 */
export const MAX_OUTPUT_FILE_BYTES = 256 * 1024 * 1024;

const OUTPUT_DIR_PREFIX = "pi-output-";
/** Output directories of ended processes are removed once they are this old. */
const STALE_OUTPUT_DIR_MS = 24 * 60 * 60 * 1000;

/** This process's output directory, per temp directory (the temp directory can change, as in tests). */
let outputDir: { base: string; dir: string } | undefined;

/**
 * This process's output directory: `<tmp>/pi-output-<pid>-<random>`, readable only by the user. Output files are
 * not directly in the temp directory, so a command that reads `$TMPDIR/pi-bash-*` or `$TMPDIR/*` does not read the
 * file its own output is being written to, which grew without end (upstream #12516). Made again when it is gone (a
 * cleaner of old temp files, a command that empties the temp directory). Falls back to the temp
 * directory itself when the directory cannot be created; creating the file then reports why.
 */
function getOutputDir(): string {
	const base = tmpdir();
	if (outputDir?.base === base && existsSync(outputDir.dir)) return outputDir.dir;
	let dir: string;
	try {
		dir = mkdtempSync(join(base, `${OUTPUT_DIR_PREFIX}${process.pid}-`));
	} catch {
		return base;
	}
	outputDir = { base, dir };
	const cleanupTimer = setTimeout(() => {
		void removeStaleOutputDirs(base, dir);
	}, 0);
	cleanupTimer.unref?.();
	return dir;
}

/** Remove output directories of processes that ended more than a day ago. Best effort. */
async function removeStaleOutputDirs(base: string, own: string): Promise<void> {
	let names: string[];
	try {
		names = await readdir(base);
	} catch {
		return;
	}
	const now = Date.now();
	for (const name of names) {
		if (!name.startsWith(OUTPUT_DIR_PREFIX)) continue;
		const pid = Number(name.slice(OUTPUT_DIR_PREFIX.length).split("-")[0]);
		const path = join(base, name);
		if (!Number.isInteger(pid) || path === own || isProcessAlive(pid)) continue;
		try {
			if (now - (await stat(path)).mtimeMs < STALE_OUTPUT_DIR_MS) continue;
			await rm(path, { recursive: true, force: true });
		} catch {
			// Another user's directory, or removed meanwhile.
		}
	}
}

function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** A new, unused path: `<dir>/<prefix>-<random hex><extension>`. `extension` includes the dot. */
function createOutputFilePath(prefix: string, extension: string): string {
	return join(
		getOutputDir(),
		`${prefix}-${Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString("hex")}${extension}`,
	);
}

/** Write `data` to a new output file and return its path. */
export async function writeOutputFile(prefix: string, extension: string, data: string | Uint8Array): Promise<string> {
	const path = createOutputFilePath(prefix, extension);
	// `wx` never follows a link someone else placed at the path.
	await writeFile(path, data, { mode: OUTPUT_FILE_MODE, flag: "wx" });
	return path;
}

/** Where streamed output ended up: a complete file, or why it could not be saved. */
export type OutputFileResult = { kind: "saved"; path: string } | { kind: "failed"; error: string };

/**
 * An output file that streamed output is appended to as it arrives.
 *
 * Writes are synchronous. A command can print faster than an asynchronous file stream drains (a slow or
 * busy disk), and a stream queues what it has not written yet in memory without bound: a long command
 * then holds its whole output in memory, and draining a long queue costs more per write the longer it
 * gets. Writing each chunk before the next one is read keeps memory bounded: while the disk is slow the
 * pipe fills up and the command waits.
 */
const OUTPUT_FILE_STAGE_BYTES = 256 * 1024;

export class OutputFile {
	readonly path: string;
	/** Whether the file was created. When it was not, `result` says why, and there is no file at `path`. */
	readonly opened: boolean;
	private readonly maxBytes: number;
	private fd: number | undefined;
	private error: Error | undefined;
	private bytesWritten = 0;
	private reachedMaxBytes = false;
	private wroteFirst = false;
	private stage: Buffer | undefined;
	private stageLen = 0;

	constructor(path: string, maxBytes = MAX_OUTPUT_FILE_BYTES) {
		this.path = path;
		this.maxBytes = maxBytes;
		try {
			// `wx` never follows a link someone else placed at the path.
			this.fd = openSync(path, "wx", OUTPUT_FILE_MODE);
		} catch (error) {
			// Writes run in output handlers, where a throw would end the process; `result` reports it.
			this.error = error instanceof Error ? error : new Error(String(error));
		}
		this.opened = this.fd !== undefined;
	}

	/** Whether the file misses output: it was not created, or a write to it failed. */
	get failed(): boolean {
		return this.error !== undefined;
	}

	/**
	 * `saved` while no write has failed (the file is complete once closed), else why the file is missing output. Open,
	 * write and close failures (full disk, quota, unwritable temp dir) never throw; a file that failed after it was
	 * created is removed, since a partial file would pass for the full output.
	 */
	get result(): OutputFileResult {
		return this.error ? { kind: "failed", error: this.error.message } : { kind: "saved", path: this.path };
	}

	/** Whether the file reached its size limit: it ends with a note, and output written after that is not in it. */
	get capped(): boolean {
		return this.reachedMaxBytes;
	}

	/** Total bytes accepted for this file (including any buffered bytes awaiting flush). */
	get writtenBytes(): number {
		return this.bytesWritten;
	}

	/** Flush any buffered bytes to the underlying file descriptor. Never throws. */
	flush(): void {
		if (this.fd === undefined || this.stageLen === 0 || !this.stage) {
			return;
		}
		try {
			this.writeAllToFd(this.stage, 0, this.stageLen);
			this.stageLen = 0;
		} catch (error) {
			this.stageLen = 0;
			this.fail(error);
			this.closeFd();
		}
	}

	private writeAllToFd(buf: Uint8Array, offset: number, length: number): void {
		if (this.fd === undefined) return;
		let written = 0;
		while (written < length) {
			written += writeSync(this.fd, buf, offset + written, length - written);
		}
	}

	/**
	 * Append `data`. After a failed write the file stops taking data, and `result` says why. Past `maxBytes` the file
	 * ends with a note and takes no more data.
	 */
	write(data: string | Uint8Array): void {
		if (this.fd === undefined) {
			return;
		}
		try {
			const room = this.maxBytes - this.bytesWritten;
			if (typeof data === "string") {
				const length = Buffer.byteLength(data);
				if (length === 0) return;
				if (length < room) {
					if (this.wroteFirst && length <= OUTPUT_FILE_STAGE_BYTES) {
						if (!this.stage) this.stage = Buffer.allocUnsafe(OUTPUT_FILE_STAGE_BYTES);
						if (this.stageLen + length > OUTPUT_FILE_STAGE_BYTES) {
							this.writeAllToFd(this.stage, 0, this.stageLen);
							this.stageLen = 0;
						}
						this.stage.write(data, this.stageLen, length, "utf8");
						this.stageLen += length;
						this.bytesWritten += length;
						return;
					}
					if (this.stageLen > 0 && this.stage) {
						this.writeAllToFd(this.stage, 0, this.stageLen);
						this.stageLen = 0;
					}
					this.wroteFirst = true;
					const written = writeSync(this.fd, data);
					if (written === length) {
						this.bytesWritten += length;
						return;
					}
					const bytes = Buffer.from(data, "utf-8");
					this.writeAllToFd(bytes, written, bytes.length - written);
					this.bytesWritten += length;
					return;
				}
			} else {
				const length = data.length;
				if (length === 0) return;
				if (length < room) {
					if (this.wroteFirst && length <= OUTPUT_FILE_STAGE_BYTES) {
						if (!this.stage) this.stage = Buffer.allocUnsafe(OUTPUT_FILE_STAGE_BYTES);
						if (this.stageLen + length > OUTPUT_FILE_STAGE_BYTES) {
							this.writeAllToFd(this.stage, 0, this.stageLen);
							this.stageLen = 0;
						}
						this.stage.set(data, this.stageLen);
						this.stageLen += length;
						this.bytesWritten += length;
						return;
					}
					if (this.stageLen > 0 && this.stage) {
						this.writeAllToFd(this.stage, 0, this.stageLen);
						this.stageLen = 0;
					}
					this.wroteFirst = true;
					this.writeAllToFd(data, 0, length);
					this.bytesWritten += length;
					return;
				}
			}
			// Reached or exceeded maxBytes: flush stage first, then write truncated tail + cap notice.
			if (this.stageLen > 0 && this.stage) {
				this.writeAllToFd(this.stage, 0, this.stageLen);
				this.stageLen = 0;
			}
			this.wroteFirst = true;
			const rawBytes = typeof data === "string" ? Buffer.from(data, "utf-8") : data;
			const bytes = Buffer.concat([
				rawBytes.subarray(0, Math.max(0, room)),
				Buffer.from(`\n[Output beyond ${this.maxBytes} bytes was not saved]\n`),
			]);
			this.writeAllToFd(bytes, 0, bytes.length);
			this.bytesWritten += bytes.length;
			this.reachedMaxBytes = true;
			this.closeFd();
		} catch (error) {
			this.stageLen = 0;
			this.fail(error);
			this.closeFd();
		}
	}

	/** Close the file. Never throws: returns `result`. */
	close(): OutputFileResult {
		this.closeFd();
		return this.result;
	}

	private closeFd(): void {
		if (this.fd === undefined) {
			return;
		}
		const fd = this.fd;
		if (!this.error && this.stageLen > 0 && this.stage) {
			try {
				this.writeAllToFd(this.stage, 0, this.stageLen);
			} catch (error) {
				this.fail(error);
			}
			this.stageLen = 0;
		}
		this.stage = undefined;
		this.fd = undefined;
		try {
			closeSync(fd);
		} catch (error) {
			this.fail(error);
		}
		if (this.error) {
			try {
				rmSync(this.path, { force: true });
			} catch {
				// Removing is best effort; `result` already reports the file as failed.
			}
		}
	}

	private fail(error: unknown): void {
		this.error ??= error instanceof Error ? error : new Error(String(error));
	}
}

/** Open a new output file for streamed output. */
export function createOutputFile(prefix: string, extension: string): OutputFile {
	return new OutputFile(createOutputFilePath(prefix, extension));
}
