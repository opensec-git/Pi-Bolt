/**
 * Presentation for the write tool.
 *
 * Renderers live apart from the implementation so a process that only displays tool output does not
 * load the execution path or its typebox parameter schema. `write.ts` spreads these into its
 * definition, so the tool's public shape is unchanged.
 */

import {
	Container,
	markReportsChanges,
	markSharedRender,
	reportRenderChange,
	sanitizeTerminalText,
	sliceByColumn,
	startsWithText,
	stripTerminalSequences,
	Text,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { keyHint } from "../../../modes/interactive/components/keybinding-hints.ts";
import {
	CodeHighlighter,
	getLanguageFromPath,
	getThemeInstance,
	highlightCode,
	type Theme,
} from "../../../modes/interactive/theme/theme.ts";
import { areAllHighlightLanguagesLoaded } from "../../../utils/syntax-highlight.ts";
import { detachString } from "../../../utils/text.ts";
import type { ToolDefinition, ToolRenderResultOptions } from "../../extensions/types.ts";
import { normalizeDisplayText, renderToolPath, replaceTabs, str } from "../render-utils.ts";
import { declarePathHighlightingRenderers } from "./highlighting.ts";

type WriteHighlightCache = {
	rawPath: string | null;
	lang: string;
	rawContent: string;
	normalizedLines: string[];
	/**
	 * The lines highlighted. When the call is shown collapsed, only the first lines are: the lines after the ones that can
	 * be shown are highlighted when the call is expanded (`all`), not as each one arrives and again when the file is
	 * complete, which for a large file stops everything for as long as highlighting all of it takes.
	 */
	highlightedLines: string[];
	all: boolean;
	/** Made from the complete file, not from the pieces it arrived in. */
	complete?: boolean;
	/**
	 * Set once the call has its result and is shown collapsed: the count of lines shown when expanded, with
	 * normalizedLines cut to the first lines. A collapsed call needs no more of them, and every write of a session stays in
	 * the chat: keeping each file split into lines again holds more memory than the files themselves.
	 */
	lineCount?: number;
	/**
	 * Collapsed while the file streams in: the lines after the first ones that are not kept, only counted. normalizedLines
	 * then holds the first lines and the last one (which the next piece may extend): each line is cut from the text that
	 * arrived with it, and kept, the lines of a large file would keep a copy of the file per frame that drew it.
	 */
	omitted?: number;
	/** With `omitted`: the empty lines at the end of the file, the last one included. */
	trailingEmpty?: number;
	/** Another number whenever highlightedLines[0..WRITE_COLLAPSED_LINES-1] may have changed, in this cache or a new one. */
	prefixRev?: number;
	/** The theme whose colors the first highlightedLines have. */
	prefixTheme?: Theme;
	/** Whether all grammars were loaded when the first highlightedLines were made. */
	prefixAllLanguages?: boolean;
};
class WriteCallRenderComponent extends Text {
	// Line by line highlighting of a call whose content is still streaming, or the first lines of a complete call shown
	// collapsed.
	cache?: WriteHighlightCache;
	// The first lines are highlighted on every delta, and stop changing once the file is longer; a complete call shown
	// collapsed highlights them on every update. The row reuses the last highlighting.
	readonly prefixHighlighter = new CodeHighlighter();
	// A complete call shown expanded highlights the whole file on every update and expand toggle, and reuses the last
	// highlighting; it also holds the only copy of the displayed source. A call never expanded never highlights it all.
	readonly highlighter = new CodeHighlighter();
	/** Cached collapsed header + first-10-line preview so streaming line-count updates only reformat the footer. */
	collapsedView?: {
		theme: Theme;
		rawPath: string | null;
		cwd: string;
		lang: string;
		prefixRev: number;
		headerAndPreview: string;
		lastTotalLines: number;
		footerLine: string;
		wrappedPrefixWidth?: number;
		wrappedPrefixLines?: readonly string[];
		renderedWidth?: number;
		renderedFooter?: string;
		renderedLines?: readonly string[];
	};

	constructor() {
		super("", 0, 0);
	}

	setCollapsedFooter(footerLine: string): void {
		const cv = this.collapsedView;
		if (!cv) return;
		if (cv.footerLine === footerLine) return;
		cv.footerLine = footerLine;
		cv.renderedLines = undefined;
		reportRenderChange(this);
	}

	override invalidate(): void {
		if (this.collapsedView) {
			this.collapsedView.wrappedPrefixLines = undefined;
			this.collapsedView.renderedLines = undefined;
		}
		super.invalidate();
	}

	override render(width: number): string[] {
		return this.renderShared(width).slice();
	}

	renderShared(width: number): readonly string[] {
		const cv = this.collapsedView;
		if (!cv) return super.render(width);
		if (cv.renderedLines !== undefined && cv.renderedWidth === width && cv.renderedFooter === cv.footerLine) {
			return cv.renderedLines;
		}
		const contentWidth = Math.max(1, width);
		let prefixLines = cv.wrappedPrefixLines;
		if (prefixLines === undefined || cv.wrappedPrefixWidth !== width) {
			const normalized = cv.headerAndPreview.includes("\t")
				? cv.headerAndPreview.replace(/\t/g, "   ")
				: cv.headerAndPreview;
			const wrapped = wrapTextWithAnsi(normalized, contentWidth);
			const padded: string[] = new Array(wrapped.length);
			for (let i = 0; i < wrapped.length; i++) {
				const line = wrapped[i]!;
				const pad = Math.max(0, width - visibleWidth(line));
				padded[i] = pad > 0 ? line + " ".repeat(pad) : line;
			}
			prefixLines = padded;
			cv.wrappedPrefixWidth = width;
			cv.wrappedPrefixLines = prefixLines;
		}
		const footerNormalized = cv.footerLine.includes("\t") ? cv.footerLine.replace(/\t/g, "   ") : cv.footerLine;
		const footerWrapped = wrapTextWithAnsi(footerNormalized, contentWidth);
		const combined: string[] = new Array(prefixLines.length + footerWrapped.length);
		for (let i = 0; i < prefixLines.length; i++) combined[i] = prefixLines[i]!;
		for (let i = 0; i < footerWrapped.length; i++) {
			const line = footerWrapped[i]!;
			const pad = Math.max(0, width - visibleWidth(line));
			combined[prefixLines.length + i] = pad > 0 ? line + " ".repeat(pad) : line;
		}
		cv.renderedWidth = width;
		cv.renderedFooter = cv.footerLine;
		cv.renderedLines = combined;
		return combined;
	}
}
markSharedRender(WriteCallRenderComponent, WriteCallRenderComponent.prototype.renderShared);
markReportsChanges(WriteCallRenderComponent);
const WRITE_PARTIAL_FULL_HIGHLIGHT_LINES = 20;
/** The lines of a collapsed call that are shown. */
const WRITE_COLLAPSED_LINES = 10;
/** The columns of a line that a collapsed call shows: a minified file is one line that would fill hundreds of rows. */
const WRITE_COLLAPSED_LINE_COLUMNS = 2000;
/** The lines a collapsed call shows, with the end of a very long one left out. */
function shortenCollapsedLines(lines: readonly string[], theme: Theme): readonly string[] {
	// (With its colors a line is longer than its text, never shorter.)
	if (!lines.some((line) => line.length > WRITE_COLLAPSED_LINE_COLUMNS)) return lines;
	return lines.map((line) => {
		if (line.length <= WRITE_COLLAPSED_LINE_COLUMNS) return line;
		const shown = sliceByColumn(line, 0, WRITE_COLLAPSED_LINE_COLUMNS);
		const hidden = stripTerminalSequences(line).length - stripTerminalSequences(shown).length;
		if (hidden <= 0) return line;
		// (The cut may be inside a highlighted part: the hint sets its color, and has no other style.)
		return `${shown}\x1b[22m\x1b[23m\x1b[24m${theme.fg("muted", ` ... (${hidden} more characters,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
	});
}
function highlightSingleLine(line: string, lang: string): string {
	const highlighted = highlightCode(line, lang);
	return highlighted[0] ?? "";
}
let lastPrefixRev = 0;
function refreshWriteHighlightPrefix(cache: WriteHighlightCache, highlighter: CodeHighlighter): void {
	const prefixCount = Math.min(WRITE_PARTIAL_FULL_HIGHLIGHT_LINES, cache.normalizedLines.length);
	if (prefixCount === 0) return;
	const prefixSource = cache.normalizedLines.slice(0, prefixCount).join("\n");
	const prefixHighlighted = highlighter.highlight(prefixSource, cache.lang);
	for (let i = 0; i < prefixCount; i++) {
		cache.highlightedLines[i] =
			prefixHighlighted[i] ?? highlightSingleLine(cache.normalizedLines[i] ?? "", cache.lang);
	}
	cache.prefixRev = ++lastPrefixRev;
	cache.prefixTheme = getThemeInstance();
	cache.prefixAllLanguages = areAllHighlightLanguagesLoaded();
}
function rebuildWriteHighlightCacheFull(rawPath: string | null, fileContent: string): WriteHighlightCache | undefined {
	const lang = rawPath ? getLanguageFromPath(rawPath) : undefined;
	if (!lang) return undefined;
	const displayContent = normalizeDisplayText(fileContent);
	const normalized = replaceTabs(displayContent);
	return {
		rawPath,
		lang,
		rawContent: fileContent,
		normalizedLines: normalized.split("\n"),
		highlightedLines: highlightCode(normalized, lang),
		all: true,
	};
}
/** The cache for a call shown collapsed: the first lines highlighted, as they are while the file streams in. */
function rebuildWriteHighlightCacheCollapsed(
	rawPath: string | null,
	fileContent: string,
	highlighter: CodeHighlighter,
	keepAllLines = false,
): WriteHighlightCache | undefined {
	const lang = rawPath ? getLanguageFromPath(rawPath) : undefined;
	if (!lang) return undefined;
	if (!keepAllLines) {
		// Fast path for collapsed files: extract only the first WRITE_PARTIAL_FULL_HIGHLIGHT_LINES lines via indexOf
		// without splitting a 400 KB file into thousands of temporary strings, and count omitted/trailing empty lines.
		const lines: string[] = [];
		let pos = 0;
		const len = fileContent.length;
		while (lines.length < WRITE_PARTIAL_FULL_HIGHLIGHT_LINES) {
			const nl = fileContent.indexOf("\n", pos);
			if (nl === -1) {
				const rawLine = fileContent.slice(pos);
				const norm = replaceTabs(normalizeDisplayText(rawLine));
				lines.push(norm.length > 0 && norm.length * 2 < len ? detachString(norm) : norm);
				pos = len + 1;
				break;
			}
			const rawLine = fileContent.slice(pos, nl);
			const norm = replaceTabs(normalizeDisplayText(rawLine));
			lines.push(norm.length > 0 && norm.length * 2 < len ? detachString(norm) : norm);
			pos = nl + 1;
		}
		if (pos > len) {
			const cache: WriteHighlightCache = {
				rawPath,
				lang,
				rawContent: fileContent,
				normalizedLines: lines,
				highlightedLines: [],
				all: true,
			};
			refreshWriteHighlightPrefix(cache, highlighter);
			return cache;
		}
		// More than WRITE_PARTIAL_FULL_HIGHLIGHT_LINES lines: count remaining lines and trailing empty lines without splitting.
		let remainingLines = 0;
		let trailingEmpty = 0;
		for (let i = lines.length - 1; i >= 0 && lines[i] === ""; i--) trailingEmpty++;
		let cur = pos;
		while (true) {
			const nl = fileContent.indexOf("\n", cur);
			const end = nl === -1 ? len : nl;
			// A line is empty after normalizeDisplayText(replaceTabs) iff it contains only '\r' (or is empty).
			let empty = true;
			for (let j = cur; j < end; j++) {
				if (fileContent.charCodeAt(j) !== 13) {
					empty = false;
					break;
				}
			}
			trailingEmpty = empty ? trailingEmpty + 1 : 0;
			remainingLines++;
			if (nl === -1) break;
			cur = nl + 1;
		}
		// Keep last line slot empty/non-empty marker for subsequent incremental appends.
		lines.push(trailingEmpty === 0 ? "x" : "");
		const cache: WriteHighlightCache = {
			rawPath,
			lang,
			rawContent: fileContent,
			normalizedLines: lines,
			highlightedLines: [],
			all: false,
			omitted: remainingLines - 1,
			trailingEmpty,
		};
		refreshWriteHighlightPrefix(cache, highlighter);
		return cache;
	}
	const cache: WriteHighlightCache = {
		rawPath,
		lang,
		rawContent: fileContent,
		normalizedLines: replaceTabs(normalizeDisplayText(fileContent)).split("\n"),
		highlightedLines: [],
		all: false,
	};
	refreshWriteHighlightPrefix(cache, highlighter);
	cache.all = cache.normalizedLines.length <= WRITE_PARTIAL_FULL_HIGHLIGHT_LINES;
	return cache;
}
/** Append a delta to a collapsed cache that is already past WRITE_PARTIAL_FULL_HIGHLIGHT_LINES without splitting. */
function appendCollapsedOmittedDelta(cache: WriteHighlightCache, deltaRaw: string): void {
	const lines = cache.normalizedLines;
	const lastIdx = lines.length - 1;
	const len = deltaRaw.length;
	let nl = deltaRaw.indexOf("\n");
	if (nl === -1) {
		for (let j = 0; j < len; j++) {
			if (deltaRaw.charCodeAt(j) !== 13) {
				if (lines[lastIdx] === "") lines[lastIdx] = "x";
				cache.trailingEmpty = 0;
				return;
			}
		}
		return;
	}
	// First segment extends the current last line.
	if (lines[lastIdx] === "") {
		for (let j = 0; j < nl; j++) {
			if (deltaRaw.charCodeAt(j) !== 13) {
				lines[lastIdx] = "x";
				cache.trailingEmpty = 0;
				break;
			}
		}
	}
	let addedNewlines = 1;
	let cur = nl + 1;
	let trailing = cache.trailingEmpty ?? 0;
	while (true) {
		nl = deltaRaw.indexOf("\n", cur);
		const end = nl === -1 ? len : nl;
		let empty = true;
		for (let j = cur; j < end; j++) {
			if (deltaRaw.charCodeAt(j) !== 13) {
				empty = false;
				break;
			}
		}
		trailing = empty ? trailing + 1 : 0;
		if (nl === -1) {
			lines[lastIdx] = empty ? "" : "x";
			break;
		}
		addedNewlines++;
		cur = nl + 1;
	}
	cache.omitted = (cache.omitted ?? 0) + addedNewlines;
	cache.trailingEmpty = trailing;
}
/**
 * Adds the lines of a piece to a collapsed cache (the first extends the last line): keeps the first lines and the last one,
 * and counts the ones between (`omitted`). Returns whether the first lines changed.
 */
function appendCollapsedLines(cache: WriteHighlightCache, added: readonly string[]): boolean {
	const lines = cache.normalizedLines;
	if (lines.length === 0) lines.push("");
	const extended = lines.length - 1;
	const firstLinesChanged = cache.omitted === undefined && extended < WRITE_PARTIAL_FULL_HIGHLIGHT_LINES;
	lines[extended] += added[0];
	if (cache.omitted !== undefined && lines[extended] !== "") cache.trailingEmpty = 0;
	for (let i = 1; i < added.length; i++) {
		lines.push(added[i]);
		if (cache.omitted !== undefined) cache.trailingEmpty = added[i] === "" ? (cache.trailingEmpty ?? 0) + 1 : 0;
	}
	if (lines.length <= WRITE_PARTIAL_FULL_HIGHLIGHT_LINES + 1) return firstLinesChanged;
	if (cache.omitted === undefined) {
		let trailing = 0;
		for (let i = lines.length - 1; i >= 0 && lines[i] === ""; i--) trailing++;
		cache.trailingEmpty = trailing;
		cache.omitted = 0;
	}
	const between = lines.length - WRITE_PARTIAL_FULL_HIGHLIGHT_LINES - 1;
	lines.splice(WRITE_PARTIAL_FULL_HIGHLIGHT_LINES, between);
	// (A call expanded while it streamed, then collapsed, has every line highlighted: only the first ones are shown now.)
	if (cache.highlightedLines.length > WRITE_PARTIAL_FULL_HIGHLIGHT_LINES) {
		cache.highlightedLines.length = WRITE_PARTIAL_FULL_HIGHLIGHT_LINES;
	}
	cache.omitted = (cache.omitted ?? 0) + between;
	return firstLinesChanged;
}

/** Highlights, each on its own, the lines after the first ones that a collapsed call left unhighlighted. */
function highlightRemainingLines(cache: WriteHighlightCache): void {
	if (cache.all) return;
	for (
		let i = Math.min(WRITE_PARTIAL_FULL_HIGHLIGHT_LINES, cache.normalizedLines.length);
		i < cache.normalizedLines.length;
		i++
	) {
		cache.highlightedLines[i] = highlightSingleLine(cache.normalizedLines[i], cache.lang);
	}
	cache.all = true;
}
function updateWriteHighlightCacheIncremental(
	cache: WriteHighlightCache | undefined,
	rawPath: string | null,
	fileContent: string,
	expanded: boolean,
	highlighter: CodeHighlighter,
): WriteHighlightCache | undefined {
	const lang = rawPath ? getLanguageFromPath(rawPath) : undefined;
	if (!lang) return undefined;
	const rebuild = () =>
		expanded
			? rebuildWriteHighlightCacheFull(rawPath, fileContent)
			: rebuildWriteHighlightCacheCollapsed(rawPath, fileContent, highlighter);
	if (!cache) return rebuild();
	if (cache.lang !== lang || cache.rawPath !== rawPath || !startsWithText(fileContent, cache.rawContent)) {
		return rebuild();
	}
	if (cache.lineCount !== undefined && (expanded || fileContent.length !== cache.rawContent.length)) {
		return rebuild();
	}
	// Expanded shows every line: made again from the file when only the first ones were kept, highlighted as they are
	// while the file streams in expanded (the first lines together, the others each on its own).
	if (cache.omitted !== undefined && expanded) {
		const lines = rebuildWriteHighlightCacheCollapsed(rawPath, fileContent, highlighter, true);
		if (lines) highlightRemainingLines(lines);
		return lines;
	}
	if (expanded) highlightRemainingLines(cache);
	if (fileContent.length === cache.rawContent.length) return cache;
	if (!expanded) {
		// Collapsed: once past the first 50 lines, count newlines directly without splitting/splicing arrays.
		const deltaRaw = fileContent.slice(cache.rawContent.length);
		cache.rawContent = fileContent;
		cache.all = false;
		cache.complete = false;
		if (cache.omitted !== undefined) {
			appendCollapsedOmittedDelta(cache, deltaRaw);
			return cache;
		}
		const added = replaceTabs(normalizeDisplayText(deltaRaw)).split("\n");
		if (appendCollapsedLines(cache, added)) refreshWriteHighlightPrefix(cache, highlighter);
		// (While the first lines are all the lines, every line is highlighted.)
		cache.all = cache.omitted === undefined && cache.normalizedLines.length <= WRITE_PARTIAL_FULL_HIGHLIGHT_LINES;
		return cache;
	}

	const deltaRaw = fileContent.slice(cache.rawContent.length);
	const deltaDisplay = normalizeDisplayText(deltaRaw);
	const deltaNormalized = replaceTabs(deltaDisplay);
	cache.rawContent = fileContent;
	if (cache.normalizedLines.length === 0) {
		cache.normalizedLines.push("");
		cache.highlightedLines.push("");
	}

	const segments = deltaNormalized.split("\n");
	const lastIndex = cache.normalizedLines.length - 1;
	cache.normalizedLines[lastIndex] += segments[0];
	cache.highlightedLines[lastIndex] = highlightSingleLine(cache.normalizedLines[lastIndex], cache.lang);
	for (let i = 1; i < segments.length; i++) {
		cache.normalizedLines.push(segments[i]);
		cache.highlightedLines.push(highlightSingleLine(segments[i], cache.lang));
	}
	refreshWriteHighlightPrefix(cache, highlighter);
	return cache;
}
const emptyLineHighlightCache = new Map<string, boolean>();
function isEmptyLineHighlightedEmpty(lang: string, theme: Theme): boolean {
	const key = `${lang}\0${areAllHighlightLanguagesLoaded()}\0${theme.fg("toolOutput", "")}`;
	let cached = emptyLineHighlightCache.get(key);
	if (cached === undefined) {
		cached = highlightSingleLine("", lang) === "";
		if (emptyLineHighlightCache.size > 64) emptyLineHighlightCache.clear();
		emptyLineHighlightCache.set(key, cached);
	}
	return cached;
}

/** The lines of a collapsed cache that are counted: without the empty lines at the end, as formatWriteCall() counts them. */
function countCollapsedLines(cache: WriteHighlightCache, theme: Theme): number {
	if (cache.lineCount !== undefined) return cache.lineCount;
	if (cache.omitted !== undefined) {
		const total = cache.normalizedLines.length + cache.omitted;
		return isEmptyLineHighlightedEmpty(cache.lang, theme) ? total - (cache.trailingEmpty ?? 0) : total;
	}
	let totalLines = cache.normalizedLines.length;
	// Without the empty lines at the end, unless an empty line is not empty once highlighted (in a language without a
	// highlighter, every line is colored).
	if (isEmptyLineHighlightedEmpty(cache.lang, theme)) {
		while (totalLines > 0 && cache.normalizedLines[totalLines - 1] === "") totalLines--;
	}
	return totalLines;
}
function trimTrailingEmptyLines(lines: readonly string[]): string[] {
	let end = lines.length;
	while (end > 0 && lines[end - 1] === "") {
		end--;
	}
	return lines.slice(0, end);
}
/** `rawPath` and `fileContent` as str() returns them (renderCall() has them already: each str() goes through the text). */
function formatWriteCall(
	rawPath: string | null,
	fileContent: string | null,
	options: ToolRenderResultOptions,
	theme: Theme,
	cache: WriteHighlightCache | undefined,
	highlighter: CodeHighlighter,
	cwd: string,
): string {
	const pathDisplay = renderToolPath(rawPath, theme, cwd);
	let text = `${theme.fg("toolTitle", theme.bold("write"))} ${pathDisplay}`;

	if (fileContent === null) {
		text += `\n\n${theme.fg("error", "[invalid content arg - expected string]")}`;
	} else if (fileContent) {
		const lang = rawPath ? getLanguageFromPath(rawPath) : undefined;
		let totalLines: number;
		let displayLines: readonly string[];
		if (lang && cache && !cache.all && !options.expanded) {
			// Collapsed, with only the first lines highlighted. The lines are counted as they are when all are
			// highlighted.
			totalLines = countCollapsedLines(cache, theme);
			displayLines = cache.highlightedLines.slice(0, Math.min(WRITE_COLLAPSED_LINES, totalLines));
		} else {
			const renderedLines = lang
				? (cache?.highlightedLines ?? highlighter.highlight(replaceTabs(normalizeDisplayText(fileContent)), lang))
				: normalizeDisplayText(fileContent).split("\n");
			const lines = trimTrailingEmptyLines(renderedLines);
			totalLines = lines.length;
			displayLines = lines.slice(0, options.expanded ? lines.length : WRITE_COLLAPSED_LINES);
		}
		const maxLines = options.expanded ? totalLines : WRITE_COLLAPSED_LINES;
		const remaining = totalLines - maxLines;
		const styledLines = displayLines.map((line) => (lang ? line : theme.fg("toolOutput", replaceTabs(line))));
		text += `\n\n${(options.expanded ? styledLines : shortenCollapsedLines(styledLines, theme)).join("\n")}`;
		if (remaining > 0) {
			text += `${theme.fg("muted", `\n... (${remaining} more lines, ${totalLines} total,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
		}
	}

	return text;
}
function formatWriteResult(
	result: { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; isError?: boolean },
	theme: Theme,
): string | undefined {
	if (!result.isError) {
		return undefined;
	}
	const output = result.content
		.filter((c) => c.type === "text")
		.map((c) => c.text || "")
		.join("\n");
	if (!output) {
		return undefined;
	}
	return `\n${theme.fg("error", sanitizeTerminalText(output))}`;
}

export const writeRenderers: Pick<ToolDefinition<any, any>, "renderCall" | "renderResult"> = {
	renderCall(args, theme, context) {
		const renderArgs = args as { path?: string; file_path?: string; content?: string } | undefined;
		const rawPath = str(renderArgs?.path ?? renderArgs?.file_path);
		const fileContent = str(renderArgs?.content);
		const component =
			(context.lastComponent as WriteCallRenderComponent | undefined) ?? new WriteCallRenderComponent();
		if (fileContent !== null) {
			// (Lines made before all grammars were there, and their count, may be others now.)
			if (component.cache?.prefixAllLanguages === false && areAllHighlightLanguagesLoaded()) {
				component.cache = undefined;
			}
			// Expanded, the whole file is highlighted once it is complete. Collapsed, the first lines are, as they were
			// while it streamed in.
			if (!context.argsComplete) {
				component.cache = updateWriteHighlightCacheIncremental(
					component.cache,
					rawPath,
					fileContent,
					context.expanded,
					component.prefixHighlighter,
				);
			} else if (context.expanded) {
				component.cache = undefined;
			} else {
				const cache = component.cache;
				if (cache && !cache.all && cache.rawPath === rawPath && startsWithText(fileContent, cache.rawContent)) {
					if (fileContent.length > cache.rawContent.length) {
						component.cache = updateWriteHighlightCacheIncremental(
							cache,
							rawPath,
							fileContent,
							false,
							component.prefixHighlighter,
						);
					}
					if (component.cache) {
						component.cache.complete = true;
						if (component.cache.omitted === undefined) {
							refreshWriteHighlightPrefix(component.cache, component.prefixHighlighter);
						}
					}
				} else {
					component.cache = rebuildWriteHighlightCacheCollapsed(rawPath, fileContent, component.prefixHighlighter);
					if (component.cache) component.cache.complete = true;
				}
			}
		} else {
			component.cache = undefined;
		}
		const cache = component.cache;
		if (cache && !cache.all && !context.expanded && !context.isPartial && cache.lineCount === undefined) {
			cache.lineCount = countCollapsedLines(cache, theme);
			const kept = cache.normalizedLines.slice(0, WRITE_PARTIAL_FULL_HIGHLIGHT_LINES);
			for (let i = 0; i < kept.length; i++) {
				if (kept[i]!.length > 0) kept[i] = detachString(kept[i]!);
			}
			cache.normalizedLines = kept;
		}
		// Fast path for collapsed streaming calls whose header + 10-line preview hasn't changed.
		if (fileContent && cache && !cache.all && !context.expanded) {
			if (cache.prefixTheme !== getThemeInstance()) refreshWriteHighlightPrefix(cache, component.prefixHighlighter);
			const totalLines = countCollapsedLines(cache, theme);
			const prefixRev = cache.prefixRev ?? 0;
			const cv = component.collapsedView;
			if (
				cv !== undefined &&
				cv.theme === theme &&
				cv.rawPath === rawPath &&
				cv.cwd === context.cwd &&
				cv.lang === cache.lang &&
				cv.prefixRev === prefixRev &&
				totalLines > WRITE_COLLAPSED_LINES
			) {
				if (cv.lastTotalLines === totalLines) return component;
				cv.lastTotalLines = totalLines;
				const remaining = totalLines - WRITE_COLLAPSED_LINES;
				component.setCollapsedFooter(
					`${theme.fg("muted", `... (${remaining} more lines, ${totalLines} total,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`,
				);
				return component;
			}
			const pathDisplay = renderToolPath(rawPath, theme, context.cwd);
			const displayCount = Math.min(WRITE_COLLAPSED_LINES, totalLines);
			const headerAndPreview = `${theme.fg("toolTitle", theme.bold("write"))} ${pathDisplay}\n\n${shortenCollapsedLines(cache.highlightedLines.slice(0, displayCount), theme).join("\n")}`;
			const remaining = totalLines - WRITE_COLLAPSED_LINES;
			if (remaining > 0) {
				const footerLine = `${theme.fg("muted", `... (${remaining} more lines, ${totalLines} total,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
				component.collapsedView = {
					theme,
					rawPath,
					cwd: context.cwd,
					lang: cache.lang,
					prefixRev,
					headerAndPreview,
					lastTotalLines: totalLines,
					footerLine,
				};
				reportRenderChange(component);
			} else {
				const hadCollapsedView = component.collapsedView !== undefined;
				component.collapsedView = undefined;
				component.setText(headerAndPreview);
				if (hadCollapsedView) reportRenderChange(component);
			}
			return component;
		}
		const hadCollapsedView = component.collapsedView !== undefined;
		component.collapsedView = undefined;
		component.setText(
			formatWriteCall(
				rawPath,
				fileContent,
				{ expanded: context.expanded, isPartial: context.isPartial },
				theme,
				component.cache,
				component.highlighter,
				context.cwd,
			),
		);
		if (hadCollapsedView) reportRenderChange(component);
		return component;
	},
	renderResult(result, _options, theme, context) {
		const output = formatWriteResult({ ...result, isError: context.isError }, theme);
		if (!output) {
			const component = (context.lastComponent as Container | undefined) ?? new Container();
			component.clear();
			return component;
		}
		const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
		text.setText(output);
		return text;
	},
};

declarePathHighlightingRenderers(writeRenderers);
