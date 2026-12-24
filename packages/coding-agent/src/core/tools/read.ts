import type { ImageContent, ModelImageResizeOptions, TextContent } from "@earendil-works/pi-ai";
import { isUtf8 } from "buffer";
import { type BigIntStats, constants } from "fs";
import {
	type FileHandle,
	access as fsAccess,
	open as fsOpen,
	readFile as fsReadFile,
	stat as fsStat,
} from "fs/promises";
import { setTimeout as sleep } from "timers/promises";
import type { Static } from "typebox";
import { TextDecoder } from "util";
import { markProcessedImageBlock, processImage } from "../../utils/image-process.ts";
import {
	detectSupportedImageMimeType,
	detectSupportedImageMimeTypeFromFile,
	IMAGE_TYPE_SNIFF_BYTES,
} from "../../utils/mime.ts";
import { detachSharedString } from "../../utils/text.ts";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { nativeByteScans } from "../native-byte-scans.ts";
import { findFile, type PathCandidate, readCandidates } from "./path-utils.ts";
import { readRenderers } from "./renderers/read.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { readOutputSchema, readSchema } from "./tool-schemas.generated.ts";
import {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	formatSize,
	type TruncationResult,
	truncateHeadView,
	truncationDetails,
} from "./truncate.ts";

export const readToolSystemPromptContribution = {
	snippet: "Read file contents",
	guidelines: ["Use read to examine files instead of cat or sed."],
} as const;

export type ReadToolInput = Static<typeof readSchema>;

/** Result for programmatic callers such as codemode scripts (see readOutputSchema in tool-schemas.ts). */
export type ReadToolOutput = Static<typeof readOutputSchema>;

export interface ReadToolDetails {
	truncation?: TruncationResult;
	/**
	 * Id of the model that was selected when the image was read, if it has no image input. Shown to the user only:
	 * the model gets pi-ai's placeholder per request, so the stored result stays right after a model switch.
	 */
	imageUnsupportedByModel?: string;
}

/**
 * Pluggable operations for the read tool.
 * Override these to delegate file reading to remote systems (for example SSH).
 */
export interface ReadOperations {
	/** Read file contents as a Buffer */
	readFile: (absolutePath: string) => Promise<Buffer>;
	/**
	 * Check if file is readable (throw if not). Reject with an error whose `code` is `ENOENT` for a path that names
	 * nothing: only then does the tool try the path's other spellings (Unicode spaces, macOS screenshot names).
	 */
	access: (absolutePath: string) => Promise<void>;
	/** Detect image MIME type, return null or undefined for non-images */
	detectImageMimeType?: (absolutePath: string) => Promise<string | null | undefined>;
	/**
	 * Stream file contents in chunks. When present, text files are read through it and only the lines
	 * that will be shown are kept in memory; otherwise readFile loads the whole file. Stop reading when
	 * the signal aborts; the read tool also stops consuming the stream then.
	 */
	createReadStream?: (absolutePath: string, options: { signal?: AbortSignal }) => AsyncIterable<Uint8Array>;
}

const defaultReadOperations: ReadOperations = {
	readFile: (path) => fsReadFile(path),
	createReadStream: readLocalFileChunks,
	access: (path) => fsAccess(path, constants.R_OK),
	detectImageMimeType: detectSupportedImageMimeTypeFromFile,
};

/**
 * Stream a local file the way fs.readFile reads it: a regular file up to its size when opened, so text
 * appended during the read is not counted and a growing file still ends; a file reporting size 0 (such
 * as /proc files) and other file types until EOF. Abort is left to the read tool, which stops consuming
 * the stream when its signal aborts; leaving its loop closes the stream.
 */
async function* readLocalFileChunks(path: string): AsyncIterable<Uint8Array> {
	const handle = await fsOpen(path, "r");
	try {
		const stats = await handle.stat();
		const end = stats.isFile() && stats.size > 0 ? stats.size - 1 : undefined;
		// No signal for the stream: one that aborts before the stream's iterator attaches makes the stream
		// emit an 'error' no listener handles, which crashes the process (#11956).
		yield* handle.createReadStream({ end, autoClose: false });
	} finally {
		await handle.close();
	}
}

/**
 * Ends the opening of a named pipe that no program writes to, for a read that was cancelled. It would hold one of the few
 * threads for file access for good: after some such reads, other file tools wait forever. Opening the pipe for writing
 * gives it its other side.
 */
async function releasePipe(path: string, isReleased: () => boolean): Promise<void> {
	try {
		if (!(await fsStat(path)).isFIFO()) return;
	} catch {
		return;
	}
	// (The read's own opening may still wait for a thread: then nothing has the pipe open yet.)
	for (let tries = 0; tries < 100 && !isReleased(); tries++) {
		try {
			await (await fsOpen(path, constants.O_WRONLY | constants.O_NONBLOCK)).close();
			return;
		} catch (error) {
			if (!(error instanceof Error && "code" in error && error.code === "ENXIO")) return;
			await sleep(20);
		}
	}
}

export interface ReadToolOptions {
	/** Whether to auto-resize images. Default: true */
	autoResizeImages?: boolean;
	/** Fallback resize profile when the execution context has no model metadata. */
	resizeOptions?: ModelImageResizeOptions;
	/** Custom operations for file reading. Default: local filesystem */
	operations?: ReadOperations;
}

/** The image block and its note, or the text for text files and images that could not be processed. */
function toReadOutput(content: (TextContent | ImageContent)[]): ReadToolOutput {
	const text = content.find((block) => block.type === "text")?.text ?? "";
	const image = content.find((block) => block.type === "image");
	return image ? { type: "image", data: image.data, mimeType: image.mimeType, note: text } : text;
}

/**
 * Lines of `text` split at "\n": how many there are, where line `startLine` starts, and where line `endLine - 1`
 * ends (the end of the text when `endLine` is past the last line). `start` is the end of the text when `startLine`
 * is past the last line.
 */
function locateLines(
	text: string,
	startLine: number,
	endLine: number,
): { totalLines: number; start: number; end: number } {
	let start = startLine === 0 ? 0 : text.length;
	let end = text.length;
	let newlines = 0;
	for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) {
		// Line `newlines` ends at i, and line `newlines + 1` starts after it.
		if (newlines === endLine - 1) end = i;
		newlines++;
		if (newlines === startLine) start = i + 1;
	}
	return { totalLines: newlines + 1, start, end };
}

/** Text files at least this large are read in chunks instead of whole. */
const CHUNKED_READ_MIN_BYTES = 1024 * 1024;
const CHUNKED_READ_CHUNK_BYTES = 1024 * 1024;
const INDEXED_PAGE_BYTES = 64 * 1024;

/**
 * Where the bytes of `data` can be cut so that decoding each part on its own gives the text decoding all of it gives:
 * before a byte that starts a sequence, among the last three (a sequence is at most four bytes, and an invalid one
 * ends at the first byte that cannot continue it), or else at the end.
 */
function utf8SafeEnd(data: Buffer): number {
	for (let i = data.length - 1; i >= Math.max(0, data.length - 3); i--) {
		const byte = data[i]!;
		if (byte < 0x80) return data.length;
		if (byte >= 0xc0) return i;
	}
	return data.length;
}

/** The UTF-8 length of the text that bytes fed in order decode to (invalid sequences decode to U+FFFD, 3 bytes). */
class DecodedLength {
	private carry: Buffer | undefined;
	private total = 0;

	feed(bytes: Buffer): void {
		const data = this.carry ? Buffer.concat([this.carry, bytes]) : bytes;
		this.carry = undefined;
		const end = utf8SafeEnd(data);
		if (end < data.length) this.carry = Buffer.from(data.subarray(end));
		this.add(data.subarray(0, end));
	}

	end(): number {
		if (this.carry) this.add(this.carry);
		this.carry = undefined;
		return this.total;
	}

	private add(part: Buffer): void {
		this.total += isUtf8(part) ? part.length : Buffer.byteLength(part.toString("utf-8"), "utf-8");
	}
}

/**
 * What the read tool needs of a large file, read in chunks: the selected lines as `locateLines` and slicing the decoded
 * file select them, without decoding the file (a 128 MB log took 50-100 ms and 250-400 MB of memory per read).
 * A "\n" byte is "\n" in the decoded text and never part of a multi-byte sequence, so lines are found in the bytes.
 */
interface ChunkedSelection {
	totalLines: number;
	truncation: TruncationResult;
	firstLineBytes: number;
	nextPage?: PagePosition;
	lastOpenPage?: MeasuredPage;
	byteExactSuffix?: ByteExactSuffix;
}

interface PagePosition {
	line: number;
	offset: number;
	/** Exact totals of the suffix when the preceding read measured through EOF. */
	tail?: { rawBytes: number; decodedBytes: number; lines: number };
}

interface MeasuredPage extends PagePosition {
	firstLineBytes: number;
}

/** The scanned suffix has no UTF-8 byte expansion. Any suffix starting at a later newline has none either. */
interface ByteExactSuffix {
	fromLine: number;
	endOffset: number;
	endLine: number;
}

interface LineIndex {
	stat: BigIntStats;
	nextPage?: PagePosition;
	lastOpenPage?: MeasuredPage;
	byteExactSuffix?: ByteExactSuffix;
	/** Start of a sampled line, and the count of preceding newlines. */
	checkpoints: { offset: number; newlines: number }[];
	spacing: number;
	totalLines?: number;
	/** When the index was last stored, in ms since the epoch. */
	storedAt?: number;
}

/**
 * A file changed this close to when its index was stored can change again with the same size and timestamps (coarse
 * kernel clocks, two-second FAT times). Such an index is not reused, as Git treats racily clean entries. The change
 * time is used because, unlike the modification time, it cannot be set back.
 */
const RACY_CHANGE_MS = 2000;

function sameFileVersion(a: BigIntStats, b: BigIntStats): boolean {
	return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

async function readSelectionInChunks(
	file: FileHandle,
	startLine: number,
	endLine: number,
	prefixBytes: number,
	isAborted: () => boolean,
	index?: LineIndex,
): Promise<ChunkedSelection | undefined> {
	const lastOpenPage = index?.lastOpenPage;
	const repeat = lastOpenPage?.line === startLine ? lastOpenPage : undefined;
	const page = repeat ?? index?.nextPage;
	const position = page?.line === startLine ? page : undefined;
	const knownTotal = index?.totalLines;
	const tail = endLine === Infinity ? position?.tail : undefined;
	const knownFirstLineBytes = endLine === Infinity ? repeat?.firstLineBytes : undefined;
	const suffix = index?.byteExactSuffix;
	const byteExact =
		endLine === Infinity &&
		suffix &&
		startLine >= suffix.fromLine &&
		knownTotal !== undefined &&
		startLine < knownTotal
			? suffix
			: undefined;
	const measured = tail || byteExact;
	// On an indexed range, start small. Grow back to the normal chunk size for long ranges or sparse lines.
	let chunk = Buffer.allocUnsafe(
		knownTotal !== undefined && (Number.isFinite(endLine) || measured)
			? INDEXED_PAGE_BYTES
			: CHUNKED_READ_CHUNK_BYTES,
	);
	const prefix = Buffer.allocUnsafe(prefixBytes);
	let prefixLength = 0;
	const selectedLength = new DecodedLength();
	const firstLineLength = new DecodedLength();
	let firstLineMeasured = knownFirstLineBytes !== undefined;
	// No text is selected for a zero limit.
	const selecting = endLine > startLine;
	// Byte offsets of the selection in the file, once known; start is where line `startLine` starts.
	let start = startLine === 0 ? 0 : -1;
	let end = -1;
	let selectedRawBytes = 0;
	let selectedNewlines = 0;
	let lastSelectedByte = -1;
	let newlines = 0;
	let offset = 0;
	if (position) {
		newlines = startLine;
		offset = position.offset;
		start = offset;
	} else if (index && knownTotal !== undefined) {
		const checkpoint = index.checkpoints.findLast((point) => point.newlines <= startLine);
		if (checkpoint) {
			({ offset, newlines } = checkpoint);
			if (newlines === startLine) start = offset;
		}
	}
	let nextCheckpoint = index && knownTotal === undefined ? index.spacing : Infinity;
	while (true) {
		if (isAborted()) return undefined;
		if (knownTotal !== undefined && (!selecting || startLine >= knownTotal || end !== -1)) break;
		const { bytesRead } = await file.read(chunk, 0, chunk.length, index ? offset : null);
		if (bytesRead === 0) break;
		const bytes = chunk.subarray(0, bytesRead);
		const endBefore = end;
		let checkpointInChunk = nextCheckpoint - offset;
		// Once a measured suffix is located, neither its end nor its line count needs another scan.
		const firstNewline = measured && start !== -1 ? -1 : bytes.indexOf(0x0a);
		for (let i = firstNewline; i !== -1; i = bytes.indexOf(0x0a, i + 1)) {
			// Line `newlines` ends at i, and line `newlines + 1` starts after it.
			if (newlines === endLine - 1) {
				end = offset + i;
				if (knownTotal !== undefined) break;
			} else if (selecting && start !== -1 && end === -1) selectedNewlines++;
			newlines++;
			if (newlines === startLine) start = offset + i + 1;
			if (i >= checkpointInChunk && index) {
				const nextOffset = offset + i + 1;
				index.checkpoints.push({ offset: nextOffset, newlines });
				nextCheckpoint = index.checkpoints.length < 256 ? nextOffset + index.spacing : Infinity;
				checkpointInChunk = nextCheckpoint - offset;
			}
		}
		if (selecting && start !== -1 && endBefore === -1) {
			// The part of this chunk in the selection.
			const from = Math.max(start, offset) - offset;
			const to = (end === -1 || end > offset + bytesRead ? offset + bytesRead : end) - offset;
			if (from < to) {
				const part = bytes.subarray(from, to);
				if (!measured) selectedLength.feed(part);
				selectedRawBytes += part.length;
				lastSelectedByte = part[part.length - 1]!;
				if (prefixLength < prefixBytes) {
					prefixLength += part.copy(prefix, prefixLength, 0, Math.min(part.length, prefixBytes - prefixLength));
				}
				if (!firstLineMeasured) {
					const lineEnd = part.indexOf(0x0a);
					firstLineLength.feed(lineEnd === -1 ? part : part.subarray(0, lineEnd));
					firstLineMeasured = lineEnd !== -1;
				}
			}
		}
		offset += bytesRead;
		// The previous read counted this entire suffix. Only the displayed prefix and the size of its first line are needed.
		if (measured && prefixLength === prefixBytes && firstLineMeasured) break;
		if (
			chunk.length < CHUNKED_READ_CHUNK_BYTES &&
			end === -1 &&
			bytesRead === chunk.length &&
			!(measured && firstLineMeasured)
		) {
			chunk = Buffer.allocUnsafe(CHUNKED_READ_CHUNK_BYTES);
		}
	}
	const rawBytes = tail?.rawBytes ?? (byteExact ? byteExact.endOffset - start : selectedRawBytes);
	const decodedBytes = tail?.decodedBytes ?? (byteExact ? rawBytes : selectedLength.end());
	const scannedLines = selectedRawBytes === 0 || lastSelectedByte === 0x0a ? selectedNewlines : selectedNewlines + 1;
	const lines = tail?.lines ?? (byteExact ? byteExact.endLine - startLine : scannedLines);
	const truncation = truncateHeadView(prefix.toString("utf-8", 0, prefixLength));
	if (rawBytes > prefixLength) {
		// The buffer holds every complete line that fits, plus a UTF-8 sequence of lookahead.
		truncation.totalBytes = decodedBytes;
		truncation.totalLines = lines;
	}
	let following: PagePosition | undefined;
	if (end !== -1) {
		following = { line: endLine, offset: end + 1 };
	} else if (index && endLine === Infinity && truncation.truncated && truncation.outputLines > 0) {
		// outputBytes excludes the delimiter before the next line. Invalid UTF-8 can expand on decoding,
		// so use the raw delimiters for the file position when the two byte counts differ.
		const consumedBytes = truncation.outputBytes + 1;
		let rawConsumed = consumedBytes;
		if (rawBytes !== decodedBytes) {
			const stored = prefix.subarray(0, prefixLength);
			rawConsumed = 0;
			for (let line = 0; line < truncation.outputLines; line++) {
				rawConsumed = stored.indexOf(0x0a, rawConsumed) + 1;
				if (!rawConsumed) break;
			}
		}
		if (rawConsumed > 0 && rawConsumed <= prefixLength && prefix[rawConsumed - 1] === 0x0a) {
			following = {
				line: startLine + truncation.outputLines,
				offset: start + rawConsumed,
				tail: {
					rawBytes: rawBytes - rawConsumed,
					decodedBytes: decodedBytes - consumedBytes,
					lines: lines - truncation.outputLines,
				},
			};
		}
	}
	const firstLineBytes = knownFirstLineBytes ?? firstLineLength.end();
	return {
		totalLines: knownTotal ?? newlines + 1,
		truncation,
		firstLineBytes,
		nextPage: following,
		lastOpenPage:
			index && endLine === Infinity && start >= 0
				? { line: startLine, offset: start, firstLineBytes, tail: { rawBytes, decodedBytes, lines } }
				: undefined,
		byteExactSuffix:
			index && !byteExact && endLine === Infinity && start >= 0 && rawBytes === decodedBytes
				? { fromLine: startLine, endOffset: start + rawBytes, endLine: startLine + lines }
				: undefined,
	};
}

const EMPTY_BUFFER = Buffer.alloc(0);
const LARGE_FILE_CACHE_MAX = 8;

async function readSizedFromHandle(handle: FileHandle, size: number): Promise<Buffer> {
	if (size === 0) {
		// On Linux, virtual files under /proc and /sys report isFile() === true with stat.size === 0.
		if (process.platform !== "linux") return EMPTY_BUFFER;
		const probe = Buffer.allocUnsafe(4096);
		const first = await handle.read(probe, 0, probe.length, 0);
		if (first.bytesRead === 0) return EMPTY_BUFFER;
		const chunks: Buffer[] = [probe.subarray(0, first.bytesRead)];
		let total = first.bytesRead;
		while (total < CHUNKED_READ_MIN_BYTES) {
			const next = Buffer.allocUnsafe(8192);
			const { bytesRead } = await handle.read(next, 0, next.length, total);
			if (bytesRead === 0) break;
			chunks.push(next.subarray(0, bytesRead));
			total += bytesRead;
		}
		return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total);
	}
	const buf = Buffer.allocUnsafe(size);
	let offset = 0;
	while (offset < size) {
		const { bytesRead } = await handle.read(buf, offset, size - offset, offset);
		if (bytesRead === 0) return buf.subarray(0, offset);
		offset += bytesRead;
	}
	return buf;
}

/** Keep up to 8 files' sparse line counts per tool (LRU). File content always comes from the opened handle. */
class LargeFileReader {
	private readonly cache = new Map<string, LineIndex>();

	private getValidIndex(stat: BigIntStats): LineIndex | undefined {
		if (!stat.isFile() || stat.ino === 0n) return undefined;
		const key = `${stat.dev}:${stat.ino}`;
		const cached = this.cache.get(key);
		if (
			cached?.storedAt !== undefined &&
			sameFileVersion(cached.stat, stat) &&
			Number(stat.ctimeNs / 1_000_000n) + RACY_CHANGE_MS < cached.storedAt
		) {
			this.cache.delete(key);
			this.cache.set(key, cached);
			return cached;
		}
		return undefined;
	}

	isKnownNonImage(stat: BigIntStats): boolean {
		return this.getValidIndex(stat) !== undefined;
	}

	async selectHandle(
		file: FileHandle,
		stat: BigIntStats,
		startLine: number,
		endLine: number,
		isAborted: () => boolean,
	) {
		const read = (index?: LineIndex) =>
			readSelectionInChunks(file, startLine, endLine, DEFAULT_MAX_BYTES + 4, isAborted, index);
		if (!stat.isFile() || stat.ino === 0n) return await read();
		const key = `${stat.dev}:${stat.ino}`;
		const existing = this.getValidIndex(stat);
		const index: LineIndex = existing ?? {
			stat,
			checkpoints: [],
			spacing: Math.max(INDEXED_PAGE_BYTES, Math.ceil(Number(stat.size) / 256)),
		};
		const selection = await read(index);
		if (!selection) return undefined;
		if (sameFileVersion(stat, await file.stat({ bigint: true }))) {
			index.totalLines = selection.totalLines;
			index.nextPage = selection.nextPage;
			if (selection.lastOpenPage) index.lastOpenPage = selection.lastOpenPage;
			if (selection.byteExactSuffix) index.byteExactSuffix = selection.byteExactSuffix;
			index.storedAt = Date.now();
			this.cache.delete(key);
			this.cache.set(key, index);
			if (this.cache.size > LARGE_FILE_CACHE_MAX) {
				const oldest = this.cache.keys().next().value;
				if (oldest !== undefined) this.cache.delete(oldest);
			}
		} else if (index.totalLines !== undefined) {
			// The ranged read raced a write. Positional reads left the handle at byte zero for a fresh scan.
			return await read();
		}
		return selection;
	}
}

/** The lines a read shows, with the file's line count; line counts follow `text.split("\n")`. */
interface SelectedLines {
	totalFileLines: number;
	truncation: TruncationResult;
	/** Bytes of the first selected line, for the notice when it alone exceeds the byte limit. */
	firstLineBytes: number;
}

/**
 * Whether a range is of whole lines. The tool makes one of any other (fractional, negative limit) before it reads.
 */
function isStreamableRange(offset: number | undefined, limit: number | undefined): boolean {
	return (
		(offset === undefined || Number.isInteger(offset)) &&
		(limit === undefined || (Number.isInteger(limit) && limit >= 0))
	);
}

/** Select lines from a whole file in memory: for operations without createReadStream and unusual ranges. */
function selectLinesFromBuffer(buffer: Buffer, startLine: number, limit: number | undefined): SelectedLines {
	const allLines = buffer.toString("utf-8").split("\n");
	const endLine = limit === undefined ? undefined : Math.min(startLine + limit, allLines.length);
	const truncation = truncateHeadView(allLines.slice(startLine, endLine).join("\n"));
	const firstLineBytes = truncation.firstLineExceedsLimit ? Buffer.byteLength(allLines[startLine], "utf-8") : 0;
	return { totalFileLines: allLines.length, truncation, firstLineBytes };
}

/**
 * Select lines from a file read in chunks. Only lines truncateHeadView can show are stored; the rest are
 * counted, so memory does not grow with the file. Stops reading when the signal aborts.
 */
async function selectLinesFromStream(
	chunks: AsyncIterable<Uint8Array>,
	startLine: number,
	limit: number | undefined,
	signal: AbortSignal | undefined,
): Promise<SelectedLines> {
	const endLine = limit === undefined ? Number.POSITIVE_INFINITY : startLine + limit;
	// Non-fatal UTF-8 that keeps a byte order mark decodes like Buffer.toString("utf-8").
	const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
	const storedLines: string[] = [];
	let storedBytes = 0;
	let storedPastCaps = false;
	let line = 0;
	let selectedLines = 0;
	let selectedBytes = 0;
	let firstLineBytes = 0;
	let lastLineEmpty = true;
	// The selected line being read: its text, while it is stored, and its size.
	let pieces: string[] | undefined = [];
	let lineBytes = 0;
	let lineHasText = false;

	const appendToLine = (text: string, start: number, end: number) => {
		lineHasText = true;
		if (!pieces) return;
		const piece = text.slice(start, end);
		// A line over the byte cap is never shown, and a first line over it is only measured: never store
		// all of a 1 GB line.
		if (lineBytes <= DEFAULT_MAX_BYTES) pieces.push(piece);
		lineBytes += Buffer.byteLength(piece, "utf-8");
	};
	const finishLine = () => {
		if (pieces) {
			if (selectedLines === 0) firstLineBytes = lineBytes;
			// Storing continues one line past the caps: truncateHeadView ignores a trailing empty line, so the
			// line after the cap must be there for it to decide truncation as for the full text.
			if (storedLines.length > DEFAULT_MAX_LINES || storedBytes > DEFAULT_MAX_BYTES) storedPastCaps = true;
			const text = pieces.join("");
			storedBytes += Buffer.byteLength(text, "utf-8") + (storedLines.length > 0 ? 1 : 0);
			storedLines.push(text);
		}
		selectedLines++;
		lastLineEmpty = !lineHasText;
		pieces = storedPastCaps ? undefined : [];
		lineBytes = 0;
		lineHasText = false;
	};
	const select = (text: string) => {
		let position = 0;
		// Start of the selected text in this piece, measured as a whole: the joined lines' size.
		let selectionStart = -1;
		while (true) {
			const selected = line >= startLine && line < endLine;
			if (selected && selectionStart === -1) selectionStart = position;
			const newline = text.indexOf("\n", position);
			const end = newline === -1 ? text.length : newline;
			if (selected && end > position) appendToLine(text, position, end);
			if (newline === -1) break;
			if (selected) {
				finishLine();
				if (line + 1 === endLine) {
					selectedBytes += Buffer.byteLength(text.slice(selectionStart, newline), "utf-8");
					selectionStart = -1;
				}
			}
			line++;
			position = newline + 1;
		}
		if (selectionStart !== -1) selectedBytes += Buffer.byteLength(text.slice(selectionStart), "utf-8");
	};

	for await (const chunk of chunks) {
		// Leaving the loop closes the stream.
		if (signal?.aborted) throw new Error("Operation aborted");
		select(decoder.decode(chunk, { stream: true }));
	}
	select(decoder.decode());
	if (line >= startLine && line < endLine) finishLine();
	const truncation: TruncationResult = {
		...truncateHeadView(storedLines.join("\n")),
		// truncateHeadView's counts for the joined selected lines, which drop a trailing empty line.
		totalLines: selectedBytes === 0 ? 0 : selectedLines - (lastLineEmpty ? 1 : 0),
		totalBytes: selectedBytes,
	};
	return { totalFileLines: line + 1, truncation, firstLineBytes };
}

/** A file as a word of a shell command: as spelled when a shell reads that as it is, else its quoted absolute path. */
function shellOperand({ spelling, absolutePath }: PathCandidate): string {
	if (/^(?:~\/|[\w./@])[\w./@%+=:,-]*$/.test(spelling) && !spelling.startsWith("file://")) return spelling;
	return `'${absolutePath.replaceAll("'", "'\\''")}'`;
}

export function createReadToolDefinition(
	cwd: string,
	options?: ReadToolOptions,
): ToolDefinition<typeof readSchema, ReadToolDetails | undefined> {
	const autoResizeImages = options?.autoResizeImages ?? true;
	const fallbackResizeOptions = options?.resizeOptions;
	const ops = options?.operations ?? defaultReadOperations;
	const largeFiles = new LargeFileReader();
	return {
		name: "read",
		label: "read",
		description: `Read the contents of a file. Supports text files and images (jpg, png, gif, webp, bmp). Images are sent as attachments. For text files, output is truncated to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Use offset/limit for large files. When you need the full file, continue with offset until complete.`,
		promptSnippet: readToolSystemPromptContribution.snippet,
		promptGuidelines: [...readToolSystemPromptContribution.guidelines],
		parameters: readSchema,
		outputSchema: readOutputSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		async execute(
			_toolCallId,
			{ path, offset, limit }: { path: string; offset?: number; limit?: number },
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		) {
			// Whole lines, and at least one, as for grep, find and ls: the notice tells where to continue from.
			if (!isStreamableRange(offset, limit)) {
				if (offset !== undefined) offset = Math.floor(offset);
				if (limit !== undefined) limit = Math.max(1, Math.floor(limit));
			}
			return new Promise<{ content: (TextContent | ImageContent)[]; details: ReadToolDetails | undefined }>(
				(resolve, reject) => {
					if (signal?.aborted) {
						reject(new Error("Operation aborted"));
						return;
					}
					let aborted = false;
					let finished = false;
					const baseCwd = ctx?.cwd || cwd;
					const onAbort = () => {
						aborted = true;
						reject(new Error("Operation aborted"));
						if (ops === defaultReadOperations) {
							void releasePipe(readCandidates(path, baseCwd)[0].absolutePath, () => finished);
						}
					};
					signal?.addEventListener("abort", onAbort, { once: true });

					(async () => {
						let localHandle: FileHandle | undefined;
						try {
							const candidates = readCandidates(path, baseCwd);
							let found = candidates[0];
							let absolutePath = found.absolutePath;
							// The place among the candidates that names an entry, checked to be readable.
							const locate = async (): Promise<boolean> => {
								const lookup = await findFile(
									candidates,
									(candidate) => ops.access(candidate),
									options?.operations ? "custom" : "local",
									signal,
								);
								if (aborted) return false;
								if (lookup.kind === "failed") throw lookup.error;
								found = lookup.candidate;
								absolutePath = found.absolutePath;
								return true;
							};
							let stat: BigIntStats | undefined;
							let fileSize = 0;
							let smallFile: Buffer | undefined;
							let nativeHeadMeta:
								| {
										size: number;
										totalNewlines: number;
										firstLineBytes: number;
										endsWithNewline: boolean;
								  }
								| undefined;
							let sniffBytes: Buffer | undefined;
							let knownNonImage = false;
							if (ops === defaultReadOperations) {
								// Open the path as written first; only look for its other spellings on ENOENT.
								const nativeReadSmall = nativeByteScans()?.readFileSmallAsync;
								const headLimit = !offset && limit === undefined ? DEFAULT_MAX_BYTES : 0;
								if (nativeReadSmall !== undefined) {
									let nativeRes = await nativeReadSmall(absolutePath, CHUNKED_READ_MIN_BYTES, headLimit);
									if (aborted) return;
									if (nativeRes?.status === "error" && nativeRes.code === "ENOENT") {
										if (candidates.length > 1) {
											if (!(await locate())) return;
											nativeRes = await nativeReadSmall(absolutePath, CHUNKED_READ_MIN_BYTES, headLimit);
											if (aborted) return;
										}
									}
									if (nativeRes?.status === "ok") {
										smallFile = Buffer.from(
											nativeRes.data.buffer,
											nativeRes.data.byteOffset,
											nativeRes.data.byteLength,
										);
										fileSize = nativeRes.size;
										if (nativeRes.truncatedToHead) {
											nativeHeadMeta = {
												size: nativeRes.size,
												totalNewlines: nativeRes.totalNewlines,
												firstLineBytes: nativeRes.firstLineBytes,
												endsWithNewline: nativeRes.endsWithNewline,
											};
										}
									}
								}
								if (!smallFile) {
									try {
										localHandle = await fsOpen(absolutePath, "r");
									} catch (openError: any) {
										if (aborted) return;
										if (openError?.code === "ENOENT" && candidates.length > 1) {
											if (!(await locate())) return;
											localHandle = await fsOpen(absolutePath, "r");
										}
										if (!localHandle) {
											await ops.access(absolutePath);
											throw openError;
										}
									}
									if (aborted) return;
									stat = await localHandle.stat({ bigint: true });
									if (aborted) return;
									fileSize = Number(stat.size);
									if (stat.isFile()) {
										if (fileSize < CHUNKED_READ_MIN_BYTES) {
											smallFile = await readSizedFromHandle(localHandle, fileSize);
											await localHandle.close().catch(() => {});
											localHandle = undefined;
										} else if (largeFiles.isKnownNonImage(stat)) {
											knownNonImage = true;
										} else {
											const sniffLen = Math.min(IMAGE_TYPE_SNIFF_BYTES, fileSize);
											const buf = Buffer.allocUnsafe(sniffLen);
											const { bytesRead } = await localHandle.read(buf, 0, sniffLen, 0);
											sniffBytes = buf.subarray(0, bytesRead);
										}
									} else {
										await localHandle.close().catch(() => {});
										localHandle = undefined;
									}
								}
							} else {
								// Find the file and check it exists and is readable.
								if (!(await locate())) return;
							}
							if (aborted) return;
							const mimeType = knownNonImage
								? null
								: smallFile
									? detectSupportedImageMimeType(smallFile.subarray(0, IMAGE_TYPE_SNIFF_BYTES))
									: sniffBytes
										? detectSupportedImageMimeType(sniffBytes)
										: stat?.isFile() && fileSize === 0
											? null
											: await ops.detectImageMimeType?.(absolutePath);
							let content: (TextContent | ImageContent)[];
							let details: ReadToolDetails | undefined;
							if (mimeType) {
								// Read image as binary (reusing open handle if we already opened a >= 1 MiB image).
								// (The native read may have stopped after the first text a read shows: it does not know BMP.)
								const buffer =
									(nativeHeadMeta ? await ops.readFile(absolutePath) : smallFile) ??
									(localHandle && stat?.isFile()
										? await readSizedFromHandle(localHandle, fileSize)
										: await ops.readFile(absolutePath));
								if (localHandle) {
									await localHandle.close().catch(() => {});
									localHandle = undefined;
								}
								const processOptions = {
									autoResizeImages,
									resizeOptions: ctx?.model?.inputLimits?.images?.resize ?? fallbackResizeOptions,
								};
								const processed = await processImage(buffer, mimeType, processOptions);
								// Name the file: after several reads the model cannot otherwise tell which image is which.
								const shown = found.spelling;
								if (!processed.ok) {
									const textNote = `Read image file ${shown} [${mimeType}]\n${processed.message}`;
									content = [{ type: "text", text: textNote }];
								} else {
									let textNote = `Read image file ${shown} [${processed.mimeType}]`;
									if (processed.hints.length > 0) textNote += `\n${processed.hints.join("\n")}`;
									const image: ImageContent = {
										type: "image",
										data: processed.data,
										mimeType: processed.mimeType,
									};
									markProcessedImageBlock(image, processOptions);
									content = [{ type: "text", text: textNote }, image];
									if (ctx?.model && !ctx.model.input.includes("image")) {
										details = { imageUnsupportedByModel: ctx.model.id };
									}
								}
							} else {
								// Read text content. Convert offset from 1-indexed input to 0-indexed line access.
								const startLine = offset ? Math.max(0, offset - 1) : 0;
								const startLineDisplay = startLine + 1;
								let totalFileLines: number;
								let truncation: TruncationResult;
								let firstLineBytes: () => number;
								let outputIsStandalone = false;
								if ((stat || smallFile) && isStreamableRange(offset, limit)) {
									// Pi-Bolt: lines are found in the bytes, and only the selected ones are decoded; a large
									// file is read in chunks (readSelectionInChunks), a smaller one whole without splitting it.
									const requestedEndLine = limit !== undefined ? startLine + limit : Number.POSITIVE_INFINITY;
									if (fileSize >= CHUNKED_READ_MIN_BYTES && localHandle && stat) {
										const selection = await largeFiles.selectHandle(
											localHandle,
											stat,
											startLine,
											requestedEndLine,
											() => aborted,
										);
										await localHandle.close().catch(() => {});
										localHandle = undefined;
										if (!selection) return;
										totalFileLines = selection.totalLines;
										truncation = selection.truncation;
										const selectedFirstLineBytes = selection.firstLineBytes;
										firstLineBytes = () => selectedFirstLineBytes;
										outputIsStandalone = !truncation.truncated;
									} else if (nativeHeadMeta && smallFile) {
										// Native 1-hop head-only decode: only the first ~50 KB was decoded, while C AVX-512BW counted all lines.
										const headText = smallFile.toString("utf-8");
										const headTrunc = truncateHeadView(headText);
										totalFileLines = nativeHeadMeta.totalNewlines + 1;
										truncation = {
											...headTrunc,
											totalLines: nativeHeadMeta.totalNewlines + (nativeHeadMeta.endsWithNewline ? 0 : 1),
											totalBytes: nativeHeadMeta.size,
										};
										const flBytes = nativeHeadMeta.firstLineBytes;
										firstLineBytes = () => flBytes;
										outputIsStandalone = !truncation.truncated;
									} else {
										if (localHandle) {
											await localHandle.close().catch(() => {});
											localHandle = undefined;
										}
										const textContent = (smallFile ?? (await ops.readFile(absolutePath))).toString("utf-8");
										let selectedContent = textContent;
										if (startLine === 0 && limit === undefined) {
											truncation = truncateHeadView(textContent);
											// The read tool counts the final empty line as a selectable line.
											totalFileLines =
												truncation.totalLines + (textContent === "" || textContent.endsWith("\n") ? 1 : 0);
											outputIsStandalone = !truncation.truncated;
										} else {
											const located = locateLines(textContent, startLine, requestedEndLine);
											totalFileLines = located.totalLines;
											selectedContent =
												requestedEndLine > startLine ? textContent.slice(located.start, located.end) : "";
											truncation = truncateHeadView(selectedContent);
										}
										firstLineBytes = () => {
											const firstNewline = selectedContent.indexOf("\n");
											const firstLine =
												firstNewline === -1 ? selectedContent : selectedContent.slice(0, firstNewline);
											return Buffer.byteLength(firstLine, "utf-8");
										};
									}
								} else {
									if (localHandle) {
										await localHandle.close().catch(() => {});
										localHandle = undefined;
									}
									const selected =
										ops.createReadStream && isStreamableRange(offset, limit)
											? await selectLinesFromStream(
													ops.createReadStream(absolutePath, { signal }),
													startLine,
													limit,
													signal,
												)
											: selectLinesFromBuffer(
													smallFile ?? (await ops.readFile(absolutePath)),
													startLine,
													limit,
												);
									totalFileLines = selected.totalFileLines;
									truncation = selected.truncation;
									firstLineBytes = () => selected.firstLineBytes;
								}
								if (aborted) return;
								// Check if offset is out of bounds.
								if (startLine >= totalFileLines) {
									throw new Error(`Offset ${offset} is beyond end of file (${totalFileLines} lines total)`);
								}
								// A user-specified limit is honored before truncation.
								const userLimitedLines =
									limit === undefined ? undefined : Math.min(startLine + limit, totalFileLines) - startLine;
								let outputText: string;
								if (truncation.firstLineExceedsLimit) {
									// First line alone exceeds the byte limit. Point the model at a bash fallback.
									const firstLineSize = formatSize(firstLineBytes());
									outputText = `[Line ${startLineDisplay} is ${firstLineSize}, exceeds ${formatSize(DEFAULT_MAX_BYTES)} limit. Use bash: sed -n '${startLineDisplay}p' ${shellOperand(found)} | head -c ${DEFAULT_MAX_BYTES}]`;
									details = { truncation: truncationDetails(truncation) };
									outputIsStandalone = true;
								} else if (truncation.truncated) {
									// Truncation occurred. Build an actionable continuation notice.
									const endLineDisplay = startLineDisplay + truncation.outputLines - 1;
									const nextOffset = endLineDisplay + 1;
									outputText = truncation.content;
									if (truncation.truncatedBy === "lines") {
										outputText += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines}. Use offset=${nextOffset} to continue.]`;
									} else {
										outputText += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines} (${formatSize(DEFAULT_MAX_BYTES)} limit). Use offset=${nextOffset} to continue.]`;
									}
									details = { truncation: truncationDetails(truncation) };
									outputIsStandalone = false;
								} else if (userLimitedLines !== undefined && startLine + userLimitedLines < totalFileLines) {
									// User-specified limit stopped early, but the file still has more content.
									const remaining = totalFileLines - (startLine + userLimitedLines);
									const nextOffset = startLine + userLimitedLines + 1;
									outputText = `${truncation.content}\n\n[${remaining} more lines in file. Use offset=${nextOffset} to continue.]`;
									outputIsStandalone = false;
								} else {
									// No truncation and no remaining user-limited content.
									outputText = truncation.content;
								}
								// The output can be a substring of the whole file's text, which it would keep in memory for as
								// long as the session holds the result. A file read again unchanged gives the same string.
								content = [{ type: "text", text: detachSharedString(outputText, outputIsStandalone) }];
							}

							if (aborted) return;
							signal?.removeEventListener("abort", onAbort);
							resolve({ content, details });
						} catch (error: any) {
							signal?.removeEventListener("abort", onAbort);
							if (!aborted) reject(error);
						} finally {
							finished = true;
							if (localHandle) await localHandle.close().catch(() => {});
						}
					})();
				},
			).then((result) => ({ ...result, structuredContent: toReadOutput(result.content) }));
		},
		...readRenderers,
	};
}

export function createReadTool(cwd: string, options?: ReadToolOptions): TypeBoxAgentTool<typeof readSchema> {
	return wrapToolDefinition(createReadToolDefinition(cwd, options));
}
