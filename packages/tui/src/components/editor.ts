import type { AutocompleteItem, AutocompleteProvider, AutocompleteSuggestions } from "../autocomplete.ts";
import { fuzzyMatch } from "../fuzzy.ts";
import { getKeybindings } from "../keybindings.ts";
import { decodePrintableKey, matchesKey } from "../keys.ts";
import { KillRing } from "../kill-ring.ts";
import {
	type Component,
	CURSOR_MARKER,
	type Focusable,
	markSharedRender,
	renderFakeCursor,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "../tui.ts";
import { UndoStack } from "../undo-stack.ts";
import {
	autocompleteBoundaryRegex,
	autocompleteSeparatorRegex,
	cjkBreakRegex,
	getGraphemeSegmenter,
	getWordSegmenter,
	isWhitespaceChar,
	sliceByColumn,
	visibleWidth,
} from "../utils.ts";
import { findWordBackward, findWordForward } from "../word-navigation.ts";
import { SelectList, type SelectListLayoutOptions, type SelectListTheme } from "./select-list.ts";

/** Regex matching paste markers like `[paste #1 +123 lines]` or `[paste #2 1234 chars]`. */
const PASTE_MARKER_REGEX = /\[paste #(\d+)( (\+\d+ lines|\d+ chars))?\]/g;

/** Non-global version for single-segment testing. */
const PASTE_MARKER_SINGLE = /^\[paste #(\d+)( (\+\d+ lines|\d+ chars))?\]$/;

/** Check if a segment is a paste marker (i.e. was merged by segmentWithMarkers). */
function isPasteMarker(segment: string): boolean {
	return segment.length >= 10 && PASTE_MARKER_SINGLE.test(segment);
}

/**
 * A segmenter that wraps Intl.Segmenter and merges graphemes that fall
 * within paste markers into single atomic segments.  This makes cursor
 * movement, deletion, word-wrap, etc. treat paste markers as single units.
 *
 * Only markers whose numeric ID exists in `validIds` are merged.
 */
function segmentWithMarkers(
	text: string,
	baseSegmenter: Intl.Segmenter,
	validIds: Set<number>,
): Iterable<Intl.SegmentData> {
	// Fast path: no paste markers in the text or no valid IDs.
	if (validIds.size === 0 || !text.includes("[paste #")) {
		return baseSegmenter.segment(text);
	}

	// Segment the text between markers independently. Otherwise an adjacent combining character can
	// join a bracket, causing a segment to straddle the marker and part of the text to be lost.
	const result: Intl.SegmentData[] = [];
	let start = 0;
	const appendText = (end: number) => {
		if (end === start) return;
		for (const seg of baseSegmenter.segment(text.slice(start, end))) {
			// Rebase the segmenter's fresh records without allocating a second object per character.
			seg.index += start;
			seg.input = text;
			result.push(seg);
		}
	};
	for (const match of text.matchAll(PASTE_MARKER_REGEX)) {
		if (!validIds.has(Number(match[1]))) continue;
		appendText(match.index);
		result.push({ segment: match[0], index: match.index, input: text });
		start = match.index + match[0].length;
	}
	if (start === 0) return baseSegmenter.segment(text);
	appendText(text.length);
	return result;
}

/**
 * The grapheme of `text` that contains code unit `index` (undefined outside the text), without segmenting the rest of
 * the text. On the first code unit of a surrogate pair it asks for the second, which is always in the same grapheme:
 * JSC's Segments.containing() returns the previous grapheme joined to the right one for the first (for "b👍" and
 * index 1, "b👍" at 0).
 */
function graphemeAt(text: string, index: number): Intl.SegmentData | undefined {
	const code = text.charCodeAt(index);
	if (code >= 0xd800 && code <= 0xdbff) {
		const next = text.charCodeAt(index + 1);
		if (next >= 0xdc00 && next <= 0xdfff)
			return getGraphemeSegmenter()
				.segment(text)
				.containing(index + 1);
	}
	return getGraphemeSegmenter().segment(text).containing(index);
}

/**
 * Represents a chunk of text for word-wrap layout.
 * Tracks both the text content and its position in the original line.
 */
export interface TextChunk {
	text: string;
	startIndex: number;
	endIndex: number;
}

/**
 * Split a line into word-wrapped chunks.
 * Wraps at word boundaries when possible, falling back to character-level
 * wrapping for words longer than the available width.
 *
 * @param line - The text line to wrap
 * @param maxWidth - Maximum visible width per chunk
 * @param preSegmented - Optional pre-segmented graphemes (e.g. with paste-marker awareness).
 *                       When omitted the default Intl.Segmenter is used.
 * @returns Array of chunks with text and position information
 */
export function wordWrapLine(line: string, maxWidth: number, preSegmented?: Intl.SegmentData[]): TextChunk[] {
	if (!line || maxWidth <= 0) {
		return [{ text: "", startIndex: 0, endIndex: 0 }];
	}

	if (!preSegmented) {
		const standaloneWidth = standaloneTextWidth(line);
		if (canWrapStandalone(line, standaloneWidth, maxWidth)) {
			return wordWrapStandaloneLine(line, maxWidth, standaloneWidth);
		}
	}

	const lineWidth = visibleWidth(line);
	if (lineWidth <= maxWidth) {
		return [{ text: line, startIndex: 0, endIndex: line.length }];
	}

	const chunks: TextChunk[] = [];
	const segments = preSegmented ?? [...getGraphemeSegmenter().segment(line)];

	let currentWidth = 0;
	let chunkStart = 0;

	// Wrap opportunity: the position after the last whitespace before a non-whitespace
	// grapheme, i.e. where a line break is allowed.
	let wrapOppIndex = -1;
	let wrapOppWidth = 0;

	for (let i = 0; i < segments.length; i++) {
		const seg = segments[i]!;
		const grapheme = seg.segment;
		const gWidth = visibleWidth(grapheme);
		const charIndex = seg.index;
		const isWs = !isPasteMarker(grapheme) && isWhitespaceChar(grapheme);

		// Overflow check before advancing.
		if (currentWidth + gWidth > maxWidth) {
			if (wrapOppIndex >= 0 && currentWidth - wrapOppWidth + gWidth <= maxWidth) {
				// Backtrack to last wrap opportunity (the remaining content
				// plus the current grapheme still fits within maxWidth).
				chunks.push({ text: line.slice(chunkStart, wrapOppIndex), startIndex: chunkStart, endIndex: wrapOppIndex });
				chunkStart = wrapOppIndex;
				currentWidth -= wrapOppWidth;
			} else if (chunkStart < charIndex) {
				// No viable wrap opportunity: force-break at current position.
				// This also handles the case where backtracking to a word
				// boundary wouldn't help because the remaining content plus
				// the current grapheme (e.g. a wide character) still exceeds
				// maxWidth.
				chunks.push({ text: line.slice(chunkStart, charIndex), startIndex: chunkStart, endIndex: charIndex });
				chunkStart = charIndex;
				currentWidth = 0;
			}
			wrapOppIndex = -1;
		}

		if (gWidth > maxWidth && preSegmented) {
			// Single atomic segment wider than maxWidth (e.g. paste marker
			// in a narrow terminal). Re-wrap it at grapheme granularity.
			// (Only a pre-segmented line has segments of several graphemes:
			// one grapheme wider than maxWidth, such as a wide character at
			// width 1, cannot be split and stays a chunk of its own.)

			// The segment remains logically atomic for cursor
			// movement / editing — the split is purely visual for word-wrap layout.
			const subChunks = wordWrapLine(grapheme, maxWidth);
			for (let j = 0; j < subChunks.length - 1; j++) {
				const sc = subChunks[j]!;
				chunks.push({ text: sc.text, startIndex: charIndex + sc.startIndex, endIndex: charIndex + sc.endIndex });
			}
			const last = subChunks[subChunks.length - 1]!;
			chunkStart = charIndex + last.startIndex;
			currentWidth = visibleWidth(last.text);
			wrapOppIndex = -1;
			continue;
		}

		// Advance.
		currentWidth += gWidth;

		// Record wrap opportunity: whitespace followed by non-whitespace
		// (multiple spaces join; the break point is after the last space),
		// or at a boundary where either side is CJK (CJK allows breaking
		// between any adjacent characters).
		const next = segments[i + 1];
		if (isWs && next && (isPasteMarker(next.segment) || !isWhitespaceChar(next.segment))) {
			wrapOppIndex = next.index;
			wrapOppWidth = currentWidth;
		} else if (!isWs && next && !isWhitespaceChar(next.segment)) {
			const isCjk = !isPasteMarker(grapheme) && cjkBreakRegex.test(grapheme);
			const nextIsCjk = !isPasteMarker(next.segment) && cjkBreakRegex.test(next.segment);
			if (isCjk || nextIsCjk) {
				wrapOppIndex = next.index;
				wrapOppWidth = currentWidth;
			}
		}
	}

	// Push final chunk.
	chunks.push({ text: line.slice(chunkStart), startIndex: chunkStart, endIndex: line.length });

	return chunks;
}

/**
 * The width of a UTF-16 code unit that is always a grapheme of its own, whatever is beside it, or 0 for any other:
 *
 * - 1: printable ASCII, Latin-1 and Latin Extended letters and signs (not the soft hyphen), typographic punctuation,
 *   arrows and mathematical operators, box drawing, block elements and geometric shapes (the set visibleWidth()
 *   measures without segmenting);
 * - 2: CJK ideographs, kana, Hangul syllables, CJK punctuation and fullwidth forms.
 *
 * Anything that could join one of these into a larger grapheme, such as a combining mark (the kana voicing marks
 * included), a Hangul jamo, a zero-width joiner or a variation selector, is outside the set.
 */
function standaloneCharWidth(code: number): number {
	if (code < 0x3000) {
		return (code >= 0x20 && code <= 0x7e) ||
			(code >= 0xa0 && code <= 0x2ff && code !== 0xad) ||
			(code >= 0x2010 && code <= 0x2027) ||
			(code >= 0x2190 && code <= 0x22ff) ||
			(code >= 0x2500 && code <= 0x25fc)
			? 1
			: 0;
	}
	return code <= 0x3029 ||
		(code >= 0x3041 && code <= 0x3096) ||
		(code >= 0x309d && code <= 0x309f) ||
		(code >= 0x30a1 && code <= 0x30ff) ||
		(code >= 0x3400 && code <= 0x4dbf) ||
		(code >= 0x4e00 && code <= 0x9fff) ||
		(code >= 0xac00 && code <= 0xd7a3) ||
		(code >= 0xff01 && code <= 0xff60) ||
		(code >= 0xffe0 && code <= 0xffe6)
		? 2
		: 0;
}

/** The width of `text` when every character of it is a grapheme of its own (standaloneCharWidth()), else -1. */
function standaloneTextWidth(text: string): number {
	let width = 0;
	for (let i = 0; i < text.length; i++) {
		const charWidth = standaloneCharWidth(text.charCodeAt(i));
		if (charWidth === 0) return -1;
		width += charWidth;
	}
	return width;
}

/**
 * Whether wordWrapStandaloneLine() wraps `line` at `maxWidth`: its characters are graphemes of their own, and none is
 * wider than `maxWidth` (wordWrapLine() splits such a grapheme specially).
 */
function canWrapStandalone(line: string, lineWidth: number, maxWidth: number): boolean {
	return lineWidth >= 0 && (maxWidth >= 2 || lineWidth === line.length);
}

/**
 * visibleWidth() of an editor line: for a line of standalone characters, their widths added up, without segmenting it
 * (visibleWidth() segments any line with a character it does not measure directly, such as CJK, every time).
 */
function editorLineWidth(line: string): number {
	const width = standaloneTextWidth(line);
	return width >= 0 ? width : visibleWidth(line);
}

/**
 * The offset in the visual row `row` of the grapheme drawn at `column` (the row's end when it is shorter), and how many
 * columns into that grapheme `column` is: 1 for the second half of a wide character, else 0.
 */
function positionAtColumn(row: string, column: number): { offset: number; inside: number } {
	// (Standalone characters of width 1 only.)
	if (standaloneTextWidth(row) === row.length) return { offset: Math.min(column, row.length), inside: 0 };
	let start = 0;
	for (const { segment, index } of getGraphemeSegmenter().segment(row)) {
		const end = start + visibleWidth(segment);
		if (column < end) return { offset: index, inside: column - start };
		start = end;
	}
	return { offset: row.length, inside: 0 };
}

/** isWhitespaceChar() for a standalone character, by its code. */
function isStandaloneWhitespace(line: string, i: number, code: number): boolean {
	return code === 0x20 || (code > 0x7e && isWhitespaceChar(line[i]!));
}

/**
 * wordWrapLine() for a line whose characters are graphemes of their own (canWrapStandalone()), without segmenting it:
 * the same greedy algorithm runs on character codes, with each character's width from standaloneCharWidth(). A long
 * prompt line is wrapped again on every keystroke, and segmenting it cost O(line) Intl.Segmenter work per key (0.24 ms
 * at 2,000 characters).
 */
function wordWrapStandaloneLine(line: string, maxWidth: number, lineWidth: number): TextChunk[] {
	const length = line.length;
	if (length === 0 || maxWidth <= 0) {
		return [{ text: "", startIndex: 0, endIndex: 0 }];
	}
	if (lineWidth <= maxWidth) {
		return [{ text: line, startIndex: 0, endIndex: length }];
	}

	const chunks: TextChunk[] = [];
	let currentWidth = 0;
	let chunkStart = 0;
	let wrapOppIndex = -1;
	let wrapOppWidth = 0;
	let code = line.charCodeAt(0);
	let isWs = isStandaloneWhitespace(line, 0, code);

	for (let i = 0; i < length; i++) {
		const charWidth = code < 0x3000 ? 1 : 2;

		// Overflow check before advancing.
		if (currentWidth + charWidth > maxWidth) {
			if (wrapOppIndex >= 0 && currentWidth - wrapOppWidth + charWidth <= maxWidth) {
				chunks.push({ text: line.slice(chunkStart, wrapOppIndex), startIndex: chunkStart, endIndex: wrapOppIndex });
				chunkStart = wrapOppIndex;
				currentWidth -= wrapOppWidth;
			} else if (chunkStart < i) {
				chunks.push({ text: line.slice(chunkStart, i), startIndex: chunkStart, endIndex: i });
				chunkStart = i;
				currentWidth = 0;
			}
			wrapOppIndex = -1;
		}

		currentWidth += charWidth;

		// Wrap opportunity: after whitespace before non-whitespace, or between non-whitespace characters where
		// either is CJK (no ASCII character is).
		if (i + 1 < length) {
			const nextCode = line.charCodeAt(i + 1);
			const nextIsWs = isStandaloneWhitespace(line, i + 1, nextCode);
			if (isWs) {
				if (!nextIsWs) {
					wrapOppIndex = i + 1;
					wrapOppWidth = currentWidth;
				}
			} else if (
				!nextIsWs &&
				(code > 0x7e || nextCode > 0x7e) &&
				(cjkBreakRegex.test(line[i]!) || cjkBreakRegex.test(line[i + 1]!))
			) {
				wrapOppIndex = i + 1;
				wrapOppWidth = currentWidth;
			}
			code = nextCode;
			isWs = nextIsWs;
		}
	}

	chunks.push({ text: line.slice(chunkStart), startIndex: chunkStart, endIndex: length });
	return chunks;
}

// Kitty CSI-u sequences for printable keys, including optional shifted/base codepoints.
interface EditorState {
	lines: string[];
	cursorLine: number;
	cursorCol: number;
}

/** Undo snapshot: editor text state plus the paste registry. */
interface EditorSnapshot {
	state: EditorState;
	pastes: Map<number, string>;
	pasteCounter: number;
}

/**
 * A snapshot that later edits do not change. The lines array and the paste registry are changed in place, so they are
 * copied; the strings in them are immutable and are shared. (A deep clone would copy every paste, megabytes for a pasted
 * log, for each word typed and each character deleted, and keep every copy until the prompt is submitted.)
 */
function cloneEditorSnapshot(snapshot: EditorSnapshot): EditorSnapshot {
	return {
		state: {
			lines: [...snapshot.state.lines],
			cursorLine: snapshot.state.cursorLine,
			cursorCol: snapshot.state.cursorCol,
		},
		pastes: new Map(snapshot.pastes),
		pasteCounter: snapshot.pasteCounter,
	};
}

/** A logical line and how it wraps at one width (Editor.lineChunks()). */
class LineLayout {
	readonly text: string;
	/** Null when the line fits in the width. */
	readonly chunks: TextChunk[] | null;
	constructor(text: string, chunks: TextChunk[] | null) {
		this.text = text;
		this.chunks = chunks;
	}
}

class LayoutLine {
	readonly text: string;
	readonly hasCursor: boolean;
	readonly cursorPos: number;
	constructor(text: string, hasCursor: boolean, cursorPos: number) {
		this.text = text;
		this.hasCursor = hasCursor;
		this.cursorPos = cursorPos;
	}
}

export interface EditorTheme {
	borderColor: (str: string) => string;
	selectList: SelectListTheme;
}

export interface EditorOptions {
	paddingX?: number;
	autocompleteMaxVisible?: number;
}

const SLASH_COMMAND_SELECT_LIST_LAYOUT: SelectListLayoutOptions = {
	minPrimaryColumnWidth: 12,
	maxPrimaryColumnWidth: 32,
};

const ATTACHMENT_AUTOCOMPLETE_DEBOUNCE_MS = 20;
const CANCELLED_AUTOCOMPLETE_WAIT_MS = 250;
const DEFAULT_AUTOCOMPLETE_TRIGGER_CHARACTERS = ["@", "#"];
// Unquoted completions end at whitespace or CJK punctuation; quoted paths may contain either.
const unquotedAutocompleteSuffixRegex = new RegExp(`(?:(?!${autocompleteSeparatorRegex.source}).)*`, "u");
// Trigger tokens may be wrapped in prose, e.g. "(@src/foo" or "`@src/foo".
const autocompleteTokenStartSource = `${autocompleteBoundaryRegex.source}[([{<\`]*`;

function escapeCharacterClass(value: string): string {
	return value.replace(/[\\^$.*+?()[\]{}|-]/g, "\\$&");
}

function buildTriggerPattern(triggerCharacters: string[]): RegExp {
	return new RegExp(
		`${autocompleteTokenStartSource}(?:@"[^"]*|[${triggerCharacters.map(escapeCharacterClass).join("")}]${unquotedAutocompleteSuffixRegex.source})$`,
		"u",
	);
}

function buildDebouncePattern(triggerCharacters: string[]): RegExp {
	const escapedWithoutAt = triggerCharacters.filter((character) => character !== "@").map(escapeCharacterClass);
	return new RegExp(
		`${autocompleteTokenStartSource}(?:@(?:"[^"]*|${unquotedAutocompleteSuffixRegex.source})|[${escapedWithoutAt.join("")}]${unquotedAutocompleteSuffixRegex.source})$`,
		"u",
	);
}

/**
 * A completion item's `trigger` (the `@` of a file search) that the editor removed from the text: the `trigger`
 * itself, its `line` and `col`, the line's text before it, and the token inserted there. The editor puts it back only
 * in the lines it passes to the provider, while the cursor stays in that token.
 */
type RemovedTrigger = { trigger: string; line: number; col: number; before: string; inserted: string };

/**
 * The token an open autocomplete list replaces, as the provider saw it (completionView): its `line`, its `start`, the
 * line's text `before` it, and the token `text` and the provider's `prefix` for it then.
 */
type AutocompleteToken = {
	line: number;
	start: number;
	before: string;
	text: string;
	/** The line after the cursor: typing in the token leaves it as it is, moving the cursor does not. */
	after: string;
	prefix: string;
	items: readonly AutocompleteItem[];
};

// The text from a removed trigger to the cursor while completion continues: an unquoted path or an open quoted one.
const removedTriggerTokenRegex = new RegExp(`^(?:"[^"]*|${unquotedAutocompleteSuffixRegex.source})$`, "u");

function createScrollBorder(direction: "↑" | "↓", hiddenLineCount: number, width: number): string {
	const availableWidth = Math.max(0, width);
	const label = ` ${direction} ${hiddenLineCount} more `;
	const labelWidth = visibleWidth(label);
	if (labelWidth + 2 <= availableWidth) {
		const leftWidth = Math.floor((availableWidth - labelWidth) / 2);
		return "─".repeat(leftWidth) + label + "─".repeat(availableWidth - leftWidth - labelWidth);
	}

	const indicator = `─── ${direction} ${hiddenLineCount} more `;
	const remaining = availableWidth - visibleWidth(indicator);
	if (remaining >= 0) return indicator + "─".repeat(remaining);

	const ellipsis = "...".slice(0, availableWidth);
	const indicatorWidth = availableWidth - visibleWidth(ellipsis);
	return sliceByColumn(indicator, 0, indicatorWidth, true) + ellipsis;
}

export class Editor implements Component, Focusable {
	private state: EditorState = {
		lines: [""],
		cursorLine: 0,
		cursorCol: 0,
	};

	/** Focusable interface - set by TUI when focus changes */
	focused: boolean = false;

	/** The open autocomplete menu receives fullscreen viewport keys, such as PageUp/PageDown. */
	get capturesViewportInput(): boolean {
		return this.autocompleteState !== null;
	}

	protected tui: TUI;
	private theme: EditorTheme;
	private paddingX: number = 0;

	// Store last render geometry for cursor navigation and mouse hit-testing.
	private lastWidth: number = 80;
	private renderedVisibleLineCount = 1;
	private renderedAutocompleteHeight = 0;

	// Vertical scrolling support
	private scrollOffset: number = 0;

	// Border color (can be changed dynamically)
	public borderColor: (str: string) => string;
	/** The unstyled border shared by the top and bottom rows when there is no overflow. */
	private plainBorderWidth?: number;
	private plainBorder = "";

	// Autocomplete support
	private autocompleteProvider?: AutocompleteProvider;
	private autocompleteTriggerCharacters = [...DEFAULT_AUTOCOMPLETE_TRIGGER_CHARACTERS];
	private autocompleteTriggerPattern = buildTriggerPattern(this.autocompleteTriggerCharacters);
	private autocompleteDebouncePattern = buildDebouncePattern(this.autocompleteTriggerCharacters);
	private autocompleteList?: SelectList;
	private autocompleteState: "regular" | "force" | null = null;
	private autocompletePrefix: string = "";
	// The token the open list was computed for, to apply its items to the token as it is now (currentAutocompletePrefix).
	private autocompleteToken?: AutocompleteToken;
	private autocompleteMaxVisible: number = 5;
	private autocompleteAbort?: AbortController;
	private autocompleteDebounceTimer?: ReturnType<typeof setTimeout>;
	private autocompleteRequestTask: Promise<void> = Promise.resolve();
	private autocompleteStartToken: number = 0;
	private autocompleteRequestId: number = 0;
	// The trigger of the last applied completion item, removed from the text (see insertCompletion). completionView
	// forgets it once the token changed; submit, replaced text (setText, history), undo and a new provider forget it at
	// once, since matching text there would revive it where no completion happened.
	private removedTrigger?: RemovedTrigger;

	// Paste tracking for large pastes
	private pastes: Map<number, string> = new Map();
	private pasteCounter: number = 0;

	// Bracketed paste mode buffering
	private pasteBuffer: string = "";
	private isInPaste: boolean = false;

	// Prompt history for up/down navigation
	private history: string[] = [];
	private historyIndex: number = -1; // -1 = not browsing, 0 = most recent, 1 = older, etc.
	private historyDraft: EditorSnapshot | null = null;

	// Kill ring for Emacs-style kill/yank operations
	private killRing = new KillRing();
	private lastAction: "kill" | "yank" | "type-word" | null = null;

	// Character jump mode
	private jumpMode: "forward" | "backward" | null = null;

	// Preferred visual column for vertical cursor movement (sticky column)
	private preferredVisualCol: number | null = null;

	// When the cursor is snapped to the start of an atomic segment, e.g. a
	// paste marker, cursorCol no longer reflects where the cursor would have
	// landed. This field stores the pre-snap cursorCol so that the next
	// vertical move can resolve it to a visual column on whatever VL it belongs
	// to.
	private snappedFromCursorCol: number | null = null;

	// How many columns into the wide character at the cursor the last vertical move was, so that the next one goes on
	// from the same column.
	private columnsIntoCharacter = 0;

	// Undo support
	private undoStack = new UndoStack<EditorSnapshot>(cloneEditorSnapshot);

	public onSubmit?: (text: string) => void;
	public onChange?: (text: string) => void;
	/** Lightweight change notification that avoids joining all lines into a single string on every keystroke. */
	public onTextChange?: () => void;
	public disableSubmit: boolean = false;

	constructor(tui: TUI, theme: EditorTheme, options: EditorOptions = {}) {
		this.tui = tui;
		this.theme = theme;
		this.borderColor = theme.borderColor;
		const paddingX = options.paddingX ?? 0;
		this.paddingX = Number.isFinite(paddingX) ? Math.max(0, Math.floor(paddingX)) : 0;
		const maxVisible = options.autocompleteMaxVisible ?? 5;
		this.autocompleteMaxVisible = Number.isFinite(maxVisible) ? Math.max(3, Math.min(20, Math.floor(maxVisible))) : 5;
	}

	/**
	 * The layout of each logical line, by line index, for one width and one set of paste IDs (a paste marker wraps as
	 * one unit): `chunks` is undefined for a line that fits in the width, else its wrapped chunks. Every frame lays out
	 * the whole text again, and every cursor movement looks at it, and all lines but the edited one are what they
	 * were: measuring every line again for each frame and for each up or down arrow (three times) made a key cost
	 * O(text): 11.5 M instructions per key at 1,000 lines on the M5, against 1.4 M with the cache.
	 */
	private pastesVersion = 0;
	private wrapCache: {
		width: number;
		pastesVersion: number;
		lines: Array<LineLayout | null>;
	} = { width: -1, pastesVersion: -1, lines: [] };

	/** The wrap cache for `width`, emptied when the width or the paste version changed. */
	private wrapCacheFor(width: number): Array<LineLayout | null> {
		const cache = this.wrapCache;
		if (cache.width !== width || cache.pastesVersion !== this.pastesVersion) {
			this.wrapCache = { width, pastesVersion: this.pastesVersion, lines: [] };
		} else if (cache.lines.length > this.state.lines.length) {
			cache.lines.length = this.state.lines.length;
		}
		return this.wrapCache.lines;
	}

	/**
	 * The wrapped chunks of logical line `index` at `width`, from the wrap cache when the line is unchanged; null
	 * when the line fits (editorLineWidth(line) <= width).
	 */
	private lineChunks(cache: Array<LineLayout | null>, index: number, line: string, width: number): TextChunk[] | null {
		const known = index < cache.length ? cache[index] : null;
		if (known instanceof LineLayout && known.text === line) return known.chunks;
		let chunks: TextChunk[] | null = null;
		if (editorLineWidth(line) > width) {
			// A line of standalone characters without paste markers wraps the same from its plain graphemes, which
			// wordWrapStandaloneLine() does without segmenting it.
			const standaloneWidth = this.hasNoPasteMarkers(line) ? standaloneTextWidth(line) : -1;
			chunks = canWrapStandalone(line, standaloneWidth, width)
				? wordWrapStandaloneLine(line, width, standaloneWidth)
				: wordWrapLine(line, width, [...this.segment(line, "grapheme")]);
		}
		while (cache.length <= index) cache.push(null);
		cache[index] = new LineLayout(line, chunks);
		return chunks;
	}

	/**
	 * Which visual line of the cursor's logical line holds the cursor, as findVisualLineAt() picks it among that line's
	 * visual lines, and how many visual lines the logical line has; index -1 when none does (findVisualLineAt() then
	 * answers the last visual line of all).
	 */
	private cursorPlaceInLine(width: number): { index: number; count: number } {
		const line = this.state.lines[this.state.cursorLine] || "";
		const chunks = this.lineChunks(this.wrapCacheFor(width), this.state.cursorLine, line, width);
		const col = this.state.cursorCol;
		if (chunks === null) return { index: col >= 0 && col <= line.length ? 0 : -1, count: 1 };
		for (let i = 0; i < chunks.length; i++) {
			const chunk = chunks[i]!;
			const offset = col - chunk.startIndex;
			const length = chunk.endIndex - chunk.startIndex;
			if (offset >= 0 && (offset < length || (i === chunks.length - 1 && offset === length))) {
				return { index: i, count: chunks.length };
			}
		}
		return { index: -1, count: chunks.length };
	}

	/** Set of currently valid paste IDs, for marker-aware segmentation. */
	private validPasteIds(): Set<number> {
		return new Set(this.pastes.keys());
	}

	/** Segment text with paste-marker awareness, only merging markers with valid IDs. */
	private segment(text: string, mode: "word" | "grapheme"): Iterable<Intl.SegmentData> {
		return segmentWithMarkers(
			text,
			mode === "word" ? getWordSegmenter() : getGraphemeSegmenter(),
			this.validPasteIds(),
		);
	}

	/** Whether this.segment(text, ...) is the plain Intl.Segmenter segmentation (segmentWithMarkers()'s fast path). */
	private hasNoPasteMarkers(text: string): boolean {
		return this.pastes.size === 0 || !text.includes("[paste #");
	}

	/**
	 * The first grapheme of `text`, as [...this.segment(text, "grapheme")][0]. Without paste markers it is looked up
	 * directly rather than by segmenting all of the text, which cost O(line) per keystroke on a long line.
	 */
	private firstGrapheme(text: string): Intl.SegmentData | undefined {
		if (this.hasNoPasteMarkers(text)) return graphemeAt(text, 0);
		return [...this.segment(text, "grapheme")][0];
	}

	/** The last grapheme of `text`, as [...this.segment(text, "grapheme")].at(-1) (see firstGrapheme()). */
	private lastGrapheme(text: string): Intl.SegmentData | undefined {
		if (this.hasNoPasteMarkers(text)) return graphemeAt(text, text.length - 1);
		const graphemes = [...this.segment(text, "grapheme")];
		return graphemes[graphemes.length - 1];
	}

	/** The grapheme of this.segment(text, "grapheme") that contains code unit `index`, if any (see firstGrapheme()). */
	private graphemeContaining(text: string, index: number): Intl.SegmentData | undefined {
		if (index < 0 || index >= text.length) return undefined;
		if (this.hasNoPasteMarkers(text)) {
			const c = text.charCodeAt(index);
			if (c >= 0x20 && c <= 0x7e) {
				const prevOk = index === 0 || (text.charCodeAt(index - 1) >= 0x20 && text.charCodeAt(index - 1) <= 0x7e);
				if (prevOk) {
					if (index + 1 >= text.length) return { segment: text[index]!, index, input: text };
					const next = text.charCodeAt(index + 1);
					if (next >= 0x20 && next <= 0x7e) return { segment: text[index]!, index, input: text };
				}
			}
			return graphemeAt(text, index);
		}
		for (const seg of this.segment(text, "grapheme")) {
			if (seg.index > index) break;
			if (index < seg.index + seg.segment.length) return seg;
		}
		return undefined;
	}

	/** First non-whitespace character in the buffer, or "" when empty/whitespace-only (O(1) without joining lines). */
	getFirstNonWhitespaceChar(): string {
		const lines = this.state.lines;
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i]!;
			for (let j = 0; j < line.length; j++) {
				const c = line.charCodeAt(j);
				if (c > 0x20) {
					const ch = line[j]!;
					if (!/\s/.test(ch)) return ch;
				}
			}
		}
		return "";
	}

	private notifyChange(emptyText = false): void {
		if (this.onTextChange) this.onTextChange();
		if (this.onChange) this.onChange(emptyText ? "" : this.getText());
	}

	getPaddingX(): number {
		return this.paddingX;
	}

	setPaddingX(padding: number): void {
		const newPadding = Number.isFinite(padding) ? Math.max(0, Math.floor(padding)) : 0;
		if (this.paddingX !== newPadding) {
			this.paddingX = newPadding;
			this.tui.requestRender();
		}
	}

	getAutocompleteMaxVisible(): number {
		return this.autocompleteMaxVisible;
	}

	setAutocompleteMaxVisible(maxVisible: number): void {
		const newMaxVisible = Number.isFinite(maxVisible) ? Math.max(3, Math.min(20, Math.floor(maxVisible))) : 5;
		if (this.autocompleteMaxVisible !== newMaxVisible) {
			this.autocompleteMaxVisible = newMaxVisible;
			this.tui.requestRender();
		}
	}

	setAutocompleteProvider(provider: AutocompleteProvider): void {
		this.cancelAutocomplete();
		this.removedTrigger = undefined;
		this.autocompleteProvider = provider;
		this.setAutocompleteTriggerCharacters(provider.triggerCharacters ?? []);
	}

	/**
	 * Add a prompt to history for up/down arrow navigation.
	 * A prompt already in history moves to the most recent position instead of being added twice.
	 */
	addToHistory(text: string): void {
		const trimmed = text.trim();
		if (!trimmed) return;
		// Callers re-add prompts when re-rendering a session (tree navigation, fork, resume).
		const existing = this.history.indexOf(trimmed);
		if (existing !== -1) this.history.splice(existing, 1);
		this.history.unshift(trimmed);
		// Limit history size
		if (this.history.length > 100) {
			this.history.pop();
		}
	}

	private isEditorEmpty(): boolean {
		return this.state.lines.length === 1 && this.state.lines[0] === "";
	}

	// Both look at the cursor's line only (cursorPlaceInLine()); the whole visual line map only in the case it does not
	// settle (a cursor past the end of its line).
	private isOnFirstVisualLine(): boolean {
		const place = this.cursorPlaceInLine(this.lastWidth);
		if (place.index >= 0) return this.state.cursorLine === 0 && place.index === 0;
		const visualLines = this.buildVisualLineMap(this.lastWidth);
		return this.findCurrentVisualLine(visualLines) === 0;
	}

	private isOnLastVisualLine(): boolean {
		const place = this.cursorPlaceInLine(this.lastWidth);
		if (place.index >= 0)
			return this.state.cursorLine === this.state.lines.length - 1 && place.index === place.count - 1;
		const visualLines = this.buildVisualLineMap(this.lastWidth);
		return this.findCurrentVisualLine(visualLines) === visualLines.length - 1;
	}

	private navigateHistory(direction: 1 | -1): void {
		this.lastAction = null;
		if (this.history.length === 0) return;

		const newIndex = this.historyIndex - direction; // Up(-1) increases index, Down(1) decreases
		if (newIndex < -1 || newIndex >= this.history.length) return;

		// Capture state when first entering history browsing mode
		if (this.historyIndex === -1 && newIndex >= 0) {
			this.pushUndoSnapshot();
			this.historyDraft = cloneEditorSnapshot(this.snapshot());
		}

		this.historyIndex = newIndex;

		if (this.historyIndex === -1) {
			const draft = this.historyDraft;
			this.historyDraft = null;
			if (draft) {
				this.state = draft.state;
				this.setPastes(draft.pastes, draft.pasteCounter);
				this.preferredVisualCol = null;
				this.snappedFromCursorCol = null;
				this.columnsIntoCharacter = 0;
				this.scrollOffset = 0;
				this.notifyChange();
			} else {
				this.setTextInternal("");
			}
		} else {
			this.setTextInternal(this.history[this.historyIndex] || "", direction === -1 ? "start" : "end");
		}
	}

	private exitHistoryBrowsing(): void {
		this.historyIndex = -1;
		this.historyDraft = null;
	}

	/** Internal setText that doesn't reset history state - used by navigateHistory */
	private setTextInternal(text: string, cursorPlacement: "start" | "end" = "end"): void {
		// Replaced text did not come from the completion that removed a trigger (see removedTrigger).
		this.removedTrigger = undefined;
		const lines = text.split("\n");
		this.state.lines = lines.length === 0 ? [""] : lines;
		this.setPastes(new Map(), 0);
		this.state.cursorLine = cursorPlacement === "start" ? 0 : this.state.lines.length - 1;
		this.setCursorCol(cursorPlacement === "start" ? 0 : this.state.lines[this.state.cursorLine]?.length || 0);
		// Reset scroll - render() will adjust to show cursor
		this.scrollOffset = 0;

		this.notifyChange();
	}

	invalidate(): void {
		this.renderedText = undefined;
	}

	protected renderTopBorder(width: number, hiddenLineCount: number): string {
		const border = hiddenLineCount > 0 ? createScrollBorder("↑", hiddenLineCount, width) : this.plainBorderFor(width);
		return this.borderColor(border);
	}

	protected renderBottomBorder(width: number, hiddenLineCount: number): string {
		const border = hiddenLineCount > 0 ? createScrollBorder("↓", hiddenLineCount, width) : this.plainBorderFor(width);
		return this.borderColor(border);
	}

	private plainBorderFor(width: number): string {
		if (this.plainBorderWidth !== width) {
			this.plainBorder = "─".repeat(width);
			this.plainBorderWidth = width;
		}
		return this.plainBorder;
	}

	/**
	 * The text lines (between the borders) render() drew last without an autocomplete list, and everything they were drawn
	 * from: the editor's text, cursor and scroll position, width, padding, focus, the terminal's height and the paste IDs.
	 * While a reply streams in, the editor is drawn on every frame and nothing of this changes: its lines are kept, and only
	 * the borders, whose colors and status the editor does not own, are drawn again.
	 */
	private renderedText?: {
		width: number;
		layoutWidth: number;
		paddingX: number;
		terminalRows: number;
		focused: boolean;
		pastesVersion: number;
		lines: readonly string[];
		cursorLine: number;
		cursorCol: number;
		/** The scroll position the lines were drawn at: render() adjusts it, and it is what it was set to then. */
		scrollOffset: number;
		visibleLineCount: number;
		linesBelow: number;
		textLines: readonly string[];
		/** The lines render() returned, with the borders they were returned with. */
		result: readonly string[];
	};

	/** Whether the text lines in `known` are what render() would draw now (renderedText). */
	private isRenderedText(known: NonNullable<Editor["renderedText"]>, width: number, terminalRows: number): boolean {
		const lines = this.state.lines;
		if (
			known.width !== width ||
			known.paddingX !== this.paddingX ||
			known.terminalRows !== terminalRows ||
			known.focused !== this.focused ||
			known.pastesVersion !== this.pastesVersion ||
			known.cursorLine !== this.state.cursorLine ||
			known.cursorCol !== this.state.cursorCol ||
			known.scrollOffset !== this.scrollOffset ||
			known.lines.length !== lines.length
		) {
			return false;
		}
		for (let i = 0; i < lines.length; i++) {
			if (known.lines[i] !== lines[i]) return false;
		}
		return true;
	}

	render(width: number): string[] {
		return this.renderShared(width).slice();
	}

	private paddingFor(width: number): number {
		// A wide grapheme needs two columns. The end cursor can use the first column of the right padding.
		return Math.min(this.paddingX, Math.max(0, Math.floor((width - 2) / 2)));
	}

	renderShared(width: number): readonly string[] {
		const terminalRows = this.tui.terminal.rows;
		const showAutocomplete = Boolean(this.autocompleteState && this.autocompleteList);
		const known = this.renderedText;
		if (!showAutocomplete && known !== undefined) {
			if (this.isRenderedText(known, width, terminalRows)) {
				this.lastWidth = known.layoutWidth;
				this.renderedVisibleLineCount = known.visibleLineCount;
				this.renderedAutocompleteHeight = 0;
				const samePlainBorder =
					this.scrollOffset === 0 &&
					known.linesBelow === 0 &&
					this.renderTopBorder === Editor.prototype.renderTopBorder &&
					this.renderBottomBorder === Editor.prototype.renderBottomBorder;
				const top = this.renderTopBorder(width, this.scrollOffset);
				const bottom = samePlainBorder ? top : this.renderBottomBorder(width, known.linesBelow);
				const result = known.result;
				if (top === result[0] && bottom === result[result.length - 1]) {
					return result;
				}
				const lines = [top, ...known.textLines, bottom];
				known.result = lines;
				return lines;
			}
		}
		this.renderedText = undefined;

		const paddingX = this.paddingFor(width);
		const contentWidth = Math.max(1, width - paddingX * 2);

		// Layout width: with padding the cursor can overflow into it,
		// without padding we reserve 1 column for the cursor.
		const layoutWidth = Math.max(1, contentWidth - (paddingX ? 0 : 1));
		this.lastWidth = layoutWidth;

		// Calculate max visible lines: 30% of terminal height, minimum 5 lines
		const maxVisibleLines = Math.max(5, Math.floor(terminalRows * 0.3));

		// On large buffers (when layoutText has not been overridden/spied on), materialize only the visible window
		// instead of allocating LayoutLine objects for every off-screen logical line.
		let layoutLines: LayoutLine[];
		let totalVisualLines: number;
		let visibleStart: number;
		let visibleEnd: number;
		if (this.state.lines.length > 32 && this.layoutText === Editor.prototype.layoutText) {
			const win = this.layoutVisibleWindow(layoutWidth, maxVisibleLines);
			layoutLines = win.visibleLines;
			totalVisualLines = win.totalVisualLines;
			visibleStart = win.visibleStart;
			visibleEnd = win.visibleEnd;
		} else {
			const allLayoutLines = this.layoutText(layoutWidth);
			totalVisualLines = allLayoutLines.length;
			let cursorLineIndex = 0;
			for (let i = 0; i < allLayoutLines.length; i++) {
				if (allLayoutLines[i]!.hasCursor) {
					cursorLineIndex = i;
					break;
				}
			}
			if (cursorLineIndex < this.scrollOffset) {
				this.scrollOffset = cursorLineIndex;
			} else if (cursorLineIndex >= this.scrollOffset + maxVisibleLines) {
				this.scrollOffset = cursorLineIndex - maxVisibleLines + 1;
			}
			const maxScrollOffset = Math.max(0, totalVisualLines - maxVisibleLines);
			this.scrollOffset = Math.max(0, Math.min(this.scrollOffset, maxScrollOffset));
			visibleStart = this.scrollOffset;
			visibleEnd = Math.min(totalVisualLines, visibleStart + maxVisibleLines);
			layoutLines = allLayoutLines.slice(visibleStart, visibleEnd);
		}
		const visibleCount = visibleEnd - visibleStart;
		this.renderedVisibleLineCount = visibleCount;

		const result: string[] = [];
		const leftPadding = " ".repeat(paddingX);
		const rightPadding = leftPadding;

		// Render top border (with scroll indicator if scrolled down)
		const topBorder = this.renderTopBorder(width, this.scrollOffset);
		result.push(topBorder);

		// Render each visible layout line
		// Emit hardware cursor marker when focused so TUI can position the
		// hardware cursor for IME candidate-window placement even while
		// autocomplete (e.g. slash-command menu) is visible.
		const emitCursorMarker = this.focused;

		for (let idx = 0; idx < layoutLines.length; idx++) {
			const layoutLine = layoutLines[idx]!;
			let displayText = layoutLine.text;
			let lineVisibleWidth = visibleWidth(layoutLine.text);
			let cursorInPadding = false;

			// Add cursor if this line has it
			if (layoutLine.hasCursor && layoutLine.cursorPos >= 0) {
				const before = displayText.slice(0, layoutLine.cursorPos);
				const after = displayText.slice(layoutLine.cursorPos);

				// Hardware cursor marker (zero-width, emitted before fake cursor for IME positioning)
				const marker = emitCursorMarker ? CURSOR_MARKER : "";

				if (after.length > 0) {
					// Cursor is on a character (grapheme) - replace it with highlighted version
					// Get the first grapheme from 'after'
					const firstGrapheme = this.firstGrapheme(after)?.segment || "";
					const restAfter = after.slice(firstGrapheme.length);
					const cursor = renderFakeCursor(firstGrapheme);
					displayText = before + marker + cursor + restAfter;
					// lineVisibleWidth stays the same - we're replacing, not adding
				} else {
					// Cursor is at the end - add highlighted space
					const cursor = renderFakeCursor(" ");
					displayText = before + marker + cursor;
					lineVisibleWidth = lineVisibleWidth + 1;
					// If cursor overflows content width into the padding, flag it
					if (lineVisibleWidth > contentWidth && paddingX > 0) {
						cursorInPadding = true;
					}
				}
			}

			// Calculate padding based on actual visible width
			const padding = " ".repeat(Math.max(0, contentWidth - lineVisibleWidth));
			const lineRightPadding = cursorInPadding ? rightPadding.slice(1) : rightPadding;

			// Render the line (no side borders, just horizontal lines above and below)
			result.push(`${leftPadding}${displayText}${padding}${lineRightPadding}`);
		}

		// Render bottom border (with scroll indicator if more content below)
		const linesBelow = totalVisualLines - visibleEnd;
		const samePlainBorder =
			this.scrollOffset === 0 &&
			linesBelow === 0 &&
			this.renderTopBorder === Editor.prototype.renderTopBorder &&
			this.renderBottomBorder === Editor.prototype.renderBottomBorder;
		result.push(samePlainBorder ? topBorder : this.renderBottomBorder(width, linesBelow));

		if (!showAutocomplete) {
			this.renderedText = {
				width,
				layoutWidth,
				paddingX: this.paddingX,
				terminalRows,
				focused: this.focused,
				pastesVersion: this.pastesVersion,
				lines: this.state.lines.slice(),
				cursorLine: this.state.cursorLine,
				cursorCol: this.state.cursorCol,
				scrollOffset: this.scrollOffset,
				visibleLineCount: visibleCount,
				linesBelow,
				textLines: result.slice(1, -1),
				result: result.slice(),
			};
		}

		// Add autocomplete list if active
		this.renderedAutocompleteHeight = 0;
		if (this.autocompleteState && this.autocompleteList) {
			const autocompleteResult = this.autocompleteList.render(contentWidth);
			this.renderedAutocompleteHeight = autocompleteResult.length;
			for (const line of autocompleteResult) {
				const lineWidth = visibleWidth(line);
				const linePadding = " ".repeat(Math.max(0, contentWidth - lineWidth));
				result.push(`${leftPadding}${line}${linePadding}${rightPadding}`);
			}
		}

		return result;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const autocompleteStartRow = this.renderedVisibleLineCount + 2;
		if (
			this.autocompleteState &&
			this.autocompleteList &&
			event.y >= autocompleteStartRow &&
			event.y < autocompleteStartRow + this.renderedAutocompleteHeight
		) {
			const paddingX = this.paddingFor(event.width);
			const contentWidth = Math.max(1, event.width - paddingX * 2);
			const result = this.autocompleteList.handleMouse?.({
				...event,
				x: event.x - paddingX,
				y: event.y - autocompleteStartRow,
				width: contentWidth,
				height: this.renderedAutocompleteHeight,
			});
			return result ? { ...result, focus: true } : undefined;
		}

		// Leave press/drag/release unhandled so the renderer's screen-level text
		// selection can run over the editor rows (drag to select, release to copy).
		// The renderer synthesizes a click when press and release land on the same
		// cell without movement, which is the gesture that positions the cursor.
		if (event.type !== "click" || event.button !== "left") return undefined;
		if (event.y <= 0 || event.y > this.renderedVisibleLineCount) return { handled: true, focus: true };

		const visualLines = this.buildVisualLineMap(this.lastWidth);
		const visualLineIndex = this.scrollOffset + event.y - 1;
		const visualLine = visualLines[visualLineIndex];
		if (!visualLine) return { handled: true, focus: true };
		const logicalLine = this.state.lines[visualLine.logicalLine] ?? "";
		const chunkEnd = visualLine.startCol + visualLine.length;
		const chunk = logicalLine.slice(visualLine.startCol, chunkEnd);
		const paddingX = this.paddingFor(event.width);
		const targetColumn = Math.max(0, event.x - paddingX);
		let visibleColumn = 0;
		let targetIndex = chunk.length;
		let lastGraphemeIndex = 0;
		for (const grapheme of this.segment(chunk, "grapheme")) {
			const nextColumn = visibleColumn + visibleWidth(grapheme.segment);
			lastGraphemeIndex = grapheme.index;
			if (targetColumn < nextColumn) {
				targetIndex = grapheme.index;
				break;
			}
			visibleColumn = nextColumn;
		}
		const isLastSegment =
			visualLineIndex === visualLines.length - 1 ||
			visualLines[visualLineIndex + 1]?.logicalLine !== visualLine.logicalLine;
		if (!isLastSegment && targetIndex === chunk.length && chunk.length > 0) targetIndex = lastGraphemeIndex;

		this.state.cursorLine = visualLine.logicalLine;
		// (The rows of a wrapped marker are parts of it.)
		const clickedCol = visualLine.startCol + targetIndex;
		this.setCursorCol(this.pasteMarkerAround(logicalLine, clickedCol)?.start ?? clickedCol);
		this.lastAction = null;
		this.exitHistoryBrowsing();
		if (this.autocompleteState) this.updateAutocomplete();
		return { handled: true, focus: true };
	}

	handleInput(data: string): void {
		if (!this.autocompleteState) {
			this.handleEditorInput(data);
			return;
		}

		// Refresh an open menu after the whole edit, including undo, kill/yank, jumps and word movement.
		// Some of those keys move the cursor several times while computing the edit.
		const { cursorLine, cursorCol, lines } = this.state;
		const line = lines[cursorLine];
		const requests = this.autocompleteStartToken;
		this.handleEditorInput(data);
		// insertCharacter() has already refreshed or closed the menu.
		if (this.autocompleteStartToken !== requests) return;
		if (
			this.state.cursorLine !== cursorLine ||
			this.state.cursorCol !== cursorCol ||
			this.state.lines[cursorLine] !== line
		) {
			this.updateAutocomplete();
		}
	}

	private handleEditorInput(data: string): void {
		const kb = getKeybindings();

		// Handle character jump mode (awaiting next character to jump to)
		if (this.jumpMode !== null) {
			// Cancel if the hotkey is pressed again
			if (kb.matches(data, "tui.editor.jumpForward") || kb.matches(data, "tui.editor.jumpBackward")) {
				this.jumpMode = null;
				return;
			}

			const printable = decodePrintableKey(data) ?? (data.charCodeAt(0) >= 32 ? data : undefined);
			if (printable !== undefined) {
				// Printable character - perform the jump
				const direction = this.jumpMode;
				this.jumpMode = null;
				this.jumpToChar(printable, direction);
				return;
			}

			// Control character - cancel and fall through to normal handling
			this.jumpMode = null;
		}

		// Handle bracketed paste mode
		if (data.includes("\x1b[200~")) {
			this.isInPaste = true;
			this.pasteBuffer = "";
			data = data.replace("\x1b[200~", "");
		}

		if (this.isInPaste) {
			this.pasteBuffer += data;
			const endIndex = this.pasteBuffer.indexOf("\x1b[201~");
			if (endIndex !== -1) {
				const pasteContent = this.pasteBuffer.substring(0, endIndex);
				if (pasteContent.length > 0) {
					this.handlePaste(pasteContent);
				}
				this.isInPaste = false;
				const remaining = this.pasteBuffer.substring(endIndex + 6);
				this.pasteBuffer = "";
				if (remaining.length > 0) {
					this.handleInput(remaining);
				}
				return;
			}
			// If a bracketed paste end marker was lost, let Ctrl+C abort the stuck paste instead of wedging the editor.
			if (data.includes("\x03")) {
				this.isInPaste = false;
				this.pasteBuffer = "";
			} else {
				return;
			}
		}

		// Ctrl+C - let parent handle (exit/clear)
		if (kb.matches(data, "tui.input.copy")) {
			return;
		}

		// Undo
		if (kb.matches(data, "tui.editor.undo")) {
			this.undo();
			return;
		}

		// Handle autocomplete mode
		if (this.autocompleteState && this.autocompleteList) {
			if (kb.matches(data, "tui.select.cancel")) {
				this.cancelAutocomplete();
				return;
			}

			if (
				kb.matches(data, "tui.select.up") ||
				kb.matches(data, "tui.select.down") ||
				kb.matches(data, "tui.select.pageUp") ||
				kb.matches(data, "tui.select.pageDown")
			) {
				this.autocompleteList.handleInput(data);
				return;
			}

			if (kb.matches(data, "tui.input.tab")) {
				if (this.applySelectedCompletion() === "applied") this.notifyChange();
				return;
			}

			if (kb.matches(data, "tui.select.confirm")) {
				if (this.confirmAutocomplete() === "applied") {
					return;
				}
				// "submit" or "none": fall through to submit
			}
		}

		// Tab - trigger completion
		if (kb.matches(data, "tui.input.tab") && !this.autocompleteState) {
			this.handleTabCompletion();
			return;
		}

		// Deletion actions
		if (kb.matches(data, "tui.editor.deleteToLineEnd")) {
			this.deleteToEndOfLine();
			return;
		}
		if (kb.matches(data, "tui.editor.deleteToLineStart")) {
			this.deleteToStartOfLine();
			return;
		}
		if (kb.matches(data, "tui.editor.deleteWordBackward")) {
			this.deleteWordBackwards();
			return;
		}
		if (kb.matches(data, "tui.editor.deleteWordForward")) {
			this.deleteWordForward();
			return;
		}
		if (kb.matches(data, "tui.editor.deleteCharBackward")) {
			this.handleBackspace();
			return;
		}
		if (kb.matches(data, "tui.editor.deleteCharForward")) {
			this.handleForwardDelete();
			return;
		}

		// Kill ring actions
		if (kb.matches(data, "tui.editor.yank")) {
			this.yank();
			return;
		}
		if (kb.matches(data, "tui.editor.yankPop")) {
			this.yankPop();
			return;
		}

		// Dedicated history actions always browse entries instead of moving the cursor.
		if (kb.matches(data, "tui.editor.historyPrevious")) {
			this.cancelAutocomplete();
			this.navigateHistory(-1);
			return;
		}
		if (kb.matches(data, "tui.editor.historyNext")) {
			this.cancelAutocomplete();
			this.navigateHistory(1);
			return;
		}

		// Cursor movement actions
		if (kb.matches(data, "tui.editor.cursorLineStart")) {
			this.moveToLineStart();
			return;
		}
		if (kb.matches(data, "tui.editor.cursorLineEnd")) {
			this.moveToLineEnd();
			return;
		}
		if (kb.matches(data, "tui.editor.cursorWordLeft")) {
			this.moveWordBackwards();
			return;
		}
		if (kb.matches(data, "tui.editor.cursorWordRight")) {
			this.moveWordForwards();
			return;
		}

		// New line
		if (
			kb.matches(data, "tui.input.newLine") ||
			(((data.charCodeAt(0) === 10 && data.length > 1) ||
				data === "\x1b\r" ||
				data === "\x1b[13;2~" ||
				(data.length > 1 && data.includes("\x1b") && data.includes("\r")) ||
				(data === "\n" && data.length === 1)) &&
				!this.isConfiguredSubmitKey(data, kb))
		) {
			if (this.shouldSubmitOnBackslashEnter(data, kb)) {
				this.handleBackspace();
				this.submitValue();
				return;
			}
			this.addNewLine();
			return;
		}

		// Submit (Enter)
		if (kb.matches(data, "tui.input.submit")) {
			if (this.disableSubmit) return;

			// Workaround for terminals without Shift+Enter support:
			// If char before cursor is \, delete it and insert newline instead of submitting.
			const currentLine = this.state.lines[this.state.cursorLine] || "";
			if (this.state.cursorCol > 0 && currentLine[this.state.cursorCol - 1] === "\\") {
				this.handleBackspace();
				this.addNewLine();
				return;
			}

			this.submitValue();
			return;
		}

		// Arrow key navigation (with history support)
		if (kb.matches(data, "tui.editor.cursorUp")) {
			if (
				this.isOnFirstVisualLine() &&
				(this.isEditorEmpty() || this.historyIndex > -1 || this.state.cursorCol === 0)
			) {
				this.navigateHistory(-1);
			} else if (this.isOnFirstVisualLine()) {
				// Already at top - jump to start of line
				this.moveToLineStart();
			} else {
				this.moveCursor(-1, 0);
			}
			return;
		}
		if (kb.matches(data, "tui.editor.cursorDown")) {
			if (this.historyIndex > -1 && this.isOnLastVisualLine()) {
				this.navigateHistory(1);
			} else if (this.isOnLastVisualLine()) {
				// Already at bottom - jump to end of line
				this.moveToLineEnd();
			} else {
				this.moveCursor(1, 0);
			}
			return;
		}
		if (kb.matches(data, "tui.editor.cursorRight")) {
			this.moveCursor(0, 1);
			return;
		}
		if (kb.matches(data, "tui.editor.cursorLeft")) {
			this.moveCursor(0, -1);
			return;
		}

		// Page up/down - scroll by page and move cursor
		if (kb.matches(data, "tui.editor.pageUp")) {
			this.pageScroll(-1);
			return;
		}
		if (kb.matches(data, "tui.editor.pageDown")) {
			this.pageScroll(1);
			return;
		}

		// Character jump mode triggers
		if (kb.matches(data, "tui.editor.jumpForward")) {
			this.jumpMode = "forward";
			return;
		}
		if (kb.matches(data, "tui.editor.jumpBackward")) {
			this.jumpMode = "backward";
			return;
		}

		// Shift+Space - insert regular space
		if (matchesKey(data, "shift+space")) {
			this.insertCharacter(" ");
			return;
		}

		const printable = decodePrintableKey(data);
		if (printable !== undefined) {
			this.insertCharacter(printable);
			return;
		}

		// Regular characters
		if (data.charCodeAt(0) >= 32) {
			this.insertCharacter(data);
		}
	}

	/**
	 * Compute total visual lines, update `this.scrollOffset` to keep the cursor visible, and materialize ONLY
	 * the visible window's `LayoutLine` objects (avoiding O(N) object allocation on large multi-hundred-line buffers).
	 */
	private layoutVisibleWindow(
		contentWidth: number,
		maxVisibleLines: number,
	): { visibleLines: LayoutLine[]; totalVisualLines: number; visibleStart: number; visibleEnd: number } {
		const lines = this.state.lines;
		if (lines.length === 0 || (lines.length === 1 && lines[0] === "")) {
			this.scrollOffset = 0;
			return {
				visibleLines: [new LayoutLine("", true, 0)],
				totalVisualLines: 1,
				visibleStart: 0,
				visibleEnd: 1,
			};
		}

		const wrapCache = this.wrapCacheFor(contentWidth);
		const cursorLine = this.state.cursorLine;
		// (Moving through a paste marker wider than the editor can leave the column below 0: drawn at the line's start.)
		const cursorPos = Math.max(0, this.state.cursorCol);
		let totalVisualLines = 0;
		let cursorLineIndex = 0;
		let foundCursor = false;

		// Pass 1: count visual lines per logical line (no LayoutLine allocations).
		const lineCounts = new Array<number>(lines.length);
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i] || "";
			const chunks = this.lineChunks(wrapCache, i, line, contentWidth);
			if (chunks === null) {
				if (i === cursorLine) {
					cursorLineIndex = totalVisualLines;
					foundCursor = true;
				}
				lineCounts[i] = 1;
				totalVisualLines++;
			} else {
				const count = chunks.length;
				if (i === cursorLine && !foundCursor) {
					for (let c = 0; c < count; c++) {
						const chunk = chunks[c]!;
						const isLast = c === count - 1;
						if (
							isLast
								? cursorPos >= chunk.startIndex
								: cursorPos >= chunk.startIndex && cursorPos < chunk.endIndex
						) {
							cursorLineIndex = totalVisualLines + c;
							foundCursor = true;
							break;
						}
					}
				}
				lineCounts[i] = count;
				totalVisualLines += count;
			}
		}

		if (cursorLineIndex < this.scrollOffset) {
			this.scrollOffset = cursorLineIndex;
		} else if (cursorLineIndex >= this.scrollOffset + maxVisibleLines) {
			this.scrollOffset = cursorLineIndex - maxVisibleLines + 1;
		}
		const maxScrollOffset = Math.max(0, totalVisualLines - maxVisibleLines);
		this.scrollOffset = Math.max(0, Math.min(this.scrollOffset, maxScrollOffset));

		const visibleStart = this.scrollOffset;
		const visibleEnd = Math.min(totalVisualLines, visibleStart + maxVisibleLines);
		const visibleLines: LayoutLine[] = [];

		// Pass 2: materialize ONLY the visible window [visibleStart, visibleEnd).
		let visualIdx = 0;
		for (let i = 0; i < lines.length && visualIdx < visibleEnd; i++) {
			const count = lineCounts[i]!;
			const lineEnd = visualIdx + count;
			if (lineEnd <= visibleStart) {
				visualIdx = lineEnd;
				continue;
			}
			const line = lines[i] || "";
			const isCurrentLine = i === cursorLine;
			const chunks = this.lineChunks(wrapCache, i, line, contentWidth);
			if (chunks === null) {
				visibleLines.push(isCurrentLine ? new LayoutLine(line, true, cursorPos) : new LayoutLine(line, false, -1));
			} else {
				const fromChunk = Math.max(0, visibleStart - visualIdx);
				const toChunk = Math.min(chunks.length, visibleEnd - visualIdx);
				for (let chunkIndex = fromChunk; chunkIndex < toChunk; chunkIndex++) {
					const chunk = chunks[chunkIndex];
					if (!chunk) continue;
					const isLastChunk = chunkIndex === chunks.length - 1;
					let hasCursorInChunk = false;
					let adjustedCursorPos = 0;
					if (isCurrentLine) {
						if (isLastChunk) {
							hasCursorInChunk = cursorPos >= chunk.startIndex;
							adjustedCursorPos = cursorPos - chunk.startIndex;
						} else {
							hasCursorInChunk = cursorPos >= chunk.startIndex && cursorPos < chunk.endIndex;
							if (hasCursorInChunk) {
								adjustedCursorPos = cursorPos - chunk.startIndex;
								if (adjustedCursorPos > chunk.text.length) {
									adjustedCursorPos = chunk.text.length;
								}
							}
						}
					}
					visibleLines.push(
						hasCursorInChunk
							? new LayoutLine(chunk.text, true, adjustedCursorPos)
							: new LayoutLine(chunk.text, false, -1),
					);
				}
			}
			visualIdx = lineEnd;
		}

		return { visibleLines, totalVisualLines, visibleStart, visibleEnd };
	}

	private layoutText(contentWidth: number): LayoutLine[] {
		const layoutLines: LayoutLine[] = [];

		if (this.state.lines.length === 0 || (this.state.lines.length === 1 && this.state.lines[0] === "")) {
			// Empty editor
			layoutLines.push(new LayoutLine("", true, 0));
			return layoutLines;
		}

		// Process each logical line
		const wrapCache = this.wrapCacheFor(contentWidth);
		// (Below 0: see layoutVisibleWindow().)
		const cursorPos = Math.max(0, this.state.cursorCol);
		for (let i = 0; i < this.state.lines.length; i++) {
			const line = this.state.lines[i] || "";
			const isCurrentLine = i === this.state.cursorLine;
			const chunks = this.lineChunks(wrapCache, i, line, contentWidth);

			if (chunks === null) {
				// Line fits in one layout line
				if (isCurrentLine) {
					layoutLines.push(new LayoutLine(line, true, cursorPos));
				} else {
					layoutLines.push(new LayoutLine(line, false, -1));
				}
			} else {
				// Line needs wrapping - use word-aware wrapping
				for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
					const chunk = chunks[chunkIndex];
					if (!chunk) continue;

					const isLastChunk = chunkIndex === chunks.length - 1;

					// Determine if cursor is in this chunk
					// For word-wrapped chunks, we need to handle the case where
					// cursor might be in trimmed whitespace at end of chunk
					let hasCursorInChunk = false;
					let adjustedCursorPos = 0;

					if (isCurrentLine) {
						if (isLastChunk) {
							// Last chunk: cursor belongs here if >= startIndex
							hasCursorInChunk = cursorPos >= chunk.startIndex;
							adjustedCursorPos = cursorPos - chunk.startIndex;
						} else {
							// Non-last chunk: cursor belongs here if in range [startIndex, endIndex)
							// But we need to handle the visual position in the trimmed text
							hasCursorInChunk = cursorPos >= chunk.startIndex && cursorPos < chunk.endIndex;
							if (hasCursorInChunk) {
								adjustedCursorPos = cursorPos - chunk.startIndex;
								// Clamp to text length (in case cursor was in trimmed whitespace)
								if (adjustedCursorPos > chunk.text.length) {
									adjustedCursorPos = chunk.text.length;
								}
							}
						}
					}

					if (hasCursorInChunk) {
						layoutLines.push(new LayoutLine(chunk.text, true, adjustedCursorPos));
					} else {
						layoutLines.push(new LayoutLine(chunk.text, false, -1));
					}
				}
			}
		}

		return layoutLines;
	}

	getText(): string {
		return this.state.lines.join("\n");
	}

	/** Literal marker numbers in the incoming draft and the kill ring must never become new paste references. */
	private literalPasteIds(pastes: Map<number, string>): Set<number> {
		const ids = new Set<number>();
		const collect = (text: string, registry: Map<number, string>) => {
			if (!text.includes("[paste #")) return;
			for (const match of text.matchAll(PASTE_MARKER_REGEX)) {
				const id = Number(match[1]);
				if (!registry.has(id)) ids.add(id);
			}
		};
		for (const line of this.state.lines) collect(line, pastes);
		for (const entry of this.killRing) collect(entry, this.pastes);
		return ids;
	}

	private nextPasteId(reserved: Set<number>): number {
		do this.pasteCounter++;
		while (reserved.has(this.pasteCounter));
		return this.pasteCounter;
	}

	/** Move pastes into free numbers in order. A number can gain or lose a digit before the cursor. */
	private renumberDraftPastes(replacements: Map<number, number>): void {
		if (replacements.size === 0) return;
		for (const [id, replacement] of replacements) {
			this.pastes.set(replacement, this.pastes.get(id)!);
			this.pastes.delete(id);
		}
		const renumber = (text: string) =>
			text.replace(PASTE_MARKER_REGEX, (marker, idGroup, suffixGroup) => {
				const id = replacements.get(Number(idGroup));
				return id === undefined ? marker : `[paste #${id}${suffixGroup ?? ""}]`;
			});
		const before = this.state.lines[this.state.cursorLine]!.slice(0, this.state.cursorCol);
		this.state.lines = this.state.lines.map(renumber);
		this.setCursorCol(renumber(before).length);
	}

	/**
	 * Replaces the registry, but for the pastes the kill ring has markers of: yanked, those stand for what was killed. A
	 * marker whose number is another paste's in `pastes` gets the number its own paste has there, or a new one.
	 */
	private setPastes(pastes: Map<number, string>, counter: number): void {
		const previous = this.pastes;
		const reserved =
			this.killRing.length && (previous.size || pastes.size) ? this.literalPasteIds(pastes) : undefined;
		this.pastes = pastes;
		this.pasteCounter = counter;
		this.pastesVersion++;
		if (!reserved) return;
		// Undo can restore a paste whose old number is now ordinary text on the kill ring.
		const replacements = new Map<number, number>();
		for (const id of reserved) {
			if (pastes.has(id)) replacements.set(id, this.nextPasteId(reserved));
		}
		this.renumberDraftPastes(replacements);
		if (previous.size === 0) return;
		const newIds = new Map<number, number>();
		this.killRing.update((entry) => {
			if (!entry.includes("[paste #")) return entry;
			return entry.replace(PASTE_MARKER_REGEX, (marker, idGroup, suffixGroup) => {
				const id = Number(idGroup);
				const content = previous.get(id);
				if (content === undefined) return marker;
				let newId = newIds.get(id);
				if (newId === undefined) {
					newId = id;
					if (reserved.has(id) || (pastes.has(id) && pastes.get(id) !== content)) {
						newId = [...pastes].find(([, text]) => text === content)?.[0] ?? this.nextPasteId(reserved);
					}
					pastes.set(newId, content);
					this.pasteCounter = Math.max(this.pasteCounter, newId);
					newIds.set(id, newId);
				}
				return newId === id ? marker : `[paste #${newId}${suffixGroup ?? ""}]`;
			});
		});
	}

	/** The marker of a paste that `col` is inside of (not at its start or end). */
	private pasteMarkerAround(line: string, col: number): { start: number; end: number } | undefined {
		if (this.pastes.size === 0 || !line.includes("[paste #")) return undefined;
		for (const match of line.matchAll(PASTE_MARKER_REGEX)) {
			if (match.index >= col) return undefined;
			const end = match.index + match[0].length;
			if (col < end && this.pastes.has(Number(match[1]))) return { start: match.index, end };
		}
		return undefined;
	}

	private expandPasteMarkers(text: string): string {
		if (this.pastes.size === 0) return text;
		// (In one pass: a paste may itself contain the text of a marker.)
		return text.replace(PASTE_MARKER_REGEX, (marker, id) => this.pastes.get(Number(id)) ?? marker);
	}

	/**
	 * Get text with paste markers expanded to their actual content.
	 * Use this when you need the full content (e.g., for external editor).
	 */
	getExpandedText(): string {
		return this.expandPasteMarkers(this.state.lines.join("\n"));
	}

	getLines(): string[] {
		return [...this.state.lines];
	}

	getCursor(): { line: number; col: number } {
		return { line: this.state.cursorLine, col: this.state.cursorCol };
	}

	setText(text: string): void {
		this.cancelAutocomplete();
		this.lastAction = null;
		this.exitHistoryBrowsing();
		const normalized = this.normalizeText(text);
		// Replacing a marker with its literal text also changes the prompt, even when it looks identical.
		if (this.getText() !== normalized) {
			this.pushUndoSnapshot();
		} else if (!this.hasNoPasteMarkers(normalized)) {
			for (const match of normalized.matchAll(PASTE_MARKER_REGEX)) {
				if (this.pastes.has(Number(match[1]))) {
					this.pushUndoSnapshot();
					break;
				}
			}
		}
		this.setTextInternal(normalized);
	}

	/**
	 * Insert text at the current cursor position.
	 * Used for programmatic insertion (e.g., clipboard image markers).
	 * This is atomic for undo - single undo restores entire pre-insert state.
	 */
	insertTextAtCursor(text: string): void {
		if (!text) return;
		this.cancelAutocomplete();
		this.pushUndoSnapshot();
		this.lastAction = null;
		this.exitHistoryBrowsing();
		this.insertTextAtCursorInternal(text);
	}

	/**
	 * Normalize text for editor storage:
	 * - Normalize line endings (\r\n and \r -> \n)
	 * - Expand tabs to 4 spaces
	 */
	private normalizeText(text: string): string {
		return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\t/g, "    ");
	}

	/**
	 * Internal text insertion at cursor. Handles single and multi-line text.
	 * Does not push undo snapshots or trigger autocomplete - caller is responsible.
	 * Normalizes line endings and calls onChange once at the end.
	 */
	private insertTextAtCursorInternal(text: string): void {
		if (!text) return;

		// Normalize line endings and tabs
		const normalized = this.normalizeText(text);
		const insertedLines = normalized.split("\n");

		const currentLine = this.state.lines[this.state.cursorLine] || "";
		const beforeCursor = currentLine.slice(0, this.state.cursorCol);
		const afterCursor = currentLine.slice(this.state.cursorCol);

		if (insertedLines.length === 1) {
			// Single line - insert at cursor position
			this.state.lines[this.state.cursorLine] = beforeCursor + normalized + afterCursor;
			this.setCursorCol(this.state.cursorCol + normalized.length);
		} else {
			// Multi-line insertion
			this.state.lines = [
				// All lines before current line
				...this.state.lines.slice(0, this.state.cursorLine),

				// The first inserted line merged with text before cursor
				beforeCursor + insertedLines[0],

				// All middle inserted lines
				...insertedLines.slice(1, -1),

				// The last inserted line with text after cursor
				insertedLines[insertedLines.length - 1] + afterCursor,

				// All lines after current line
				...this.state.lines.slice(this.state.cursorLine + 1),
			];

			this.state.cursorLine += insertedLines.length - 1;
			this.setCursorCol((insertedLines[insertedLines.length - 1] || "").length);
		}

		this.notifyChange();
	}

	// All the editor methods from before...
	private insertCharacter(char: string, skipUndoCoalescing?: boolean): void {
		this.exitHistoryBrowsing();

		// Undo coalescing (fish-style):
		// - Consecutive word chars coalesce into one undo unit
		// - Space captures state before itself (so undo removes space+following word together)
		// - Each space is separately undoable
		// Skip coalescing when called from atomic operations (e.g., handlePaste)
		if (!skipUndoCoalescing) {
			if (isWhitespaceChar(char) || this.lastAction !== "type-word") {
				this.pushUndoSnapshot();
			}
			this.lastAction = "type-word";
		}

		const line = this.state.lines[this.state.cursorLine] || "";

		const before = line.slice(0, this.state.cursorCol);
		const after = line.slice(this.state.cursorCol);

		this.state.lines[this.state.cursorLine] = before + char + after;
		this.setCursorCol(this.state.cursorCol + char.length);

		this.notifyChange();

		// Check if we should trigger or update autocomplete
		if (!this.autocompleteState) {
			// Auto-trigger for "/" at the start of a line (slash commands)
			if (char === "/" && this.isAtStartOfMessage()) {
				this.tryTriggerAutocomplete();
			}
			// Auto-trigger for symbol-based completion like @, #, or provider triggers at token boundaries
			else if (this.autocompleteTriggerCharacters.includes(char)) {
				if (this.isInTriggerContext()) {
					this.tryTriggerAutocomplete();
				}
			}
			// Also auto-trigger when typing letters in a slash command or symbol completion context
			else if (/[a-zA-Z0-9.\-_]/.test(char) || cjkBreakRegex.test(char)) {
				const currentLine = this.state.lines[this.state.cursorLine] || "";
				const textBeforeCursor = currentLine.slice(0, this.state.cursorCol);
				// Check if we're in a slash command (with or without space for arguments)
				if (this.isInSlashCommandContext(textBeforeCursor)) {
					this.tryTriggerAutocomplete();
				}
				// Check if we're in a symbol-based completion context like @, #, or provider triggers
				else if (this.isInTriggerContext()) {
					this.tryTriggerAutocomplete();
				}
			}
		} else {
			// Here and not only in handleInput(): editors of extensions insert typed characters with this method directly.
			this.updateAutocomplete();
		}
	}

	private handlePaste(pastedText: string): void {
		this.cancelAutocomplete();
		this.exitHistoryBrowsing();
		this.lastAction = null;

		this.pushUndoSnapshot();

		// Some terminals (e.g. tmux popups with extended-keys-format=csi-u) re-encode
		// control bytes inside bracketed paste as CSI-u Ctrl+<letter> sequences
		// (ESC [ <codepoint> ; 5 u). Decode those back to their literal byte so the
		// per-char filter below preserves newlines instead of stripping ESC and
		// leaking the printable tail (e.g. "[106;5u") into the editor.
		const decodedText = pastedText.replace(/\x1b\[(\d+);5u/g, (match, code) => {
			const cp = Number(code);
			if (cp >= 97 && cp <= 122) return String.fromCharCode(cp - 96);
			if (cp >= 65 && cp <= 90) return String.fromCharCode(cp - 64);
			return match;
		});

		// Clean the pasted text: normalize line endings, expand tabs
		let cleanText = this.normalizeText(decodedText);

		// Strip complete ANSI CSI/OSC escape sequences before deleting lone control characters so pasted
		// terminal escapes do not leave printable parameter tails behind (#11383).
		if (cleanText.includes("\x1b")) {
			cleanText = cleanText
				.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
				.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
		}

		// Filter out non-printable characters except newlines (avoid per-character array allocation on large pastes).
		let filteredText = /[\x00-\x09\x0b-\x1f]/.test(cleanText)
			? cleanText.replace(/[\x00-\x09\x0b-\x1f]/g, "")
			: cleanText;

		// If pasting a file path (starts with /, ~, or .) and the character before
		// the cursor is a word character, prepend a space for better readability
		if (/^[/~.]/.test(filteredText)) {
			const currentLine = this.state.lines[this.state.cursorLine] || "";
			const charBeforeCursor = this.state.cursorCol > 0 ? currentLine[this.state.cursorCol - 1] : "";
			if (charBeforeCursor && /\w/.test(charBeforeCursor)) {
				filteredText = ` ${filteredText}`;
			}
		}

		// Split into lines to check for large paste
		const pastedLines = filteredText.split("\n");

		// Check if this is a large paste (> 10 lines or > 1000 characters)
		const totalChars = filteredText.length;
		if (pastedLines.length > 10 || totalChars > 1000) {
			// Store the paste and insert a marker
			const pasteId = this.nextPasteId(this.literalPasteIds(this.pastes));
			this.pastes.set(pasteId, filteredText);
			this.pastesVersion++;

			// Insert marker like "[paste #1 +123 lines]" or "[paste #1 1234 chars]"
			const marker =
				pastedLines.length > 10
					? `[paste #${pasteId} +${pastedLines.length} lines]`
					: `[paste #${pasteId} ${totalChars} chars]`;
			this.insertTextAtCursorInternal(marker);
			return;
		}

		if (pastedLines.length === 1) {
			// Single line - insert atomically (do not trigger autocomplete during paste)
			this.insertTextAtCursorInternal(filteredText);
			return;
		}

		// Multi-line paste - use direct state manipulation
		this.insertTextAtCursorInternal(filteredText);
	}

	private addNewLine(): void {
		this.cancelAutocomplete();
		this.exitHistoryBrowsing();
		this.lastAction = null;

		this.pushUndoSnapshot();

		const currentLine = this.state.lines[this.state.cursorLine] || "";

		const before = currentLine.slice(0, this.state.cursorCol);
		const after = currentLine.slice(this.state.cursorCol);

		// Split current line
		this.state.lines[this.state.cursorLine] = before;
		this.state.lines.splice(this.state.cursorLine + 1, 0, after);

		// Move cursor to start of new line
		this.state.cursorLine++;
		this.setCursorCol(0);

		this.notifyChange();
	}

	/**
	 * Whether submit is bound to the key of `data` by name, as Ctrl+J or Alt+Enter. Plain Enter does not count: without
	 * the Kitty protocol "\n" matches it too, and terminals are set up to send that for a new line.
	 */
	private isConfiguredSubmitKey(data: string, kb: ReturnType<typeof getKeybindings>): boolean {
		return kb.getKeys("tui.input.submit").some((key) => key !== "enter" && key !== "return" && matchesKey(data, key));
	}

	private shouldSubmitOnBackslashEnter(data: string, kb: ReturnType<typeof getKeybindings>): boolean {
		if (this.disableSubmit) return false;
		if (!matchesKey(data, "enter")) return false;
		const submitKeys = kb.getKeys("tui.input.submit");
		const hasShiftEnter = submitKeys.includes("shift+enter") || submitKeys.includes("shift+return");
		if (!hasShiftEnter) return false;

		const currentLine = this.state.lines[this.state.cursorLine] || "";
		return this.state.cursorCol > 0 && currentLine[this.state.cursorCol - 1] === "\\";
	}

	private submitValue(): void {
		this.cancelAutocomplete();
		this.removedTrigger = undefined;
		const result = this.expandPasteMarkers(this.state.lines.join("\n")).trim();

		this.state = { lines: [""], cursorLine: 0, cursorCol: 0 };
		this.setPastes(new Map(), 0);
		this.exitHistoryBrowsing();
		this.scrollOffset = 0;
		this.undoStack.clear();
		this.lastAction = null;

		this.notifyChange(true);
		if (this.onSubmit) this.onSubmit(result);
	}

	private handleBackspace(): void {
		this.exitHistoryBrowsing();
		this.lastAction = null;

		if (this.state.cursorCol > 0) {
			this.pushUndoSnapshot();

			// Delete grapheme before cursor (handles emojis, combining characters, etc.)
			const line = this.state.lines[this.state.cursorLine] || "";
			const beforeCursor = line.slice(0, this.state.cursorCol);

			// Find the last grapheme in the text before cursor
			const lastGrapheme = this.lastGrapheme(beforeCursor)!;
			const graphemeLength = lastGrapheme ? lastGrapheme.segment.length : 1;
			const isPastedSegmented = PASTE_MARKER_SINGLE.exec(lastGrapheme.segment);

			// This contains the id part e.g 4 from [paste #4 +123 lines]
			const targetId = isPastedSegmented ? Number(isPastedSegmented[1]) : 0;
			const renumber = isPastedSegmented !== null && this.canDropPasteAndRenumber(targetId);
			const before = line.slice(0, this.state.cursorCol - graphemeLength);
			const after = line.slice(this.state.cursorCol);
			this.state.lines[this.state.cursorLine] = before + after;
			this.setCursorCol(before.length);
			if (renumber) {
				this.pastes.delete(targetId);
				this.pastesVersion++;

				// Shift each paste into the previous registered number. Gaps can belong to literal text.
				const higherIds = [...this.pastes.keys()].filter((id) => id > targetId).sort((a, b) => a - b);
				const replacements = new Map<number, number>();
				let vacant = targetId;
				for (const id of higherIds) {
					replacements.set(id, vacant);
					vacant = id;
				}
				this.renumberDraftPastes(replacements);
				this.pasteCounter = vacant - 1;
			}
		} else if (this.state.cursorLine > 0) {
			this.pushUndoSnapshot();

			// Merge with previous line
			const currentLine = this.state.lines[this.state.cursorLine] || "";
			const previousLine = this.state.lines[this.state.cursorLine - 1] || "";

			this.state.lines[this.state.cursorLine - 1] = previousLine + currentLine;
			this.state.lines.splice(this.state.cursorLine, 1);

			this.state.cursorLine--;
			this.setCursorCol(previousLine.length);
		}

		this.notifyChange();

		if (!this.autocompleteState) {
			// If autocomplete was cancelled (no matches), re-trigger if we're in a completable context
			const currentLine = this.state.lines[this.state.cursorLine] || "";
			const textBeforeCursor = currentLine.slice(0, this.state.cursorCol);
			// Slash command context
			if (this.isInSlashCommandContext(textBeforeCursor)) {
				this.tryTriggerAutocomplete();
			}
			// Symbol-based completion context like @, #, or provider triggers
			else if (this.isInTriggerContext()) {
				this.tryTriggerAutocomplete();
			}
		}
	}

	/**
	 * Whether deleting the one marker for `pasteId` may drop its registry entry and renumber the higher ids.
	 * Upstream #10351: a duplicated marker (a yank of a killed marker) or a marker in the kill ring still refers
	 * to the entry, and renumbering would point kill-ring markers with higher ids at the wrong paste. In those
	 * cases the registry stays as it is; it is cleared when the draft is submitted.
	 */
	private canDropPasteAndRenumber(pasteId: number): boolean {
		let markersInText = 0;
		for (const line of this.state.lines) {
			if (!line.includes("[paste #")) continue;
			for (const match of line.matchAll(PASTE_MARKER_REGEX)) {
				if (Number(match[1]) === pasteId && ++markersInText > 1) return false;
			}
		}
		return !this.killRing.some((entry) => {
			if (!entry.includes("[paste #")) return false;
			for (const match of entry.matchAll(PASTE_MARKER_REGEX)) {
				if (Number(match[1]) >= pasteId) return true;
			}
			return false;
		});
	}

	/**
	 * Set cursor column and clear preferredVisualCol.
	 * Use this for all non-vertical cursor movements to reset sticky column behavior.
	 */
	private setCursorCol(col: number): void {
		this.state.cursorCol = col;
		this.preferredVisualCol = null;
		this.snappedFromCursorCol = null;
		this.columnsIntoCharacter = 0;
	}

	/**
	 * Move cursor to a target visual line, applying sticky column logic.
	 * Shared by moveCursor() and pageScroll().
	 */
	private moveToVisualLine(
		visualLines: Array<{ logicalLine: number; startCol: number; length: number }>,
		currentVisualLine: number,
		targetVisualLine: number,
		sourceVisualCol?: number,
	): void {
		const currentVL = visualLines[currentVisualLine];
		const targetVL = visualLines[targetVisualLine];
		if (!(currentVL && targetVL)) return;

		const currentLine = this.state.lines[currentVL.logicalLine] || "";

		// When the cursor was snapped to a segment start, resolve the pre-snap
		// position against the VL it belongs to. This gives the correct visual
		// column even after a resize reshuffles VLs.
		let currentVisualCol: number;
		if (sourceVisualCol !== undefined) {
			currentVisualCol = sourceVisualCol;
		} else if (this.snappedFromCursorCol !== null) {
			const vlIndex = this.findVisualLineAt(visualLines, currentVL.logicalLine, this.snappedFromCursorCol);
			const startCol = visualLines[vlIndex].startCol;
			currentVisualCol =
				editorLineWidth(currentLine.slice(startCol, this.snappedFromCursorCol)) + this.columnsIntoCharacter;
		} else {
			currentVisualCol =
				editorLineWidth(currentLine.slice(currentVL.startCol, this.state.cursorCol)) + this.columnsIntoCharacter;
		}

		// For non-last segments, clamp to the last column to stay within the segment
		const isLastSourceSegment =
			currentVisualLine === visualLines.length - 1 ||
			visualLines[currentVisualLine + 1]?.logicalLine !== currentVL.logicalLine;
		const sourceWidth = editorLineWidth(currentLine.slice(currentVL.startCol, currentVL.startCol + currentVL.length));
		const sourceMaxVisualCol = isLastSourceSegment ? sourceWidth : Math.max(0, sourceWidth - 1);

		const isLastTargetSegment =
			targetVisualLine === visualLines.length - 1 ||
			visualLines[targetVisualLine + 1]?.logicalLine !== targetVL.logicalLine;
		const logicalLine = this.state.lines[targetVL.logicalLine] || "";
		const targetRow = logicalLine.slice(targetVL.startCol, targetVL.startCol + targetVL.length);
		const targetWidth = editorLineWidth(targetRow);
		const targetMaxVisualCol = isLastTargetSegment ? targetWidth : Math.max(0, targetWidth - 1);

		const { preferredVisualCol } = this;
		const moveToVisualCol = this.computeVerticalMoveColumn(currentVisualCol, sourceMaxVisualCol, targetMaxVisualCol);

		// Set cursor position
		this.state.cursorLine = targetVL.logicalLine;
		const { offset, inside } = positionAtColumn(targetRow, moveToVisualCol);
		this.state.cursorCol = targetVL.startCol + offset;
		this.columnsIntoCharacter = inside;

		// Snap cursor to atomic segment boundary (e.g. paste markers)
		// so the cursor never lands in the middle of a multi-grapheme unit.
		// Single-grapheme segments don't need snapping.
		// (Only the grapheme that contains the cursor column can need it.)
		const seg = this.graphemeContaining(logicalLine, this.state.cursorCol);
		if (seg && seg.segment.length > 1) {
			const isContinuation = seg.index < targetVL.startCol;
			const isMovingDown = targetVisualLine > currentVisualLine;

			if (isContinuation && isMovingDown) {
				// The segment started on a previous visual line, and we
				// already visited it on the way down. Skip all remaining
				// continuation VLs and land on the first VL past it.
				const segEnd = seg.index + seg.segment.length;
				let next = targetVisualLine + 1;
				while (
					next < visualLines.length &&
					visualLines[next].logicalLine === targetVL.logicalLine &&
					visualLines[next].startCol < segEnd
				) {
					next++;
				}
				if (next < visualLines.length) {
					// (From where the cursor was, not from the row it was just set to.)
					this.preferredVisualCol = preferredVisualCol;
					this.moveToVisualLine(visualLines, currentVisualLine, next, currentVisualCol);
					return;
				}
			}

			// Snap to the start of the segment so it gets highlighted.
			// Store the pre-snap position so the next vertical move can
			// resolve it to the correct visual column.
			this.snappedFromCursorCol = this.state.cursorCol;
			this.state.cursorCol = seg.index;
			return;
		}

		// No snap occurred – we moved out of the atomic segment.
		this.snappedFromCursorCol = null;
	}

	/**
	 * Compute the target visual column for vertical cursor movement.
	 * Implements the sticky column decision table:
	 *
	 * | P | S | T | U | Scenario                                             | Set Preferred | Move To     |
	 * |---|---|---|---| ---------------------------------------------------- |---------------|-------------|
	 * | 0 | * | 0 | - | Start nav, target fits                               | null          | current     |
	 * | 0 | * | 1 | - | Start nav, target shorter                            | current       | target end  |
	 * | 1 | 0 | 0 | 0 | Clamped, target fits preferred                       | null          | preferred   |
	 * | 1 | 0 | 0 | 1 | Clamped, target longer but still can't fit preferred | keep          | target end  |
	 * | 1 | 0 | 1 | - | Clamped, target even shorter                         | keep          | target end  |
	 * | 1 | 1 | 0 | - | Rewrapped, target fits current                       | null          | current     |
	 * | 1 | 1 | 1 | - | Rewrapped, target shorter than current               | current       | target end  |
	 *
	 * Where:
	 * - P = preferred col is set
	 * - S = cursor in middle of source line (not clamped to end)
	 * - T = target line shorter than current visual col
	 * - U = target line shorter than preferred col
	 */
	private computeVerticalMoveColumn(
		currentVisualCol: number,
		sourceMaxVisualCol: number,
		targetMaxVisualCol: number,
	): number {
		const hasPreferred = this.preferredVisualCol !== null; // P
		const cursorInMiddle = currentVisualCol < sourceMaxVisualCol; // S
		const targetTooShort = targetMaxVisualCol < currentVisualCol; // T

		if (!hasPreferred || cursorInMiddle) {
			if (targetTooShort) {
				// Cases 2 and 7
				this.preferredVisualCol = currentVisualCol;
				return targetMaxVisualCol;
			}

			// Cases 1 and 6
			this.preferredVisualCol = null;
			return currentVisualCol;
		}

		const targetCantFitPreferred = targetMaxVisualCol < this.preferredVisualCol!; // U
		if (targetTooShort || targetCantFitPreferred) {
			// Cases 4 and 5
			return targetMaxVisualCol;
		}

		// Case 3
		const result = this.preferredVisualCol!;
		this.preferredVisualCol = null;
		return result;
	}

	private moveToLineStart(): void {
		this.lastAction = null;
		this.setCursorCol(0);
	}

	private moveToLineEnd(): void {
		this.lastAction = null;
		const currentLine = this.state.lines[this.state.cursorLine] || "";
		this.setCursorCol(currentLine.length);
	}

	private deleteToStartOfLine(): void {
		this.exitHistoryBrowsing();

		const currentLine = this.state.lines[this.state.cursorLine] || "";

		if (this.state.cursorCol > 0) {
			this.pushUndoSnapshot();

			// Calculate text to be deleted and save to kill ring (backward deletion = prepend)
			const deletedText = currentLine.slice(0, this.state.cursorCol);
			this.killRing.push(deletedText, { prepend: true, accumulate: this.lastAction === "kill" });
			this.lastAction = "kill";

			// Delete from start of line up to cursor
			this.state.lines[this.state.cursorLine] = currentLine.slice(this.state.cursorCol);
			this.setCursorCol(0);
		} else if (this.state.cursorLine > 0) {
			this.pushUndoSnapshot();

			// At start of line - merge with previous line, treating newline as deleted text
			this.killRing.push("\n", { prepend: true, accumulate: this.lastAction === "kill" });
			this.lastAction = "kill";

			const previousLine = this.state.lines[this.state.cursorLine - 1] || "";
			this.state.lines[this.state.cursorLine - 1] = previousLine + currentLine;
			this.state.lines.splice(this.state.cursorLine, 1);
			this.state.cursorLine--;
			this.setCursorCol(previousLine.length);
		}

		this.notifyChange();
	}

	private deleteToEndOfLine(): void {
		this.exitHistoryBrowsing();

		const currentLine = this.state.lines[this.state.cursorLine] || "";

		if (this.state.cursorCol < currentLine.length) {
			this.pushUndoSnapshot();

			// Calculate text to be deleted and save to kill ring (forward deletion = append)
			const deletedText = currentLine.slice(this.state.cursorCol);
			this.killRing.push(deletedText, { prepend: false, accumulate: this.lastAction === "kill" });
			this.lastAction = "kill";

			// Delete from cursor to end of line
			this.state.lines[this.state.cursorLine] = currentLine.slice(0, this.state.cursorCol);
		} else if (this.state.cursorLine < this.state.lines.length - 1) {
			this.pushUndoSnapshot();

			// At end of line - merge with next line, treating newline as deleted text
			this.killRing.push("\n", { prepend: false, accumulate: this.lastAction === "kill" });
			this.lastAction = "kill";

			const nextLine = this.state.lines[this.state.cursorLine + 1] || "";
			this.state.lines[this.state.cursorLine] = currentLine + nextLine;
			this.state.lines.splice(this.state.cursorLine + 1, 1);
		}

		this.notifyChange();
	}

	private deleteWordBackwards(): void {
		this.exitHistoryBrowsing();

		const currentLine = this.state.lines[this.state.cursorLine] || "";

		// If at start of line, behave like backspace at column 0 (merge with previous line)
		if (this.state.cursorCol === 0) {
			if (this.state.cursorLine > 0) {
				this.pushUndoSnapshot();

				// Treat newline as deleted text (backward deletion = prepend)
				this.killRing.push("\n", { prepend: true, accumulate: this.lastAction === "kill" });
				this.lastAction = "kill";

				const previousLine = this.state.lines[this.state.cursorLine - 1] || "";
				this.state.lines[this.state.cursorLine - 1] = previousLine + currentLine;
				this.state.lines.splice(this.state.cursorLine, 1);
				this.state.cursorLine--;
				this.setCursorCol(previousLine.length);
			}
		} else {
			this.pushUndoSnapshot();

			// Save lastAction before cursor movement (moveWordBackwards resets it)
			const wasKill = this.lastAction === "kill";

			const oldCursorCol = this.state.cursorCol;
			this.moveWordBackwards();
			const deleteFrom = this.state.cursorCol;
			this.setCursorCol(oldCursorCol);

			const deletedText = currentLine.slice(deleteFrom, this.state.cursorCol);
			this.killRing.push(deletedText, { prepend: true, accumulate: wasKill });
			this.lastAction = "kill";

			this.state.lines[this.state.cursorLine] =
				currentLine.slice(0, deleteFrom) + currentLine.slice(this.state.cursorCol);
			this.setCursorCol(deleteFrom);
		}

		this.notifyChange();
	}

	private deleteWordForward(): void {
		this.exitHistoryBrowsing();

		const currentLine = this.state.lines[this.state.cursorLine] || "";

		// If at end of line, merge with next line (delete the newline)
		if (this.state.cursorCol >= currentLine.length) {
			if (this.state.cursorLine < this.state.lines.length - 1) {
				this.pushUndoSnapshot();

				// Treat newline as deleted text (forward deletion = append)
				this.killRing.push("\n", { prepend: false, accumulate: this.lastAction === "kill" });
				this.lastAction = "kill";

				const nextLine = this.state.lines[this.state.cursorLine + 1] || "";
				this.state.lines[this.state.cursorLine] = currentLine + nextLine;
				this.state.lines.splice(this.state.cursorLine + 1, 1);
			}
		} else {
			this.pushUndoSnapshot();

			// Save lastAction before cursor movement (moveWordForwards resets it)
			const wasKill = this.lastAction === "kill";

			const oldCursorCol = this.state.cursorCol;
			this.moveWordForwards();
			const deleteTo = this.state.cursorCol;
			this.setCursorCol(oldCursorCol);

			const deletedText = currentLine.slice(this.state.cursorCol, deleteTo);
			this.killRing.push(deletedText, { prepend: false, accumulate: wasKill });
			this.lastAction = "kill";

			this.state.lines[this.state.cursorLine] =
				currentLine.slice(0, this.state.cursorCol) + currentLine.slice(deleteTo);
		}

		this.notifyChange();
	}

	private handleForwardDelete(): void {
		this.exitHistoryBrowsing();
		this.lastAction = null;

		const currentLine = this.state.lines[this.state.cursorLine] || "";

		if (this.state.cursorCol < currentLine.length) {
			this.pushUndoSnapshot();

			// Delete grapheme at cursor position (handles emojis, combining characters, etc.)
			const afterCursor = currentLine.slice(this.state.cursorCol);

			// Find the first grapheme at cursor
			const firstGrapheme = this.firstGrapheme(afterCursor);
			const graphemeLength = firstGrapheme ? firstGrapheme.segment.length : 1;

			const before = currentLine.slice(0, this.state.cursorCol);
			const after = currentLine.slice(this.state.cursorCol + graphemeLength);
			this.state.lines[this.state.cursorLine] = before + after;
		} else if (this.state.cursorLine < this.state.lines.length - 1) {
			this.pushUndoSnapshot();

			// At end of line - merge with next line
			const nextLine = this.state.lines[this.state.cursorLine + 1] || "";
			this.state.lines[this.state.cursorLine] = currentLine + nextLine;
			this.state.lines.splice(this.state.cursorLine + 1, 1);
		}

		this.notifyChange();

		if (!this.autocompleteState) {
			const currentLine = this.state.lines[this.state.cursorLine] || "";
			const textBeforeCursor = currentLine.slice(0, this.state.cursorCol);
			// Slash command context
			if (this.isInSlashCommandContext(textBeforeCursor)) {
				this.tryTriggerAutocomplete();
			}
			// Symbol-based completion context like @, #, or provider triggers
			else if (this.isInTriggerContext()) {
				this.tryTriggerAutocomplete();
			}
		}
	}

	/**
	 * Build a mapping from visual lines to logical positions.
	 * Returns an array where each element represents a visual line with:
	 * - logicalLine: index into this.state.lines
	 * - startCol: starting column in the logical line
	 * - length: length of this visual line segment
	 */
	private buildVisualLineMap(width: number): Array<{ logicalLine: number; startCol: number; length: number }> {
		const visualLines: Array<{ logicalLine: number; startCol: number; length: number }> = [];
		const wrapCache = this.wrapCacheFor(width);

		for (let i = 0; i < this.state.lines.length; i++) {
			const line = this.state.lines[i] || "";
			const chunks = this.lineChunks(wrapCache, i, line, width);
			if (chunks === null) {
				// (An empty line still takes one visual line.)
				visualLines.push({ logicalLine: i, startCol: 0, length: line.length });
			} else {
				// Line needs wrapping - use word-aware wrapping
				for (const chunk of chunks) {
					visualLines.push({
						logicalLine: i,
						startCol: chunk.startIndex,
						length: chunk.endIndex - chunk.startIndex,
					});
				}
			}
		}

		return visualLines;
	}

	/**
	 * Find the visual line index that contains the given logical position.
	 */
	private findVisualLineAt(
		visualLines: Array<{ logicalLine: number; startCol: number; length: number }>,
		line: number,
		col: number,
	): number {
		for (let i = 0; i < visualLines.length; i++) {
			const vl = visualLines[i];
			if (!vl || vl.logicalLine !== line) continue;
			// A segment holds the columns from its start to the next one's, and the last segment of a line also the end of
			// the line. A column outside the line (an autocomplete provider may return one) stays on its first or last segment.
			if (col < vl.startCol + vl.length || visualLines[i + 1]?.logicalLine !== vl.logicalLine) return i;
		}
		return visualLines.length - 1;
	}

	/**
	 * Find the visual line index for the current cursor position.
	 */
	private findCurrentVisualLine(
		visualLines: Array<{ logicalLine: number; startCol: number; length: number }>,
	): number {
		return this.findVisualLineAt(visualLines, this.state.cursorLine, this.state.cursorCol);
	}

	/**
	 * O(|deltaLine|) local visual-line vertical cursor move (avoids O(N) buildVisualLineMap on large buffers).
	 * Returns true if handled (including boundary no-op), false to fall back to buildVisualLineMap.
	 */
	private moveCursorByVisualLines(deltaLine: number): boolean {
		if (this.pastes.size > 0) return false;
		const lines = this.state.lines;
		if (lines.length === 0) return true;
		const width = this.lastWidth;
		const wrapCache = this.wrapCacheFor(width);
		const curLineIdx = this.state.cursorLine;
		const curLineText = lines[curLineIdx] || "";
		const curChunks = this.lineChunks(wrapCache, curLineIdx, curLineText, width);
		// Resolve the current visual chunk on curLineIdx.
		const curCol = this.snappedFromCursorCol ?? this.state.cursorCol;
		let curChunkIdx = 0;
		let curStartCol = 0;
		let curLen = curLineText.length;
		let curIsLast = true;
		if (curChunks !== null && curChunks.length > 0) {
			curChunkIdx = curChunks.length - 1;
			for (let c = 0; c < curChunks.length; c++) {
				const ch = curChunks[c]!;
				const isLast = c === curChunks.length - 1;
				const offset = curCol - ch.startIndex;
				const chLen = ch.endIndex - ch.startIndex;
				if (offset >= 0 && (offset < chLen || (isLast && offset === chLen))) {
					curChunkIdx = c;
					break;
				}
			}
			const ch = curChunks[curChunkIdx]!;
			curStartCol = ch.startIndex;
			curLen = ch.endIndex - ch.startIndex;
			curIsLast = curChunkIdx === curChunks.length - 1;
		}
		const sourceVisualCol = editorLineWidth(curLineText.slice(curStartCol, curCol)) + this.columnsIntoCharacter;
		const curWidth = editorLineWidth(curLineText.slice(curStartCol, curStartCol + curLen));
		const sourceMaxVisualCol = curIsLast ? curWidth : Math.max(0, curWidth - 1);

		// Step |deltaLine| visual chunks from (curLineIdx, curChunkIdx).
		let targetLineIdx = curLineIdx;
		let targetChunkIdx = curChunkIdx;
		let targetChunks = curChunks;
		let remaining = deltaLine;
		while (remaining !== 0) {
			const chunkCount = targetChunks ? targetChunks.length : 1;
			if (remaining > 0) {
				const avail = chunkCount - 1 - targetChunkIdx;
				if (remaining <= avail) {
					targetChunkIdx += remaining;
					remaining = 0;
				} else {
					remaining -= avail + 1;
					targetLineIdx++;
					if (targetLineIdx >= lines.length) return true; // Past bottom boundary: no-op.
					targetChunks = this.lineChunks(wrapCache, targetLineIdx, lines[targetLineIdx] || "", width);
					targetChunkIdx = 0;
				}
			} else {
				const stepsUp = -remaining;
				if (stepsUp <= targetChunkIdx) {
					targetChunkIdx -= stepsUp;
					remaining = 0;
				} else {
					remaining += targetChunkIdx + 1;
					targetLineIdx--;
					if (targetLineIdx < 0) return true; // Past top boundary: no-op.
					targetChunks = this.lineChunks(wrapCache, targetLineIdx, lines[targetLineIdx] || "", width);
					targetChunkIdx = (targetChunks ? targetChunks.length : 1) - 1;
				}
			}
		}

		const targetLineText = lines[targetLineIdx] || "";
		const targetCh = targetChunks ? targetChunks[targetChunkIdx]! : null;
		const targetStartCol = targetCh ? targetCh.startIndex : 0;
		const targetRow = targetCh ? targetLineText.slice(targetStartCol, targetCh.endIndex) : targetLineText;
		const targetWidth = editorLineWidth(targetRow);
		const targetIsLast = targetChunks ? targetChunkIdx === targetChunks.length - 1 : true;
		const targetMaxVisualCol = targetIsLast ? targetWidth : Math.max(0, targetWidth - 1);

		const moveToVisualCol = this.computeVerticalMoveColumn(sourceVisualCol, sourceMaxVisualCol, targetMaxVisualCol);
		const { offset, inside } = positionAtColumn(targetRow, moveToVisualCol);
		const targetCol = targetStartCol + offset;

		// If landing inside an atomic multi-grapheme paste marker that started on an earlier visual line while moving down,
		// delegate to the existing buildVisualLineMap path to skip continuation visual lines identically.
		const seg = this.graphemeContaining(targetLineText, targetCol);
		if (seg && seg.segment.length > 1) {
			if (seg.index < targetStartCol && deltaLine > 0) {
				return false;
			}
			this.state.cursorLine = targetLineIdx;
			this.columnsIntoCharacter = inside;
			this.snappedFromCursorCol = targetCol;
			this.state.cursorCol = seg.index;
			return true;
		}
		this.state.cursorLine = targetLineIdx;
		this.state.cursorCol = targetCol;
		this.columnsIntoCharacter = inside;
		this.snappedFromCursorCol = null;
		return true;
	}

	private moveCursor(deltaLine: number, deltaCol: number): void {
		this.lastAction = null;

		if (deltaLine !== 0) {
			if (!this.moveCursorByVisualLines(deltaLine)) {
				const visualLines = this.buildVisualLineMap(this.lastWidth);
				const currentVisualLine = this.findCurrentVisualLine(visualLines);
				const targetVisualLine = currentVisualLine + deltaLine;
				if (targetVisualLine >= 0 && targetVisualLine < visualLines.length) {
					this.moveToVisualLine(visualLines, currentVisualLine, targetVisualLine);
				}
			}
		}

		if (deltaCol !== 0) {
			const currentLine = this.state.lines[this.state.cursorLine] || "";

			if (deltaCol > 0) {
				// Moving right - move by one grapheme (handles emojis, combining characters, etc.)
				if (this.state.cursorCol < currentLine.length) {
					const afterCursor = currentLine.slice(this.state.cursorCol);
					const firstGrapheme = this.firstGrapheme(afterCursor);
					this.setCursorCol(this.state.cursorCol + (firstGrapheme ? firstGrapheme.segment.length : 1));
				} else if (this.state.cursorLine < this.state.lines.length - 1) {
					// Wrap to start of next logical line
					this.state.cursorLine++;
					this.setCursorCol(0);
				} else {
					// At end of last line - can't move, but set preferredVisualCol for up/down navigation
					const wrapCache = this.wrapCacheFor(this.lastWidth);
					const chunks = this.lineChunks(wrapCache, this.state.cursorLine, currentLine, this.lastWidth);
					const startCol = chunks && chunks.length > 0 ? chunks[chunks.length - 1]!.startIndex : 0;
					this.preferredVisualCol = editorLineWidth(currentLine.slice(startCol, this.state.cursorCol));
				}
			} else {
				// Moving left - move by one grapheme (handles emojis, combining characters, etc.)
				if (this.state.cursorCol > 0) {
					const beforeCursor = currentLine.slice(0, this.state.cursorCol);
					const lastGrapheme = this.lastGrapheme(beforeCursor);
					this.setCursorCol(this.state.cursorCol - (lastGrapheme ? lastGrapheme.segment.length : 1));
				} else if (this.state.cursorLine > 0) {
					// Wrap to end of previous logical line
					this.state.cursorLine--;
					const prevLine = this.state.lines[this.state.cursorLine] || "";
					this.setCursorCol(prevLine.length);
				}
			}
		}
	}

	/**
	 * Scroll by a page (direction: -1 for up, 1 for down).
	 * Moves cursor by the page size while keeping it in bounds.
	 */
	private pageScroll(direction: -1 | 1): void {
		this.lastAction = null;
		const terminalRows = this.tui.terminal.rows;
		const pageSize = Math.max(5, Math.floor(terminalRows * 0.3));

		const visualLines = this.buildVisualLineMap(this.lastWidth);
		const currentVisualLine = this.findCurrentVisualLine(visualLines);
		const targetVisualLine = Math.max(0, Math.min(visualLines.length - 1, currentVisualLine + direction * pageSize));

		this.moveToVisualLine(visualLines, currentVisualLine, targetVisualLine);
	}

	private moveWordBackwards(): void {
		this.lastAction = null;
		const currentLine = this.state.lines[this.state.cursorLine] || "";

		// If at start of line, move to end of previous line
		if (this.state.cursorCol === 0) {
			if (this.state.cursorLine > 0) {
				this.state.cursorLine--;
				const prevLine = this.state.lines[this.state.cursorLine] || "";
				this.setCursorCol(prevLine.length);
			}
			return;
		}

		this.setCursorCol(
			findWordBackward(currentLine, this.state.cursorCol, {
				segment: (text) => this.segment(text, "word"),
				isAtomicSegment: isPasteMarker,
				graphemeContaining: (text, index) => this.graphemeContaining(text, index),
			}),
		);
	}

	/**
	 * Yank (paste) the most recent kill ring entry at cursor position.
	 */
	private yank(): void {
		if (this.killRing.length === 0) return;

		this.pushUndoSnapshot();

		const text = this.killRing.peek()!;
		this.insertYankedText(text);

		this.lastAction = "yank";
	}

	/**
	 * Cycle through kill ring (only works immediately after yank or yank-pop).
	 * Replaces the last yanked text with the previous entry in the ring.
	 */
	private yankPop(): void {
		// Only works if we just yanked and have more than one entry
		if (this.lastAction !== "yank" || this.killRing.length <= 1) return;

		this.pushUndoSnapshot();

		// Delete the previously yanked text (still at end of ring before rotation)
		this.deleteYankedText();

		// Rotate the ring: move end to front
		this.killRing.rotate();

		// Insert the new most recent entry (now at end after rotation)
		const text = this.killRing.peek()!;
		this.insertYankedText(text);

		this.lastAction = "yank";
	}

	/**
	 * Insert text at cursor position (used by yank operations).
	 */
	private insertYankedText(text: string): void {
		this.exitHistoryBrowsing();
		const lines = text.split("\n");

		if (lines.length === 1) {
			// Single line - insert at cursor
			const currentLine = this.state.lines[this.state.cursorLine] || "";
			const before = currentLine.slice(0, this.state.cursorCol);
			const after = currentLine.slice(this.state.cursorCol);
			this.state.lines[this.state.cursorLine] = before + text + after;
			this.setCursorCol(this.state.cursorCol + text.length);
		} else {
			// Multi-line insert
			const currentLine = this.state.lines[this.state.cursorLine] || "";
			const before = currentLine.slice(0, this.state.cursorCol);
			const after = currentLine.slice(this.state.cursorCol);

			// First line merges with text before cursor
			this.state.lines[this.state.cursorLine] = before + (lines[0] || "");

			// Insert middle lines
			for (let i = 1; i < lines.length - 1; i++) {
				this.state.lines.splice(this.state.cursorLine + i, 0, lines[i] || "");
			}

			// Last line merges with text after cursor
			const lastLineIndex = this.state.cursorLine + lines.length - 1;
			this.state.lines.splice(lastLineIndex, 0, (lines[lines.length - 1] || "") + after);

			// Update cursor position
			this.state.cursorLine = lastLineIndex;
			this.setCursorCol((lines[lines.length - 1] || "").length);
		}

		this.notifyChange();
	}

	/**
	 * Delete the previously yanked text (used by yank-pop).
	 * The yanked text is derived from killRing[end] since it hasn't been rotated yet.
	 */
	private deleteYankedText(): void {
		const yankedText = this.killRing.peek();
		if (!yankedText) return;

		const yankLines = yankedText.split("\n");

		if (yankLines.length === 1) {
			// Single line - delete backward from cursor
			const currentLine = this.state.lines[this.state.cursorLine] || "";
			const deleteLen = yankedText.length;
			const before = currentLine.slice(0, this.state.cursorCol - deleteLen);
			const after = currentLine.slice(this.state.cursorCol);
			this.state.lines[this.state.cursorLine] = before + after;
			this.setCursorCol(this.state.cursorCol - deleteLen);
		} else {
			// Multi-line delete - cursor is at end of last yanked line
			const startLine = this.state.cursorLine - (yankLines.length - 1);
			const startCol = (this.state.lines[startLine] || "").length - (yankLines[0] || "").length;

			// Get text after cursor on current line
			const afterCursor = (this.state.lines[this.state.cursorLine] || "").slice(this.state.cursorCol);

			// Get text before yank start position
			const beforeYank = (this.state.lines[startLine] || "").slice(0, startCol);

			// Remove all lines from startLine to cursorLine and replace with merged line
			this.state.lines.splice(startLine, yankLines.length, beforeYank + afterCursor);

			// Update cursor
			this.state.cursorLine = startLine;
			this.setCursorCol(startCol);
		}

		this.notifyChange();
	}

	private snapshot(): EditorSnapshot {
		return { state: this.state, pastes: this.pastes, pasteCounter: this.pasteCounter };
	}

	private pushUndoSnapshot(): void {
		this.undoStack.push(this.snapshot());
	}

	private undo(): void {
		this.exitHistoryBrowsing();
		const snapshot = this.undoStack.pop();
		if (!snapshot) return;
		this.removedTrigger = undefined;
		Object.assign(this.state, snapshot.state);
		this.setPastes(snapshot.pastes, snapshot.pasteCounter);
		this.lastAction = null;
		this.preferredVisualCol = null;
		this.snappedFromCursorCol = null;
		this.columnsIntoCharacter = 0;
		this.notifyChange();
	}

	/**
	 * Jump to the first occurrence of a character in the specified direction.
	 * Multi-line search. Case-sensitive. Skips the current cursor position.
	 */
	private jumpToChar(char: string, direction: "forward" | "backward"): void {
		this.lastAction = null;
		const isForward = direction === "forward";
		const lines = this.state.lines;

		const end = isForward ? lines.length : -1;
		const step = isForward ? 1 : -1;

		for (let lineIdx = this.state.cursorLine; lineIdx !== end; lineIdx += step) {
			const line = lines[lineIdx] || "";
			const isCurrentLine = lineIdx === this.state.cursorLine;
			// Nothing is before the line's start (lastIndexOf() would take a position below 0 as 0).
			if (isCurrentLine && !isForward && this.state.cursorCol === 0) continue;

			// Current line: start after/before cursor; other lines: search full line
			const searchFrom = isCurrentLine
				? isForward
					? this.state.cursorCol + 1
					: this.state.cursorCol - 1
				: undefined;

			let idx = isForward ? line.indexOf(char, searchFrom) : line.lastIndexOf(char, searchFrom);
			// A match inside a joined character or a paste marker is unreachable. In that case look only at
			// grapheme starts, segmenting once even if there are many more such matches.
			if (idx !== -1 && this.graphemeContaining(line, idx)?.index !== idx) {
				const inside = idx;
				idx = -1;
				for (const { index } of this.segment(line, "grapheme")) {
					if (isForward && index <= inside) continue;
					if (!isForward && index >= inside) break;
					if (!line.startsWith(char, index)) continue;
					idx = index;
					if (isForward) break;
				}
			}

			if (idx !== -1) {
				this.state.cursorLine = lineIdx;
				this.setCursorCol(idx);
				return;
			}
		}
		// No match found - cursor stays in place
	}

	private moveWordForwards(): void {
		this.lastAction = null;
		const currentLine = this.state.lines[this.state.cursorLine] || "";

		// If at end of line, move to start of next line
		if (this.state.cursorCol >= currentLine.length) {
			if (this.state.cursorLine < this.state.lines.length - 1) {
				this.state.cursorLine++;
				this.setCursorCol(0);
			}
			return;
		}

		this.setCursorCol(
			findWordForward(currentLine, this.state.cursorCol, {
				segment: (text) => this.segment(text, "word"),
				isAtomicSegment: isPasteMarker,
				graphemeContaining: (text, index) => this.graphemeContaining(text, index),
			}),
		);
	}

	// Slash menu only allowed on the first line of the editor
	private isSlashMenuAllowed(): boolean {
		return this.state.cursorLine === 0;
	}

	// Helper method to check if cursor is at start of message (for slash command detection)
	private isAtStartOfMessage(): boolean {
		if (!this.isSlashMenuAllowed()) return false;
		const currentLine = this.state.lines[this.state.cursorLine] || "";
		const beforeCursor = currentLine.slice(0, this.state.cursorCol);
		return beforeCursor.trim() === "" || beforeCursor.trim() === "/";
	}

	/**
	 * autocompleteTriggerPattern.test(textBeforeCursor). Every match has a trigger character (`@"` included), so text
	 * without one is not tested: the anchored pattern is tried at each separator of the text, O(line) per keystroke.
	 */
	private matchesAutocompleteTrigger(textBeforeCursor: string): boolean {
		const triggerCharacters = this.autocompleteTriggerCharacters;
		for (let i = 0; i < triggerCharacters.length; i++) {
			if (textBeforeCursor.includes(triggerCharacters[i]!))
				return this.autocompleteTriggerPattern.test(textBeforeCursor);
		}
		return false;
	}

	private isInSlashCommandContext(textBeforeCursor: string): boolean {
		return this.isSlashMenuAllowed() && textBeforeCursor.trimStart().startsWith("/");
	}

	// A slash command name is being typed: "/mo", not "/model cla" or "/open /tm".
	private isInSlashCommandNameContext(textBeforeCursor: string): boolean {
		return this.isInSlashCommandContext(textBeforeCursor) && !textBeforeCursor.trimStart().includes(" ");
	}

	// Autocomplete methods
	/**
	 * Find the best autocomplete item index for the given prefix.
	 * Returns -1 if no match is found.
	 *
	 * Match priority:
	 * 1. Exact match (prefix === item.value) -> always selected
	 * 2. Prefix match -> first item whose value starts with prefix
	 * 3. No match -> -1 (keep default highlight)
	 *
	 * Matching is case-sensitive and checks item.value only.
	 */
	private getBestAutocompleteMatchIndex(items: Array<{ value: string; label: string }>, prefix: string): number {
		if (!prefix) return -1;

		let firstPrefixIndex = -1;

		for (let i = 0; i < items.length; i++) {
			const value = items[i]!.value;
			if (value === prefix) {
				return i; // Exact match always wins
			}
			if (firstPrefixIndex === -1 && value.startsWith(prefix)) {
				firstPrefixIndex = i;
			}
		}

		return firstPrefixIndex;
	}

	private createAutocompleteList(
		prefix: string,
		items: Array<{ value: string; label: string; description?: string }>,
	): SelectList {
		const layout = prefix.startsWith("/") ? SLASH_COMMAND_SELECT_LIST_LAYOUT : undefined;
		const list = new SelectList(items, this.autocompleteMaxVisible, this.theme.selectList, layout);
		list.onSelect = (selected) => {
			if (!this.autocompleteProvider) return;
			const prefix = this.currentAutocompletePrefix();
			if (prefix !== undefined) this.insertSelected(selected, prefix);
			this.cancelAutocomplete();
			this.notifyChange();
		};
		return list;
	}

	private tryTriggerAutocomplete(explicitTab: boolean = false): void {
		this.requestAutocomplete({ force: false, explicitTab });
	}

	private handleTabCompletion(): void {
		if (!this.autocompleteProvider) return;

		if (this.isInSlashCommandNameContext(this.completionTextBeforeCursor())) {
			this.handleSlashCommandCompletion();
		} else {
			this.forceFileAutocomplete(true);
		}
	}

	private handleSlashCommandCompletion(): void {
		this.requestAutocomplete({ force: false, explicitTab: true });
	}

	private forceFileAutocomplete(explicitTab: boolean = false): void {
		this.requestAutocomplete({ force: true, explicitTab });
	}

	private requestAutocomplete(options: { force: boolean; explicitTab: boolean }): void {
		if (!this.autocompleteProvider) return;

		if (options.force && this.autocompleteProvider.shouldTriggerFileCompletion) {
			const view = this.completionView();
			let shouldTrigger: boolean;
			try {
				shouldTrigger = this.autocompleteProvider.shouldTriggerFileCompletion(
					[...view.lines],
					this.state.cursorLine,
					view.cursorCol,
				);
			} catch {
				// A failing trigger check means no suggestions, just like a failed request.
				shouldTrigger = false;
			}
			if (!shouldTrigger) {
				this.cancelAutocomplete();
				return;
			}
		}

		this.cancelAutocompleteRequest();
		const startToken = ++this.autocompleteStartToken;

		const debounceMs = this.getAutocompleteDebounceMs(options);
		if (debounceMs > 0) {
			this.autocompleteDebounceTimer = setTimeout(() => {
				this.autocompleteDebounceTimer = undefined;
				void this.startAutocompleteRequest(startToken, options);
			}, debounceMs);
			return;
		}

		void this.startAutocompleteRequest(startToken, options);
	}

	private async startAutocompleteRequest(
		startToken: number,
		options: { force: boolean; explicitTab: boolean },
	): Promise<void> {
		const previousTask = this.autocompleteRequestTask;
		this.autocompleteRequestTask = (async () => {
			// A single Tab suggestion can replace text without opening the picker. Keep that Tab tied to
			// the original draft and cursor even if more keys arrive while it waits for an earlier task.
			const tab = options.explicitTab
				? { text: this.getText(), line: this.state.cursorLine, col: this.state.cursorCol }
				: undefined;
			// upstream #12566: this task never rejects (see the catch below), so one failed request cannot stop
			// the requests chained after it.
			await previousTask;
			if (startToken !== this.autocompleteStartToken || !this.autocompleteProvider) {
				return;
			}

			const snapshotText = this.getText();
			const snapshotLine = this.state.cursorLine;
			const snapshotCol = this.state.cursorCol;
			if (tab && (tab.text !== snapshotText || tab.line !== snapshotLine || tab.col !== snapshotCol)) return;

			const controller = new AbortController();
			this.autocompleteAbort = controller;
			const requestId = ++this.autocompleteRequestId;
			try {
				await this.runAutocompleteRequest(requestId, controller, snapshotText, snapshotLine, snapshotCol, options);
			} catch {
				// upstream #12566: a provider that rejects or throws (getSuggestions, getArgumentCompletions,
				// applyCompletion) means "no suggestions". Requests are started with `void`, so a rejection here would
				// be unhandled, and the Bun runtime ends the process on an unhandled rejection.
				if (this.isAutocompleteRequestCurrent(requestId, controller, snapshotText, snapshotLine, snapshotCol)) {
					this.autocompleteAbort = undefined;
					this.cancelAutocomplete();
					this.tui.requestRender();
				}
			}
		})();
		await this.autocompleteRequestTask;
	}

	private setAutocompleteTriggerCharacters(triggerCharacters: string[]): void {
		const next = [...DEFAULT_AUTOCOMPLETE_TRIGGER_CHARACTERS];
		for (const character of triggerCharacters) {
			if (character.length !== 1 || character === "/" || isWhitespaceChar(character) || next.includes(character)) {
				continue;
			}
			next.push(character);
		}
		this.autocompleteTriggerCharacters = next;
		this.autocompleteTriggerPattern = buildTriggerPattern(next);
		this.autocompleteDebouncePattern = buildDebouncePattern(next);
	}

	private getAutocompleteDebounceMs(options: { force: boolean; explicitTab: boolean }): number {
		if (options.explicitTab || options.force) {
			return 0;
		}

		return this.autocompleteDebouncePattern.test(this.completionTextBeforeCursor())
			? ATTACHMENT_AUTOCOMPLETE_DEBOUNCE_MS
			: 0;
	}

	/** True when the text before the cursor, with a removed trigger back in place, continues a symbol-based completion. */
	private isInTriggerContext(): boolean {
		return this.matchesAutocompleteTrigger(this.completionTextBeforeCursor());
	}

	/** The text before the cursor as the provider sees it (completionView): every completion decision reads this. */
	private completionTextBeforeCursor(): string {
		const view = this.completionView();
		return (view.lines[this.state.cursorLine] ?? "").slice(0, view.cursorCol);
	}

	/**
	 * The lines and cursor column the provider sees: the editor's own, or, while the cursor is still in the token of a
	 * removed trigger, with that trigger back in place, so the provider sees the text it completed and continues there.
	 * Forgets the trigger once the token changed (an edit before it, the inserted text shortened, the cursor elsewhere).
	 */
	private completionView(): { lines: string[]; cursorCol: number; trigger?: RemovedTrigger } {
		const { lines, cursorLine, cursorCol } = this.state;
		const trigger = this.removedTrigger;
		if (!trigger) return { lines, cursorCol };
		const line = lines[cursorLine] ?? "";
		const token = line.slice(trigger.col, cursorCol);
		if (
			trigger.line !== cursorLine ||
			cursorCol < trigger.col ||
			!line.startsWith(trigger.before) ||
			!token.startsWith(trigger.inserted) ||
			!removedTriggerTokenRegex.test(token)
		) {
			this.removedTrigger = undefined;
			return { lines, cursorCol };
		}
		const viewLines = [...lines];
		viewLines[cursorLine] = trigger.before + trigger.trigger + line.slice(trigger.col);
		return { lines: viewLines, cursorCol: cursorCol + trigger.trigger.length, trigger };
	}

	/**
	 * Applies a completion item to the editor's text, given the `prefix` it replaces before the cursor. The provider
	 * works on completionView, so the editor maps its result back: a trigger the view put back that the provider left in
	 * place is removed again, and the item's own `trigger` (the `@` of a file search) is removed and remembered, so the
	 * text holds the plain value and completion still continues in it (completionView), e.g. inside an accepted
	 * directory.
	 */
	private insertCompletion(item: AutocompleteItem, prefix: string): void {
		if (!this.autocompleteProvider) return;
		const view = this.completionView();
		const cursorLine = this.state.cursorLine;
		// (A copy: a provider may change the lines it is given in place, and the undo step holds the text before that.)
		const result = this.autocompleteProvider.applyCompletion(
			[...view.lines],
			cursorLine,
			view.cursorCol,
			item,
			prefix,
		);
		this.pushUndoSnapshot();
		this.lastAction = null;
		this.exitHistoryBrowsing();
		this.state.lines = result.lines;
		this.state.cursorLine = result.cursorLine;
		this.setCursorCol(result.cursorCol);
		this.removedTrigger = undefined;

		// The provider replaces `prefix` before the cursor and keeps the rest of the line; a provider that rewrote more
		// leaves the editor nothing it can map back.
		let start = view.cursorCol - prefix.length;
		let line = result.lines[cursorLine] ?? "";
		let cursorCol = result.cursorCol;
		if (result.cursorLine !== cursorLine || start < 0 || !line.startsWith(view.lines[cursorLine]!.slice(0, start))) {
			return;
		}
		// A trigger the view put back before the replaced range is the editor's own, still in the provider's result.
		const shown = view.trigger;
		if (shown && shown.col < start) {
			line = line.slice(0, shown.col) + line.slice(shown.col + shown.trigger.length);
			start -= shown.trigger.length;
			cursorCol -= shown.trigger.length;
		}
		const trigger = item.trigger;
		if (
			trigger &&
			item.value.startsWith(trigger) &&
			line.startsWith(trigger, start) &&
			cursorCol >= start + trigger.length
		) {
			line = line.slice(0, start) + line.slice(start + trigger.length);
			cursorCol -= trigger.length;
			this.removedTrigger = {
				trigger,
				line: cursorLine,
				col: start,
				before: line.slice(0, start),
				// Without the space after a file, so a backspace back into it continues the completion as before.
				inserted: line.slice(start, Math.min(cursorCol, start + item.value.length - trigger.length)),
			};
		}
		this.state.lines[cursorLine] = line;
		this.setCursorCol(cursorCol);
	}

	private async runAutocompleteRequest(
		requestId: number,
		controller: AbortController,
		snapshotText: string,
		snapshotLine: number,
		snapshotCol: number,
		options: { force: boolean; explicitTab: boolean },
	): Promise<void> {
		if (!this.autocompleteProvider) return;

		const view = this.completionView();
		// (The next request waits for this one: once cancelled, only for a moment, as a provider may not heed the signal.)
		const { signal } = controller;
		const cancelled = new Promise<null>((resolve) => {
			signal.addEventListener("abort", () => setTimeout(resolve, CANCELLED_AUTOCOMPLETE_WAIT_MS, null), {
				once: true,
			});
		});
		const suggestions = await Promise.race([
			// Providers may normalize their input in place. Give each request its own snapshot of the lines.
			this.autocompleteProvider.getSuggestions([...view.lines], this.state.cursorLine, view.cursorCol, {
				signal,
				force: options.force,
			}),
			cancelled,
		]);

		if (!this.isAutocompleteRequestCurrent(requestId, controller, snapshotText, snapshotLine, snapshotCol)) {
			return;
		}

		this.autocompleteAbort = undefined;

		if (!suggestions || !Array.isArray(suggestions.items) || suggestions.items.length === 0) {
			this.cancelAutocomplete();
			this.tui.requestRender();
			return;
		}

		if (options.force && options.explicitTab && suggestions.items.length === 1) {
			this.insertCompletion(suggestions.items[0]!, suggestions.prefix);
			this.notifyChange();
			this.tui.requestRender();
			return;
		}

		this.applyAutocompleteSuggestions(suggestions, options.force ? "force" : "regular");
		this.tui.requestRender();
	}

	private isAutocompleteRequestCurrent(
		requestId: number,
		controller: AbortController,
		snapshotText: string,
		snapshotLine: number,
		snapshotCol: number,
	): boolean {
		return (
			!controller.signal.aborted &&
			requestId === this.autocompleteRequestId &&
			this.getText() === snapshotText &&
			this.state.cursorLine === snapshotLine &&
			this.state.cursorCol === snapshotCol
		);
	}

	private applyAutocompleteSuggestions(suggestions: AutocompleteSuggestions, state: "regular" | "force"): void {
		this.autocompletePrefix = suggestions.prefix;
		const view = this.completionView();
		const line = view.lines[this.state.cursorLine] ?? "";
		const start = view.cursorCol - suggestions.prefix.length;
		this.autocompleteToken = {
			line: this.state.cursorLine,
			start,
			before: line.slice(0, start),
			text: line.slice(start, view.cursorCol),
			after: line.slice(view.cursorCol),
			prefix: suggestions.prefix,
			items: suggestions.items,
		};
		this.autocompleteList = this.createAutocompleteList(suggestions.prefix, suggestions.items);

		const bestMatchIndex = this.getBestAutocompleteMatchIndex(suggestions.items, suggestions.prefix);
		if (bestMatchIndex >= 0) {
			this.autocompleteList.setSelectedIndex(bestMatchIndex);
		}

		this.autocompleteState = state;
	}

	private cancelAutocompleteRequest(): void {
		this.autocompleteStartToken += 1;
		if (this.autocompleteDebounceTimer) {
			clearTimeout(this.autocompleteDebounceTimer);
			this.autocompleteDebounceTimer = undefined;
		}
		this.autocompleteAbort?.abort();
		this.autocompleteAbort = undefined;
	}

	private clearAutocompleteUi(): void {
		this.autocompleteState = null;
		this.autocompleteList = undefined;
		this.autocompletePrefix = "";
		this.autocompleteToken = undefined;
	}

	/**
	 * The prefix to apply the open list's item with: the list was computed for a token, and the text may have changed
	 * since (a key typed before the refreshed list arrived). The item replaces that token as it is now; with the stale
	 * prefix the provider would replace the wrong range (and a trigger put back by completionView would stay in the text).
	 * Undefined when the cursor was moved or the text before the token changed.
	 */
	private currentAutocompletePrefix(): string | undefined {
		const token = this.autocompleteToken;
		if (!token || token.start < 0 || this.state.cursorLine !== token.line) return undefined;
		const view = this.completionView();
		const line = view.lines[token.line] ?? "";
		if (view.cursorCol < token.start || !line.startsWith(token.before)) return undefined;
		if (line.length - view.cursorCol !== token.after.length || !line.endsWith(token.after)) return undefined;
		const text = line.slice(token.start, view.cursorCol);
		// Enter or Tab can arrive before the refresh after the user deleted the trigger.
		const trigger = token.text[0];
		if (trigger && (trigger === "/" || this.autocompleteTriggerCharacters.includes(trigger)) && text[0] !== trigger) {
			return undefined;
		}
		return text === token.text ? token.prefix : text;
	}

	private cancelAutocomplete(): void {
		this.cancelAutocompleteRequest();
		this.clearAutocompleteUi();
	}

	/**
	 * Apply the currently selected autocomplete suggestion.
	 * Returns "none" if no completion was applied, "applied" if inserted without submitting,
	 * or "submit" if a slash command name was completed and should be submitted.
	 */
	protected confirmAutocomplete(): "none" | "applied" | "submit" {
		// Enter runs a slash command only from the command-name menu. Path and argument menus can also have a
		// "/" prefix ("look at /tmp/fi", "/open /tm"), so the prefix alone does not identify the menu. Read the
		// context before applying the completion: the completed "/model " already contains a space.
		const submitsCommand =
			this.autocompletePrefix.startsWith("/") && this.isInSlashCommandNameContext(this.completionTextBeforeCursor());
		const applied = this.applySelectedCompletion();
		if (applied === "none") {
			return "none";
		}
		// The list closed without a change: Enter is used up, the prompt is not sent.
		if (applied === "stale") {
			return "applied";
		}

		if (submitsCommand) {
			return "submit";
		}
		this.notifyChange();
		return "applied";
	}

	/** insertCompletion() for an item chosen in the list. False when the provider failed: the text stays as it is. */
	private insertSelected(item: AutocompleteItem, prefix: string): boolean {
		try {
			this.insertCompletion(item, prefix);
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * The item to insert for the token as it is now, `typed`, when `selected` is the list's selected one. Undefined when the
	 * text typed since the list was made rules it out: it matched the token before and does not now, or the token now is
	 * another item of the list. A token that is another item with its symbol (`@readme`) is still a search: it takes that
	 * item, the one the refreshed list selects.
	 */
	private itemForTyped(selected: AutocompleteItem, typed: string): AutocompleteItem | undefined {
		const { text: before, prefix, items } = this.autocompleteToken!;
		if (typed === before || typed === prefix) return selected;
		const name = (text: string) => text.replace(/^[^\p{L}\p{N}]+/u, "");
		const typedName = name(typed);
		if (typedName !== typed) {
			// (The value of a quoted path also has the closing quote.)
			const exact = items.find((item) => item.value === typed || item.value === `${typed}"`);
			if (exact) return exact;
		}
		const matches = (text: string) =>
			fuzzyMatch(text, selected.value).matches || fuzzyMatch(text, selected.label ?? "").matches;
		if (matches(name(before)) && !matches(typedName)) return undefined;
		return selected.value !== typedName && items.some((item) => item.value === typedName) ? undefined : selected;
	}

	/**
	 * Insert the selected autocomplete suggestion and close the menu. Returns "none" if nothing was selected or the text
	 * typed since then does not match it, "stale" if the list no longer fits the text or the provider failed (closed
	 * without a change, see currentAutocompletePrefix).
	 */
	private applySelectedCompletion(): "applied" | "stale" | "none" {
		if (!this.autocompleteState || !this.autocompleteList || !this.autocompleteProvider) {
			return "none";
		}
		const selected = this.autocompleteList.getSelectedItem();
		if (!selected) {
			return "none";
		}

		const prefix = this.currentAutocompletePrefix();
		const item = prefix === undefined ? undefined : this.itemForTyped(selected, prefix);
		const applied = prefix !== undefined && item !== undefined && this.insertSelected(item, prefix);
		this.cancelAutocomplete();
		if (applied) return "applied";
		return prefix !== undefined && item === undefined ? "none" : "stale";
	}

	public isShowingAutocomplete(): boolean {
		return this.autocompleteState !== null;
	}

	private updateAutocomplete(): void {
		if (!this.autocompleteState || !this.autocompleteProvider) return;
		this.requestAutocomplete({ force: this.autocompleteState === "force", explicitTab: false });
	}
}

markSharedRender(Editor, Editor.prototype.renderShared);
