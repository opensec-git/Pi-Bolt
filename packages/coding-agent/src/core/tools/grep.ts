import { stat as fsStat, open } from "node:fs/promises";
import { spawn } from "child_process";
import path from "path";
import type { Static } from "typebox";
import { PIBOLT } from "../../pi-bolt.ts";
import { detachString } from "../../utils/text.ts";
import { ensureTool } from "../../utils/tools-manager.ts";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import {
	NAMED_FILE_NULS,
	type NativeGrepMatch,
	type NativeGrepResult,
	nativeGrep,
	nulsToLineBreaks,
	ripgrepOnlySyntax,
	withoutByteOrderMark,
} from "./native-search.ts";
import { findExisting, isAbsence, localEntry, lookupFailure, readCandidates } from "./path-utils.ts";
import { grepRenderers } from "./renderers/grep.ts";
import { DEFAULT_SEARCH_WORKERS, searchPool } from "./search-pool.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { grepSchema } from "./tool-schemas.generated.ts";
import {
	DEFAULT_MAX_BYTES,
	formatSize,
	GREP_MAX_LINE_LENGTH,
	type TruncationResult,
	truncateHead,
	truncateLine,
	truncationDetails,
} from "./truncate.ts";

export const grepToolSystemPromptContribution = {
	snippet: "Search file contents for patterns (respects .gitignore)",
	guidelines: [],
} as const;

export type GrepToolInput = Static<typeof grepSchema>;
const DEFAULT_LIMIT = 100;
/** Characters of a match line kept for the output, well past GREP_MAX_LINE_LENGTH so cutting there still marks the line truncated. */
const MATCH_TEXT_KEEP_CHARS = GREP_MAX_LINE_LENGTH * 8;
/** Characters of rg's error output kept for an error message. */
const MAX_STDERR_CHARS = 16 * 1024;

export interface GrepToolDetails {
	truncation?: TruncationResult;
	matchLimitReached?: number;
	linesTruncated?: boolean;
}

/**
 * Pluggable operations for the grep tool.
 * The search itself always runs the local ripgrep; to search a remote system, override the tool's execute().
 */
export interface GrepOperations {
	/**
	 * Check if path is a directory. Throws if path does not exist, with an error whose `code` is `ENOENT`: only then
	 * does the tool try the path's other spellings (Unicode spaces, macOS screenshot names).
	 */
	isDirectory: (absolutePath: string) => Promise<boolean> | boolean;
	/**
	 * @deprecated Ignored. Context lines come directly from ripgrep. Override the tool's execute() for remote search.
	 */
	readFile?: (absolutePath: string) => Promise<string> | string;
}

const defaultGrepOperations: GrepOperations = {
	isDirectory: async (p) => (await fsStat(p)).isDirectory(),
};

/** Decode a ripgrep JSON text field (path or line). Non-UTF-8 data arrives base64-encoded in `bytes`. */
function decodeRgText(data: { text?: string; bytes?: string } | undefined): string {
	if (typeof data?.text === "string") return data.text;
	if (typeof data?.bytes === "string") return Buffer.from(data.bytes, "base64").toString("utf-8");
	return "";
}

export interface GrepToolOptions {
	/** Custom operations for grep. Default: local filesystem plus ripgrep */
	operations?: GrepOperations;
	/** Search in-process instead of with ripgrep (native-search.ts). Default: in Pi-Bolt builds, without custom operations. */
	native?: boolean;
}

/** One output line: `path:N: text` for a match, `path-N- text` for a context line. */
function formatGrepLine(
	relativePath: string,
	lineNumber: number,
	text: string,
	isMatch: boolean,
	wasTruncated: boolean,
): string {
	const line = isMatch ? `${relativePath}:${lineNumber}: ${text}` : `${relativePath}-${lineNumber}- ${text}`;
	return wasTruncated ? detachString(line) : line;
}

/**
 * The tool's result for the output lines (from ripgrep, or in-process), cut to size, with notices. `outputLines` may stop at
 * the byte cap; `outputLineCount` and `outputBytes` are the full output's.
 */
function grepResult(
	outputLines: string[],
	options: {
		outputLineCount: number;
		outputBytes: number;
		effectiveLimit: number;
		matchLimitReached: boolean;
		linesTruncated: boolean;
		/** A notice of lines the in-process search passed over (`notSearchedNotice`). */
		notSearched?: string;
	},
): { content: Array<{ type: "text"; text: string }>; details: GrepToolDetails | undefined } {
	const { effectiveLimit, matchLimitReached, linesTruncated, notSearched } = options;
	const joined = outputLines.join("\n");
	// Fast path: when known byte total is within DEFAULT_MAX_BYTES, skip truncateHead's full byte/line scans.
	let output: string;
	let truncation: TruncationResult | undefined;
	if (options.outputBytes <= DEFAULT_MAX_BYTES) {
		output = outputLines.length === 1 ? detachString(joined) : joined;
	} else {
		// Apply byte truncation. There is no line limit here because the match limit already capped rows.
		const res = truncateHead(joined, { maxLines: Number.MAX_SAFE_INTEGER });
		res.totalLines = options.outputLineCount;
		res.totalBytes = options.outputBytes;
		output = res.content;
		if (res.truncated) truncation = res;
	}
	const details: GrepToolDetails = {};
	// Build actionable notices for truncation and match limits.
	const notices: string[] = [];
	if (matchLimitReached) {
		notices.push(
			`${effectiveLimit} matches limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
		);
		details.matchLimitReached = effectiveLimit;
	}
	if (truncation) {
		notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
		details.truncation = truncationDetails(truncation);
	}
	if (linesTruncated) {
		notices.push(`Some lines truncated to ${GREP_MAX_LINE_LENGTH} chars. Use read tool to see full lines`);
		details.linesTruncated = true;
	}
	if (notSearched) notices.push(notSearched);
	if (notices.length > 0) output += `\n\n[${notices.join(". ")}]`;
	return {
		content: [{ type: "text", text: output }],
		details: Object.keys(details).length > 0 ? details : undefined,
	};
}

/**
 * What the model is told of the lines the in-process search passed over: the pattern could backtrack too long on them, and
 * ripgrep, which would search them in linear time, is not available.
 */
function notSearchedNotice(found: NativeGrepResult, formatPath: (filePath: string) => string): string | undefined {
	if (found.slowLineCount === 0) return undefined;
	const named = found.slowLines.map((line) => `${formatPath(line.filePath)}:${line.lineNumber}`);
	const more = found.slowLineCount - named.length;
	return (
		`${found.slowLineCount} ${found.slowLineCount === 1 ? "line was" : "lines were"} not searched, as this pattern could ` +
		`take too long on ${found.slowLineCount === 1 ? "it" : "them"} without ripgrep (rg), which is not available: ` +
		`${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}. To search ${found.slowLineCount === 1 ? "it" : "them"}, ` +
		"use a pattern with fewer .* or nested repeats, or literal=true, or install ripgrep"
	);
}

/** `promise`, or a rejection as soon as `signal` aborts (`promise` itself goes on). */
function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	if (!signal) return promise;
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(new Error("Operation aborted"));
		if (signal.aborted) {
			onAbort();
			return;
		}
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
	});
}

/** Bytes read at a time for context lines. */
const CONTEXT_READ_BYTES = 64 * 1024;

/**
 * The lines of `filePath` numbered in `ranges` (sorted, not overlapping, 1-based, inclusive), without their line terminator,
 * each cut to `keepChars`. The file is read a piece at a time up to the last range, so memory stays that of the lines kept
 * (a 95 MB log with a match near its start is not read whole: #11705). Lines are split at `\n` only, as ripgrep does: a
 * lone CR is content. A line past the end of the file is missing from the result; undefined if the file cannot be read.
 * A byte order mark is handled as the search handles it (withoutByteOrderMark): a UTF-8 one left out, and a UTF-16 file, which
 * the search reads whole, decoded whole. NUL bytes are as in the search of a file named on its own (NAMED_FILE_NULS): a line
 * break, or a character; a file the walk found has none, or it would not have matched.
 */
async function readLineRanges(
	filePath: string,
	ranges: ReadonlyArray<readonly [number, number]>,
	keepChars: number,
	signal: AbortSignal | undefined,
	scratchBuffer?: Buffer,
): Promise<Map<number, string> | undefined> {
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(filePath, "r");
	} catch {
		return undefined;
	}
	const lines = new Map<number, string>();
	const lastLine = ranges[ranges.length - 1]![1];
	const buffer = scratchBuffer ?? Buffer.allocUnsafe(CONTEXT_READ_BYTES);
	let position = 0;
	// The kept start of the line being read when a line spans chunks (at most keepChars * 4 bytes).
	const pending: Buffer[] = [];
	let pendingBytes = 0;
	// Whether the line being read has any bytes yet (a last line without a line break is still a line).
	let lineHasBytes = false;
	let lineNumber = 1;
	let rangeIndex = 0;
	const maxKeepBytes = keepChars * 4;
	const wanted = (): boolean => {
		while (rangeIndex < ranges.length && ranges[rangeIndex]![1] < lineNumber) rangeIndex++;
		return rangeIndex < ranges.length && ranges[rangeIndex]![0] <= lineNumber;
	};
	const keep = (bytes: Buffer) => {
		const room = maxKeepBytes - pendingBytes;
		if (room <= 0) return;
		const part = bytes.length > room ? bytes.subarray(0, room) : bytes;
		pending.push(Buffer.from(part));
		pendingBytes += part.length;
	};
	const storeLine = (text: string) => {
		const clean = text.length > 0 && text.charCodeAt(text.length - 1) === 13 ? text.slice(0, -1) : text;
		lines.set(lineNumber, clean.length > keepChars ? clean.slice(0, keepChars) : clean);
	};
	try {
		// Read the first full chunk at offset 0 once (saves an extra 3-byte BOM syscall).
		let firstRead = await handle.read(buffer, 0, buffer.length, 0);
		let bytesRead = firstRead.bytesRead;
		if (bytesRead === 0) return lines;
		if (
			bytesRead >= 2 &&
			((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff))
		) {
			const rest = await handle.readFile();
			const full =
				rest.length > 0 ? Buffer.concat([buffer.subarray(0, bytesRead), rest]) : buffer.subarray(0, bytesRead);
			const text = withoutByteOrderMark(full).toString("utf-8").split("\n");
			if (text[text.length - 1] === "") text.pop(); // (Nothing after the last line break: no line there.)
			for (let r = 0; r < ranges.length; r++) {
				const [from, to] = ranges[r]!;
				const endNum = Math.min(to, text.length);
				for (let number = from; number <= endNum; number++) {
					const line = text[number - 1]!;
					const cut = (line.endsWith("\r") ? line.slice(0, -1) : line).slice(0, keepChars);
					lines.set(number, full.length >= 4096 ? detachString(cut) : cut);
				}
			}
			return lines;
		}
		let startOffset = bytesRead >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf ? 3 : 0;
		position = bytesRead;
		let isWanted = wanted();
		while (lineNumber <= lastLine) {
			const piece = startOffset > 0 ? buffer.subarray(startOffset, bytesRead) : buffer.subarray(0, bytesRead);
			startOffset = 0;
			if (NAMED_FILE_NULS === "nulIsLineBreak") nulsToLineBreaks(piece);
			let start = 0;
			const pieceLen = piece.length;
			for (let at = piece.indexOf(10); at !== -1; at = piece.indexOf(10, start)) {
				if (isWanted) {
					if (pendingBytes === 0) {
						const sliceEnd = at - start > maxKeepBytes ? start + maxKeepBytes : at;
						storeLine(piece.toString("utf-8", start, sliceEnd));
					} else {
						keep(piece.subarray(start, at));
						storeLine(Buffer.concat(pending, pendingBytes).toString("utf-8"));
					}
				}
				if (pending.length > 0) {
					pending.length = 0;
					pendingBytes = 0;
				}
				lineNumber++;
				lineHasBytes = false;
				isWanted = wanted();
				start = at + 1;
				if (lineNumber > lastLine) break;
			}
			if (lineNumber <= lastLine && start < pieceLen) {
				lineHasBytes = true;
				if (isWanted) keep(piece.subarray(start));
			}
			if (lineNumber > lastLine) break;
			if (signal?.aborted) throw new Error("Operation aborted");
			firstRead = await handle.read(buffer, 0, buffer.length, position);
			bytesRead = firstRead.bytesRead;
			if (bytesRead === 0) {
				if (lineHasBytes && isWanted) {
					storeLine(Buffer.concat(pending, pendingBytes).toString("utf-8"));
				}
				break;
			}
			position += bytesRead;
		}
	} catch (error) {
		if (signal?.aborted) throw error;
		return undefined;
	} finally {
		await handle.close().catch(() => {});
	}
	return lines;
}

/**
 * The in-process search's result, in ripgrep's output (the rg path above): `matches` holds up to one match past the limit.
 * With context, each match's surrounding lines are read from its file; windows that overlap or touch are printed once, and
 * after the last allowed match, a match in its trailing context is shown as a context line.
 */
async function formatNativeMatches(
	matches: NativeGrepMatch[],
	options: {
		effectiveLimit: number;
		contextValue: number;
		formatPath: (filePath: string) => string;
		signal: AbortSignal | undefined;
		notSearched?: string;
		contextLines?: Map<string, Map<number, string>>;
	},
): Promise<{ content: Array<{ type: "text"; text: string }>; details: GrepToolDetails | undefined }> {
	const { effectiveLimit, contextValue, formatPath, signal, notSearched, contextLines } = options;
	const matchLimitReached = matches.length > effectiveLimit;
	const shown = matchLimitReached ? matches.slice(0, effectiveLimit) : matches;
	const outputLines: string[] = [];
	let outputBytes = 0;
	let outputLineCount = 0;
	let linesTruncated = false;
	const pushLine = (relativePath: string, lineNumber: number, text: string, isMatch: boolean) => {
		const { text: truncatedText, wasTruncated } = truncateLine(text);
		if (wasTruncated) linesTruncated = true;
		const line = formatGrepLine(relativePath, lineNumber, truncatedText, isMatch, wasTruncated);
		// Byte truncation drops everything past the cap, so keep counting but stop storing.
		if (outputBytes - 1 <= DEFAULT_MAX_BYTES) outputLines.push(line);
		outputBytes += Buffer.byteLength(line, "utf-8") + 1;
		outputLineCount++;
	};
	const groups: Array<{
		filePath: string;
		relativePath: string;
		fileMatches: NativeGrepMatch[];
		ranges: Array<[number, number]>;
	}> = [];
	for (let index = 0; index < shown.length; ) {
		// The matches of one file (nativeGrep returns them file by file, in line order).
		const filePath = shown[index].filePath;
		let end = index;
		while (end < shown.length && shown[end].filePath === filePath) end++;
		const fileMatches = shown.slice(index, end);
		index = end;
		const relativePath = formatPath(filePath);
		if (contextValue === 0) {
			for (const match of fileMatches) pushLine(relativePath, match.lineNumber, match.lineText, true);
			continue;
		}
		const ranges: Array<[number, number]> = [];
		for (const match of fileMatches) {
			const from = Math.max(1, match.lineNumber - contextValue);
			const to = match.lineNumber + contextValue;
			const last = ranges[ranges.length - 1];
			if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
			else ranges.push([from, to]);
		}
		groups.push({ filePath, relativePath, fileMatches, ranges });
	}
	if (groups.length > 0) {
		const fallbackIndexes: number[] = [];
		for (let i = 0; i < groups.length; i++) {
			if (!contextLines?.has(groups[i]!.filePath)) fallbackIndexes.push(i);
		}
		const pending: Array<Promise<Map<number, string> | undefined> | undefined> = new Array(groups.length);
		if (fallbackIndexes.length > 0) {
			const CONTEXT_READ_CONCURRENCY = 16;
			const concurrency = Math.min(CONTEXT_READ_CONCURRENCY, fallbackIndexes.length);
			const buffers: Buffer[] = [];
			for (let b = 0; b < concurrency; b++) buffers.push(Buffer.allocUnsafe(CONTEXT_READ_BYTES));
			let nextFallback = 0;
			const startNextFallback = (bufIdx: number) => {
				if (nextFallback >= fallbackIndexes.length) return;
				const idx = fallbackIndexes[nextFallback++]!;
				const group = groups[idx]!;
				pending[idx] = readLineRanges(group.filePath, group.ranges, MATCH_TEXT_KEEP_CHARS, signal, buffers[bufIdx]);
			};
			for (let b = 0; b < concurrency; b++) startNextFallback(b);
			let fallbackDone = 0;
			for (let g = 0; g < groups.length; g++) {
				const { filePath, relativePath, fileMatches, ranges } = groups[g]!;
				let lines = contextLines?.get(filePath);
				if (lines === undefined) {
					lines = await pending[g];
					pending[g] = undefined;
					startNextFallback(fallbackDone % concurrency);
					fallbackDone++;
				}
				const matchLines = new Map(fileMatches.map((match) => [match.lineNumber, match.lineText]));
				const lastMatch = fileMatches[fileMatches.length - 1]!.lineNumber;
				for (let r = 0; r < ranges.length; r++) {
					const [from, to] = ranges[r]!;
					for (let lineNumber = from; lineNumber <= to; lineNumber++) {
						const matchText = matchLines.get(lineNumber);
						const text = lines?.get(lineNumber) ?? matchText;
						if (text === undefined) {
							if (lineNumber > lastMatch) break; // (Past the file's end: a context of millions goes on past it.)
							continue;
						}
						pushLine(relativePath, lineNumber, text, matchText !== undefined);
					}
				}
			}
		} else {
			// All matched files had their context extracted directly from memory during nativeGrep!
			for (let g = 0; g < groups.length; g++) {
				const { filePath, relativePath, fileMatches, ranges } = groups[g]!;
				const lines = contextLines!.get(filePath);
				const matchLines = new Map(fileMatches.map((match) => [match.lineNumber, match.lineText]));
				const lastMatch = fileMatches[fileMatches.length - 1]!.lineNumber;
				for (let r = 0; r < ranges.length; r++) {
					const [from, to] = ranges[r]!;
					for (let lineNumber = from; lineNumber <= to; lineNumber++) {
						const matchText = matchLines.get(lineNumber);
						const text = lines?.get(lineNumber) ?? matchText;
						if (text === undefined) {
							if (lineNumber > lastMatch) break; // (Past the file's end: a context of millions goes on past it.)
							continue;
						}
						pushLine(relativePath, lineNumber, text, matchText !== undefined);
					}
				}
			}
		}
	}
	return grepResult(outputLines, {
		outputLineCount,
		outputBytes: outputBytes - 1,
		effectiveLimit,
		matchLimitReached,
		linesTruncated,
		notSearched,
	});
}

export function createGrepToolDefinition(
	cwd: string,
	options?: GrepToolOptions,
): ToolDefinition<typeof grepSchema, GrepToolDetails | undefined> {
	const customOps = options?.operations;
	const native = !customOps && (options?.native ?? PIBOLT !== undefined);
	return {
		name: "grep",
		label: "grep",
		description: `Search file contents for a pattern. Returns matching lines with file paths and line numbers. Respects .gitignore. Output is truncated to ${DEFAULT_LIMIT} matches or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Long lines are truncated to ${GREP_MAX_LINE_LENGTH} chars.`,
		promptSnippet: grepToolSystemPromptContribution.snippet,
		parameters: grepSchema,
		async execute(
			_toolCallId,
			{
				pattern,
				path: searchDir,
				glob,
				ignoreCase,
				literal,
				context,
				limit,
			}: {
				pattern: string;
				path?: string;
				glob?: string;
				ignoreCase?: boolean;
				literal?: boolean;
				context?: number;
				limit?: number;
			},
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		) {
			return new Promise((resolve, reject) => {
				if (signal?.aborted) {
					reject(new Error("Operation aborted"));
					return;
				}
				let settled = false;
				const settle = (fn: () => void) => {
					if (!settled) {
						settled = true;
						fn();
					}
				};
				// Before each step that asks the file system: an abort since the last one rejects and ends the search.
				const stoppedByAbort = (): boolean => {
					if (!signal?.aborted) return false;
					settle(() => reject(new Error("Operation aborted")));
					return true;
				};

				(async () => {
					try {
						let rgPath = native ? "" : ((await ensureTool("rg")) ?? "");
						if (!native && !rgPath) {
							settle(() => reject(new Error("ripgrep (rg) is not available and could not be downloaded")));
							return;
						}

						if (stoppedByAbort()) return;

						const ops = customOps ?? defaultGrepOperations;
						// Custom `isDirectory` rejects with ENOENT for a path that names nothing; the lookup keeps its
						// answer. Locally the entry is found by lstat and then asked.
						const lookup = await findExisting<boolean | "entry">(
							readCandidates(searchDir || ".", ctx?.cwd || cwd),
							customOps ? (candidate) => ops.isDirectory(candidate) : localEntry,
							signal,
						);
						if (stoppedByAbort()) return;
						const searchPath = lookup.candidate.absolutePath;
						if (lookup.kind === "missing") {
							settle(() => reject(new Error(`Path not found: ${searchPath}`)));
							return;
						}
						if (lookup.kind === "failed") {
							settle(() => reject(lookupFailure(lookup.candidate, lookup.error)));
							return;
						}
						let isDirectory: boolean;
						if (lookup.kind === "found" && lookup.answer !== "entry") {
							isDirectory = lookup.answer;
						} else {
							try {
								isDirectory = await ops.isDirectory(searchPath);
							} catch (error) {
								settle(() =>
									reject(
										isAbsence(error)
											? new Error(`Path not found: ${searchPath}`)
											: lookupFailure(lookup.candidate, error),
									),
								);
								return;
							}
							if (stoppedByAbort()) return;
						}

						// Clamp so String() never yields exponent notation, which rg rejects.
						const contextValue =
							context && context > 0 ? Math.min(Math.floor(context), Number.MAX_SAFE_INTEGER) : 0;
						const effectiveLimit = Math.max(1, Math.floor(limit ?? DEFAULT_LIMIT));
						// rg never matches a leading "./" ("./src/*.ts" finds nothing), so drop it; "!" negates.
						const effectiveGlob = glob?.replace(/^(!?)(?:\.\/)+/, "$1");
						const searchPathWithSep = searchPath.endsWith(path.sep) ? searchPath : searchPath + path.sep;
						let lastRawPath: string | undefined;
						let lastFormattedPath = "";
						const formatPath = (filePath: string): string => {
							if (filePath === lastRawPath) return lastFormattedPath;
							lastRawPath = filePath;
							if (isDirectory) {
								if (filePath.startsWith(searchPathWithSep)) {
									const rel = filePath.slice(searchPathWithSep.length);
									lastFormattedPath = path.sep === "\\" ? rel.replace(/\\/g, "/") : rel;
									return lastFormattedPath;
								}
								const relative = path.relative(searchPath, path.resolve(searchPath, filePath));
								if (relative && !relative.startsWith("..")) {
									lastFormattedPath = path.sep === "\\" ? relative.replace(/\\/g, "/") : relative;
									return lastFormattedPath;
								}
							}
							lastFormattedPath = path.basename(filePath);
							return lastFormattedPath;
						};

						// A pattern in a form of ripgrep's own that the in-process search does not have (`\p{L}`, `(?s)`) is searched
						// with ripgrep, found or downloaded as Pi does; without it, the in-process search says what it lacks.
						if (native && !literal && ripgrepOnlySyntax(pattern) !== undefined) {
							rgPath = (await unlessAborted(ensureTool("rg"), signal)) ?? "";
						}
						if (native && !rgPath) {
							// One match past the limit tells "exactly N matches" apart from "more than N".
							const search = (slowLines: "stop" | "skip") =>
								nativeGrep({
									root: searchPath,
									isDirectory,
									pattern,
									ignoreCase,
									literal,
									glob: effectiveGlob,
									limit: effectiveLimit + 1,
									keepChars: MATCH_TEXT_KEEP_CHARS,
									context: contextValue > 0 ? contextValue : undefined,
									signal,
									slowLines,
									workers: () => searchPool(DEFAULT_SEARCH_WORKERS),
								});
							let found = await search("stop");
							if (found.slowLineCount > 0) {
								// The pattern could backtrack too long on a line in-process (#342): ripgrep, which Pi runs, searches
								// in linear time. It is found or downloaded as Pi does; without it, the other lines are searched.
								rgPath = (await unlessAborted(ensureTool("rg"), signal)) ?? "";
								if (!rgPath) found = await search("skip");
							}
							if (!rgPath) {
								const notSearched = notSearchedNotice(found, formatPath);
								if (found.matches.length === 0) {
									const text = notSearched ? `No matches found\n\n[${notSearched}]` : "No matches found";
									settle(() => resolve({ content: [{ type: "text", text }], details: undefined }));
									return;
								}
								const result = await formatNativeMatches(found.matches, {
									effectiveLimit,
									contextValue,
									formatPath,
									signal,
									notSearched,
									contextLines: found.contextLines,
								});
								settle(() => resolve(result));
								return;
							}
						}

						// --no-config: the tool contract (literal, glob, limit, ...) must not depend on
						// ambient user config like RIPGREP_CONFIG_PATH. Users can customize via bash or extensions.
						const args: string[] = ["--no-config", "--json", "--line-number", "--color=never", "--hidden"];
						if (ignoreCase) args.push("--ignore-case");
						if (literal) args.push("--fixed-strings");
						if (effectiveGlob) args.push("--glob", effectiveGlob);
						// (What the in-process search leaves to ripgrep has no results in .git either.)
						if (native && isDirectory) args.push("--glob", "!.git");
						// rg emits the surrounding lines as `context` events, so no matched file is ever read here (#9276).
						if (contextValue > 0) args.push("--context", String(contextValue));
						// rg roots --glob at its own cwd, so a directory search runs inside searchPath (#11807).
						// It searches "." because rg canonicalizes its cwd: with an absolute path, a symlinked
						// searchPath (macOS /tmp) would no longer lie under the glob root.
						args.push("--", pattern, isDirectory ? "." : searchPath);

						const child = spawn(rgPath, args, {
							cwd: isDirectory ? searchPath : undefined,
							stdio: ["ignore", "pipe", "pipe"],
							windowsHide: true,
						});
						// A child that did not start can also fail its pipes (on Windows, with ENOTCONN). Without a listener
						// that ends Pi; the child's own events say what went wrong.
						child.stdout.on("error", () => {});
						child.stderr.on("error", () => {});
						let stderr = "";
						let matchCount = 0;
						let matchLimitReached = false;
						let linesTruncated = false;
						let aborted = false;
						let killedDueToLimit = false;
						const outputLines: string[] = [];

						const cleanup = () => {
							signal?.removeEventListener("abort", onAbort);
						};
						const stopChild = (dueToLimit = false) => {
							if (!child.killed) {
								killedDueToLimit = dueToLimit;
								child.kill();
							}
						};
						const onAbort = () => {
							aborted = true;
							stopChild();
						};
						signal?.addEventListener("abort", onAbort, { once: true });
						child.stderr?.on("data", (chunk) => {
							// rg prints an error per unreadable file and keeps going; the message only needs the first ones.
							if (stderr.length < MAX_STDERR_CHARS) stderr += chunk.toString();
						});

						// Size of the full output, including lines past the byte cap that are counted but not stored.
						let outputBytes = 0;
						let outputLineCount = 0;
						let lastFile: string | undefined;
						// Set at the last allowed match. rg still sends that match's trailing context, kept up to
						// trailingContextEnd, and the limit notice waits for proof of one more match.
						let limitHit = false;
						let trailingContextEnd = 0;
						let done = false;
						const finish = () => {
							done = true;
							stopChild(true);
						};
						const pushLine = (filePath: string, lineNumber: number, lineText: string, isMatch: boolean) => {
							lastFile = filePath;
							const relativePath = formatPath(filePath);
							// Strip only the line terminator: a lone CR inside a line is content, as in the read tool.
							const sanitized = lineText.replace(/\r?\n?$/, "");
							// Truncate long lines so grep output stays compact.
							const { text: truncatedText, wasTruncated } = truncateLine(sanitized);
							if (wasTruncated) linesTruncated = true;
							// A cut line is copied: a slice can keep a match line of megabytes (a minified file) in memory.
							const line = formatGrepLine(relativePath, lineNumber, truncatedText, isMatch, wasTruncated);
							// Byte truncation below drops everything past the cap, so keep counting but stop storing (#9276).
							// outputBytes counts a newline after every line; the joined output has one fewer.
							if (outputBytes - 1 <= DEFAULT_MAX_BYTES) outputLines.push(line);
							outputBytes += Buffer.byteLength(line, "utf-8") + 1;
							outputLineCount++;
						};

						// (Not node:readline, which also ends a line at U+2028 and U+2029: rg writes them as they are in an event.)
						let openLine: string[] = [];
						child.stdout.setEncoding("utf8");
						child.stdout.on("data", (chunk: string) => {
							let start = 0;
							for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
								openLine.push(chunk.slice(start, end));
								readEvent(openLine.length === 1 ? openLine[0] : openLine.join(""));
								openLine = [];
								start = end + 1;
							}
							if (start < chunk.length) openLine.push(chunk.slice(start));
						});
						const readEvent = (line: string) => {
							if (done || line.length === 0) return;
							// Skip JSON.parse for non-match/context ripgrep events (begin, end, summary).
							if (!line.includes('"type":"match"') && !line.includes('"type":"context"')) return;
							let event: any;
							try {
								event = JSON.parse(line);
							} catch {
								return;
							}
							const isMatch = event.type === "match";
							if (!isMatch && event.type !== "context") return;
							const filePath = decodeRgText(event.data?.path);
							const lineNumber = event.data?.line_number;
							if (!filePath || typeof lineNumber !== "number") return;
							const lineText = decodeRgText(event.data?.lines);
							if (!limitHit) {
								pushLine(filePath, lineNumber, lineText, isMatch);
								if (!isMatch) return;
								matchCount++;
								if (matchCount >= effectiveLimit) {
									limitHit = true;
									trailingContextEnd = lineNumber + contextValue;
								}
								return;
							}
							const inWindow = filePath === lastFile && lineNumber <= trailingContextEnd;
							// A match inside the last match's trailing context is shown as context.
							if (inWindow) pushLine(filePath, lineNumber, lineText, false);
							// Only another match proves that the limit cut results off.
							if (isMatch) matchLimitReached = true;
							if (matchLimitReached && !(inWindow && lineNumber < trailingContextEnd)) finish();
						};

						child.on("error", (error) => {
							cleanup();
							settle(() => reject(new Error(`Failed to run ripgrep: ${error.message}`)));
						});
						child.on("close", (code) => {
							cleanup();
							if (aborted) {
								settle(() => reject(new Error("Operation aborted")));
								return;
							}
							// (With matches, an error is of files it could not read: as the in-process search, which passes over them.)
							if (!killedDueToLimit && code !== 0 && code !== 1 && !(code === 2 && matchCount > 0)) {
								const errorMsg = stderr.trim() || `ripgrep exited with code ${code}`;
								settle(() => reject(new Error(errorMsg)));
								return;
							}
							if (matchCount === 0) {
								settle(() =>
									resolve({ content: [{ type: "text", text: "No matches found" }], details: undefined }),
								);
								return;
							}

							settle(() =>
								resolve(
									grepResult(outputLines, {
										outputLineCount,
										outputBytes: outputBytes - 1,
										effectiveLimit,
										matchLimitReached,
										linesTruncated,
									}),
								),
							);
						});
					} catch (err) {
						settle(() => reject(err as Error));
					}
				})();
			});
		},
		...grepRenderers,
	};
}

export function createGrepTool(cwd: string, options?: GrepToolOptions): TypeBoxAgentTool<typeof grepSchema> {
	return wrapToolDefinition(createGrepToolDefinition(cwd, options));
}
