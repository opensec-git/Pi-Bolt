import {
	AltScreenSearchComponent,
	AltScreenSearchIndex,
	type AltScreenSearchMatch,
	getAltScreenSearchMatchKey,
} from "./alt-screen-search.ts";
import { AltScreenFlashContainer } from "./components/alt-screen-flash.ts";
import { ScrollView } from "./components/scroll-view.ts";
import { getKeybindings, type Keybinding } from "./keybindings.ts";
import { isKeyRelease } from "./keys.ts";
import {
	getLayoutBoxesAt,
	getScrollbarGeometry,
	getScrollViewBox,
	getScrollViewsAt,
	type LayoutFrame,
	renderLayoutFrame,
	type ScrollbarGeometry,
} from "./layout.ts";
import { getLayoutNode } from "./layout-node.ts";
import type { Terminal } from "./terminal.ts";
import {
	deleteAllKittyImages,
	deleteAllKittyPlacements,
	deleteKittyImage,
	getCapabilities,
	getKittyImagePlacement,
	getKittyImagePlacementRows,
	type ImageProtocol,
	isImageLine,
	setCapabilities,
	type TerminalCapabilities,
} from "./terminal-image.ts";
import { BoundedTerminalWriter } from "./terminal-writer.ts";
import {
	type Component,
	Container,
	CURSOR_MARKER,
	compositeTuiLine,
	dispatchMouseEvent,
	type OverlayHandle,
	renderLiveLines,
	renderSharedLines,
	retargetMouseEvent,
	TuiBase,
	type TuiMouseButton,
	type TuiMouseDispatchResult,
	type TuiMouseDispatchTarget,
	type TuiMouseEvent,
	type TuiStopOptions,
	VIEWPORT_TUI,
	type ViewportTUI,
} from "./tui.ts";
import {
	endInSameStyle,
	extractAnsiCode,
	getGraphemeCellRange,
	getOsc8LinkAtColumn,
	getWordSegmenter,
	sliceByColumn,
	stripTerminalSequences,
	styleColumns,
	truncateToWidth,
	visibleWidth,
} from "./utils.ts";
import { WheelScrollAccelerator, type WheelScrollLines } from "./wheel-scroll.ts";

const ENTER_ALT_SCREEN = "\x1b[?1049h";
const EXIT_ALT_SCREEN = "\x1b[?1049l";
// What applyLineResets() appends to a row; cutting the row to the width drops it.
const ROW_RESET = "\x1b[0m\x1b]8;;\x07";
const DISABLE_AUTOWRAP = "\x1b[?7l";
const ENABLE_AUTOWRAP = "\x1b[?7h";
const ENABLE_BUTTON_MOTION_MOUSE = "\x1b[?1000h\x1b[?1002h\x1b[?1004h\x1b[?1006h";
const ENABLE_ALL_MOTION_MOUSE = "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1004h\x1b[?1006h";
const DISABLE_MOUSE = "\x1b[?1006l\x1b[?1004l\x1b[?1003l\x1b[?1002l\x1b[?1000l";
const FOCUS_IN = "\x1b[I";

/** Input a terminal can send while it is not focused: mouse reports (SGR or X10), and replies to queries (OSC, DCS, CSI ...R/t/c/n). */
function isUnfocusedReport(data: string): boolean {
	return (
		data.startsWith("\x1b[<") ||
		data.startsWith("\x1b[M") ||
		data.startsWith("\x1b]") ||
		data.startsWith("\x1bP") ||
		/^\x1b\[[?>]?[\d;]*[Rtcn]$/.test(data)
	);
}
const FOCUS_OUT = "\x1b[O";
const BEGIN_SYNCHRONIZED_OUTPUT = "\x1b[?2026h";
const END_SYNCHRONIZED_OUTPUT = "\x1b[?2026l";
/** Rows that scrolling must save over drawing the changed rows, for it to be done. */
const MIN_ROWS_SAVED_BY_SCROLLING = 3;

interface MovedRows {
	/** First and last row of the part of the screen that moved. */
	top: number;
	bottom: number;
	/** How many rows it moved up; negative when it moved down. */
	up: number;
}
const OSC133_ZONE_PREFIX = /^(?:\x1b\]133;[ABC](?:\x07|\x1b\\))+/;
const OSC133_PROMPT_START = /^\x1b\]133;A(?:\x07|\x1b\\)/;
const PAGE_SCROLL_OVERLAP = 4;
/** The keys that act on the viewport: what they do reads the document's lines or its height. */
const VIEWPORT_KEYS: readonly Keybinding[] = [
	"tui.altScreen.search",
	"tui.altScreen.searchNext",
	"tui.altScreen.searchPrevious",
	"tui.altScreen.searchClose",
	"tui.altScreen.pageUp",
	"tui.altScreen.pageDown",
	"tui.altScreen.halfPageUp",
	"tui.altScreen.halfPageDown",
	"tui.altScreen.lineUp",
	"tui.altScreen.lineDown",
	"tui.altScreen.previousPrompt",
	"tui.altScreen.nextPrompt",
	"tui.altScreen.top",
	"tui.altScreen.bottom",
];
const ALT_WHEEL_SCROLL_MULTIPLIER = 5;
const MAX_CACHED_OFFSCREEN_KITTY_IMAGES = 16;
const MAX_CACHED_OFFSCREEN_KITTY_TRANSMISSION_BYTES = 32 * 1024 * 1024;
const MAX_CACHED_OFFSCREEN_KITTY_DECODED_BYTES = 64 * 1024 * 1024;
const DOUBLE_CLICK_INTERVAL_MS = 500;
const COPY_ERROR_FLASH_DURATION_MS = 5000;
// Regular mode delegates double-click selection to the terminal emulator. Fullscreen owns mouse selection,
// so it uses iTerm2's default "characters considered part of a word" set:
// https://github.com/gnachman/iTerm2/blob/7f4ff739721f95d0b93003d8701c4523a7edf261/sources/Settings/iTermPreferences.m#L743
const TERMINAL_WORD_SELECTION_JOINERS = new Set(["/", "-", "+", "\\", "~", "_", "."]);

interface CachedKittyImage {
	transmissionGeneration: number;
	transmissionBytes: number;
	estimatedDecodedBytes: number;
}

interface SelectionPoint {
	row: number;
	col: number;
	scrollView?: ScrollView;
	/** Whether this point lies between terminal cells rather than on a cell. */
	boundary?: boolean;
}

interface SelectionRange {
	start: SelectionPoint;
	end: SelectionPoint;
}

type SelectionGranularity = "character" | "word" | "line";

interface ClickTarget {
	timestamp: number;
	count: number;
	row: number;
	scrollView?: ScrollView;
	wordStart: number;
	wordEnd: number;
}

interface SgrMouseEvent {
	button: number;
	x: number;
	y: number;
	release: boolean;
}

interface WheelEvent {
	direction: -1 | 1;
	x: number;
	y: number;
	button: number;
}

interface ScrollbarDrag {
	scrollView: ScrollView;
	grabOffset: number;
	/** Pointer and document coordinates at the instant the user grabbed a partially loaded scrollbar. */
	origin?: { y: number; scrollTop: number };
}

interface ScrollbarTarget {
	scrollView: ScrollView;
	geometry: ScrollbarGeometry;
}

interface ScrollToEndIndicatorRect {
	row: number;
	column: number;
	width: number;
}

type SearchSelectionMode = "query" | "retain" | "next" | "previous";

interface ActiveSearch {
	component: AltScreenSearchComponent;
	index: AltScreenSearchIndex;
	overlay?: OverlayHandle;
	query: string;
	matches: AltScreenSearchMatch[];
	selectedIndex: number;
	selectedKey?: string;
	anchorRow: number;
	selectionMode: SearchSelectionMode;
}

interface SearchHighlightRange {
	startCol: number;
	endCol: number;
	current: boolean;
}

export interface TuiAltScreenOptions {
	/**
	 * Logical lines moved for each mouse-wheel event (default: 1). `"auto"` accelerates fast wheel
	 * spins on terminals that send one event per notch. Alt+wheel moves five times as far.
	 */
	wheelScrollLines?: WheelScrollLines;
	/** Capture mouse events for viewport scrolling and application-owned text selection. */
	mouse?: boolean;
	/** Style a non-current transcript search match. */
	searchMatchStyle?: (text: string) => string;
	/** Style the current transcript search match. */
	searchCurrentMatchStyle?: (text: string) => string;
	/** Style a transcript search navigation button. */
	searchNavigationButtonStyle?: (text: string, hovered: boolean) => string;
	/**
	 * Render a clickable jump-to-end label. It is centered on the last row of a follow-end
	 * primary scroll view while that view is scrolled away from its end.
	 */
	scrollToEndIndicator?: () => string;
	/** Open an OSC 8 hyperlink activated with a primary-button click. */
	openUrl?: (url: string) => void;
	/** Handle an unmodified secondary-button press for clipboard paste. Currently enabled on Windows only. */
	onRightClickPaste?: () => void;
	/** Automatically copy selected text to the clipboard on mouse release (default: true). */
	copyOnSelect?: boolean;
	/**
	 * Copy selected text to the system clipboard. Return `true` on success, an error message to
	 * display on failure, or `false` for a generic error. When omitted, the selection is copied
	 * via an OSC 52 write.
	 */
	copySelection?: (text: string) => Promise<boolean | string>;
}

// Terminals that forward the right-click to mouse-tracking apps and also paste
// the clipboard themselves. pi's synthetic paste would duplicate their paste.
const RIGHT_CLICK_PASTING_TERMINALS = new Set(["vscode", "tabby"]);
const EMPTY_IMAGE_ROWS: ReadonlySet<string> = new Set();

function terminalPastesOnRightClick(): boolean {
	const termProgram = process.env.TERM_PROGRAM?.toLowerCase();
	return termProgram !== undefined && RIGHT_CLICK_PASTING_TERMINALS.has(termProgram);
}

function isPlainPrintableAscii(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c < 0x20 || c > 0x7e) return false;
	}
	return true;
}

/** Whether any cell-visible style (background, underline, inverse, strikethrough, overline) is active at `end` of `line`. */
function hasTrailingCellStyle(line: string, end: number): boolean {
	let bg = false;
	let ul = false;
	let inv = false;
	let strike = false;
	let over = false;
	let start = 0;
	if (!line.includes("\x1b]")) {
		if (
			end >= 4 &&
			line.charCodeAt(end - 1) === 109 &&
			line.charCodeAt(end - 2) === 48 &&
			line.charCodeAt(end - 3) === 91 &&
			line.charCodeAt(end - 4) === 27
		) {
			return false;
		}
		if (
			end >= 3 &&
			line.charCodeAt(end - 1) === 109 &&
			line.charCodeAt(end - 2) === 91 &&
			line.charCodeAt(end - 3) === 27
		) {
			return false;
		}
		if (end >= 4) {
			const lastReset = line.lastIndexOf("\x1b[0m", end - 4);
			if (lastReset !== -1) start = lastReset + 4;
		}
	}
	let i = line.indexOf("\x1b", start);
	while (i !== -1 && i < end) {
		if (i + 1 >= end) return true;
		if (line.charCodeAt(i + 1) !== 91 /* [ */) return true;
		let j = i + 2;
		while (j < end) {
			const ch = line.charCodeAt(j);
			if (ch >= 0x40 && ch <= 0x7e) break;
			j++;
		}
		if (j >= end || line.charCodeAt(j) !== 109 /* m */) return true;
		if (j === i + 2) {
			bg = false;
			ul = false;
			inv = false;
			strike = false;
			over = false;
		} else {
			let k = i + 2;
			while (k < j) {
				let code = 0;
				let hasDigit = false;
				let sep = 0;
				while (k < j) {
					const d = line.charCodeAt(k);
					if (d === 59 /* ; */ || d === 58 /* : */) {
						sep = d;
						k++;
						break;
					}
					if (d >= 48 && d <= 57) {
						code = code * 10 + (d - 48);
						hasDigit = true;
					}
					k++;
				}
				if (!hasDigit || code === 0) {
					bg = false;
					ul = false;
					inv = false;
					strike = false;
					over = false;
				} else if (code === 4) {
					if (sep === 58 /* : */) {
						let sub = 0;
						let hasSub = false;
						while (k < j) {
							const d = line.charCodeAt(k);
							if (d === 59 /* ; */) {
								k++;
								break;
							}
							if (d >= 48 && d <= 57) {
								sub = sub * 10 + (d - 48);
								hasSub = true;
							}
							k++;
						}
						ul = hasSub ? sub !== 0 : true;
					} else {
						ul = true;
					}
				} else if (code === 21) {
					ul = true;
				} else if (code === 24) {
					ul = false;
				} else if (code === 7) {
					inv = true;
				} else if (code === 27) {
					inv = false;
				} else if (code === 9) {
					strike = true;
				} else if (code === 29) {
					strike = false;
				} else if (code === 53) {
					over = true;
				} else if (code === 55) {
					over = false;
				} else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) {
					bg = true;
				} else if (code === 49) {
					bg = false;
				} else if (code === 48 || code === 38 || code === 58) {
					if (code === 48) bg = true;
					// Skip extended color arguments (5;N or 2;R;G;B, or colon sub-parameters like 38:2:R:G:B)
					// while continuing to parse subsequent SGR codes in the same sequence.
					if (sep === 58 /* : */) {
						const nextSep = line.indexOf(";", k);
						k = nextSep === -1 || nextSep >= j ? j : nextSep + 1;
					} else if (sep === 59 /* ; */ && k < j) {
						let mode = 0;
						let modeSep = 0;
						while (k < j) {
							const d = line.charCodeAt(k);
							if (d === 59 /* ; */ || d === 58 /* : */) {
								modeSep = d;
								k++;
								break;
							}
							if (d >= 48 && d <= 57) mode = mode * 10 + (d - 48);
							k++;
						}
						if (modeSep === 58 /* : */) {
							const nextSep = line.indexOf(";", k);
							k = nextSep === -1 || nextSep >= j ? j : nextSep + 1;
						} else if (modeSep === 59 /* ; */) {
							const skipParams = mode === 5 ? 1 : mode === 2 ? 3 : 0;
							for (let s = 0; s < skipParams && k < j; s++) {
								const nextSep = line.indexOf(";", k);
								k = nextSep === -1 || nextSep >= j ? j : nextSep + 1;
							}
						}
					}
				}
			}
		}
		i = line.indexOf("\x1b", j + 1);
	}
	return bg || ul || inv || strike || over;
}

/** Strip trailing ASCII spaces after an EL2 clear when no background/underline/inverse/strikethrough/overline is active. */
function trimUnstyledTrailingSpaces(line: string): string {
	const len = line.length;
	if (len === 0) return line;
	let suffixStart = len;
	if (line.endsWith(ROW_RESET)) suffixStart = len - ROW_RESET.length;
	else if (line.endsWith("\x1b[0m")) suffixStart = len - 4;
	let trimEnd = suffixStart;
	while (trimEnd > 0 && line.charCodeAt(trimEnd - 1) === 32) trimEnd--;
	if (trimEnd === suffixStart) return line;
	if (trimEnd === 0) return suffixStart === len ? "" : line.slice(suffixStart);
	if (line.indexOf("\x1b") === -1) return line.slice(0, trimEnd);
	if (hasTrailingCellStyle(line, trimEnd)) return line;
	return suffixStart === len ? line.slice(0, trimEnd) : line.slice(0, trimEnd) + line.slice(suffixStart);
}

const SGR_SEQUENCE = /\x1b\[[0-9;:]*m/g;
/** In finishInputs, for a row that overwriteDrawnText() changed: no row of a frame is this. */
const OVERWRITTEN_ROW = "\0";

/** Alternate-screen TUI with a scrollable, application-owned viewport. */
export class TuiAltScreen extends TuiBase implements ViewportTUI {
	readonly mode = "fullscreen" as const;
	readonly [VIEWPORT_TUI] = true as const;
	private previousScreen: string[] = [];
	private previousScreenWidth = 0;
	private previousScreenHeight = 0;
	private previousCursorState = "";
	// Each row has two forms: resolved for composition, then finished for the terminal. Keep the
	// input of each stage so stationary rows and rows moved by scrolling can reuse their output.
	private resolvedRows: string[] = [];
	private resolvedRowsCursor = false;
	private finishInputs: string[] = [];
	private frameScrollTop = 0;
	private imageRows: ReadonlySet<string> = EMPTY_IMAGE_ROWS;
	private readonly scrollRowsDisabled: boolean;
	private readonly syncOutputDisabled: boolean;
	private readonly requestViewRenderBound: () => void;
	private layoutRoot: Component | undefined;
	private currentLayout: LayoutFrame | undefined;
	/** Where the last frame shows the text of components that overwriteDrawnText() was called for (isDrawnBy()). */
	private overwriteOwners: Map<Component, { row: number; column: number }> | undefined;
	private readonly implicitDocument: Component;
	private readonly implicitScrollView: ScrollView;
	private readonly flashes: AltScreenFlashContainer;
	private altScreenActive = false;
	private imageProtocol: ImageProtocol = null;
	private savedCapabilities?: TerminalCapabilities;
	private readonly uploadedKittyImages = new Map<number, CachedKittyImage>();
	private selectionAnchor?: SelectionPoint;
	private selectionFocus?: SelectionPoint;
	private selectionGranularity: SelectionGranularity = "character";
	private selectionInitialRange?: SelectionRange;
	private lastClick?: ClickTarget;
	private selectionDragPointer?: { x: number; y: number };
	private selectionAutoScrollDirection: -1 | 0 | 1 = 0;
	private selectionAutoScrollTimer?: NodeJS.Timeout;
	private selectionPressActive = false;
	/** The overlay the selection started on: it ends when that overlay is gone, and other text is in its place. */
	private selectionOverlay?: Component;
	private scrollbarDrag?: ScrollbarDrag;
	private scrollbarHover?: ScrollView;
	private scrollToEndIndicatorRect?: ScrollToEndIndicatorRect;
	private activeSearch?: ActiveSearch;
	private pressedUrl?: string;
	private selectionDragged = false;
	private mouseCapture?: TuiMouseDispatchTarget;
	private mousePressTarget?: TuiMouseDispatchTarget;
	private mousePressPoint?: { x: number; y: number };
	private mousePressMoved = false;
	private lastComponentClick?: {
		timestamp: number;
		count: number;
		component: Component;
		x: number;
		y: number;
	};
	private readonly wheelScroll: WheelScrollAccelerator;
	private readonly mouseEnabled: boolean;
	private readonly searchMatchStyle: (text: string) => string;
	private readonly searchCurrentMatchStyle: (text: string) => string;
	private readonly searchNavigationButtonStyle: (text: string, hovered: boolean) => string;
	private readonly scrollToEndIndicator?: () => string;
	private readonly openUrl?: (url: string) => void;
	private readonly onRightClickPaste?: () => void;
	private copyOnSelect: boolean;
	private readonly copySelection?: (text: string) => Promise<boolean | string>;
	private trimHistoryAtEnd = false;
	private layingOutWholeDocument = false;
	/**
	 * Complete a partially loaded document for export, search or absolute navigation. Return whether the
	 * layout needs refreshing. Without a paging hook, viewport input also requests the whole document. A number also
	 * means it does, and is the rows the completion added above the rows of the last frame: without one, the change in
	 * the document's height is taken to be that, including rows added below since the last frame.
	 */
	beforeDocumentRead: (() => boolean | number) | undefined;
	/**
	 * Materialize the requested range in the primary document. Its first row is measured from the end.
	 * The range includes the viewport and any active selection. Return undefined when unchanged, or the
	 * number of prepended rows (zero when replacing measured placeholders).
	 */
	beforeViewportScroll?: (rowsFromEnd: number, viewportHeight: number) => number | undefined;
	/** The viewport returned to the end. Older pages can be released once no selection, search or drag needs them. */
	onViewportFollowEnd?: () => void;

	constructor(
		terminal: Terminal,
		showHardwareCursor?: boolean,
		logDirectory?: string,
		options: TuiAltScreenOptions = {},
	) {
		super(terminal, showHardwareCursor, logDirectory);
		this.implicitDocument = {
			// (Shared lines: only the layout reads them.)
			render: (width) => super.renderShared(width),
			handleMouse: (event) => super.handleMouse(event),
			invalidate: () => {
				for (const child of this.childView) child.invalidate?.();
			},
		};
		this.implicitScrollView = new ScrollView(this.implicitDocument, { follow: "end", primary: true });
		this.flashes = new AltScreenFlashContainer(() => this.requestRender());
		this.wheelScroll = new WheelScrollAccelerator(options.wheelScrollLines ?? 1);
		this.mouseEnabled = options.mouse ?? true;
		this.searchMatchStyle = options.searchMatchStyle ?? ((text) => `\x1b[4m${text}\x1b[24m`);
		this.searchCurrentMatchStyle = options.searchCurrentMatchStyle ?? ((text) => `\x1b[1;7m${text}\x1b[22;27m`);
		this.searchNavigationButtonStyle = options.searchNavigationButtonStyle ?? ((text) => text);
		this.scrollToEndIndicator = options.scrollToEndIndicator;
		this.openUrl = options.openUrl;
		this.onRightClickPaste = options.onRightClickPaste;
		this.copyOnSelect = options.copyOnSelect ?? true;
		this.copySelection = options.copySelection;
		this.scrollRowsDisabled = process.env.PI_TUI_SCROLL_ROWS === "0";
		const term = process.env.TERM?.toLowerCase() ?? "";
		const inTmuxOrScreen =
			process.env.TMUX !== undefined ||
			process.env.STY !== undefined ||
			term.startsWith("tmux") ||
			term.startsWith("screen");
		// Inside tmux/screen, CSI 2026 synchronized output buffers DECSTBM scroll regions and flushes the full
		// 40+ row screen diff to the client instead of forwarding a 15-byte scroll. TuiAltScreen already writes
		// the entire frame in a single terminal.write() syscall.
		this.syncOutputDisabled =
			process.env.PI_TUI_SYNC_OUTPUT === "0" || (process.env.PI_TUI_SYNC_OUTPUT !== "1" && inTmuxOrScreen);
		this.requestViewRenderBound = () => this.requestViewRender();
		this.addInputListener((data) => this.handleViewportInput(data));
	}

	get viewportTop(): number {
		return this.getPrimaryScrollView().scrollTop;
	}

	get isFollowingOutput(): boolean {
		return this.getPrimaryScrollView().isFollowingEnd;
	}

	setWheelScrollLines(lines: WheelScrollLines): void {
		this.wheelScroll.setLines(lines);
	}

	getCopyOnSelect(): boolean {
		return this.copyOnSelect;
	}

	setCopyOnSelect(enabled: boolean): void {
		this.copyOnSelect = enabled;
	}

	/** Whether the fullscreen viewport has a non-empty active text selection. */
	hasActiveSelection(): boolean {
		return this.getActiveSelectionText() !== undefined;
	}

	/** Copy the active fullscreen text selection, if any, using the configured selection clipboard path. */
	async copyActiveSelectionToClipboard(): Promise<boolean> {
		const text = this.getActiveSelectionText();
		if (!text) return false;
		return this.copyTextToClipboard(text);
	}

	/** Drop the text selection and multi-click history, e.g. before the host replaces the transcript. */
	resetTextSelection(): void {
		this.clearTextSelection();
		this.lastClick = undefined;
		if (this.trimHistoryAtEnd) this.requestRender();
	}

	/**
	 * Whether the text at `row` and `column` is what `owner` drew, whose change from `from` to `to` is reported already: the
	 * component laid out there gives the same lines now but for that. Rendered once after a frame, and not for each step.
	 */
	private isDrawnBy(
		owner: Component | undefined,
		row: number,
		column: number,
		text: string,
		from: string,
		to: string,
	): boolean {
		const known = owner && this.overwriteOwners?.get(owner);
		if (known) return known.row === row && known.column === column;
		if (!this.currentLayout) return false;
		const box = getLayoutBoxesAt(this.currentLayout, column, row).find((candidate) => candidate.lines);
		if (!box?.lines) return false;
		const index = row - box.rect.y + (box.lineOffset ?? 0);
		const height = box.lines.length;
		// (Read before the component renders: its lines may be changed in place.)
		const line = box.lines[index];
		const start = line?.indexOf(text) ?? -1;
		if (line === undefined || start === -1) return false;
		const before = line.slice(0, start);
		if (box.rect.x + visibleWidth(before) !== column) return false;
		const lines =
			renderLiveLines(box.component, box.rect.width)?.lines ?? renderSharedLines(box.component, box.rect.width);
		if (lines.length !== height || lines[index] !== before + to + line.slice(start + from.length)) return false;
		if (owner) {
			this.overwriteOwners ??= new Map();
			this.overwriteOwners.set(owner, { row, column });
		}
		return true;
	}

	/** The next frame sets the cursor again, also when it is where it was. */
	protected override hideTerminalCursor(): void {
		super.hideTerminalCursor();
		this.previousCursorState = "";
	}

	protected override overwriteDrawnText(text: string, from: string, to: string, owner?: Component): boolean {
		const screen = this.previousScreen;
		if (
			!this.altScreenActive ||
			// (Some terminals keep an image in the cells it covers.)
			this.imageRows.size > 0 ||
			this.previousScreenWidth !== this.terminal.columns ||
			this.previousScreenHeight !== this.terminal.rows ||
			this.previousCursorState === "" ||
			!text.startsWith(from) ||
			visibleWidth(from) !== visibleWidth(to) ||
			// (The text after it would change its style.)
			!endInSameStyle(from, to)
		) {
			return false;
		}
		let row = -1;
		for (let i = 0; i < screen.length; i++) {
			if (!screen[i]!.includes(text)) continue;
			// (Which of two spinners with the same text it is can't be told.)
			if (row !== -1) return false;
			row = i;
		}
		if (row === -1) return false;
		const line = screen[row]!;
		const start = line.indexOf(text);
		if (line.indexOf(text, start + 1) !== -1) return false;
		const before = line.slice(0, start);
		// What the text before it leaves on: colors, which are set again here. A hyperlink is left to a frame.
		if (before.includes("\x1b]")) return false;
		const column = visibleWidth(before);
		if (!this.isDrawnBy(owner, row, column, text, from, to)) return false;
		const styles = before.match(SGR_SEQUENCE)?.join("") ?? "";
		const cell = `\x1b[${row + 1};${column + 1}H${styles}${to}\x1b[0m${this.previousCursorState}`;
		this.terminal.write(this.syncOutputDisabled ? cell : BEGIN_SYNCHRONIZED_OUTPUT + cell + END_SYNCHRONIZED_OUTPUT);
		screen[row] = before + to + line.slice(start + from.length);
		// The row no longer is what its input gives: the next frame finishes it again.
		this.finishInputs[row] = OVERWRITTEN_ROW;
		return true;
	}

	/** The lines of the last rendered frame, one per terminal row, as written to the terminal. */
	getScreenLines(): string[] {
		return [...this.previousScreen];
	}

	setLayoutRoot(component: Component | undefined): void {
		if (this.layoutRoot === component) return;
		this.layoutRoot = component;
		this.currentLayout = undefined;
		this.requestRender();
	}

	override render(width: number): readonly string[] {
		const changed = this.completeDocument();
		if (!this.stopped) {
			if (this.beforeViewportScroll && this.isFollowingOutput) this.trimHistoryAtEnd = true;
			if (changed || this.trimHistoryAtEnd) this.requestRender();
		}
		return this.layoutRoot?.render(width) ?? super.render(width);
	}

	/** Preserve absolute scroll and selection coordinates before a setting changes historical row heights. */
	prepareDocumentReflow(): void {
		if (!this.isFollowingOutput || this.selectionPressActive || this.getSelectionBounds()) this.layoutWholeDocument();
	}

	private completeDocument(): boolean {
		if (!this.beforeDocumentRead) return false;
		const view = this.getPrimaryScrollView();
		const oldHeight = this.currentLayout && getScrollViewBox(this.currentLayout, view)?.children[0]?.rect.height;
		const oldTop = view.scrollTop;
		const following = view.isFollowingEnd;
		const completed = this.beforeDocumentRead();
		// (Nothing returned, as from a hook written before it could return a count, is nothing completed.)
		if (completed === false || completed === undefined) return false;
		if (
			this.beforeViewportScroll &&
			oldHeight !== undefined &&
			!this.stopped &&
			(!following || this.selectionAnchor || this.lastClick)
		) {
			let added = typeof completed === "number" ? completed : undefined;
			// A new width moves the rows: the view finds the text at its top again only from lines laid out at the old one.
			const rewraps = this.previousScreenWidth > 0 && this.previousScreenWidth !== this.terminal.columns;
			if (added !== undefined && !rewraps) {
				view.updateLayout(oldHeight + added, view.viewportHeight, () => this.requestRender());
			} else {
				// Measure the prefix at the width of the current frame, even if a resize triggered this read.
				const layout = renderLayoutFrame(
					this.layoutRoot ?? this.implicitScrollView,
					this.previousScreenWidth,
					this.previousScreenHeight,
					() => this.requestRender(),
				);
				added ??= (getScrollViewBox(layout, view)?.children[0]?.rect.height ?? oldHeight) - oldHeight;
			}
			this.shiftSelection(view, added);
			if (!following) view.scrollTo(oldTop + added, { disableFollow: true });
		}
		return true;
	}

	private layoutWholeDocument(): boolean {
		if (!this.beforeViewportScroll || !this.completeDocument()) return false;
		this.layingOutWholeDocument = true;
		try {
			this.renderNow();
		} finally {
			this.layingOutWholeDocument = false;
		}
		return true;
	}

	private shiftSelection(view: ScrollView, added: number): void {
		// Word and line selection endpoints can also be the initial range's endpoints.
		const points = new Set([
			this.selectionAnchor,
			this.selectionFocus,
			this.selectionInitialRange?.start,
			this.selectionInitialRange?.end,
			this.lastClick,
		]);
		for (const point of points) {
			if (point?.scrollView === view) point.row += added;
		}
	}

	protected override getMountedRoots(): readonly Component[] {
		return this.layoutRoot ? [this.layoutRoot] : this.childComponents();
	}

	private getPrimaryScrollView(): ScrollView {
		return this.currentLayout?.primaryScrollView ?? this.implicitScrollView;
	}

	protected override beforeTerminalStart(): void {
		this.stopSelectionAutoScroll();
		this.selectionPressActive = false;
		this.stopScrollbarHover();
		this.stopScrollbarDrag();
		this.flashes.dispose();
		this.altScreenActive = true;
		const capabilities = getCapabilities();
		this.imageProtocol = capabilities.images;
		this.uploadedKittyImages.clear();
		if (capabilities.images === "iterm2") {
			this.savedCapabilities = capabilities;
			setCapabilities({ ...capabilities, images: null });
			this.invalidate();
		}
		this.selectionAnchor = undefined;
		this.selectionFocus = undefined;
		this.selectionGranularity = "character";
		this.selectionInitialRange = undefined;
		this.lastClick = undefined;
		this.pressedUrl = undefined;
		this.selectionDragged = false;
		this.clearComponentMouseGesture();
		this.lastComponentClick = undefined;
		this.resetRenderState();
		const term = process.env.TERM?.toLowerCase() ?? "";
		// Multiplexers can lag when every pointer movement is forwarded. Button-motion
		// tracking preserves clicks, wheel events, selections, and scrollbar dragging.
		const mouseSequence =
			process.env.TMUX !== undefined ||
			process.env.ZELLIJ !== undefined ||
			process.env.STY !== undefined ||
			term.startsWith("tmux") ||
			term.startsWith("screen")
				? ENABLE_BUTTON_MOTION_MOUSE
				: ENABLE_ALL_MOTION_MOUSE;
		this.terminal.write(
			`${ENTER_ALT_SCREEN}${DISABLE_AUTOWRAP}${this.mouseEnabled ? mouseSequence : ""}\x1b[2J\x1b[H\x1b[?25l`,
		);
	}

	protected override beforeTerminalStop(_options: TuiStopOptions): void {
		this.closeSearch();
		this.stopSelectionAutoScroll();
		this.selectionPressActive = false;
		this.stopScrollbarHover();
		this.stopScrollbarDrag();
		this.clearComponentMouseGesture();
		this.flashes.dispose();
		if (!this.altScreenActive) return;
		this.terminal.write(
			`${BEGIN_SYNCHRONIZED_OUTPUT}${this.deleteKittyImages()}${this.mouseEnabled ? DISABLE_MOUSE : ""}${ENABLE_AUTOWRAP}${END_SYNCHRONIZED_OUTPUT}`,
		);
		this.uploadedKittyImages.clear();
	}

	protected override afterTerminalStop(options: TuiStopOptions): void {
		if (!this.altScreenActive) return;
		this.altScreenActive = false;
		if (options.preserveScreen) {
			this.terminal.write(`${BEGIN_SYNCHRONIZED_OUTPUT}${EXIT_ALT_SCREEN}\x1b[?25h${END_SYNCHRONIZED_OUTPUT}`);
		} else {
			const width = Math.max(1, this.terminal.columns);
			const document = this.render(width);
			// Subclasses can override these hooks for the whole document. Preserve their
			// call shape while streaming the built-in row-local transforms on demand.
			const customTransforms =
				this.resolveFakeCursors !== super.resolveFakeCursors || this.applyLineResets !== super.applyLineResets;
			const transformed = customTransforms
				? this.applyLineResets(
						this.resolveFakeCursors(document).map((line) =>
							line.replace(OSC133_ZONE_PREFIX, "").replaceAll(CURSOR_MARKER, ""),
						),
					)
				: undefined;
			const count = transformed?.length ?? document.length;
			const output = new BoundedTerminalWriter((data) => this.terminal.write(data));
			output.append(BEGIN_SYNCHRONIZED_OUTPUT + EXIT_ALT_SCREEN + DISABLE_AUTOWRAP);
			const single = [""];
			for (let row = 0; row < count; row++) {
				let line: string;
				if (transformed) {
					line = transformed[row] ?? "";
				} else {
					const resolved = this.resolveFakeCursor(document[row]!);
					single[0] = resolved.replace(OSC133_ZONE_PREFIX, "").replaceAll(CURSOR_MARKER, "");
					line = this.applyLineResets(single)[0]!;
				}
				output.append(row > 0 ? "\r\n\r\x1b[2K" : "\r\x1b[2K");
				output.append(
					isImageLine(line) || visibleWidth(line) <= width
						? line
						: // Claim T3: close the cut row's color and hyperlink.
							sliceByColumn(line, 0, width, true) + ROW_RESET,
				);
			}
			output.append(`\x1b[0m${ENABLE_AUTOWRAP}\r\n\x1b[?25h${END_SYNCHRONIZED_OUTPUT}`);
			output.flush();
		}
		if (this.savedCapabilities) {
			setCapabilities(this.savedCapabilities);
			this.savedCapabilities = undefined;
		}
	}

	protected override getExitRestorePrefix(): string {
		const prefix = super.getExitRestorePrefix();
		if (!this.altScreenActive) return prefix;
		return `${END_SYNCHRONIZED_OUTPUT}${this.mouseEnabled ? DISABLE_MOUSE : ""}${ENABLE_AUTOWRAP}${prefix}`;
	}

	protected override getExitRestoreSuffix(): string {
		// Kitty keyboard flags are per screen, so the terminal pops them before the alternate screen is left.
		return `${super.getExitRestoreSuffix()}${this.altScreenActive ? `${EXIT_ALT_SCREEN}\x1b[?25h` : ""}`;
	}

	private deleteKittyImages(): string {
		return this.imageProtocol === "kitty" ? deleteAllKittyImages() : "";
	}

	private prepareKittyScreen(screen: string[]): { lines: string[]; evictedImageDeletion: string } {
		const visibleImageIds = new Set<number>();
		const lines = screen.map((line) => {
			const placement = getKittyImagePlacement(line);
			if (!placement) return line;
			visibleImageIds.add(placement.imageId);

			const cachedImage = this.uploadedKittyImages.get(placement.imageId);
			const nextCachedImage = {
				transmissionGeneration: placement.transmissionGeneration,
				transmissionBytes: placement.transmissionBytes,
				estimatedDecodedBytes: placement.estimatedDecodedBytes,
			};
			if (cachedImage) this.uploadedKittyImages.delete(placement.imageId);
			this.uploadedKittyImages.set(placement.imageId, nextCachedImage);

			return cachedImage?.transmissionGeneration === placement.transmissionGeneration
				? placement.replacementLine
				: line;
		});

		let cachedOffscreenImageCount = 0;
		let cachedOffscreenTransmissionBytes = 0;
		let cachedOffscreenDecodedBytes = 0;
		for (const [imageId, cachedImage] of this.uploadedKittyImages) {
			if (visibleImageIds.has(imageId)) continue;
			cachedOffscreenImageCount += 1;
			cachedOffscreenTransmissionBytes += cachedImage.transmissionBytes;
			cachedOffscreenDecodedBytes += cachedImage.estimatedDecodedBytes;
		}

		let evictedImageDeletion = "";
		for (const [imageId, cachedImage] of this.uploadedKittyImages) {
			if (
				cachedOffscreenImageCount <= MAX_CACHED_OFFSCREEN_KITTY_IMAGES &&
				cachedOffscreenTransmissionBytes <= MAX_CACHED_OFFSCREEN_KITTY_TRANSMISSION_BYTES &&
				cachedOffscreenDecodedBytes <= MAX_CACHED_OFFSCREEN_KITTY_DECODED_BYTES
			) {
				break;
			}
			if (visibleImageIds.has(imageId)) continue;
			evictedImageDeletion += deleteKittyImage(imageId);
			this.uploadedKittyImages.delete(imageId);
			cachedOffscreenImageCount -= 1;
			cachedOffscreenTransmissionBytes -= cachedImage.transmissionBytes;
			cachedOffscreenDecodedBytes -= cachedImage.estimatedDecodedBytes;
		}
		return { lines, evictedImageDeletion };
	}

	protected override resetRenderState(): void {
		this.previousScreen = [];
		this.finishInputs = [];
		this.resolvedRows = [];
		this.imageRows = EMPTY_IMAGE_ROWS;
		this.previousScreenWidth = 0;
		this.previousScreenHeight = 0;
		this.previousCursorState = "";
		this.currentLayout = undefined;
	}

	scrollBy(lines: number): void {
		this.scrollViewBy(this.getPrimaryScrollView(), lines);
		this.requestViewRender();
	}

	private scrollViewBy(view: ScrollView, lines: number): number {
		if (view !== this.getPrimaryScrollView()) return view.scrollBy(lines);
		if (!Number.isFinite(lines)) return 0;
		lines = Math.trunc(lines);
		if (lines === 0 || (lines > 0 && view.isFollowingEnd)) return view.scrollBy(lines);
		const changed = this.updateViewportWindow(this.currentLayout, view, lines);
		const remaining = view.scrollBy(lines);
		if (view.isFollowingEnd) this.trimHistoryAtEnd = true;
		if (changed) this.renderNow();
		return remaining;
	}

	private updateViewportWindow(layout: LayoutFrame | undefined, view: ScrollView, lines: number): boolean {
		if (
			!this.beforeViewportScroll ||
			!layout ||
			this.layingOutWholeDocument ||
			this.activeSearch ||
			this.scrollbarDrag
		)
			return false;
		const height = getScrollViewBox(layout, view)?.children[0]?.rect.height;
		if (height === undefined) return false;
		const top = view.scrollTop;
		const following = view.isFollowingEnd;
		let start = Math.max(view.viewportHeight, height - top - lines);
		let end = start - view.viewportHeight;
		if (this.selectionPressActive || this.getSelectionBounds()) {
			for (const point of [
				this.selectionAnchor,
				this.selectionFocus,
				this.selectionInitialRange?.start,
				this.selectionInitialRange?.end,
			]) {
				if (point?.scrollView !== view) continue;
				start = Math.max(start, height - point.row);
				end = Math.min(end, height - point.row - 1);
			}
		}
		const added = this.beforeViewportScroll(start, start - end);
		if (added === undefined) return false;
		if (added !== 0) {
			this.shiftSelection(view, added);
			view.updateLayout(height + added, view.viewportHeight, () => this.requestRender());
			if (!following) view.scrollTo(top + added, { disableFollow: true });
		}
		this.contentChanged = true;
		return true;
	}

	scrollToTop(): void {
		this.layoutWholeDocument();
		this.getPrimaryScrollView().scrollToStart();
		this.requestViewRender();
	}

	scrollToBottom(): void {
		this.getPrimaryScrollView().scrollToEnd();
		this.trimHistoryAtEnd = true;
		this.requestViewRender();
	}

	private scrollToPrompt(direction: -1 | 1): void {
		this.layoutWholeDocument();
		if (!this.currentLayout) return;
		const scrollView = this.getPrimaryScrollView();
		const lines = getScrollViewBox(this.currentLayout, scrollView)?.scrollContentLines;
		if (!lines) return;

		for (let row = scrollView.scrollTop + direction; row >= 0 && row < lines.length; row += direction) {
			if (!OSC133_PROMPT_START.test(lines[row] ?? "")) continue;
			scrollView.scrollTo(row);
			if (scrollView.isFollowingEnd) this.trimHistoryAtEnd = true;
			this.requestViewRender();
			return;
		}
	}

	private toggleSearch(): void {
		if (this.activeSearch) {
			this.closeSearch();
			return;
		}
		this.layoutWholeDocument();
		const component = new AltScreenSearchComponent(
			(query) => this.updateSearchQuery(query),
			this.searchNavigationButtonStyle,
		);
		const search: ActiveSearch = {
			component,
			index: new AltScreenSearchIndex(),
			query: "",
			matches: [],
			selectedIndex: -1,
			anchorRow: this.getPrimaryScrollView().scrollTop,
			selectionMode: "query",
		};
		this.activeSearch = search;
		search.overlay = this.showOverlay(component, {
			anchor: "top-right",
			width: "40%",
			minWidth: 32,
			margin: 1,
		});
	}

	private closeSearch(): void {
		const search = this.activeSearch;
		if (!search) return;
		this.activeSearch = undefined;
		if (this.isFollowingOutput) this.trimHistoryAtEnd = true;
		search.overlay?.hide();
		this.requestRender();
	}

	private updateSearchQuery(query: string): void {
		const search = this.activeSearch;
		if (!search || query === search.query) return;
		const selected = search.matches[search.selectedIndex];
		search.anchorRow = selected?.segments[0]?.row ?? this.getPrimaryScrollView().scrollTop;
		search.query = query;
		search.selectionMode = "query";
		search.component.setResult(-1, 0);
		this.requestRender();
	}

	private navigateSearch(direction: -1 | 1): void {
		const search = this.activeSearch;
		if (!search?.query) return;
		// (A step before this one that no frame has taken yet: each key counts.)
		if (search.selectionMode !== "retain" && this.currentLayout) this.refreshSearch(this.currentLayout);
		search.selectionMode = direction < 0 ? "previous" : "next";
		this.requestRender();
	}

	private getSearchNavigationDirectionAt(x: number, y: number): -1 | 1 | undefined {
		const search = this.activeSearch;
		const bounds = search?.overlay?.getBounds();
		if (!search || !bounds) return undefined;
		if (x < bounds.col || x >= bounds.col + bounds.width || y < bounds.row || y >= bounds.row + bounds.height) {
			return undefined;
		}
		return search.component.getNavigationDirectionAt(y - bounds.row, x - bounds.col);
	}

	private handleSearchMouseEvent(event: SgrMouseEvent): boolean {
		const search = this.activeSearch;
		if (!search) return false;
		const direction = this.getSearchNavigationDirectionAt(event.x, event.y);
		if (search.component.setHoveredNavigationDirection(direction)) this.requestRender();
		if (direction === undefined || event.release || (event.button & 32) !== 0 || (event.button & 3) !== 0) {
			return false;
		}
		this.navigateSearch(direction);
		return true;
	}

	private refreshSearch(layout: LayoutFrame): boolean {
		const search = this.activeSearch;
		if (!search) return false;
		const scrollView = layout.primaryScrollView ?? this.implicitScrollView;
		const box = getScrollViewBox(layout, scrollView);
		const lines = box?.scrollContentLines;
		if (!lines || !search.query.trim()) {
			search.matches = [];
			search.selectedIndex = -1;
			search.selectedKey = undefined;
			search.selectionMode = "retain";
			search.component.setResult(-1, 0);
			return false;
		}

		const shouldRevealSelection = search.selectionMode !== "retain";
		const result = search.index.search(lines, search.query);
		const matches = result.matches;
		search.matches = matches;
		if (!result.changed && search.selectionMode === "retain") return false;

		const exactIndex = result.changed
			? search.selectedKey
				? matches.findIndex((match) => getAltScreenSearchMatchKey(match) === search.selectedKey)
				: -1
			: search.selectedIndex;
		let selectedIndex = -1;
		if (matches.length > 0) {
			if (search.selectionMode === "query") {
				let low = 0;
				let high = matches.length;
				while (low < high) {
					const middle = low + Math.floor((high - low) / 2);
					if ((matches[middle]!.segments[0]?.row ?? 0) < search.anchorRow) low = middle + 1;
					else high = middle;
				}
				selectedIndex = low < matches.length ? low : 0;
			} else if (search.selectionMode === "next") {
				const baseIndex = exactIndex >= 0 ? exactIndex : Math.min(search.selectedIndex, matches.length - 1);
				selectedIndex = baseIndex < 0 ? 0 : (baseIndex + 1) % matches.length;
			} else if (search.selectionMode === "previous") {
				const baseIndex = exactIndex >= 0 ? exactIndex : Math.min(search.selectedIndex, matches.length - 1);
				selectedIndex = baseIndex < 0 ? matches.length - 1 : (baseIndex - 1 + matches.length) % matches.length;
			} else {
				selectedIndex =
					exactIndex >= 0 ? exactIndex : Math.min(Math.max(0, search.selectedIndex), matches.length - 1);
			}
		}

		search.selectedIndex = selectedIndex;
		search.selectedKey = selectedIndex >= 0 ? getAltScreenSearchMatchKey(matches[selectedIndex]!) : undefined;
		search.selectionMode = "retain";
		search.component.setResult(selectedIndex, matches.length);
		if (!shouldRevealSelection) return false;

		const selected = matches[selectedIndex];
		const firstSegment = selected?.segments[0];
		const lastSegment = selected?.segments[selected.segments.length - 1];
		if (!box || !firstSegment || !lastSegment || scrollView.viewportHeight <= 0) return false;
		const before = scrollView.scrollTop;
		const visibleBottom = before + scrollView.viewportHeight - 1;
		let target = before;
		if (firstSegment.row < before || lastSegment.row > visibleBottom) {
			target = firstSegment.row - Math.floor(scrollView.viewportHeight / 3);
		}
		scrollView.scrollTo(target, { disableFollow: true });
		return scrollView.scrollTop !== before;
	}

	/** Show a transient message in the alternate-screen flash stack. */
	flash(message: string, durationMs?: number): void {
		this.flashes.flash(message, durationMs);
	}

	/** Focused overlays and components that capture viewport input receive viewport keys instead of the transcript. */
	private shouldDeferViewportInput(): boolean {
		if (this.getFocusedComponent()?.capturesViewportInput) return true;
		return this.isOverlayFocused() && this.activeSearch?.overlay?.isFocused() !== true;
	}

	private clearComponentMouseGesture(): void {
		this.mouseCapture = undefined;
		this.mousePressTarget = undefined;
		this.mousePressPoint = undefined;
		this.mousePressMoved = false;
	}

	private handleViewportInput(data: string): { consume?: boolean } | undefined {
		if (data === FOCUS_OUT) {
			this.terminalUnfocused = true;
			const hadActiveSelection = this.selectionPressActive;
			const hadNonEmptyActiveSelection = hadActiveSelection && this.getSelectionBounds() !== undefined;
			this.selectionPressActive = false;
			this.stopSelectionAutoScroll();
			this.stopScrollbarHover();
			if (this.activeSearch?.component.setHoveredNavigationDirection(undefined)) this.requestRender();
			this.stopScrollbarDrag();
			this.pressedUrl = undefined;
			this.selectionDragged = false;
			this.clearComponentMouseGesture();
			this.lastComponentClick = undefined;
			if (hadActiveSelection) {
				this.selectionAnchor = undefined;
				this.selectionFocus = undefined;
				this.selectionGranularity = "character";
				this.selectionInitialRange = undefined;
				if (hadNonEmptyActiveSelection) this.requestRender();
			}
			this.lastClick = undefined;
			return { consume: true };
		}
		if (data === FOCUS_IN) {
			this.terminalUnfocused = false;
			return { consume: true };
		}
		// A key reaches only a focused terminal: a focus-in report the terminal dropped (or one sent while Pi was stopped) does
		// not leave streamed frames at the unfocused rate. (Not mouse reports or replies to queries, which can come unfocused.)
		if (this.terminalUnfocused && !isUnfocusedReport(data)) this.terminalUnfocused = false;
		if (
			!this.beforeViewportScroll &&
			this.beforeDocumentRead &&
			this.isViewportInput(data) &&
			this.completeDocument()
		) {
			this.renderNow();
		}

		const wheelEvent = this.parseWheelEvent(data);
		if (wheelEvent) {
			const lines = this.wheelScroll.next(wheelEvent.direction, performance.now());
			// SGR mouse button codes use bit 3 (value 8) for the Alt modifier.
			const wheelDelta =
				wheelEvent.direction * ((wheelEvent.button & 8) !== 0 ? lines * ALT_WHEEL_SCROLL_MULTIPLIER : lines);
			const event = this.createMouseEvent("wheel", wheelEvent.button, wheelEvent.x, wheelEvent.y, { wheelDelta });
			const overlay = this.dispatchMouseToOverlay(event);
			const result = overlay.result ?? (overlay.hit ? undefined : this.dispatchMouseToLayout(event));
			if (result) {
				if (this.applyMouseDispatchResult(event, result)) this.requestRender();
				return { consume: true };
			}
			this.routeWheel(wheelEvent, wheelDelta);
			return { consume: true };
		}
		const mouseEvent = this.parseSgrMouseEvent(data);
		if (mouseEvent) {
			this.handleMouseEvent(mouseEvent);
			return { consume: true };
		}
		if (this.isMouseSequence(data)) return { consume: true };

		const keybindings = getKeybindings();
		const isRelease = isKeyRelease(data);
		if (keybindings.matches(data, "tui.altScreen.search")) {
			if (!isRelease) this.toggleSearch();
			return { consume: true };
		}
		if (this.activeSearch?.overlay?.isFocused()) {
			if (keybindings.matches(data, "tui.altScreen.searchNext")) {
				if (!isRelease) this.navigateSearch(1);
				return { consume: true };
			}
			if (keybindings.matches(data, "tui.altScreen.searchPrevious")) {
				if (!isRelease) this.navigateSearch(-1);
				return { consume: true };
			}
			if (keybindings.matches(data, "tui.altScreen.searchClose")) {
				if (!isRelease) this.closeSearch();
				return { consume: true };
			}
		}
		if (this.shouldDeferViewportInput()) return undefined;
		if (keybindings.matches(data, "tui.altScreen.pageUp")) {
			if (!isRelease) {
				this.scrollBy(-Math.max(1, this.getPrimaryScrollView().viewportHeight - PAGE_SCROLL_OVERLAP));
			}
			return { consume: true };
		}
		if (keybindings.matches(data, "tui.altScreen.pageDown")) {
			if (!isRelease) {
				this.scrollBy(Math.max(1, this.getPrimaryScrollView().viewportHeight - PAGE_SCROLL_OVERLAP));
			}
			return { consume: true };
		}
		if (keybindings.matches(data, "tui.altScreen.halfPageUp")) {
			if (!isRelease) this.scrollBy(-Math.max(1, Math.floor(this.getPrimaryScrollView().viewportHeight / 2)));
			return { consume: true };
		}
		if (keybindings.matches(data, "tui.altScreen.halfPageDown")) {
			if (!isRelease) this.scrollBy(Math.max(1, Math.floor(this.getPrimaryScrollView().viewportHeight / 2)));
			return { consume: true };
		}
		if (keybindings.matches(data, "tui.altScreen.lineUp")) {
			if (!isRelease) this.scrollBy(-1);
			return { consume: true };
		}
		if (keybindings.matches(data, "tui.altScreen.lineDown")) {
			if (!isRelease) this.scrollBy(1);
			return { consume: true };
		}
		if (keybindings.matches(data, "tui.altScreen.previousPrompt")) {
			if (!isRelease) this.scrollToPrompt(-1);
			return { consume: true };
		}
		if (keybindings.matches(data, "tui.altScreen.nextPrompt")) {
			if (!isRelease) this.scrollToPrompt(1);
			return { consume: true };
		}
		if (keybindings.matches(data, "tui.altScreen.top")) {
			if (!isRelease) this.scrollToTop();
			return { consume: true };
		}
		if (keybindings.matches(data, "tui.altScreen.bottom")) {
			if (!isRelease) this.scrollToBottom();
			return { consume: true };
		}
		return undefined;
	}

	private decodeMouseButton(button: number): TuiMouseButton {
		switch (button & 3) {
			case 0:
				return "left";
			case 1:
				return "middle";
			case 2:
				return "right";
			default:
				return "none";
		}
	}

	private createMouseEvent(
		type: TuiMouseEvent["type"],
		button: number,
		x: number,
		y: number,
		extra: Partial<Pick<TuiMouseEvent, "wheelDelta" | "clickCount">> = {},
	): TuiMouseEvent {
		return {
			type,
			button: type === "wheel" ? "none" : this.decodeMouseButton(button),
			x,
			y,
			screenX: x,
			screenY: y,
			width: Math.max(1, this.terminal.columns),
			height: Math.max(1, this.terminal.rows),
			shift: (button & 4) !== 0,
			alt: (button & 8) !== 0,
			ctrl: (button & 16) !== 0,
			...(extra.wheelDelta === undefined ? {} : { wheelDelta: extra.wheelDelta }),
			...(extra.clickCount === undefined ? {} : { clickCount: extra.clickCount }),
		};
	}

	private dispatchMouseToLayout(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
		if (!this.currentLayout) return undefined;
		const visited = new Set<Component>();
		const boxes = getLayoutBoxesAt(this.currentLayout, event.screenX, event.screenY);
		for (const box of boxes) {
			if (visited.has(box.component)) continue;
			if (getLayoutNode(box.component) && box.component.handleMouse === Container.prototype.handleMouse) continue;
			visited.add(box.component);
			const result = dispatchMouseEvent(box.component, {
				...event,
				x: event.screenX - box.rect.x,
				y: event.screenY - box.rect.y,
				width: box.rect.width,
				height: box.rect.height,
			});
			if (result) return result;
		}
		return undefined;
	}

	private applyMouseDispatchResult(event: TuiMouseEvent, result: TuiMouseDispatchResult): boolean {
		const focusTarget = this.resolveMouseFocusTarget(result.focusTarget ?? result.target.component);
		const focusChanged = result.focus === true && this.getFocusedComponent() !== focusTarget;
		if (result.focus) this.setFocus(focusTarget);
		if (result.capture) this.mouseCapture = result.target;
		return (
			result.render ??
			(focusChanged ||
				event.type === "press" ||
				event.type === "click" ||
				event.type === "drag" ||
				event.type === "wheel")
		);
	}

	private dispatchMouseToTarget(
		event: TuiMouseEvent,
		target: TuiMouseDispatchTarget,
	): TuiMouseDispatchResult | undefined {
		return dispatchMouseEvent(target.component, retargetMouseEvent(event, target));
	}

	private getComponentClickCount(target: TuiMouseDispatchTarget, x: number, y: number): number {
		const now = Date.now();
		const previous = this.lastComponentClick;
		const count =
			previous &&
			now - previous.timestamp <= DOUBLE_CLICK_INTERVAL_MS &&
			previous.component === target.component &&
			previous.x === x &&
			previous.y === y
				? (previous.count % 3) + 1
				: 1;
		this.lastComponentClick = { timestamp: now, count, component: target.component, x, y };
		return count;
	}

	private clearTextSelection(): void {
		this.stopSelectionAutoScroll();
		this.selectionPressActive = false;
		this.selectionAnchor = undefined;
		this.selectionFocus = undefined;
		this.selectionGranularity = "character";
		this.selectionInitialRange = undefined;
		this.pressedUrl = undefined;
		this.selectionDragged = false;
	}

	private handleMouseEvent(raw: SgrMouseEvent): void {
		const isMotion = (raw.button & 32) !== 0;
		const type: TuiMouseEvent["type"] = raw.release
			? "release"
			: isMotion
				? this.decodeMouseButton(raw.button) === "none"
					? "move"
					: "drag"
				: "press";
		const event = this.createMouseEvent(type, raw.button, raw.x, raw.y);

		if (this.mouseCapture || this.mousePressTarget) {
			const target = this.mouseCapture ?? this.mousePressTarget!;
			if (this.mousePressPoint && (raw.x !== this.mousePressPoint.x || raw.y !== this.mousePressPoint.y)) {
				this.mousePressMoved = true;
				this.lastComponentClick = undefined;
			}
			let render = false;
			const targetResult = this.dispatchMouseToTarget(event, target);
			if (targetResult) render = this.applyMouseDispatchResult(event, targetResult);
			if (raw.release) {
				if (!this.mousePressMoved && this.mousePressPoint?.x === raw.x && this.mousePressPoint.y === raw.y) {
					const clickEvent = this.createMouseEvent("click", raw.button, raw.x, raw.y, {
						clickCount: this.getComponentClickCount(target, raw.x, raw.y),
					});
					const clickResult = this.dispatchMouseToTarget(clickEvent, target);
					if (clickResult) render = this.applyMouseDispatchResult(clickEvent, clickResult) || render;
				}
				this.clearComponentMouseGesture();
			}
			if (render) this.requestRender();
			return;
		}

		if (this.handleSearchMouseEvent(raw)) return;

		const overlay = this.dispatchMouseToOverlay(event);
		if (!overlay.hit) {
			if (this.handleScrollToEndIndicatorMouseEvent(raw)) return;
			const scrollbarHandled = this.handleScrollbarMouseEvent(raw);
			if (!this.scrollbarDrag) this.updateScrollbarHover(raw.x, raw.y);
			if (scrollbarHandled) return;
		} else {
			this.stopScrollbarHover();
		}

		const result = overlay.result ?? (overlay.hit ? undefined : this.dispatchMouseToLayout(event));
		if (result) {
			if (raw.release && this.selectionPressActive) {
				// The button is up, also when a component took its release: the selection ends here.
				this.selectionPressActive = false;
				this.stopSelectionAutoScroll();
			}
			const render = this.applyMouseDispatchResult(event, result);
			if (type === "press") {
				this.clearTextSelection();
				this.mousePressTarget = result.target;
				this.mousePressPoint = { x: raw.x, y: raw.y };
				this.mousePressMoved = false;
			}
			if (render) this.requestRender();
			return;
		}

		if (this.handleRightClickPaste(raw)) return;
		this.handleSelectionMouseEvent(raw, overlay.overlay);
	}

	private parseWheelEvent(data: string): WheelEvent | undefined {
		if (data.charCodeAt(0) !== 0x1b) return undefined;
		const sgr = /^\x1b\[<(\d+);(\d+);(\d+)[Mm]$/.exec(data);
		if (sgr) {
			const button = Number.parseInt(sgr[1], 10);
			// With the motion bit (32) it is no wheel notch: urxvt reports pointer motion after one that way.
			if ((button & 96) !== 64) return undefined;
			const direction = button & 3;
			if (direction !== 0 && direction !== 1) return undefined;
			return {
				direction: direction === 0 ? -1 : 1,
				x: Number.parseInt(sgr[2], 10) - 1,
				y: Number.parseInt(sgr[3], 10) - 1,
				button,
			};
		}
		if (data.length === 6 && data.startsWith("\x1b[M")) {
			const button = data.charCodeAt(3) - 32;
			if ((button & 96) !== 64) return undefined;
			const direction = button & 3;
			if (direction !== 0 && direction !== 1) return undefined;
			return {
				direction: direction === 0 ? -1 : 1,
				x: data.charCodeAt(4) - 33,
				y: data.charCodeAt(5) - 33,
				button,
			};
		}
		return undefined;
	}

	private routeWheel(event: WheelEvent, delta: number): void {
		let remaining = delta;
		const seen = new Set<ScrollView>();
		for (const scrollView of this.currentLayout ? getScrollViewsAt(this.currentLayout, event.x, event.y) : []) {
			seen.add(scrollView);
			remaining = this.scrollViewBy(scrollView, remaining);
			if (scrollView.overscroll === "contain") remaining = 0;
			if (remaining === 0) break;
		}
		const primary = this.getPrimaryScrollView();
		if (remaining !== 0 && !seen.has(primary)) this.scrollViewBy(primary, remaining);
		this.updateScrollbarHover(event.x, event.y);
		// Scrolling moves the viewport only. Reusing the previous component output keeps a wheel
		// frame O(viewport); re-rendering a long transcript on every wheel event saturated a core.
		this.requestViewRender();
	}

	private parseSgrMouseEvent(data: string): SgrMouseEvent | undefined {
		if (data.charCodeAt(0) !== 0x1b) return undefined;
		const match = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(data);
		if (!match) return undefined;
		const button = Number.parseInt(match[1], 10);
		return {
			// Motion with a wheel button (see parseWheelEvent) is motion without a button (3), not a drag.
			button: (button & 96) === 96 ? (button & ~64) | 3 : button,
			x: Number.parseInt(match[2], 10) - 1,
			y: Number.parseInt(match[3], 10) - 1,
			release: match[4] === "m",
		};
	}

	private handleRightClickPaste(event: SgrMouseEvent): boolean {
		if (
			!this.onRightClickPaste ||
			process.platform !== "win32" ||
			terminalPastesOnRightClick() ||
			event.release ||
			event.button !== 2
		) {
			return false;
		}
		try {
			this.onRightClickPaste();
		} catch {
			// Clipboard paste is best-effort.
		}
		return true;
	}

	private handleScrollToEndIndicatorMouseEvent(event: SgrMouseEvent): boolean {
		const rect = this.scrollToEndIndicatorRect;
		if (!rect || event.release || (event.button & 32) !== 0 || (event.button & 3) !== 0) return false;
		if (event.y !== rect.row || event.x < rect.column || event.x >= rect.column + rect.width) return false;
		this.scrollToBottom();
		return true;
	}

	private getScrollbarTargetAt(x: number, y: number, includeHiddenAuto = false): ScrollbarTarget | undefined {
		if (this.hasOverlay() || !this.currentLayout) return undefined;
		for (const scrollView of getScrollViewsAt(this.currentLayout, x, y)) {
			const box = getScrollViewBox(this.currentLayout, scrollView);
			const geometry = box ? getScrollbarGeometry(box, includeHiddenAuto) : undefined;
			if (
				geometry &&
				x === geometry.column &&
				y >= geometry.trackTop &&
				y < geometry.trackTop + geometry.trackHeight
			) {
				return { scrollView, geometry };
			}
		}
		return undefined;
	}

	private setScrollbarHover(scrollView: ScrollView | undefined): void {
		if (scrollView === this.scrollbarHover) return;
		this.scrollbarHover?.setScrollbarActive(false);
		this.scrollbarHover = scrollView;
		this.scrollbarHover?.setScrollbarActive(true);
	}

	private updateScrollbarHover(x: number, y: number): void {
		this.setScrollbarHover(this.getScrollbarTargetAt(x, y, true)?.scrollView);
	}

	private stopScrollbarHover(): void {
		this.setScrollbarHover(undefined);
	}

	private scrollScrollbarToPointer(
		scrollView: ScrollView,
		geometry: ScrollbarGeometry,
		pointerY: number,
		grabOffset: number,
		origin?: ScrollbarDrag["origin"],
	): void {
		const maxThumbOffset = geometry.trackHeight - geometry.thumbHeight;
		if (origin && maxThumbOffset > 0) {
			let top = origin.scrollTop;
			if (pointerY !== origin.y) {
				if (pointerY <= geometry.trackTop) top = 0;
				else if (pointerY >= geometry.trackTop + geometry.trackHeight - 1) top = geometry.maxScrollTop;
				else top += Math.round(((pointerY - origin.y) / maxThumbOffset) * geometry.maxScrollTop);
			}
			scrollView.scrollTo(top);
			return;
		}
		const thumbOffset = Math.max(0, Math.min(maxThumbOffset, pointerY - geometry.trackTop - grabOffset));
		const scrollTop = maxThumbOffset === 0 ? 0 : Math.round((thumbOffset / maxThumbOffset) * geometry.maxScrollTop);
		scrollView.scrollTo(scrollTop);
	}

	private handleScrollbarMouseEvent(event: SgrMouseEvent): boolean {
		if (this.scrollbarDrag) {
			if (event.release) {
				if (this.scrollbarDrag.scrollView === this.getPrimaryScrollView() && this.isFollowingOutput) {
					this.trimHistoryAtEnd = true;
					this.requestRender();
				}
				this.stopScrollbarDrag();
				return true;
			}
			const box = this.currentLayout
				? getScrollViewBox(this.currentLayout, this.scrollbarDrag.scrollView)
				: undefined;
			const geometry = box ? getScrollbarGeometry(box) : undefined;
			if (geometry) {
				this.scrollScrollbarToPointer(
					this.scrollbarDrag.scrollView,
					geometry,
					event.y,
					this.scrollbarDrag.grabOffset,
					this.scrollbarDrag.origin,
				);
			}
			return true;
		}

		if (event.release || (event.button & 32) !== 0 || (event.button & 3) !== 0) return false;
		let target = this.getScrollbarTargetAt(event.x, event.y);
		if (!target) return false;
		const onThumb =
			event.y >= target.geometry.thumbTop && event.y < target.geometry.thumbTop + target.geometry.thumbHeight;
		let origin: ScrollbarDrag["origin"];
		if (target.scrollView === this.getPrimaryScrollView() && this.layoutWholeDocument()) {
			target = this.getScrollbarTargetAt(event.x, event.y);
			if (!target) return false;
			if (onThumb) origin = { y: event.y, scrollTop: target.scrollView.scrollTop };
		}
		this.stopSelectionAutoScroll();
		this.selectionPressActive = false;
		this.selectionAnchor = undefined;
		this.selectionFocus = undefined;
		this.selectionGranularity = "character";
		this.selectionInitialRange = undefined;
		this.lastClick = undefined;
		this.pressedUrl = undefined;
		this.selectionDragged = false;
		this.setScrollbarHover(target.scrollView);
		const grabOffset = onThumb ? event.y - target.geometry.thumbTop : Math.floor(target.geometry.thumbHeight / 2);
		if (!onThumb) this.scrollScrollbarToPointer(target.scrollView, target.geometry, event.y, grabOffset);
		this.scrollbarDrag = {
			scrollView: target.scrollView,
			grabOffset,
			origin,
		};
		return true;
	}

	private stopScrollbarDrag(): void {
		this.scrollbarDrag = undefined;
	}

	private getScrollSelectionPoint(scrollView: ScrollView, x: number, y: number): SelectionPoint | undefined {
		if (!this.currentLayout) return undefined;
		const box = getScrollViewBox(this.currentLayout, scrollView);
		if (!box || box.rect.height <= 0 || box.clip.height <= 0) return undefined;
		const visibleTop = Math.max(0, box.rect.y, box.clip.y);
		const visibleBottom = Math.min(
			this.terminal.rows - 1,
			box.rect.y + box.rect.height - 1,
			box.clip.y + box.clip.height - 1,
		);
		if (visibleBottom < visibleTop) return undefined;
		const pointerRow = Math.max(visibleTop, Math.min(visibleBottom, y));
		const maxContentRow = Math.max(0, (box.scrollContentLines?.length ?? 1) - 1);
		return {
			row: Math.max(0, Math.min(maxContentRow, scrollView.scrollTop + pointerRow - box.rect.y)),
			col: Math.max(0, Math.min(box.rect.width - 1, x - box.rect.x)),
			scrollView,
		};
	}

	private getSelectionPoint(event: SgrMouseEvent, scrollView?: ScrollView): SelectionPoint {
		if (scrollView) {
			const point = this.getScrollSelectionPoint(scrollView, event.x, event.y);
			if (point) return point;
		}
		return {
			row: Math.max(0, Math.min(this.terminal.rows - 1, event.y)),
			col: Math.max(0, Math.min(this.terminal.columns - 1, event.x)),
		};
	}

	private getSelectionSourceLine(point: SelectionPoint): string {
		if (point.scrollView && this.currentLayout) {
			const lines = getScrollViewBox(this.currentLayout, point.scrollView)?.scrollContentLines;
			if (lines) return lines[point.row] ?? "";
		}
		return this.previousScreen[point.row] ?? "";
	}

	private getWordSelection(point: SelectionPoint): SelectionRange | undefined {
		const line = stripTerminalSequences(this.getSelectionSourceLine(point));
		const segments: Array<{ start: number; end: number; selectable: boolean; joiner: boolean }> = [];
		let start = 0;
		for (const segment of getWordSegmenter().segment(line)) {
			const end = start + visibleWidth(segment.segment);
			const joiner = TERMINAL_WORD_SELECTION_JOINERS.has(segment.segment);
			segments.push({ start, end, selectable: segment.isWordLike === true || joiner, joiner });
			start = end;
		}
		const clickedSegmentIndex = segments.findIndex(
			(segment) => point.col >= segment.start && point.col < segment.end,
		);
		if (clickedSegmentIndex < 0) return undefined;

		const canJoin = (
			left: { selectable: boolean; joiner: boolean },
			right: { selectable: boolean; joiner: boolean },
		): boolean => left.selectable && right.selectable && (left.joiner || right.joiner);
		let selectionStart = segments[clickedSegmentIndex].start;
		let selectionEnd = segments[clickedSegmentIndex].end;
		for (let index = clickedSegmentIndex; index > 0 && canJoin(segments[index - 1], segments[index]); index--) {
			selectionStart = segments[index - 1].start;
		}
		for (
			let index = clickedSegmentIndex;
			index < segments.length - 1 && canJoin(segments[index], segments[index + 1]);
			index++
		) {
			selectionEnd = segments[index + 1].end;
		}
		return {
			start: { ...point, col: selectionStart },
			end: { ...point, col: selectionEnd, boundary: true },
		};
	}

	private getLineSelection(point: SelectionPoint): SelectionRange {
		return {
			start: { ...point, col: 0 },
			end: { ...point, col: visibleWidth(this.getSelectionSourceLine(point)), boundary: true },
		};
	}

	private updateSelectionFocus(point: SelectionPoint): void {
		if (this.selectionGranularity === "character" || !this.selectionInitialRange) {
			this.selectionFocus = point;
			return;
		}
		const range = this.selectionGranularity === "word" ? this.getWordSelection(point) : this.getLineSelection(point);
		if (!range) return;
		const initial = this.selectionInitialRange;
		const targetBeforeInitial =
			range.start.row < initial.start.row ||
			(range.start.row === initial.start.row && range.start.col < initial.start.col);
		if (targetBeforeInitial) {
			this.selectionAnchor = initial.end;
			this.selectionFocus = range.start;
		} else {
			this.selectionAnchor = initial.start;
			this.selectionFocus = range.end;
		}
	}

	private getClickCount(point: SelectionPoint, word: SelectionRange | undefined): number {
		const now = Date.now();
		const previous = this.lastClick;
		const count =
			word &&
			previous &&
			now - previous.timestamp <= DOUBLE_CLICK_INTERVAL_MS &&
			previous.row === point.row &&
			previous.scrollView === point.scrollView &&
			previous.wordStart === word.start.col &&
			previous.wordEnd === word.end.col
				? (previous.count % 3) + 1
				: 1;
		this.lastClick = word
			? {
					timestamp: now,
					count,
					row: point.row,
					scrollView: point.scrollView,
					wordStart: word.start.col,
					wordEnd: word.end.col,
				}
			: undefined;
		return count;
	}

	private updateSelectionAutoScroll(event: SgrMouseEvent): void {
		const scrollView = this.selectionAnchor?.scrollView;
		if (!scrollView || !this.currentLayout) {
			this.stopSelectionAutoScroll();
			return;
		}
		const box = getScrollViewBox(this.currentLayout, scrollView);
		if (!box || box.rect.height <= 0 || box.clip.height <= 0) {
			this.stopSelectionAutoScroll();
			return;
		}
		const visibleTop = Math.max(0, box.rect.y, box.clip.y);
		const visibleBottom = Math.min(
			this.terminal.rows - 1,
			box.rect.y + box.rect.height - 1,
			box.clip.y + box.clip.height - 1,
		);
		this.selectionDragPointer = { x: event.x, y: event.y };
		this.selectionAutoScrollDirection = event.y <= visibleTop ? -1 : event.y >= visibleBottom ? 1 : 0;
		if (this.selectionAutoScrollDirection === 0) {
			this.stopSelectionAutoScroll();
			return;
		}
		if (this.selectionAutoScrollTimer) return;
		this.selectionAutoScrollTimer = setInterval(() => this.autoScrollSelection(), 50);
		this.selectionAutoScrollTimer.unref();
	}

	private autoScrollSelection(): void {
		const scrollView = this.selectionAnchor?.scrollView;
		const pointer = this.selectionDragPointer;
		const direction = this.selectionAutoScrollDirection;
		if (!scrollView || !pointer || direction === 0) {
			this.stopSelectionAutoScroll();
			return;
		}
		const remaining = this.scrollViewBy(scrollView, direction);
		if (remaining === direction) {
			this.stopSelectionAutoScroll();
			return;
		}
		const point = this.getScrollSelectionPoint(scrollView, pointer.x, pointer.y);
		if (point) this.updateSelectionFocus(point);
		// Selection is painted onto the screen after layout, so it needs no new component output.
		this.requestViewRender();
	}

	private stopSelectionAutoScroll(): void {
		if (this.selectionAutoScrollTimer) {
			clearInterval(this.selectionAutoScrollTimer);
			this.selectionAutoScrollTimer = undefined;
		}
		this.selectionAutoScrollDirection = 0;
		this.selectionDragPointer = undefined;
	}

	private handleSelectionMouseEvent(event: SgrMouseEvent, pressedOverlay?: Component): void {
		const button = event.button & 3;
		if (button !== 0 && !(event.release && button === 3)) return;
		const anchorScrollView = this.selectionAnchor?.scrollView;
		const point = this.getSelectionPoint(event, anchorScrollView);
		if (event.release) {
			if (!this.selectionPressActive) return;
			this.selectionPressActive = false;
			this.stopSelectionAutoScroll();
			if (!this.selectionAnchor) return;
			this.updateSelectionFocus(point);
			const isClick =
				!this.selectionDragged &&
				this.selectionAnchor.scrollView === point.scrollView &&
				this.selectionAnchor.row === point.row &&
				this.selectionAnchor.col === point.col;
			const clickedUrl = isClick ? this.pressedUrl : undefined;
			this.pressedUrl = undefined;
			if (clickedUrl && this.openUrl) {
				this.selectionAnchor = undefined;
				this.selectionFocus = undefined;
				try {
					this.openUrl(clickedUrl);
				} catch {
					// URL activation is best-effort.
				}
				this.requestRender();
				return;
			}
			if (isClick) {
				const clickEvent = this.createMouseEvent("click", event.button, event.x, event.y, {
					clickCount: this.lastClick?.count ?? 1,
				});
				const overlay = this.dispatchMouseToOverlay(clickEvent);
				const result = overlay.result ?? (overlay.hit ? undefined : this.dispatchMouseToLayout(clickEvent));
				if (result) {
					const render = this.applyMouseDispatchResult(clickEvent, result);
					this.clearTextSelection();
					if (render) this.requestRender();
					return;
				}
			}
			if (this.copyOnSelect) void this.copySelectionToClipboard();
			this.requestViewRender();
			return;
		}
		if ((event.button & 32) !== 0) {
			if (!this.selectionPressActive || !this.selectionAnchor) return;
			this.selectionDragged = true;
			this.lastClick = undefined;
			this.pressedUrl = undefined;
			this.updateSelectionFocus(point);
			this.updateSelectionAutoScroll(event);
			this.requestViewRender();
			return;
		}
		this.stopSelectionAutoScroll();
		this.selectionPressActive = true;
		this.selectionOverlay = pressedOverlay;
		// (Beside an overlay, the text belongs to its view as without one, and stays selected while that scrolls.)
		const scrollView =
			!pressedOverlay && this.currentLayout ? getScrollViewsAt(this.currentLayout, event.x, event.y)[0] : undefined;
		const anchor = this.getSelectionPoint(event, scrollView);
		const word = this.getWordSelection(anchor);
		const clickCount = this.getClickCount(anchor, word);
		const range = clickCount === 2 ? word : clickCount === 3 ? this.getLineSelection(anchor) : undefined;
		this.selectionGranularity = range ? (clickCount === 2 ? "word" : "line") : "character";
		this.selectionInitialRange = range;
		this.selectionAnchor = range?.start ?? anchor;
		this.selectionFocus = range?.end ?? anchor;
		this.selectionDragged = false;
		if (this.beforeViewportScroll && scrollView === this.getPrimaryScrollView()) {
			if (scrollView.isFollowingEnd) this.trimHistoryAtEnd = true;
			this.updateViewportWindow(this.currentLayout, scrollView, 0);
		}
		this.pressedUrl = range
			? undefined
			: getOsc8LinkAtColumn(
					this.previousScreen[Math.max(0, Math.min(this.terminal.rows - 1, event.y))] ?? "",
					Math.max(0, Math.min(this.terminal.columns - 1, event.x)),
				);
		this.requestViewRender();
	}

	private getSelectionBounds(): { start: SelectionPoint; end: SelectionPoint } | undefined {
		if (!this.selectionAnchor || !this.selectionFocus) return undefined;
		if (this.selectionAnchor.scrollView !== this.selectionFocus.scrollView) return undefined;
		const anchorBeforeFocus =
			this.selectionAnchor.row < this.selectionFocus.row ||
			(this.selectionAnchor.row === this.selectionFocus.row && this.selectionAnchor.col < this.selectionFocus.col);
		if (
			this.selectionAnchor.row === this.selectionFocus.row &&
			this.selectionAnchor.col === this.selectionFocus.col
		) {
			return undefined;
		}
		return anchorBeforeFocus
			? { start: this.selectionAnchor, end: this.selectionFocus }
			: { start: this.selectionFocus, end: this.selectionAnchor };
	}

	private getSelectionColumns(
		line: string,
		row: number,
		selection: { start: SelectionPoint; end: SelectionPoint },
		minColumn = 0,
		maxColumn = visibleWidth(line),
	): { start: number; end: number } {
		const lineWidth = visibleWidth(line);
		let start = Math.max(0, minColumn);
		let end = Math.min(lineWidth, maxColumn);
		if (row === selection.start.row) {
			start = getGraphemeCellRange(line, selection.start.col)?.start ?? Math.min(selection.start.col, lineWidth);
		}
		if (row === selection.end.row) {
			end = selection.end.boundary
				? Math.min(selection.end.col, lineWidth)
				: (getGraphemeCellRange(line, selection.end.col)?.end ?? Math.min(selection.end.col + 1, lineWidth));
		}
		return { start: Math.max(minColumn, start), end: Math.min(maxColumn, end) };
	}

	private getActiveSelectionText(layout = this.currentLayout): string | undefined {
		const selection = this.getSelectionBounds();
		if (!selection) return undefined;
		let sourceLines: readonly string[] = this.previousScreen;
		if (selection.start.scrollView) {
			if (!layout) return undefined;
			const box = getScrollViewBox(layout, selection.start.scrollView);
			if (!box?.scrollContentLines) return undefined;
			sourceLines = box.scrollContentLines;
		}
		const lines: string[] = [];
		for (let row = selection.start.row; row <= selection.end.row; row++) {
			const line = sourceLines[row] ?? "";
			const columns = this.getSelectionColumns(line, row, selection);
			lines.push(
				stripTerminalSequences(
					sliceByColumn(line, columns.start, Math.max(0, columns.end - columns.start), true),
				).trimEnd(),
			);
		}
		const text = lines.join("\n");
		return text.length === 0 ? undefined : text;
	}

	private async copySelectionToClipboard(): Promise<boolean> {
		const text = this.getActiveSelectionText();
		if (!text) return false;
		return this.copyTextToClipboard(text);
	}

	private async copyTextToClipboard(text: string): Promise<boolean> {
		// Prefer an injected clipboard implementation (native clipboard + platform tools with a
		// verified success path) when the host app provides one. A bare OSC 52 write can show
		// "Copied!" while leaving the system clipboard untouched (e.g. macOS Terminal.app, tmux
		// without OSC 52 clipboard passthrough), so only report success when it actually copies.
		if (this.copySelection) {
			let result: boolean | string;
			try {
				result = await this.copySelection(text);
			} catch (err) {
				result = err instanceof Error && err.message ? err.message : "Copy failed";
			}
			const ok = result === true;
			this.flash(
				ok ? "Copied!" : typeof result === "string" ? result : "Copy failed",
				ok ? undefined : COPY_ERROR_FLASH_DURATION_MS,
			);
			return ok;
		}
		this.terminal.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
		this.flash("Copied!");
		return true;
	}

	private applySearchHighlights(screen: string[], layout: LayoutFrame): string[] {
		const search = this.activeSearch;
		if (!search || search.selectedIndex < 0 || search.matches.length === 0) return screen;
		const scrollView = layout.primaryScrollView ?? this.implicitScrollView;
		const box = getScrollViewBox(layout, scrollView);
		if (!box) return screen;

		const rangesByRow = new Map<number, SearchHighlightRange[]>();
		const scrollbarColumn = getScrollbarGeometry(box)?.column;
		const minRow = Math.max(0, box.rect.y, box.clip.y);
		const maxRow = Math.min(screen.length, box.rect.y + box.rect.height, box.clip.y + box.clip.height);
		const minColumn = Math.max(0, box.rect.x, box.clip.x);
		const maxColumn = Math.min(
			this.terminal.columns,
			box.rect.x + box.rect.width,
			box.clip.x + box.clip.width,
			scrollbarColumn ?? Number.POSITIVE_INFINITY,
		);
		const minContentRow = scrollView.scrollTop + minRow - box.rect.y;
		const maxContentRow = scrollView.scrollTop + maxRow - box.rect.y - 1;
		let low = 0;
		let high = search.matches.length;
		while (low < high) {
			const middle = low + Math.floor((high - low) / 2);
			const match = search.matches[middle]!;
			const lastRow = match.segments[match.segments.length - 1]?.row ?? -1;
			if (lastRow < minContentRow) low = middle + 1;
			else high = middle;
		}
		for (let matchIndex = low; matchIndex < search.matches.length; matchIndex++) {
			const match = search.matches[matchIndex]!;
			if ((match.segments[0]?.row ?? 0) > maxContentRow) break;
			for (const segment of match.segments) {
				const row = box.rect.y + segment.row - scrollView.scrollTop;
				if (row < minRow || row >= maxRow) continue;
				const startCol = Math.max(minColumn, box.rect.x + segment.startCol);
				const endCol = Math.min(maxColumn, box.rect.x + segment.endCol);
				if (endCol <= startCol) continue;
				const ranges = rangesByRow.get(row) ?? [];
				ranges.push({ startCol, endCol, current: matchIndex === search.selectedIndex });
				rangesByRow.set(row, ranges);
			}
		}

		const result = [...screen];
		for (const [row, ranges] of rangesByRow) {
			const line = result[row] ?? "";
			if (isImageLine(line)) continue;
			ranges.sort((a, b) => a.startCol - b.startCol);
			result[row] = styleColumns(line, ranges, (text, { current }) =>
				current ? this.searchCurrentMatchStyle(text) : this.searchMatchStyle(text),
			);
		}
		return result;
	}

	private applySelectionHighlight(text: string): string {
		let result = "\x1b[7m";
		let index = 0;
		while (index < text.length) {
			const ansi = extractAnsiCode(text, index);
			if (!ansi) {
				result += text[index];
				index += 1;
				continue;
			}
			result += ansi.code;
			if (ansi.code.endsWith("m")) result += "\x1b[7m";
			index += ansi.length;
		}
		return `${result}\x1b[27m`;
	}

	private applySelection(screen: string[], layout = this.currentLayout): string[] {
		const selection = this.getSelectionBounds();
		if (!selection) return screen;
		let screenSelection = selection;
		let minRow = 0;
		let maxRow = screen.length - 1;
		let minColumn = 0;
		let maxColumn = this.terminal.columns;
		if (selection.start.scrollView) {
			if (!layout) return screen;
			const box = getScrollViewBox(layout, selection.start.scrollView);
			if (!box) return screen;
			minRow = Math.max(0, box.rect.y, box.clip.y);
			maxRow = Math.min(screen.length - 1, box.rect.y + box.rect.height - 1, box.clip.y + box.clip.height - 1);
			minColumn = Math.max(0, box.rect.x, box.clip.x);
			maxColumn = Math.min(this.terminal.columns, box.rect.x + box.rect.width, box.clip.x + box.clip.width);
			screenSelection = {
				start: {
					...selection.start,
					row: box.rect.y + selection.start.row - selection.start.scrollView.scrollTop,
					col: box.rect.x + selection.start.col,
				},
				end: {
					...selection.end,
					row: box.rect.y + selection.end.row - selection.start.scrollView.scrollTop,
					col: box.rect.x + selection.end.col,
				},
			};
		}
		return screen.map((line, row) => {
			if (
				row < minRow ||
				row > maxRow ||
				row < screenSelection.start.row ||
				row > screenSelection.end.row ||
				isImageLine(line)
			) {
				return line;
			}
			const lineWidth = visibleWidth(line);
			const columns = this.getSelectionColumns(line, row, screenSelection, minColumn, maxColumn);
			if (columns.end <= columns.start) return line;
			const before = sliceByColumn(line, 0, columns.start, true);
			const selected = sliceByColumn(line, columns.start, columns.end - columns.start, true);
			const after = sliceByColumn(line, columns.end, Math.max(0, lineWidth - columns.end), true);
			return `${before}${this.applySelectionHighlight(selected)}${after}`;
		});
	}

	private isMouseSequence(data: string): boolean {
		return /^\x1b\[<\d+;\d+;\d+[Mm]$/.test(data) || (data.length === 6 && data.startsWith("\x1b[M"));
	}

	/** Whether `data` may act on the viewport: any mouse event, or a viewport key (VIEWPORT_KEYS). */
	private isViewportInput(data: string): boolean {
		if (this.isMouseSequence(data)) return true;
		const keybindings = getKeybindings();
		return VIEWPORT_KEYS.some((key) => keybindings.matches(data, key));
	}

	private compositeScrollToEndIndicator(screen: string[], layout: LayoutFrame, width: number): string[] {
		this.scrollToEndIndicatorRect = undefined;
		const scrollView = layout.primaryScrollView ?? this.implicitScrollView;
		if (!this.scrollToEndIndicator || !scrollView.followEnd || scrollView.isFollowingEnd) return screen;
		const box = getScrollViewBox(layout, scrollView);
		const clip = box?.clip;
		if (!clip || clip.width <= 0 || clip.height <= 0) return screen;
		const row = clip.y + clip.height - 1;
		if (row >= screen.length || isImageLine(screen[row] ?? "")) return screen;
		const scrollbarColumn = box ? getScrollbarGeometry(box)?.column : undefined;
		const label = truncateToWidth(this.scrollToEndIndicator(), clip.width, "");
		const labelWidth = visibleWidth(label);
		const column = clip.x + Math.floor((clip.width - labelWidth) / 2);
		const rightEdge = scrollbarColumn ?? clip.x + clip.width;
		const availableWidth = Math.max(0, rightEdge - column);
		const text = truncateToWidth(label, availableWidth, "");
		const textWidth = visibleWidth(text);
		if (textWidth === 0) return screen;
		const result = [...screen];
		result[row] = compositeTuiLine(result[row] ?? "", text, column, textWidth, width);
		this.scrollToEndIndicatorRect = { row, column, width: textWidth };
		return result;
	}

	private compositeFlashes(screen: string[], width: number, height: number): string[] {
		if (!this.flashes.hasEntries) return screen;
		const flashLines = this.flashes.render(width).slice(-height);
		if (flashLines.length === 0) return screen;
		const result = [...screen];
		while (result.length < height) result.push("");
		for (let row = 0; row < flashLines.length; row++) {
			const line = flashLines[row]!;
			const flashWidth = visibleWidth(line);
			if (flashWidth === 0) continue;
			result[row] = compositeTuiLine(result[row] ?? "", line, width - flashWidth, flashWidth, width);
		}
		return result;
	}

	/**
	 * The rows that only moved since the last frame. When the transcript grows by a line or is scrolled, every row of
	 * its viewport changes, though all but a few only move. Scrolling those rows in the terminal and drawing what differs
	 * afterwards writes a fraction of what drawing every row does: less for the terminal to parse, and for a multiplexer
	 * (tmux, zmx) or an ssh connection between Pi and the screen to carry and draw again. Returns undefined when it would
	 * not save rows. PI_TUI_SCROLL_ROWS=0 turns it off. `images`: whether either frame has a row that isImageLine() (rows with
	 * images are drawn row by row); when neither has one, no row is looked at for one.
	 */
	private findMovedRows(screen: readonly string[], height: number, images: boolean): MovedRows | undefined {
		const previous = this.previousScreen;
		let top = 0;
		while (top < height && screen[top] === previous[top]) top++;
		let bottom = height - 1;
		while (bottom > top && screen[bottom] === previous[bottom]) bottom--;
		const span = bottom - top + 1;
		if (span <= MIN_ROWS_SAVED_BY_SCROLLING) return undefined;
		let changed = 0;
		for (let row = top; row <= bottom; row++) {
			const line = screen[row]!;
			if (line === previous[row]) continue;
			changed++;
			// Images are placed and deleted by their own sequences: frames with one are drawn row by row.
			if (images && (isImageLine(line) || isImageLine(previous[row] ?? ""))) return undefined;
		}
		if (changed <= MIN_ROWS_SAVED_BY_SCROLLING) return undefined;

		// The distance at which most rows are what another row was. Rows that are the same after moving need not be drawn.
		let best = 0;
		let up = 0;
		// Moving d rows exposes at least d new rows. Even a perfect match cannot save
		// the required writes if d exceeds the number of changed rows minus that saving.
		const maxDistance = changed - MIN_ROWS_SAVED_BY_SCROLLING;
		for (let distance = 1; distance <= maxDistance && span - distance > best; distance++) {
			let sameUp = 0;
			let sameDown = 0;
			const last = bottom - distance;
			for (let row = top; row <= last; row++) {
				if (screen[row] === previous[row + distance]) sameUp++;
				if (screen[row + distance] === previous[row]) sameDown++;
				const remaining = last - row;
				if (sameUp + remaining <= best && sameDown + remaining <= best) break;
			}
			if (sameUp > best) {
				best = sameUp;
				up = distance;
			}
			if (sameDown > best) {
				best = sameDown;
				up = -distance;
			}
		}
		if (changed - (span - best) < MIN_ROWS_SAVED_BY_SCROLLING) return undefined;
		if (images) {
			for (let row = top; row <= bottom; row++) {
				if (isImageLine(previous[row] ?? "")) return undefined;
			}
		}
		return { top, bottom, up };
	}

	protected override doRender(): void {
		if (this.stopped || !this.altScreenActive) return;
		const width = Math.max(1, this.terminal.columns);
		const height = Math.max(1, this.terminal.rows);
		const view = this.getPrimaryScrollView();
		const wasFollowing = view.isFollowingEnd;
		let heightBeforeTrim: number | undefined;
		let documentChanged = false;
		const rewraps = this.previousScreenWidth > 0 && width !== this.previousScreenWidth;
		const selected = rewraps && this.getSelectionBounds() ? this.getActiveSelectionText() : undefined;
		if (
			this.currentLayout &&
			this.beforeViewportScroll &&
			(width !== this.previousScreenWidth || height !== this.previousScreenHeight)
		) {
			if (wasFollowing) this.trimHistoryAtEnd = true;
			else documentChanged = this.completeDocument();
		}
		if (
			this.trimHistoryAtEnd &&
			this.onViewportFollowEnd &&
			!this.layingOutWholeDocument &&
			view.isFollowingEnd &&
			!this.activeSearch &&
			!this.scrollbarDrag &&
			!this.mouseCapture &&
			!this.mousePressTarget &&
			!this.selectionPressActive &&
			!this.getSelectionBounds()
		) {
			this.trimHistoryAtEnd = false;
			heightBeforeTrim = this.currentLayout && getScrollViewBox(this.currentLayout, view)?.children[0]?.rect.height;
			this.onViewportFollowEnd();
			documentChanged = true;
		}
		const root = this.layoutRoot ?? this.implicitScrollView;
		const requestViewRender = this.requestViewRenderBound;
		// Without a component change since the last frame (a scroll or selection frame), its output is reused: the frame
		// then costs O(viewport). Completing or trimming the document above changed it.
		const reusableOutput = this.contentChanged || documentChanged ? undefined : this.currentLayout?.renderCache;
		this.contentChanged = false;
		let nextLayout = renderLayoutFrame(root, width, height, requestViewRender, reusableOutput);
		const primary = nextLayout.primaryScrollView ?? this.implicitScrollView;
		if (this.onViewportFollowEnd && view === primary && !wasFollowing && view.isFollowingEnd) {
			// A shrinking document can bring a detached viewport back to the end without a scroll event.
			this.trimHistoryAtEnd = true;
			this.requestRender();
		}
		if (heightBeforeTrim !== undefined) {
			const after = getScrollViewBox(nextLayout, primary)?.children[0]?.rect.height ?? heightBeforeTrim;
			this.shiftSelection(primary, after - heightBeforeTrim);
		}
		// New output can move the visible range relative to the end while its top stays anchored.
		const updateTail = this.trimHistoryAtEnd && !this.onViewportFollowEnd && primary.isFollowingEnd;
		if (updateTail) this.trimHistoryAtEnd = false;
		if (
			(updateTail || !primary.isFollowingEnd || this.selectionPressActive || this.getSelectionBounds()) &&
			this.updateViewportWindow(nextLayout, primary, 0)
		) {
			// The window took in other rows of the document: nothing of the frame before can be reused.
			nextLayout = renderLayoutFrame(root, width, height, requestViewRender);
		}
		if (this.refreshSearch(nextLayout)) {
			nextLayout = renderLayoutFrame(root, width, height, requestViewRender, nextLayout.renderCache);
		}
		// (Its rows and columns are other text at another width, or the same where nothing above or in it wraps.)
		if (selected !== undefined && this.getActiveSelectionText(nextLayout) !== selected) this.clearTextSelection();
		// Resolve fake cursors before highlighting and compositing, which only track SGR codes. A row that is a row of the frame
		// before (most of the screen, while a reply streams in) is resolved as that one was, and is that same string.
		const showHardwareCursor = this.getShowHardwareCursor();
		const scrollTop = nextLayout.primaryScrollView?.scrollTop ?? 0;
		const shift = scrollTop - this.frameScrollTop;
		const previousLayout = this.resolvedRowsCursor === showHardwareCursor ? this.currentLayout?.lines : undefined;
		const rawLines = nextLayout.lines;
		const rawCount = rawLines.length;
		const defaultFakeCursors = this.resolveFakeCursors === super.resolveFakeCursors;
		const resolved: string[] = [];
		// extractCursorPosition edits its input; the resolved rows still include the markers.
		let screen: string[] = [];
		for (let row = 0; row < rawCount; row++) {
			const line = rawLines[row]!;
			let r: string;
			if (previousLayout !== undefined && previousLayout[row] === line) {
				r = this.resolvedRows[row]!;
			} else if (shift !== 0 && previousLayout !== undefined && previousLayout[row + shift] === line) {
				r = this.resolvedRows[row + shift]!;
			} else {
				const stripped = line.startsWith("\x1b]133;") ? line.replace(OSC133_ZONE_PREFIX, "") : line;
				r = defaultFakeCursors ? this.resolveFakeCursor(stripped) : this.resolveFakeCursors([stripped])[0]!;
			}
			resolved.push(r);
			screen.push(r);
		}
		screen = this.applySearchHighlights(screen, nextLayout);
		screen = this.compositeScrollToEndIndicator(screen, nextLayout, width);
		screen = this.compositeOverlays(screen, width, height);
		if (screen.length > height) screen = screen.slice(screen.length - height);
		if (this.selectionOverlay && !this.isOverlayDrawn(this.selectionOverlay)) {
			this.selectionOverlay = undefined;
			this.clearTextSelection();
		}
		screen = this.applySelection(screen, nextLayout);
		screen = this.compositeFlashes(screen, width, height);

		const cursorPos = this.extractCursorPosition(screen, height);
		// A row that is what a row of the frame before was (most of the screen, while a reply streams in) is finished as
		// that one was, and is that same string: comparing it with what is shown then reads neither.
		const previousInputs = this.previousScreenWidth === width ? this.finishInputs : undefined;
		const previousImageRows = this.imageRows;
		const prevHasImages = previousImageRows.size > 0;
		let mutableImageRows: Set<string> | undefined;
		const finishInputs = screen;
		const standardResets = this.applyLineResets === super.applyLineResets;
		const single = standardResets ? undefined : [""];
		const screenCount = screen.length;
		const finishedScreen: string[] = [];
		for (let row = 0; row < screenCount; row++) {
			const line = screen[row]!;
			if (previousInputs !== undefined) {
				const from = previousInputs[row] === line ? row : row + shift;
				if (previousInputs[from] === line) {
					const finished = this.previousScreen[from]!;
					if (prevHasImages && previousImageRows.has(finished)) {
						mutableImageRows ??= new Set<string>();
						mutableImageRows.add(finished);
					}
					finishedScreen.push(finished);
					continue;
				}
			}
			if (standardResets) {
				if (line.includes("\x1b") && isImageLine(line)) {
					mutableImageRows ??= new Set<string>();
					mutableImageRows.add(line);
					finishedScreen.push(line);
					continue;
				}
				const prepared = this.prepareTextLine(line);
				if (prepared.length <= width && isPlainPrintableAscii(prepared)) {
					finishedScreen.push(prepared);
				} else {
					// Claim T3: the cut drops the row's closing reset; without it the color and hyperlink carry into the next row.
					const clamped = visibleWidth(prepared) > width ? sliceByColumn(prepared, 0, width, true) : prepared;
					if (!clamped.includes("\x1b")) {
						finishedScreen.push(clamped);
					} else if (clamped.includes("\x1b]8;")) {
						finishedScreen.push(clamped + ROW_RESET);
					} else {
						finishedScreen.push(clamped.endsWith("\x1b[0m") ? clamped : `${clamped}\x1b[0m`);
					}
				}
			} else {
				single![0] = line;
				const finished = this.applyLineResets(single!)[0]!;
				if (isImageLine(finished)) {
					mutableImageRows ??= new Set<string>();
					mutableImageRows.add(finished);
					finishedScreen.push(finished);
				} else if (visibleWidth(finished) > width) {
					// Claim T3: the cut drops the row's closing reset; without it the color and hyperlink carry into the next row.
					finishedScreen.push(sliceByColumn(finished, 0, width, true) + ROW_RESET);
				} else {
					finishedScreen.push(finished);
				}
			}
		}
		screen = finishedScreen;
		const imageRows: ReadonlySet<string> = mutableImageRows ?? EMPTY_IMAGE_ROWS;

		const fullRedraw =
			this.previousScreen.length === 0 || this.previousScreenWidth !== width || this.previousScreenHeight !== height;
		const hasImages = imageRows.size > 0;
		const anyImages = hasImages || prevHasImages;
		const imageAnchorsNeedRedraw =
			anyImages &&
			screen.some(
				(line, row) =>
					line !== this.previousScreen[row] &&
					(imageRows.has(line) || previousImageRows.has(this.previousScreen[row] ?? "")),
			);
		const imageCellsNeedRedraw =
			!imageAnchorsNeedRedraw &&
			this.imageProtocol === "kitty" &&
			hasImages &&
			screen.some((line, row) => {
				if (!imageRows.has(line)) return false;
				const placementRows = getKittyImagePlacementRows(line);
				if (placementRows === undefined) return false;
				for (let coveredRow = row; coveredRow < row + placementRows; coveredRow++) {
					if (coveredRow < screen.length && screen[coveredRow] !== this.previousScreen[coveredRow]) return true;
				}
				return false;
			});
		const imagesNeedRedraw = imageAnchorsNeedRedraw || imageCellsNeedRedraw;
		const redrawImages = fullRedraw || imagesNeedRedraw;
		const hadUploadedKittyImages = this.uploadedKittyImages.size > 0;
		let drawLines = screen;
		let evictedImageDeletion = "";
		if (redrawImages && this.imageProtocol === "kitty") {
			const preparedKittyScreen = this.prepareKittyScreen(screen);
			drawLines = preparedKittyScreen.lines;
			evictedImageDeletion = preparedKittyScreen.evictedImageDeletion;
		}

		let buffer = this.syncOutputDisabled ? "" : BEGIN_SYNCHRONIZED_OUTPUT;
		if (fullRedraw) {
			this.fullRedrawCount += 1;
			if (this.imageProtocol === "kitty" && hadUploadedKittyImages) {
				// Kitty frees image data without placements on ED 2, which would break placement-only reuse.
				// Every row is cleared with EL 2 below, so keep the uploads and skip the screen clear.
				buffer += deleteAllKittyPlacements();
			} else {
				buffer += `${this.deleteKittyImages()}\x1b[2J`;
			}
		} else if (imagesNeedRedraw) {
			if (this.imageProtocol === "iterm2") buffer += "\x1b[2J";
			else if (this.imageProtocol === "kitty") buffer += deleteAllKittyPlacements();
		}
		buffer += evictedImageDeletion;

		// Some terminals store Kitty images in the cells they cover (WezTerm, xterm.js's image addon in Orca),
		// so clearing or writing a covered row erases that part of the image. Draw placements after every clear
		// and text write so nothing later intersects them. Terminals that keep images on a separate layer
		// (Kitty, Ghostty) render the same result; text-only frames keep the interleaved output.
		const drawKittyImagesLast = redrawImages && this.imageProtocol === "kitty" && hasImages;
		let anyRowWritten = false;
		let moved: { top: number; bottom: number; up: number } | undefined;
		if (drawKittyImagesLast) {
			anyRowWritten = true;
			for (let row = 0; row < height; row++) {
				if (!fullRedraw && !imagesNeedRedraw && screen[row] === this.previousScreen[row]) continue;
				buffer += `\x1b[${row + 1};1H\x1b[2K`;
			}
			for (let row = 0; row < height; row++) {
				if (!fullRedraw && !imagesNeedRedraw && screen[row] === this.previousScreen[row]) continue;
				if (isImageLine(drawLines[row] ?? "")) continue;
				buffer += `\x1b[${row + 1};1H${drawLines[row] ?? ""}`;
			}
			for (let row = 0; row < height; row++) {
				if (!fullRedraw && !imagesNeedRedraw && screen[row] === this.previousScreen[row]) continue;
				if (!isImageLine(drawLines[row] ?? "")) continue;
				buffer += `\x1b[${row + 1};1H${drawLines[row] ?? ""}`;
			}
		} else {
			// Rows that only moved are scrolled: a scroll region around them, then line feeds at its bottom (they move up) or
			// reverse line feeds at its top (down), which every terminal has. The rows scrolled in are empty.
			moved =
				fullRedraw || redrawImages || this.scrollRowsDisabled
					? undefined
					: // (A row of the frame before is an image row exactly when it is in previousImageRows: the set was made of the
						// finished rows that are, as imageRows is made now.)
						this.findMovedRows(screen, height, anyImages);
			const hasMoved = moved !== undefined;
			let movedTop = 0;
			let movedBottom = -1;
			let movedUp = 0;
			if (moved !== undefined) {
				movedTop = moved.top;
				movedBottom = moved.bottom;
				movedUp = moved.up;
				buffer += `\x1b[${movedTop + 1};${movedBottom + 1}r`;
				buffer +=
					movedUp > 0
						? `\x1b[${movedBottom + 1};1H${movedUp === 1 ? "\n" : "\n".repeat(movedUp)}`
						: `\x1b[${movedTop + 1};1H${movedUp === -1 ? "\x1bM" : "\x1bM".repeat(-movedUp)}`;
				buffer += "\x1b[r";
			}

			const prevScreen = this.previousScreen;
			for (let row = 0; row < height; row++) {
				if (!fullRedraw && !imagesNeedRedraw) {
					let shown: string | undefined = prevScreen[row];
					if (hasMoved && row >= movedTop && row <= movedBottom) {
						const from = row + movedUp;
						shown = from >= movedTop && from <= movedBottom ? prevScreen[from] : undefined;
					}
					if (screen[row] === shown) continue;
				}
				anyRowWritten = true;
				const nextLine = drawLines[row] ?? "";
				const emitLine = anyImages && imageRows.has(nextLine) ? nextLine : trimUnstyledTrailingSpaces(nextLine);
				buffer += `\x1b[${row + 1};1H\x1b[2K${emitLine}`;
			}
		}

		const cursorState = cursorPos
			? `\x1b[${cursorPos.row + 1};${Math.min(width, cursorPos.col) + 1}H${showHardwareCursor ? "\x1b[?25h" : "\x1b[?25l"}`
			: "\x1b[?25l";
		if (
			fullRedraw ||
			redrawImages ||
			moved !== undefined ||
			anyRowWritten ||
			evictedImageDeletion.length > 0 ||
			cursorState !== this.previousCursorState
		) {
			buffer += cursorState;
			if (!this.syncOutputDisabled) buffer += END_SYNCHRONIZED_OUTPUT;
			this.terminal.write(buffer);
			this.previousCursorState = cursorState;
		}

		this.resolvedRows = resolved;
		this.resolvedRowsCursor = showHardwareCursor;
		this.frameScrollTop = scrollTop;
		this.finishInputs = finishInputs;
		this.imageRows = imageRows;
		this.previousScreen = screen;
		this.previousScreenWidth = width;
		this.previousScreenHeight = height;
		this.currentLayout = nextLayout;
		this.overwriteOwners = undefined;
	}
}
