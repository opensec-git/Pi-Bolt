import { pathToFileURL } from "node:url";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import {
	getCapabilities,
	getImageDimensions,
	hyperlink,
	imageFallback,
	type SanitizedTerminalText,
	sanitizeTerminalText,
	sanitizeTerminalTextFrom,
	startsWithText,
} from "@earendil-works/pi-tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../utils/ansi.ts";
import { resolvePath, shortenHomePath } from "../../utils/paths.ts";
import { sanitizeBinaryOutput } from "../../utils/shell.ts";
import { detachString } from "../../utils/text.ts";
import type { ToolRenderContext } from "../extensions/types.ts";

export function shortenPath(path: unknown): string {
	if (typeof path !== "string") return "";
	return shortenHomePath(path);
}

export function linkPath(styledText: string, rawPath: string, cwd: string): string {
	if (!getCapabilities().hyperlinks) return styledText;
	const absolutePath = resolvePath(rawPath, cwd);
	return hyperlink(styledText, pathToFileURL(absolutePath).href);
}

/**
 * A tool call argument as text to show, or null when it is not a string. The model wrote it: escape sequences in it are
 * removed (sanitizeTerminalText()), so it cannot draw over the call's header or its command line.
 */
export function str(value: unknown): string | null {
	if (typeof value === "string") return sanitizeArgument(value);
	if (value == null) return "";
	return null;
}

/**
 * Long arguments str() sanitised last, most recent last. An argument streaming in (a file's content) is shown again for
 * each chunk: what was sanitised of it the time before is kept, and only the text added since is gone through.
 */
const sanitizedArguments: SanitizedTerminalText[] = [];
const SANITIZED_ARGUMENTS_KEPT = 4;
/** Shorter arguments (a path, a pattern) are sanitised whole: that costs less than looking for them. */
const SANITIZED_ARGUMENT_MIN_LENGTH = 1024;

/** sanitizeTerminalText(text), from what a shorter text it begins with was sanitised to when there is one. */
function sanitizeArgument(text: string): string {
	if (text.length < SANITIZED_ARGUMENT_MIN_LENGTH) return sanitizeTerminalText(text);
	let previous: SanitizedTerminalText | undefined;
	for (let i = sanitizedArguments.length - 1; i >= 0; i--) {
		const entry = sanitizedArguments[i];
		if (text.length >= entry.raw.length && startsWithText(text, entry.raw)) {
			previous = entry;
			sanitizedArguments.splice(i, 1);
			break;
		}
	}
	const sanitized = sanitizeTerminalTextFrom(text, previous);
	sanitizedArguments.push(sanitized);
	if (sanitizedArguments.length > SANITIZED_ARGUMENTS_KEPT) {
		sanitizedArguments.shift();
	}
	return sanitized.text;
}

function parseLineNumber(value: unknown): number | undefined {
	if (typeof value === "string" && value.trim() !== "") value = Number(value);
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Format finite numbers or numeric strings as a read line range, omitting malformed ranges. */
export function formatReadLineRange(offset: unknown, limit: unknown): string {
	// Strict schemas represent omitted optional arguments as null.
	if (offset == null && limit == null) return "";
	const start = offset == null ? 1 : parseLineNumber(offset);
	if (start === undefined) return "";
	if (limit == null) return `:${start}`;
	const count = parseLineNumber(limit);
	if (count === undefined) return "";
	const end = start + count - 1;
	return `:${start}${end ? `-${end}` : ""}`;
}

export function replaceTabs(text: string): string {
	return text.includes("\t") ? text.replace(/\t/g, "   ") : text;
}

export function normalizeDisplayText(text: string): string {
	return text.includes("\r") ? text.replace(/\r/g, "") : text;
}

function cleanToolText(block: { text?: string }): string {
	return normalizeDisplayText(sanitizeBinaryOutput(stripAnsi(block.text || "")));
}

/**
 * Fast path for collapsed single-text-block tool results (grep/find/ls): when only the first `maxLines` lines
 * will be shown, sanitizes only the visible prefix and counts hidden lines directly in the raw text.
 */
export function getTrimmedTextPreviewParts(
	result: { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> } | undefined,
	showImages: boolean,
	maxLines?: number,
): { visibleText: string; hiddenLines: number } {
	if (!result) return { visibleText: "", hiddenLines: 0 };
	if (maxLines !== undefined && result.content.length === 1 && result.content[0]?.type === "text") {
		const raw = result.content[0].text || "";
		if (!raw) return { visibleText: "", hiddenLines: 0 };
		// Find first and last non-whitespace byte of raw text (safe when no ANSI codes around edges).
		if (!raw.includes("\x1b")) {
			const trimmed = raw.trim();
			if (!trimmed) return { visibleText: "", hiddenLines: 0 };
			let pos = 0;
			let lines = 0;
			let nl = -1;
			while (lines < maxLines) {
				nl = trimmed.indexOf("\n", pos);
				if (nl === -1) break;
				lines++;
				pos = nl + 1;
			}
			if (nl === -1) {
				return { visibleText: normalizeDisplayText(sanitizeBinaryOutput(trimmed)), hiddenLines: 0 };
			}
			const visibleRaw = nl * 2 < trimmed.length ? detachString(trimmed.slice(0, nl)) : trimmed.slice(0, nl);
			let hidden = 1;
			for (let i = trimmed.indexOf("\n", pos); i !== -1; i = trimmed.indexOf("\n", i + 1)) hidden++;
			return { visibleText: normalizeDisplayText(sanitizeBinaryOutput(visibleRaw)), hiddenLines: hidden };
		}
	}
	const output = getTextOutput(result, showImages).trim();
	if (!output) return { visibleText: "", hiddenLines: 0 };
	if (maxLines === undefined) return { visibleText: output, hiddenLines: 0 };
	let pos = 0;
	let lines = 0;
	let nl = -1;
	while (lines < maxLines) {
		nl = output.indexOf("\n", pos);
		if (nl === -1) break;
		lines++;
		pos = nl + 1;
	}
	if (nl === -1) return { visibleText: output, hiddenLines: 0 };
	let hidden = 1;
	for (let i = output.indexOf("\n", pos); i !== -1; i = output.indexOf("\n", i + 1)) hidden++;
	return {
		visibleText: nl * 2 < output.length ? detachString(output.slice(0, nl)) : output.slice(0, nl),
		hiddenLines: hidden,
	};
}

export function getTextOutput(
	result: { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> } | undefined,
	showImages: boolean,
): string {
	if (!result) return "";
	if (result.content.length === 1 && result.content[0]?.type === "text") return cleanToolText(result.content[0]);

	const textBlocks = result.content.filter((c) => c.type === "text");
	const imageBlocks = result.content.filter((c) => c.type === "image");

	let output = textBlocks.map(cleanToolText).join("\n");

	const caps = getCapabilities();
	if (imageBlocks.length > 0 && (!caps.images || !showImages)) {
		const imageIndicators = imageBlocks
			.map((img) => {
				const mimeType = img.mimeType ?? "image/unknown";
				const dims =
					img.data && img.mimeType ? (getImageDimensions(img.data, img.mimeType) ?? undefined) : undefined;
				return imageFallback(mimeType, dims);
			})
			.join("\n");
		output = output ? `${output}\n${imageIndicators}` : imageIndicators;
	}

	return output;
}

export type ToolRenderResultLike<TDetails> = {
	content: (TextContent | ImageContent)[];
	details: TDetails;
};

const COLLAPSED_ARGS_CHARS = 100;

/**
 * Generic tool call header: the title followed by the arguments. Collapsed, they are `key=value`
 * pairs on the title line, cut to {@link COLLAPSED_ARGS_CHARS}. Expanded, each is a `key: value`
 * line below the title, with strings shown raw and continuation lines indented.
 */
export function formatToolCallWithArgs(title: string, args: unknown, theme: Theme, expanded: boolean): string {
	// (The title can come from an MCP server, the arguments from the model: sanitizeTerminalText() keeps escape sequences in
	// either from acting on the terminal. JSON.stringify() escapes C0 controls, but not DEL and C1 controls.)
	const header = theme.fg("toolTitle", theme.bold(sanitizeTerminalText(title)));
	if (args == null) return header;
	const entries =
		typeof args === "object" && !Array.isArray(args)
			? Object.entries(args)
			: ([["args", args]] as [string, unknown][]);
	if (entries.length === 0) return header;
	if (expanded) {
		const lines = entries.map(([key, value]) => {
			const text = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value));
			const shown = replaceTabs(sanitizeTerminalText(text)).replace(/\r/g, "");
			return `  ${sanitizeTerminalText(key)}: ${shown.split("\n").join("\n    ")}`;
		});
		return `${header}\n${theme.fg("muted", lines.join("\n"))}`;
	}
	const pairs = entries.map(([key, value]) => `${key}=${JSON.stringify(value) ?? String(value)}`).join(" ");
	const preview =
		pairs.length > COLLAPSED_ARGS_CHARS ? `${detachString(pairs.slice(0, COLLAPSED_ARGS_CHARS - 3))}...` : pairs;
	return `${header} ${theme.fg("muted", sanitizeTerminalText(preview))}`;
}

/** Duration as `4.2s` below a minute, then `1m 30s` and `2h 3m 4s`. */
export function formatToolDuration(ms: number): string {
	const seconds = ms / 1000;
	if (seconds < 60) return `${seconds.toFixed(1)}s`;

	const totalSeconds = Math.floor(seconds);
	const minutes = Math.floor(totalSeconds / 60);
	const remainder = totalSeconds % 60;
	if (minutes < 60) return `${minutes}m ${remainder}s`;

	return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${remainder}s`;
}

/** Renderer state of {@link startToolTimer} and {@link toolTimerText}, kept in `ToolRenderContext.state`. */
export interface ToolTimerState {
	startedAt?: number;
	endedAt?: number;
	interval?: ReturnType<typeof setInterval>;
}

/** Start the row's clock once execution starts. Call from `renderCall`. */
export function startToolTimer(context: ToolRenderContext<ToolTimerState>): void {
	const state = context.state;
	if (context.executionStarted && state.startedAt === undefined) {
		state.startedAt = Date.now();
		state.endedAt = undefined;
	}
}

/**
 * Stop the row's clock for good: for a row that gets no final result (it left the transcript, or its run ended).
 * Claim T5: otherwise its 1 s timer keeps asking for frames, and keeps the row alive, for the rest of the session.
 */
export function stopToolTimer(state: ToolTimerState): void {
	if (state.startedAt !== undefined) state.endedAt ??= Date.now();
	if (state.interval) {
		clearInterval(state.interval);
		state.interval = undefined;
	}
}

/**
 * The row's timing line, from `renderResult`: `Elapsed 4.2s` while the result is partial, redrawn
 * every second, and `Took 4.2s` once it is final. Undefined when the row has no start time and no
 * recorded duration.
 */
export function toolTimerText(context: ToolRenderContext<ToolTimerState>, isPartial: boolean): string | undefined {
	const state = context.state;
	if (state.startedAt !== undefined && state.endedAt === undefined && isPartial && !state.interval) {
		state.interval = setInterval(() => context.invalidate(), 1000);
		state.interval.unref?.();
	}
	if (!isPartial || context.isError) {
		state.endedAt ??= Date.now();
		if (state.interval) {
			clearInterval(state.interval);
			state.interval = undefined;
		}
	}
	// A final result's recorded duration wins: it is monotonic and survives reloads. The renderer's own clock is the
	// fallback for live progress and for results stored without one.
	if (!isPartial && context.durationMs !== undefined) return `Took ${formatToolDuration(context.durationMs)}`;
	if (state.startedAt === undefined) return undefined;
	const endTime = state.endedAt ?? Date.now();
	return `${isPartial ? "Elapsed" : "Took"} ${formatToolDuration(endTime - state.startedAt)}`;
}

export function invalidArgText(theme: Theme): string {
	return theme.fg("error", "[invalid arg]");
}

export function renderToolPath(
	rawPath: string | null,
	theme: Theme,
	cwd: string,
	options?: { emptyFallback?: string },
): string {
	if (rawPath === null) return invalidArgText(theme);
	const value = rawPath || options?.emptyFallback;
	if (!value) return theme.fg("toolOutput", "...");
	return linkPath(theme.fg("accent", shortenPath(value)), value, cwd);
}
