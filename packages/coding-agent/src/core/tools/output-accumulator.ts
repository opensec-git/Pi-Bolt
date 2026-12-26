import { isUtf8 } from "node:buffer";
import { type FileHandle, open as openFileAsync } from "node:fs/promises";
import { createOutputFile, type OutputFile, type OutputFileResult } from "../../utils/output-files.ts";
import { nativeByteScans } from "../native-byte-scans.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, type TruncationResult, truncateTail } from "./truncate.ts";

export interface OutputAccumulatorOptions {
	maxLines?: number;
	maxBytes?: number;
	tempFilePrefix?: string;
}

export interface OutputSnapshot {
	content: string;
	truncation: TruncationResult;
	/** Set once the full output goes to a file. While output streams in, `saved` means the file is being written. */
	fullOutputFile?: OutputFileResult;
}

export interface FullOutput {
	content: string;
	/** Whether `content` omits part of the output. */
	truncated: boolean;
}

const useBunLineCount = Boolean(process.versions.bun);

function byteLength(text: string): number {
	return Buffer.byteLength(text, "utf-8");
}

/**
 * Incrementally tracks streaming output with bounded memory.
 *
 * Appends handle streaming UTF-8, keep a bounded tail for display snapshots,
 * and open a temp file when the full output needs
 * to be preserved.
 */
function hasNonWhitespaceText(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c > 32 && c !== 0xa0 && c !== 0xfeff && (c < 0x2000 || c > 0x200a) && c !== 0x3000) return true;
		if (c < 9 || (c > 13 && c < 32)) return true;
	}
	return false;
}

export class OutputAccumulator {
	private readonly maxLines: number;
	private readonly maxBytes: number;
	private readonly maxRollingBytes: number;
	private readonly tempFilePrefix: string;
	private readonly decoder = new TextDecoder();

	private rawChunks: Buffer[] = [];
	private tailText = "";
	// Reusable fixed rolling byte buffer for valid UTF-8 chunks past maxRollingBytes (zero per-chunk decode/string churn).
	private tailRing: Buffer | undefined;
	private tailRingLen = 0;
	private decoderClean = true;
	// In byte mode each code unit holds one UTF-8 byte until a display snapshot is requested.
	private tailIsBytes = false;
	private sawMultibyteText = false;
	private tailBytes = 0;
	private tailStartsAtLineBoundary = true;
	private totalRawBytes = 0;
	private totalDecodedBytes = 0;
	private completedLines = 0;
	// Average code units per LF in the last chunk. Sparse lines only need a few indexOf calls.
	private previousCharsPerLf = Infinity;
	private totalLines = 0;
	private currentLineBytes = 0;
	private hasOpenLine = false;
	private finished = false;
	private tailTrimmed = false;
	private version = 0;
	private cachedSnapshot: { version: number; persistIfTruncated: boolean; snapshot: OutputSnapshot } | undefined;

	/** The full output file, kept after it is closed for its result. */
	private tempFile: OutputFile | undefined;

	constructor(options: OutputAccumulatorOptions = {}) {
		this.maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
		this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
		this.maxRollingBytes = Math.max(this.maxBytes * 2, 1);
		this.tempFilePrefix = options.tempFilePrefix ?? "pi-output";
	}

	append(data: Buffer): void {
		if (this.finished) {
			throw new Error("Cannot append to a finished output accumulator");
		}

		this.version++;
		this.totalRawBytes += data.length;
		this.appendChunk(data);

		if (this.tempFile || this.shouldUseTempFile()) {
			this.ensureTempFile().write(data);
		} else if (data.length > 0) {
			// (A copy, as custom operations may use their buffer again: `maxBytes` in all, since longer output goes to the file.)
			this.rawChunks.push(Buffer.from(data));
		}
	}

	finish(): void {
		if (this.finished) {
			return;
		}
		this.finished = true;
		this.version++;
		this.flushTailRing();
		this.appendDecodedText(this.decoder.decode());
		if (this.shouldUseTempFile()) {
			this.ensureTempFile();
		}
	}

	snapshot(options: { persistIfTruncated?: boolean } = {}): OutputSnapshot {
		const persistIfTruncated = options.persistIfTruncated === true;
		if (
			this.cachedSnapshot &&
			this.cachedSnapshot.version === this.version &&
			(this.cachedSnapshot.persistIfTruncated || !persistIfTruncated)
		) {
			return this.cachedSnapshot.snapshot;
		}

		const truncated = this.totalLines > this.maxLines || this.totalDecodedBytes > this.maxBytes;

		if (!truncated && this.tailRingLen === 0 && !this.tailTrimmed && this.tailStartsAtLineBoundary) {
			const content = this.tailIsBytes ? Buffer.from(this.tailText, "latin1").toString("utf8") : this.tailText;
			if (this.tempFile) this.tempFile.flush();
			const result: OutputSnapshot = {
				content,
				truncation: {
					content,
					truncated: false,
					truncatedBy: null,
					totalLines: this.totalLines,
					totalBytes: this.totalDecodedBytes,
					outputLines: this.totalLines,
					outputBytes: this.totalDecodedBytes,
					lastLinePartial: false,
					firstLineExceedsLimit: false,
					maxLines: this.maxLines,
					maxBytes: this.maxBytes,
				},
				fullOutputFile: this.tempFile?.result,
			};
			this.cachedSnapshot = { version: this.version, persistIfTruncated, snapshot: result };
			return result;
		}

		const retained = this.getRetainedText();
		const knownTotalBytes =
			!this.tailIsBytes && this.tailStartsAtLineBoundary && retained === this.tailText ? this.tailBytes : undefined;
		const tailTruncation = truncateTail(retained, {
			maxLines: this.maxLines,
			maxBytes: this.maxBytes,
			skipTotalLines: true,
			knownTotalBytes,
		});
		let truncatedBy = truncated ? tailTruncation.truncatedBy : null;
		if (truncated && truncatedBy === null) {
			// The retained text fits because the over-long line before it is gone already. The result is the one the
			// whole output has: without the "\n" that ends it, and limited by lines when no other line would fit.
			truncatedBy = tailTruncation.outputLines >= this.maxLines ? "lines" : "bytes";
			if (tailTruncation.content.endsWith("\n")) {
				tailTruncation.content = tailTruncation.content.slice(0, -1);
				tailTruncation.outputBytes--;
			}
		}
		const truncation: TruncationResult = {
			...tailTruncation,
			truncated,
			truncatedBy,
			totalLines: this.totalLines,
			totalBytes: this.totalDecodedBytes,
			maxLines: this.maxLines,
			maxBytes: this.maxBytes,
		};

		if (persistIfTruncated && truncation.truncated) {
			this.ensureTempFile();
		}
		if (this.tempFile) {
			this.tempFile.flush();
		}

		const result: OutputSnapshot = {
			content: truncation.content,
			truncation,
			fullOutputFile: this.tempFile?.result,
		};
		this.cachedSnapshot = { version: this.version, persistIfTruncated, snapshot: result };
		return result;
	}

	/** Close the full output file. Never throws: a failed file shows up as `failed` in later snapshots. */
	closeTempFile(): void {
		if (this.tempFile) {
			this.tempFile.close();
			this.version++;
		}
	}

	/**
	 * The complete output, for callers that can take more than the display snapshot. Call after
	 * `finish()` and `closeTempFile()`. Output longer than `maxBytes` raw bytes keeps its first and
	 * last `maxBytes / 2` bytes around an omission marker. When the temp file could not be saved, only
	 * the retained tail is left: up to its last `maxBytes` bytes, behind the same marker when output is
	 * missing.
	 */
	async readFullOutput(maxBytes: number): Promise<FullOutput> {
		const capped = this.tempFile?.capped ?? false;
		this.flushTailRing();
		if (!this.tailTrimmed && this.tailStartsAtLineBoundary && this.totalRawBytes <= maxBytes && !capped) {
			const content = this.tailIsBytes ? Buffer.from(this.tailText, "latin1").toString("utf8") : this.tailText;
			return { content, truncated: false };
		}
		const fullOutputFile = this.tempFile?.result;
		if (!fullOutputFile) {
			return { content: new TextDecoder().decode(Buffer.concat(this.rawChunks)), truncated: false };
		}
		if (fullOutputFile.kind === "failed") {
			return this.readRetainedOutput(maxBytes);
		}
		let handle: FileHandle;
		try {
			handle = await openFileAsync(fullOutputFile.path, "r");
		} catch {
			return this.readRetainedOutput(maxBytes);
		}
		try {
			const size = this.tempFile?.writtenBytes ?? (await handle.stat()).size;
			if (size <= maxBytes && !capped) {
				const buf = Buffer.allocUnsafe(size);
				const read = await readRangeAsync(handle, buf, size, 0);
				return { content: new TextDecoder().decode(buf.subarray(0, read)), truncated: false };
			}
			const headBytes = Math.floor(maxBytes / 2);
			const tailBytes = maxBytes - headBytes;
			const head = Buffer.allocUnsafe(headBytes);
			const bytesRead = await readRangeAsync(handle, head, headBytes, 0);
			// Cut at character boundaries: the head leaves out an incomplete trailing sequence,
			// and the tail skips leading continuation bytes.
			const headEnd = bytesRead - incompleteUtf8Bytes(head.subarray(0, bytesRead));
			const headText = new TextDecoder().decode(head.subarray(0, headEnd), { stream: true });
			if (capped) {
				// The file stops at its size limit, so its end is not the output's: that is the tail kept in memory.
				const tailText = truncateTail(this.getSnapshotText(), {
					maxLines: Number.MAX_SAFE_INTEGER,
					maxBytes: tailBytes,
				}).content;
				const omitted = Math.max(0, this.totalRawBytes - headEnd - byteLength(tailText));
				return { content: `${headText}\n\n[... ${omitted} bytes omitted ...]\n\n${tailText}`, truncated: true };
			}
			const tail = Buffer.allocUnsafe(tailBytes);
			const tailRead = await readRangeAsync(handle, tail, tailBytes, size - tailBytes);
			let tailStart = 0;
			while (tailStart < tailRead && (tail[tailStart] & 0xc0) === 0x80) tailStart++;
			const tailText = new TextDecoder().decode(tail.subarray(tailStart, tailRead));
			const omitted = Math.max(0, size - headEnd - (tailRead - tailStart));
			return { content: `${headText}\n\n[... ${omitted} bytes omitted ...]\n\n${tailText}`, truncated: true };
		} finally {
			await handle.close().catch(() => {});
		}
	}

	/** The retained tail within `maxBytes`, marked as truncated only when output is missing. */
	private readRetainedOutput(maxBytes: number): FullOutput {
		let bytes = Buffer.from(this.getRetainedText(), "utf-8");
		if (bytes.length > maxBytes) {
			let start = bytes.length - maxBytes;
			while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
			bytes = bytes.subarray(start);
		}
		const tail = bytes.toString("utf-8");
		const omitted = Math.max(0, this.totalDecodedBytes - bytes.length);
		if (omitted === 0) {
			return { content: tail, truncated: false };
		}
		return { content: `[... ${omitted} bytes omitted ...]\n\n${tail}`, truncated: true };
	}

	getLastLineBytes(): number {
		return this.currentLineBytes;
	}

	/** The tail in the ring, which stays as it is: the next chunk goes behind it without another copy of the tail. */
	private readTailRing(skipPartialLine: boolean): string {
		const len = this.tailRingLen;
		const ring = this.tailRing!;
		let start = 0;
		let atLineStart = this.tailStartsAtLineBoundary;
		if (len > this.maxRollingBytes) {
			start = len - this.maxRollingBytes;
			while (start < len && (ring[start]! & 0xc0) === 0x80) start++;
			atLineStart = ring[start - 1] === 0x0a;
		}
		if (skipPartialLine && !atLineStart) {
			const newline = ring.indexOf(0x0a, start);
			if (newline !== -1 && newline < len) start = newline + 1;
		}
		return ring.toString("utf8", start, len);
	}

	private flushTailRing(): void {
		if (this.tailRingLen === 0 || !this.tailRing) return;
		const len = this.tailRingLen;
		const ring = this.tailRing;
		let start = 0;
		if (len > this.maxRollingBytes) {
			start = len - this.maxRollingBytes;
			while (start < len && (ring[start]! & 0xc0) === 0x80) start++;
			this.tailStartsAtLineBoundary = start === 0 ? this.tailStartsAtLineBoundary : ring[start - 1] === 0x0a;
			this.tailTrimmed = true;
		}
		this.tailText = ring.toString("latin1", start, len);
		this.tailIsBytes = true;
		this.tailBytes = len - start;
		this.tailRingLen = 0;
	}

	private appendChunk(data: Buffer): void {
		if (data.length === 0) return;
		// UTF-8 decoding can replace a malformed sequence or hold a partial character.
		// Neither operation adds or removes an ASCII LF from this chunk.
		const lineFeeds =
			this.previousCharsPerLf <= 256 && data.length >= 64 && this.totalRawBytes > this.maxRollingBytes
				? nativeByteScans()?.(data)
				: undefined;
		// Fast path for valid UTF-8 chunks once past the initial rolling window (and BOM):
		// maintain the rolling tail in a fixed reusable Buffer with zero TextDecoder / JS string allocations.
		// A shorter chunk does not start the ring, but goes into one that is in use: leaving it copies the tail.
		if (
			this.decoderClean &&
			(data.length >= 64 || this.tailRingLen > 0) &&
			this.totalRawBytes - data.length > this.maxRollingBytes &&
			isUtf8(data)
		) {
			const ringCap = this.maxRollingBytes * 2;
			if (!this.tailRing) {
				this.tailRing = Buffer.allocUnsafe(ringCap);
			}
			if (this.tailRingLen === 0 && this.tailBytes > 0) {
				const existing = this.tailIsBytes
					? Buffer.from(this.tailText, "latin1")
					: Buffer.from(this.tailText, "utf-8");
				const copyLen = Math.min(existing.length, this.maxRollingBytes);
				const srcStart = existing.length - copyLen;
				if (srcStart > 0) {
					this.tailStartsAtLineBoundary = existing[srcStart - 1] === 0x0a;
					this.tailTrimmed = true;
				}
				existing.copy(this.tailRing, 0, srcStart, existing.length);
				this.tailRingLen = copyLen;
				this.tailText = "";
				this.tailBytes = 0;
			}
			const dataLen = data.length;
			this.totalDecodedBytes += dataLen;
			if (dataLen >= this.maxRollingBytes) {
				let start = dataLen - this.maxRollingBytes;
				while (start < dataLen && (data[start]! & 0xc0) === 0x80) start++;
				const before =
					start > 0 ? data[start - 1] : this.tailRingLen > 0 ? this.tailRing[this.tailRingLen - 1] : -1;
				this.tailStartsAtLineBoundary = before === 0x0a;
				const kept = dataLen - start;
				data.copy(this.tailRing, 0, start, dataLen);
				this.tailRingLen = kept;
				this.tailTrimmed = true;
			} else {
				if (this.tailRingLen + dataLen > ringCap) {
					const keepFrom = this.tailRingLen + dataLen - this.maxRollingBytes;
					let start = keepFrom;
					while (start < this.tailRingLen && (this.tailRing[start]! & 0xc0) === 0x80) start++;
					this.tailStartsAtLineBoundary =
						start > 0 ? this.tailRing[start - 1] === 0x0a : this.tailStartsAtLineBoundary;
					const keepOld = Math.max(0, this.tailRingLen - start);
					if (keepOld > 0) this.tailRing.copyWithin(0, start, this.tailRingLen);
					this.tailRingLen = keepOld;
					this.tailTrimmed = true;
				}
				data.copy(this.tailRing, this.tailRingLen, 0, dataLen);
				this.tailRingLen += dataLen;
			}
			let newlines = 0;
			let lastNewline = -1;
			if (lineFeeds !== undefined) {
				newlines = lineFeeds;
				if (newlines > 0) lastNewline = data.lastIndexOf(0x0a);
			} else {
				for (let i = data.indexOf(0x0a); i !== -1; i = data.indexOf(0x0a, i + 1)) {
					newlines++;
					lastNewline = i;
				}
			}
			this.previousCharsPerLf = dataLen / newlines;
			if (newlines === 0) {
				this.currentLineBytes += dataLen;
				this.hasOpenLine = true;
			} else {
				this.completedLines += newlines;
				const tailLen = dataLen - (lastNewline + 1);
				this.currentLineBytes = tailLen;
				this.hasOpenLine = tailLen > 0;
			}
			this.totalLines = this.completedLines + (this.hasOpenLine ? 1 : 0);
			return;
		}
		if (this.tailRingLen > 0) this.flushTailRing();
		if (
			(this.sawMultibyteText || this.tailIsBytes) &&
			data.length >= 8192 &&
			this.totalRawBytes > this.maxRollingBytes
		) {
			const start = data.indexOf(0x0a) + 1;
			const end = data.lastIndexOf(0x0a) + 1;
			if (start > 0 && end - start >= 4096 && isUtf8(data.subarray(start, end))) {
				// LF ends a UTF-8 sequence. The streaming decoder handles the initial BOM and
				// split characters at the edges. Valid complete lines already have the exact
				// bytes that decoding and encoding again would produce.
				const head = this.decoder.decode(data.subarray(0, start), { stream: true });
				const tail = this.decoder.decode(data.subarray(end), { stream: true });
				this.decoderClean = isUtf8(data.subarray(end));
				if (!this.tailIsBytes) {
					this.tailText = Buffer.from(this.tailText).toString("latin1");
					this.tailIsBytes = true;
				}
				const text =
					Buffer.from(head).toString("latin1") +
					data.toString("latin1", start, end) +
					Buffer.from(tail).toString("latin1");
				this.appendText(text, text.length, lineFeeds);
				return;
			}
		}
		this.appendDecodedText(this.decoder.decode(data, { stream: true }), lineFeeds);
		this.decoderClean = isUtf8(data);
	}

	private appendDecodedText(text: string, lineFeeds?: number): void {
		if (!text) return;
		if (this.tailIsBytes) {
			const encoded = Buffer.from(text).toString("latin1");
			this.appendText(encoded, encoded.length, lineFeeds);
		} else {
			const bytes = byteLength(text);
			if (bytes !== text.length && !text.includes("\ufffd")) {
				this.sawMultibyteText = true;
			}
			this.appendText(text, bytes, lineFeeds);
		}
	}

	private appendText(text: string, bytes: number, lineFeeds?: number): void {
		this.totalDecodedBytes += bytes;
		const tailLength = this.tailText.length;
		if (this.tailBytes + bytes > this.maxRollingBytes * 2 && bytes === text.length && this.tailBytes === tailLength) {
			// In byte mode and in ASCII text, indices are UTF-8 byte offsets. When the
			// entire retained suffix is in this chunk, skip joining it with the old tail.
			let start = tailLength + bytes - this.maxRollingBytes;
			while (this.tailIsBytes) {
				const byte = start < tailLength ? this.tailText.charCodeAt(start) : text.charCodeAt(start - tailLength);
				if ((byte & 0xc0) !== 0x80) break;
				start++;
			}
			const before =
				start - 1 < tailLength ? this.tailText.charCodeAt(start - 1) : text.charCodeAt(start - 1 - tailLength);
			this.tailStartsAtLineBoundary = before === 0x0a;
			const nextTail = start >= tailLength ? text.slice(start - tailLength) : this.tailText.slice(start) + text;
			// Detach slices taken from a large incoming chunk so the chunk buffer is not pinned in JSC.
			this.tailText =
				start >= tailLength && text.length > this.maxRollingBytes * 2
					? Buffer.from(nextTail, "latin1").toString("latin1")
					: nextTail;
			this.tailBytes = tailLength + bytes - start;
			this.tailTrimmed = true;
		} else {
			this.tailText += text;
			this.tailBytes += bytes;
			if (this.tailBytes > this.maxRollingBytes * 2) {
				this.trimTail();
			}
		}

		let newlines = 0;
		let lastNewline = -1;
		if (lineFeeds !== undefined) {
			newlines = lineFeeds;
			if (newlines > 0) lastNewline = text.lastIndexOf("\n");
		} else if (useBunLineCount && this.previousCharsPerLf <= 16 && text.length >= 8192) {
			// JSC removes matching characters in native code. On short-line logs this
			// avoids a JS-to-native indexOf call per line. Limit the temporary to one chunk.
			newlines = text.length - text.replace(/\n/g, "").length;
			lastNewline = text.lastIndexOf("\n");
		} else {
			for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) {
				newlines++;
				lastNewline = i;
			}
		}
		this.previousCharsPerLf = text.length / newlines;
		if (newlines === 0) {
			this.currentLineBytes += bytes;
			this.hasOpenLine = true;
		} else {
			this.completedLines += newlines;
			const tail = text.slice(lastNewline + 1);
			this.currentLineBytes = this.tailIsBytes ? tail.length : byteLength(tail);
			this.hasOpenLine = tail.length > 0;
		}
		this.totalLines = this.completedLines + (this.hasOpenLine ? 1 : 0);
	}

	private trimTail(): void {
		const buffer = Buffer.from(this.tailText, "utf-8");
		if (buffer.length <= this.maxRollingBytes) {
			this.tailBytes = buffer.length;
			return;
		}

		let start = buffer.length - this.maxRollingBytes;
		while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) {
			start++;
		}

		this.tailStartsAtLineBoundary = start === 0 ? this.tailStartsAtLineBoundary : buffer[start - 1] === 0x0a;
		this.tailText = buffer.subarray(start).toString("utf-8");
		this.tailBytes = byteLength(this.tailText);
		this.tailTrimmed = true;
	}

	/**
	 * The retained tail, for display and as the fallback of `readFullOutput()`. Clipping drops the partial
	 * first line of the tail. When the tail is only the end of one over-long line (plus blank lines),
	 * nothing is left, so it keeps the end of that line instead.
	 */
	private getRetainedText(): string {
		const clippedText = this.getSnapshotText();
		if (hasNonWhitespaceText(clippedText)) return clippedText;
		if (this.tailRingLen > 0) return this.readTailRing(false);
		return this.tailIsBytes ? Buffer.from(this.tailText, "latin1").toString("utf8") : this.tailText;
	}

	private getSnapshotText(): string {
		if (this.tailRingLen > 0) return this.readTailRing(true);
		const firstNewline = this.tailStartsAtLineBoundary ? -1 : this.tailText.indexOf("\n");
		const tail = this.tailText.slice(firstNewline + 1);
		return this.tailIsBytes ? Buffer.from(tail, "latin1").toString("utf8") : tail;
	}

	private shouldUseTempFile(): boolean {
		return (
			this.totalRawBytes > this.maxBytes || this.totalDecodedBytes > this.maxBytes || this.totalLines > this.maxLines
		);
	}

	private ensureTempFile(): OutputFile {
		if (this.tempFile) {
			return this.tempFile;
		}
		// A file that could not be created (no temp directory, no free descriptor) takes no writes and reports why: the
		// output keeps its tail in memory.
		const file = createOutputFile(this.tempFilePrefix, ".log");
		this.tempFile = file;
		if (this.rawChunks.length === 1) {
			file.write(this.rawChunks[0]);
		} else if (this.rawChunks.length > 1) {
			file.write(Buffer.concat(this.rawChunks));
		}
		this.rawChunks = [];
		return file;
	}
}

/** How many bytes at the end of `buf` start a UTF-8 sequence that goes on behind it. */
export function incompleteUtf8Bytes(buf: Buffer): number {
	for (let count = 1; count <= 3 && count <= buf.length; count++) {
		const byte = buf[buf.length - count]!;
		if ((byte & 0xc0) === 0x80) continue;
		const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
		return length > count ? count : 0;
	}
	return 0;
}

async function readRangeAsync(handle: FileHandle, buf: Buffer, length: number, position: number): Promise<number> {
	let total = 0;
	while (total < length) {
		const { bytesRead } = await handle.read(buf, total, length - total, position + total);
		if (bytesRead === 0) break;
		total += bytesRead;
	}
	return total;
}
