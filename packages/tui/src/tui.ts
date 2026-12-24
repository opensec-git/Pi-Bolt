/**
 * Minimal TUI implementation with differential rendering
 */

import { isKeyRelease, matchesKey } from "./keys.ts";
import { invalidateRenderedMarkdown } from "./rendered-markdown.ts";
import type { Terminal } from "./terminal.ts";
import {
	parseOscColorResponse,
	parseTerminalColorSchemeReport,
	type RgbColor,
	type TerminalColorScheme,
	type TerminalColors,
} from "./terminal-colors.ts";
import {
	getCapabilities,
	getImageLineExtent,
	getMaxKittyImageRows,
	isImageLine,
	setCellDimensions,
	stripImageSequences,
} from "./terminal-image.ts";
import { isTtiTraceEnabled, ttiTrace } from "./tti-trace.ts";
import {
	extractAnsiCode,
	extractSegments,
	normalizeTerminalOutput,
	sliceByColumn,
	sliceWithWidth,
	visibleWidth,
} from "./utils.ts";

/**
 * Component interface - all components must implement this
 */
export type TuiMouseEventType = "press" | "release" | "move" | "drag" | "click" | "wheel";
export type TuiMouseButton = "left" | "middle" | "right" | "none";

/** Normalized cell-based mouse event. Coordinates are zero-based. */
export interface TuiMouseEvent {
	type: TuiMouseEventType;
	button: TuiMouseButton;
	/** Coordinates local to the receiving component. */
	x: number;
	y: number;
	/** Absolute terminal coordinates. */
	screenX: number;
	screenY: number;
	/** Current component bounds. */
	width: number;
	height: number;
	shift: boolean;
	alt: boolean;
	ctrl: boolean;
	/** Logical lines. Negative values scroll up. */
	wheelDelta?: number;
	/** Consecutive click count when type is click. */
	clickCount?: number;
}

export interface TuiMouseEventResult {
	/** Stop propagation and suppress renderer-level fallback behavior. */
	handled?: boolean;
	/** Route subsequent drag/release events to this component. Implies handled. */
	capture?: boolean;
	/** Give keyboard focus to this component. Implies handled. */
	focus?: boolean;
	/**
	 * Explicitly request or suppress a render. Move and release default to false;
	 * press, click, drag, and wheel default to true.
	 */
	render?: boolean;
}

/** Internal target metadata used by containers and alternate-screen dispatch. */
export interface TuiMouseDispatchTarget {
	component: Component;
	originX: number;
	originY: number;
	width: number;
	height: number;
}

/** Result of dispatching to a concrete component. */
export interface TuiMouseDispatchResult extends TuiMouseEventResult {
	handled: true;
	target: TuiMouseDispatchTarget;
	/** Keyboard focus target, which may be a delegating parent container. */
	focusTarget?: Component;
}

/**
 * Dispatch an event to a component and retain the exact target and coordinate
 * transform. Containers use this when forwarding events to nested children.
 */
export function dispatchMouseEvent(component: Component, event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
	const result = component.handleMouse?.(event);
	if (!result) return undefined;
	if ("target" in result) {
		// The component forwarded the event to a child it hosts. Like a delegating container, it routes
		// keys to that child itself, so it keeps keyboard focus. Focusing the child directly would leave
		// focus on a detached component once the host removes it, e.g. a closed settings submenu.
		const forwarded = result as TuiMouseDispatchResult;
		return forwarded.focus && component.handleInput ? { ...forwarded, focusTarget: component } : forwarded;
	}
	if (!result.handled && !result.capture && !result.focus) return undefined;
	return {
		...result,
		handled: true,
		...(result.focus ? { focusTarget: component } : {}),
		target: {
			component,
			originX: event.screenX - event.x,
			originY: event.screenY - event.y,
			width: event.width,
			height: event.height,
		},
	};
}

/** Recreate local coordinates for a previously dispatched mouse target. */
export function retargetMouseEvent(event: TuiMouseEvent, target: TuiMouseDispatchTarget): TuiMouseEvent {
	return {
		...event,
		x: event.screenX - target.originX,
		y: event.screenY - target.originY,
		width: target.width,
		height: target.height,
	};
}

export interface Component {
	/**
	 * Render the component to lines for the given viewport width
	 * @param width - Current viewport width
	 * @returns Lines to draw. Components may return a cached array: callers must not modify it.
	 */
	render(width: number): readonly string[];

	/** Optional handler for keyboard input when component has focus. */
	handleInput?(data: string): void;

	/** Optional normalized mouse handler. */
	handleMouse?(event: TuiMouseEvent): TuiMouseEventResult | undefined;

	/**
	 * If true, component receives key release events (Kitty protocol).
	 * Default is false - release events are filtered out.
	 */
	wantsKeyRelease?: boolean;

	/**
	 * If true while focused, fullscreen viewport keys (`tui.altScreen.*` scrolling and prompt jumps) go to this
	 * component instead of scrolling the transcript, as they do for a focused overlay. Default is false.
	 */
	capturesViewportInput?: boolean;

	/**
	 * Invalidate any cached rendering state.
	 * Called when theme changes or when component needs to re-render from scratch.
	 */
	invalidate(): void;
}

export type TuiInputListenerResult = { consume?: boolean; data?: string } | undefined;
export type TuiInputListener = (data: string) => TuiInputListenerResult;
type PendingTerminalColorQuery = {
	foreground?: RgbColor;
	background?: RgbColor;
	palette: Array<RgbColor | undefined>;
	/** Targets that already replied, so duplicates do not count twice. */
	replied: Set<string>;
	/**
	 * Receives the result: the promise's resolve until the timeout, then `onLateReply`. Unset once the
	 * query completed (on the DA1 reply or once every color replied); later replies are ignored.
	 */
	deliver: ((colors: TerminalColors) => void) | undefined;
	timer: NodeJS.Timeout | undefined;
	/** The timeout expired: what completes the query now goes to `onLateReply`. */
	timedOut: boolean;
};

/** The clock frames are spaced by (setRenderClockForTest()). */
let renderClock: () => number = () => performance.now();

/** For tests: the clock frames are spaced by, in milliseconds; undefined for the real one. */
export function setRenderClockForTest(clock: (() => number) | undefined): void {
	renderClock = clock ?? (() => performance.now());
}

/**
 * When frames are slow, a frame that no input asked for (the model's stream, timers, widgets) starts no sooner than this
 * many times the last frame's duration after the last one started (and never sooner than MIN_RENDER_INTERVAL_MS, as
 * always): drawing for them takes at most about a third of the thread however slow a frame is, and what waits for the
 * thread is not starved. A frame for input (a key, a paste, the mouse, a resize) is drawn as soon as before.
 */
const FRAME_SPACING_FACTOR = 3;
/** How many frames' durations are kept for it: a single slow one is not what frames take. */
const FRAME_DURATIONS_KEPT = 5;

/**
 * With capStreamedFrames(), frames that no input asked for (the model's stream, timers, widgets) are drawn every
 * STREAMED_FRAME_INTERVAL_MS at most, on average (31 a second; one may come early when the one before it was late, so that
 * text delivered at about that rate is drawn as it comes and not by a timer of its own) unless the user typed, pasted, clicked or scrolled in the last RECENT_INPUT_MS, and at most every
 * UNFOCUSED_FRAME_INTERVAL_MS while the terminal reports that it lost focus. A frame for input is drawn as soon as before,
 * and so is the frame at the end of a turn (requestImmediateRender()). A 60,000-character answer drew 2,500 frames at the
 * 16 ms minimum: most of them showed a few words more to someone reading, not typing.
 */
const STREAMED_FRAME_INTERVAL_MS = 32;
const RECENT_INPUT_MS = 600;
const UNFOCUSED_FRAME_INTERVAL_MS = 100;

/** Frames traced after `start()` when PI_TTI_TRACE is set: enough to cover startup. */
const TTI_TRACED_FRAMES = 8;

const TERMINAL_PALETTE_SIZE = 16;
/** OSC 10 and 11 plus OSC 4 for every palette color. */
const TERMINAL_COLOR_REPLY_COUNT = 2 + TERMINAL_PALETTE_SIZE;
/**
 * Default colors, palette colors 0-15, and a trailing primary device attributes (DA1) request.
 * Every terminal answers DA1 and terminals answer in order, so the DA1 reply marks the end of
 * the color replies, including for terminals that ignore the color queries.
 */
const TERMINAL_COLOR_QUERY = `\x1b]10;?\x07\x1b]11;?\x07${Array.from(
	{ length: TERMINAL_PALETTE_SIZE },
	(_, index) => `\x1b]4;${index};?\x07`,
).join("")}\x1b[c`;
const DEVICE_ATTRIBUTES_RESPONSE_PATTERN = /^\x1b\[\?[\d;]*c$/;

/**
 * Interface for components that can receive focus and display a hardware cursor.
 * When focused, the component should emit CURSOR_MARKER at the cursor position
 * in its render output. TUI will find this marker and position the hardware
 * cursor there for proper IME candidate window positioning.
 */
export interface Focusable {
	/** Set by TUI when focus changes. Component should emit CURSOR_MARKER when true. */
	focused: boolean;
}

/** Type guard to check if a component implements Focusable */
export function isFocusable(component: Component | null): component is Component & Focusable {
	return component !== null && "focused" in component;
}

/**
 * Cursor position marker - APC (Application Program Command) sequence.
 * This is a zero-width escape sequence that terminals ignore.
 * Components emit this at the cursor position when focused.
 * TUI finds and strips this marker, then positions the hardware cursor there.
 */
export const CURSOR_MARKER = "\x1b_pi:c\x07";

/** Fake cursor markers - zero-width APC sequences around the text drawn as the cursor. See resolveFakeCursors(). */
export const FAKE_CURSOR_START = "\x1b_pi:fc\x07";
export const FAKE_CURSOR_END = "\x1b_pi:/fc\x07";
// CURSOR_MARKER + FAKE_CURSOR_START + text + FAKE_CURSOR_END. Truncating the line right after the cursor cell drops the end.
const FOCUSED_FAKE_CURSOR = /(\x1b_pi:c\x07)\x1b_pi:fc\x07(.*?)(?:\x1b_pi:\/fc\x07|$)/s;

/** Wrap text in fake cursor markers. */
export function renderFakeCursor(text: string): string {
	return `${FAKE_CURSOR_START}${text}${FAKE_CURSOR_END}`;
}

export { visibleWidth };

/**
 * Anchor position for overlays
 */
export type OverlayAnchor =
	| "center"
	| "top-left"
	| "top-right"
	| "bottom-left"
	| "bottom-right"
	| "top-center"
	| "bottom-center"
	| "left-center"
	| "right-center";

/**
 * Margin configuration for overlays
 */
export interface OverlayMargin {
	top?: number;
	right?: number;
	bottom?: number;
	left?: number;
}

/** Value that can be absolute (number) or percentage (string like "50%") */
export type SizeValue = number | `${number}%`;

/** Parse a SizeValue into absolute value given a reference size */
function parseSizeValue(value: SizeValue | undefined, referenceSize: number): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value === "number") return value;
	// Parse percentage string like "50%"
	const match = value.match(/^(\d+(?:\.\d+)?)%$/);
	if (match) {
		return Math.floor((referenceSize * parseFloat(match[1])) / 100);
	}
	return undefined;
}

/**
 * Options for overlay positioning and sizing.
 * Values can be absolute numbers or percentage strings (e.g., "50%").
 */
export interface OverlayOptions {
	// === Sizing ===
	/** Width in columns, or percentage of terminal width (e.g., "50%") */
	width?: SizeValue;
	/** Minimum width in columns */
	minWidth?: number;
	/** Maximum height in rows, or percentage of terminal height (e.g., "50%") */
	maxHeight?: SizeValue;

	// === Positioning - anchor-based ===
	/** Anchor point for positioning (default: 'center') */
	anchor?: OverlayAnchor;
	/** Horizontal offset from anchor position (positive = right) */
	offsetX?: number;
	/** Vertical offset from anchor position (positive = down) */
	offsetY?: number;

	// === Positioning - percentage or absolute ===
	/** Row position: absolute number, or percentage (e.g., "25%" = 25% from top) */
	row?: SizeValue;
	/** Column position: absolute number, or percentage (e.g., "50%" = centered horizontally) */
	col?: SizeValue;

	// === Margin from terminal edges ===
	/** Margin from terminal edges. Number applies to all sides. */
	margin?: OverlayMargin | number;

	// === Visibility ===
	/**
	 * Control overlay visibility based on terminal dimensions.
	 * If provided, overlay is only rendered when this returns true.
	 * Called each render cycle with current terminal dimensions.
	 */
	visible?: (termWidth: number, termHeight: number) => boolean;
	/** If true, don't capture keyboard focus when shown */
	nonCapturing?: boolean;
}

/** Options for {@link OverlayHandle.unfocus}. */
export interface OverlayUnfocusOptions {
	/** Explicit target to focus after releasing this overlay. */
	target: Component | null;
}

/** Last rendered terminal-relative overlay rectangle. */
export interface OverlayBounds {
	row: number;
	col: number;
	width: number;
	height: number;
}

/**
 * Handle returned by showOverlay for controlling the overlay
 */
export interface OverlayHandle {
	/** Permanently remove the overlay (cannot be shown again) */
	hide(): void;
	/** Temporarily hide or show the overlay */
	setHidden(hidden: boolean): void;
	/** Check if overlay is temporarily hidden */
	isHidden(): boolean;
	/** Focus this overlay and bring it to the visual front */
	focus(): void;
	/** Release focus to the next visible capturing overlay or previous target, or to an explicit target when provided */
	unfocus(options?: OverlayUnfocusOptions): void;
	/** Check if this overlay currently has focus */
	isFocused(): boolean;
	/** Get the most recent rendered bounds for a visible overlay. */
	getBounds(): OverlayBounds | undefined;
}

type OverlayStackEntry = {
	component: Component;
	options?: OverlayOptions;
	preFocus: Component | null;
	hidden: boolean;
	focusOrder: number;
	bounds?: OverlayBounds;
};

type RenderedOverlayLayout = {
	entry: OverlayStackEntry;
	row: number;
	col: number;
	width: number;
	height: number;
};

type OverlayBlockedFocusResume = { status: "restore-overlay" } | { status: "focus-target"; target: Component | null };
type EligibleOverlayFocusRestoreState = { status: "eligible"; overlay: OverlayStackEntry };
type BlockedOverlayFocusRestoreState = {
	status: "blocked";
	overlay: OverlayStackEntry;
	blockedBy: Component;
	resume: OverlayBlockedFocusResume;
};
type ActiveOverlayFocusRestoreState = EligibleOverlayFocusRestoreState | BlockedOverlayFocusRestoreState;
type OverlayFocusRestoreState = { status: "inactive" } | ActiveOverlayFocusRestoreState;
type OverlayFocusRestorePolicy = "clear" | "preserve";

/** render() functions whose component keeps its lines: see markStableRender(). */
const stableRenders = new WeakSet<Component["render"]>();

/**
 * Declares that the components of a class keep their lines: their render() returns the same array again only while
 * their lines are unchanged, and never modifies an array it returned. Containers then take an unchanged array as
 * unchanged lines and a new array as changed lines instead of comparing them line by line, which keeps a frame from
 * costing time in proportion to the whole transcript. (A new array with the same lines is taken as changed: the lines
 * after it are joined again, and what is drawn is the same.) A subclass that overrides render() is not covered: it
 * declares this itself if it keeps its lines. Components that do not declare it render exactly as before; their lines
 * are compared.
 */
export function markStableRender(componentClass: { prototype: Component }): void {
	stableRenders.add(componentClass.prototype.render);
}

const sharedRenders = new WeakMap<Component["render"], (this: Component, width: number) => readonly string[]>();

/**
 * Mark a component class whose renderShared(width) returns cached lines that the caller must not modify, while render(width)
 * returns a defensive copy.
 */
export function markSharedRender<T extends Component>(
	componentClass: { prototype: T },
	renderShared: (this: T, width: number) => readonly string[],
): void {
	sharedRenders.set(
		componentClass.prototype.render,
		renderShared as (this: Component, width: number) => readonly string[],
	);
}

/**
 * Whether `component` keeps its lines (markStableRender()). A Container that does not override render() does:
 * renderSharedLines() takes its lines from renderShared().
 */
export function isStableRender(component: Component): boolean {
	return (
		(component instanceof Container && component.render === containerRender) ||
		stableRenders.has(component.render) ||
		sharedRenders.has(component.render)
	);
}

/**
 * A component's lines, without the copy Container.render() makes: Container.renderShared() for a Container that does
 * not override render(), or a component registered with markSharedRender(). The caller must not modify them.
 */
export function renderSharedLines(component: Component, width: number): readonly string[] {
	if (component instanceof Container && component.render === containerRender) {
		return component.renderShared(width);
	}
	const shared = sharedRenders.get(component.render);
	return shared ? shared.call(component, width) : component.render(width);
}

/**
 * Lines that their owner changes in place, from some line on, instead of making a new array for each change: a reply that
 * streams in grows at its end, and making the lines of all of it again, at each level of components it is in, takes time
 * in proportion to its length on every frame. Each change raises `revision` and records the first line it changed, so a
 * reader that kept the revision it read knows which lines to read again (changedSince()).
 * Only readers that do (renderLiveLines()) are given such lines; the others get arrays that never change (renderShared()).
 */
export interface LiveLines {
	/** The lines. Not to be modified, and changed by their owner: read again after each render. */
	readonly lines: readonly string[];
	readonly revision: number;
	/**
	 * The first line that may differ from what the lines were at `revision` (lines added after that count as changed):
	 * Infinity when nothing changed since, 0 when that revision is not known any more.
	 */
	changedSince(revision: number): number;
}

/** How many changes LiveLineArray remembers the first changed line of. */
const LIVE_LINE_EDITS_KEPT = 32;

/** LiveLines that its owner changes with edit(). */
export class LiveLineArray implements LiveLines {
	readonly lines: string[] = [];
	revision = 0;
	/** The first line changed by each of the last changes, the last one last: change `revision - k` at `starts.length - 1 - k`. */
	private readonly starts: number[] = [];

	changedSince(revision: number): number {
		if (revision === this.revision) return Number.POSITIVE_INFINITY;
		const changes = this.revision - revision;
		if (changes < 0 || changes > this.starts.length) return 0;
		let start = Number.POSITIVE_INFINITY;
		for (let i = this.starts.length - changes; i < this.starts.length; i++) start = Math.min(start, this.starts[i]!);
		return start;
	}

	/** Drops the lines from `start` on, for the owner to add the new ones (push()), and records the change. */
	edit(start: number): void {
		this.lines.length = Math.min(this.lines.length, start);
		this.markEdited(start);
	}

	/** Records an in-place update without discarding the unchanged lines that follow it. */
	markEdited(start: number): void {
		this.revision++;
		this.starts.push(start);
		if (this.starts.length > LIVE_LINE_EDITS_KEPT) this.starts.shift();
	}
}

/** The live renderers (renderLiveLines()), by the method that identifies the class: render(), or renderShared() for a Container. */
const liveRenders = new WeakMap<object, (this: Component, width: number) => LiveLines | undefined>();

/**
 * Declares how components render live lines (LiveLines): `renderLive` is called for a component whose render() is `key`, or,
 * for a Container that does not override render(), whose renderShared() is `key`. A subclass that overrides that method is
 * not covered, so it renders as it says it does. `renderLive` may return undefined: the component's lines are then taken as
 * renderSharedLines() takes them.
 */
export function markLiveRender(
	key: Component["render"] | Container["renderShared"],
	renderLive: (this: Component, width: number) => LiveLines | undefined,
): void {
	liveRenders.set(key, renderLive);
}

/**
 * A component's lines as LiveLines, for a reader that reads them again after each render as changedSince() says: for the
 * components that render so (markLiveRender()); undefined for the others (renderSharedLines()).
 */
export function renderLiveLines(component: Component, width: number): LiveLines | undefined {
	const key =
		component instanceof Container && component.render === containerRender
			? component.renderShared
			: component.render;
	return liveRenders.get(key)?.call(component, width);
}

/** What a list of children rendered to, joined (renderChildren()). */
export interface RenderedChildren {
	readonly width: number;
	readonly children: readonly Component[];
	/** The array each child returned. */
	readonly arrays: readonly (readonly string[])[];
	readonly heights: readonly number[];
	/** All the children's lines. Shared: not to be modified. */
	readonly lines: string[];
}

/**
 * Renders `children` at `width` and joins their lines, starting from what they rendered to the frame before:
 * `previous` itself when no child's lines changed, otherwise new lines that keep the unchanged leading children's
 * lines. A child's lines are unchanged when it is the same child and either keeps its lines (isStableRender()) and
 * returned the same array, or does not keep its lines and returned the lines joined the frame before. The second check
 * covers any component, including one that modifies its array in place. A child that keeps its lines and returned a new
 * array is taken as changed without comparing its lines: while a reply streams in, that is the message growing, and
 * comparing it line by line (at each level of containers it is in) would take time in proportion to its length every
 * frame.
 */
export function renderChildren(
	children: readonly Component[],
	width: number,
	previous: RenderedChildren | undefined,
): RenderedChildren {
	const count = children.length;
	const before = previous?.width === width ? previous : undefined;
	let index = 0;
	let offset = 0;
	let changedLines: readonly string[] | undefined;
	if (before !== undefined) {
		for (; index < count; index++) {
			const child = children[index]!;
			const lines = renderSharedLines(child, width);
			if (
				index >= before.children.length ||
				before.children[index] !== child ||
				!sameLines(child, lines, before, index, offset)
			) {
				changedLines = lines;
				break;
			}
			offset += lines.length;
		}
		if (index === count && count === before.children.length) return before;
	}
	const arrays: (readonly string[])[] = new Array(count);
	const heights: number[] = new Array(count);
	for (let i = 0; i < index; i++) {
		arrays[i] = before!.arrays[i]!;
		heights[i] = before!.heights[i]!;
	}
	const first = index;
	for (; index < count; index++) {
		const lines = changedLines ?? renderSharedLines(children[index]!, width);
		changedLines = undefined;
		arrays[index] = lines;
		heights[index] = lines.length;
	}
	// (concat() copies the lines in bulk, which a loop that pushes them one by one takes several times as long to do; in
	// groups of arrays, as a call takes a bounded number of arguments.)
	let joined = before !== undefined && offset > 0 ? before.lines.slice(0, offset) : [];
	for (let i = first; i < count; i += 1024) {
		joined = joined.concat(...arrays.slice(i, Math.min(count, i + 1024)));
	}
	return { width, children: children.slice(), arrays, heights, lines: joined };
}

function sameLines(
	child: Component,
	lines: readonly string[],
	previous: RenderedChildren,
	index: number,
	offset: number,
): boolean {
	if (isStableRender(child)) return lines === previous.arrays[index];
	const height = previous.heights[index]!;
	if (lines.length !== height) return false;
	const joined = previous.lines;
	for (let i = 0; i < height; i++) {
		if (lines[i] !== joined[offset + i]) return false;
	}
	return true;
}

/**
 * Components whose lines change only in ways they report (markReportsChanges()), by the method that identifies the class:
 * render(), or renderShared() for a Container that does not override render().
 */
const reportingRenders = new WeakSet<object>();

/**
 * Composite components (a Container, a Box, a MouseRegion) whose last render had a component inside them that does not
 * report its changes: their lines may change unreported.
 */
const unreportedSubtrees = new WeakSet<Component>();

/** Concrete monomorphic holder for render owners of a component (eliminates WeakMap union AOT guards & double deref). */
class OwnerSlot {
	single: WeakRef<Component>;
	extra: WeakRef<Component>[] | null = null;
	constructor(owner: Component) {
		this.single = new WeakRef(owner);
	}
}

/** The components that render each component's lines into theirs, told of its changes (reportRenderChange()). */
const renderOwners = new WeakMap<Component, OwnerSlot>();

/** The Container method that takes a child's report (Container[CHILD_CHANGED]). */
const CHILD_CHANGED = Symbol("pi-tui.childChanged");

function renderKey(component: Component): object {
	return component instanceof Container && component.render === containerRender
		? component.renderShared
		: component.render;
}

/**
 * Declares that the components of a class report every change to their lines: each call that changes what render() returns
 * (other than a change of width) calls reportRenderChange() on the component. The containers they are in then render them
 * again only when they reported a change, instead of every frame: a frame then costs time in proportion to what changed, not
 * to the length of the transcript. A subclass that overrides render() (for a Container: render() or renderShared()) is not
 * covered: it declares this itself if it does the same. A Container that does not override either reports its changes:
 * its lines are its children's, and it reports changes to its children (addChild(), removeChild(), clear(), and any use of
 * `children`, which may change the array). Components that do not declare it are rendered again on every frame, as before.
 */
export function markReportsChanges(componentClass: { prototype: Component }): void {
	const prototype = componentClass.prototype;
	reportingRenders.add(
		prototype.render === containerRender ? (prototype as Container).renderShared : prototype.render,
	);
}

let changeReportsUsed = true;

/** For tests: false renders every child of every container on every render, as when no component reported its changes. */
export function setChangeReportsForTest(enabled: boolean): void {
	changeReportsUsed = enabled;
}

/**
 * Whether every change to `component`'s lines is reported (markReportsChanges()), including those of the components inside
 * it, as of its last render.
 */
export function reportsChanges(component: Component): boolean {
	return changeReportsUsed && reportingRenders.has(renderKey(component)) && !unreportedSubtrees.has(component);
}

/**
 * Records whether every component inside `component` reported its changes at its last render (reportsChanges()): for a
 * component that renders others' lines into its own and declares markReportsChanges(), after each render.
 */
export function setSubtreeReportsChanges(component: Component, reports: boolean): void {
	if (reports) unreportedSubtrees.delete(component);
	else unreportedSubtrees.add(component);
}

/** Records that `owner` renders `child`'s lines into its own: `owner` is told of `child`'s reported changes. */
export function setRenderOwner(child: Component, owner: Component): void {
	const slot = renderOwners.get(child);
	if (!(slot instanceof OwnerSlot)) {
		renderOwners.set(child, new OwnerSlot(owner));
		return;
	}
	const extra = slot.extra;
	if (extra === null) {
		const first = slot.single.deref();
		if (first === owner) return;
		if (first === undefined) {
			slot.single = new WeakRef(owner);
			return;
		}
		slot.extra = [new WeakRef(owner)];
		return;
	}
	const first = slot.single.deref();
	if (first === owner) return;
	let write = 0;
	let found = false;
	for (let i = 0; i < extra.length; i++) {
		const ref = extra[i]!;
		const live = ref.deref();
		if (live !== undefined) {
			if (live === owner) found = true;
			extra[write++] = ref;
		}
	}
	extra.length = write;
	if (first === undefined) {
		if (found) {
			slot.single = extra.shift()!;
			if (extra.length === 0) slot.extra = null;
			return;
		}
		slot.single = new WeakRef(owner);
		if (extra.length === 0) slot.extra = null;
		return;
	}
	if (!found) extra.push(new WeakRef(owner));
	if (extra.length === 0) slot.extra = null;
}

function dropRenderOwner(child: Component, owner: Component): void {
	const slot = renderOwners.get(child);
	if (!(slot instanceof OwnerSlot)) return;
	const extra = slot.extra;
	if (extra === null) {
		const first = slot.single.deref();
		if (first === undefined || first === owner) renderOwners.delete(child);
		return;
	}
	const first = slot.single.deref();
	let write = 0;
	for (let i = 0; i < extra.length; i++) {
		const ref = extra[i]!;
		const live = ref.deref();
		if (live !== undefined && live !== owner) extra[write++] = ref;
	}
	extra.length = write;
	if (first === undefined || first === owner) {
		if (write === 0) {
			renderOwners.delete(child);
			return;
		}
		slot.single = extra.shift()!;
	}
	if (extra.length === 0) slot.extra = null;
}

/** renderSharedLines() for `owner`, which renders `child`'s lines into its own: `owner` is told of `child`'s changes. */
export function renderChildLines(owner: Component, child: Component, width: number): readonly string[] {
	setRenderOwner(child, owner);
	return renderSharedLines(child, width);
}

/**
 * Reports that `component`'s lines may have changed (markReportsChanges()): the components that render them into theirs
 * render it again at their next render.
 */
export function reportRenderChange(component: Component): void {
	const slot = renderOwners.get(component);
	if (!(slot instanceof OwnerSlot)) return;
	const extra = slot.extra;
	if (extra === null) {
		const owner = slot.single.deref();
		if (owner !== undefined) notifyOwner(owner, component);
		else renderOwners.delete(component);
		return;
	}
	const liveOwners: Component[] = [];
	const first = slot.single.deref();
	if (first !== undefined) liveOwners.push(first);
	let write = 0;
	for (let i = 0; i < extra.length; i++) {
		const ref = extra[i]!;
		const live = ref.deref();
		if (live !== undefined) {
			liveOwners.push(live);
			extra[write++] = ref;
		}
	}
	extra.length = write;
	if (first === undefined) {
		if (write === 0) {
			renderOwners.delete(component);
			return;
		}
		slot.single = extra.shift()!;
	}
	if (extra.length === 0) slot.extra = null;
	for (let i = 0; i < liveOwners.length; i++) {
		notifyOwner(liveOwners[i]!, component);
	}
}

function notifyOwner(owner: Component, child: Component): void {
	if (owner instanceof Container) owner[CHILD_CHANGED](child);
	else reportRenderChange(owner);
}

/** What a Container's children rendered to (Container.renderLiveChildren()), changed in place from one render to the next. */
interface ContainerLines {
	width: number;
	children: Component[];
	/** Positions in completed blocks of the last rendered child list. The tail can grow and shrink independently. */
	positions?: { end: number; byChild: Map<Component, number | number[]> };
	/** The lines each child rendered to; for a child that renders live lines, those and the revision they were at (else -1). */
	arrays: (readonly string[])[];
	lives: (LiveLines | undefined)[];
	revisions: number[];
	heights: number[];
	/** The first line of each child's lines in `live`. */
	offsets: number[];
	/** Whether each child reports its changes (reportsChanges()), and the indexes of those that do not, in order. */
	reports: boolean[];
	unreported: number[];
	/** All the children's lines. */
	live: LiveLineArray;
}

/** How many reported children a Container lists before it renders all of them again instead. */
const LISTED_CHANGES = 64;

function emptyContainerLines(width: number): ContainerLines {
	return {
		width,
		children: [],
		arrays: [],
		lives: [],
		revisions: [],
		heights: [],
		offsets: [],
		reports: [],
		unreported: [],
		live: new LiveLineArray(),
	};
}

/** Keep a small tail unindexed: appending and replacing the current response usually touches only these rows. */
const CHILD_INDEX_BLOCK = 128;

/** List each old occurrence before the structural change. Return false when the child no longer belonged to the layout. */
function listChangedChild(before: ContainerLines, child: Component, tail: number, again: number[]): boolean {
	const children = before.children;
	// Index only when a child actually reports a change, and leave at least the final row outside the index.
	const end = Math.floor((children.length - 1) / CHILD_INDEX_BLOCK) * CHILD_INDEX_BLOCK;
	if (end > 0) {
		before.positions ??= { end: 0, byChild: new Map() };
		const index = before.positions;
		while (index.end < end) {
			const i = index.end++;
			const item = children[i]!;
			const existing = index.byChild.get(item);
			if (existing === undefined) index.byChild.set(item, i);
			else if (typeof existing === "number") index.byChild.set(item, [existing, i]);
			else existing.push(i);
		}
	}
	const indexed = before.positions?.byChild.get(child);
	if (typeof indexed === "number") {
		if (indexed < tail) again.push(indexed);
	} else if (indexed) {
		for (const i of indexed) {
			if (i >= tail) break;
			again.push(i);
		}
	}
	let i = children.indexOf(child, before.positions?.end ?? 0);
	const found = indexed !== undefined || i !== -1;
	while (i !== -1 && i < tail) {
		again.push(i);
		i = children.indexOf(child, i + 1);
	}
	return found;
}

/** Whether `lines` are the `count` lines of `joined` from `offset` on. */
function sameLinesAt(lines: readonly string[], joined: readonly string[], offset: number, count: number): boolean {
	if (lines.length !== count) return false;
	for (let i = 0; i < count; i++) {
		if (lines[i] !== joined[offset + i]) return false;
	}
	return true;
}

/** A child's lines at one render, as Container.renderLiveChildren() reads them. */
interface ChildLines {
	lines: readonly string[];
	live: LiveLines | undefined;
	revision: number;
}

function renderChildForContainer(owner: Container, child: Component, width: number): ChildLines {
	setRenderOwner(child, owner);
	const live = renderLiveLines(child, width);
	return live === undefined
		? { lines: renderSharedLines(child, width), live: undefined, revision: -1 }
		: { lines: live.lines, live, revision: live.revision };
}

/**
 * The first line of `child`'s lines that may differ from what was recorded at `index` (whose lines start at `offset` in
 * `joined`, which still holds the lines of the render before): Infinity for the same lines. The same lines are: the same live
 * lines at the same revision (or changed from where changedSince() says); the same array from a component that keeps its
 * lines (isStableRender()); or line for line, as from a component that does not keep its lines or one put in place of the
 * one before, such as a new spacer.
 */
function childChangedFrom(
	before: ContainerLines,
	index: number,
	child: Component,
	rendered: ChildLines,
	joined: readonly string[],
	offset: number,
): number {
	if (index >= before.children.length) return 0;
	if (rendered.live !== undefined) {
		return before.lives[index] === rendered.live && before.arrays[index] === rendered.lines
			? rendered.live.changedSince(before.revisions[index]!)
			: 0;
	}
	if (before.lives[index] !== undefined) return 0;
	if (before.children[index] === child && before.arrays[index] === rendered.lines && isStableRender(child)) {
		return Number.POSITIVE_INFINITY;
	}
	return sameLinesAt(rendered.lines, joined, offset, before.heights[index]!) ? Number.POSITIVE_INFINITY : 0;
}

/**
 * A place in a container's lines that survives rewrapping (Container.keepRowAcrossWidths()). The leaf child is found by its
 * index path, so repeated instances of one component stay apart. Inside it the place is the visible text above it, which
 * rewrapping does not change.
 */
export interface RowAnchor {
	readonly path: readonly number[];
	readonly component: Component;
	/** Visible characters of the leaf child above the place (countText()). */
	readonly textBefore: number;
	/**
	 * A row with text is found as the row holding the next character. A row without text, such as a blank line between
	 * paragraphs, is found as the first row after the text above it, plus the blank rows that were above it: undefined for a
	 * row with text.
	 */
	readonly blankRowsAbove: number | undefined;
}

/**
 * Number of visible characters in a rendered line that keep their count at any width: escape sequences, spaces and
 * box-drawing and block characters (rules, borders, quote bars, whose length or number follows the width) are skipped.
 */
function countText(line: string): number {
	let count = 0;
	for (let index = 0; index < line.length; index++) {
		const code = line.charCodeAt(index);
		if (code === 0x1b) {
			const ansi = extractAnsiCode(line, index);
			if (ansi) index += ansi.length - 1;
		} else if (code > 0x20 && code !== 0xa0 && (code < 0x2500 || code > 0x259f)) {
			count++;
		}
	}
	return count;
}

/**
 * Container - a component that contains other components
 */
export class Container implements Component {
	private childList: Component[] = [];
	private rendered?: ContainerLines;
	/** renderShared()'s copy of the live lines, made again when they change. */
	private sharedLines?: { live: LiveLineArray; revision: number; lines: string[] };
	/** The children that reported a change since the last render (reportRenderChange()), up to LISTED_CHANGES. */
	private changedChildren: Component[] = [];
	/** More children reported a change than are listed: all are rendered again. */
	private changesUnlisted = false;
	/** `children` was used, by which the array may have been changed: it is compared with the children rendered. */
	private childrenUsed = false;
	/** A caller can still edit this array through a reference obtained on an earlier frame. */
	private childrenExposed = false;
	/** This container's owners were told of a change since its last render. */
	private changeReported = false;
	/** keepRowAcrossWidths()'s row, and its place in the lines that a render at another width replaced. */
	private keptRow?: () => number | undefined;
	private keptAnchor?: RowAnchor;

	/**
	 * The children. Changing the array (or using it, which may change it) is a change to this container's lines, reported
	 * to the containers it is in (markReportsChanges()).
	 */
	get children(): Component[] {
		this.childrenExposed = true;
		this.noteChildrenUsed();
		return this.childList;
	}

	set children(children: Component[]) {
		this.childList = children;
		this.childrenExposed = true;
		this.noteChildrenUsed();
	}

	/** Adopt a newly constructed list that no caller can still mutate. */
	protected adoptChildren(children: Component[]): void {
		this.childList = children;
		this.childrenExposed = false;
		this.noteChildrenUsed();
	}

	protected spliceChildren(index: number, count: number, ...insert: Component[]): void {
		this.ownChildren().splice(index, count, ...insert);
		this.noteChildrenUsed();
	}

	/**
	 * The children, without reporting a use: a subclass that defines `children` as a property of its own (a class field in
	 * JavaScript) has its array read, and is then rendered as one that does not report its changes.
	 */
	private ownChildren(): Component[] {
		return Object.hasOwn(this, "children") ? (this as { children: Component[] }).children : this.childList;
	}

	/** Inspect the current children without handing out a mutable list or invalidating the rendered layout. */
	protected get childView(): readonly Component[] {
		return this.ownChildren();
	}

	/**
	 * The children, read-only, for a walk over the tree (the TUI's mount check). Unlike `children`, reading them reports
	 * no change: the container keeps reporting its changes, and a subclass that builds children on demand need not
	 * build them.
	 */
	childComponents(): readonly Component[] {
		return this.ownChildren();
	}

	protected replaceChildAt(index: number, component: Component): void {
		this.ownChildren()[index] = component;
		this.noteChildrenUsed();
	}

	protected noteChildrenUsed(): void {
		this.childrenUsed = true;
		this.reportChange();
	}

	/** Tells the containers this is in that its lines may have changed, once until its next render. */
	private reportChange(): void {
		if (this.changeReported) return;
		this.changeReported = true;
		reportRenderChange(this);
	}

	/**
	 * For a renderShared() override that renders without super.renderShared() (or renderLiveChildren()): what this container
	 * is told after it is reported to the containers it is in again (reportRenderChange()), as after a render.
	 */
	protected noteRendered(): void {
		this.changeReported = false;
	}

	/**
	 * Forgets what the children rendered to, telling neither them nor the containers this is in: for a subclass that keeps
	 * the lines it last rendered and lets go of the components they were rendered from. The next render of the children
	 * renders them as from nothing.
	 */
	protected forgetRendered(): void {
		this.keepAnchor();
		this.rendered = undefined;
		this.sharedLines = undefined;
		this.changedChildren = [];
		this.changesUnlisted = false;
	}

	/** A child reported a change (reportRenderChange()). */
	[CHILD_CHANGED](child: Component): void {
		if (this.rendered !== undefined && !this.changesUnlisted) {
			const changed = this.changedChildren;
			if (changed[changed.length - 1] !== child) {
				if (changed.length < LISTED_CHANGES) changed.push(child);
				else this.changesUnlisted = true;
			}
		}
		this.reportChange();
	}

	addChild(component: Component): void {
		this.ownChildren().push(component);
		if (this.childrenExposed) this.noteChildrenUsed();
		else this.reportChange();
	}

	removeChild(component: Component): void {
		const children = this.ownChildren();
		const index = children.indexOf(component);
		if (index !== -1) {
			children.splice(index, 1);
			this.noteChildrenUsed();
		}
	}

	clear(): void {
		if (Object.hasOwn(this, "children")) (this as { children: Component[] }).children = [];
		else this.childList = [];
		this.childrenExposed = false;
		this.noteChildrenUsed();
	}

	invalidate(): void {
		this.keepAnchor();
		this.rendered = undefined;
		this.sharedLines = undefined;
		this.changedChildren = [];
		this.changesUnlisted = false;
		for (const child of this.ownChildren()) {
			child.invalidate?.();
		}
		this.reportChange();
	}

	/**
	 * Keep the place that `row` returns (undefined: none) when the lines are replaced by those of another width:
	 * takeKeptAnchor() then has it. Read before the children are rendered again, so no old lines are held for it.
	 */
	keepRowAcrossWidths(row: () => number | undefined): void {
		this.keptRow = row;
	}

	/** The place kept since the last call (keepRowAcrossWidths()), if the lines were replaced since. */
	takeKeptAnchor(): RowAnchor | undefined {
		const anchor = this.keptAnchor;
		this.keptAnchor = undefined;
		return anchor;
	}

	private keepAnchor(): void {
		// (The first place kept is the one in the lines last shown.)
		if (this.keptRow === undefined || this.keptAnchor !== undefined || this.rendered === undefined) return;
		const row = this.keptRow();
		if (row !== undefined) this.keptAnchor = this.anchorAt(row);
	}

	/** The width, the number of lines and the state of the lines last rendered: `lines` and `revision` differ after a change. */
	renderedState(): { width: number; height: number; lines: object; revision: number } | undefined {
		const rendered = this.rendered;
		if (rendered === undefined) return undefined;
		const { live } = rendered;
		return { width: rendered.width, height: live.lines.length, lines: live, revision: live.revision };
	}

	/** The nested container whose own lines are those recorded for the child at `index`. */
	private static plainChild(rendered: ContainerLines, index: number): Container | undefined {
		const child = rendered.children[index]!;
		if (
			!(child instanceof Container) ||
			child.render !== containerRender ||
			child.renderShared !== Container.prototype.renderShared
		) {
			return undefined;
		}
		return child.rendered?.width === rendered.width && child.rendered.live.lines.length === rendered.heights[index]
			? child
			: undefined;
	}

	/** The place `row` shows, in a form that rowOf() finds again in the lines of another width. */
	private anchorAt(row: number): RowAnchor | undefined {
		const path: number[] = [];
		let rendered = this.rendered;
		let offset = row;
		while (rendered !== undefined) {
			let index = 0;
			while (index < rendered.heights.length && offset >= rendered.heights[index]!) {
				offset -= rendered.heights[index]!;
				index++;
			}
			if (index === rendered.heights.length) return undefined;
			path.push(index);
			const nested = Container.plainChild(rendered, index);
			if (nested !== undefined) {
				rendered = nested.rendered;
				continue;
			}
			const lines = rendered.live.lines;
			const start = rendered.offsets[index]!;
			let textBefore = 0;
			for (let line = 0; line < offset; line++) textBefore += countText(lines[start + line]!);
			let blankRowsAbove: number | undefined;
			if (countText(lines[start + offset]!) === 0) {
				blankRowsAbove = 0;
				while (blankRowsAbove < offset && countText(lines[start + offset - blankRowsAbove - 1]!) === 0) {
					blankRowsAbove++;
				}
			}
			return { path, component: rendered.children[index]!, textBefore, blankRowsAbove };
		}
		return undefined;
	}

	/** The row that shows `anchor` in the lines last rendered. Undefined when another component is at the anchor's path. */
	rowOf(anchor: RowAnchor): number | undefined {
		const { path, textBefore, blankRowsAbove } = anchor;
		let rendered = this.rendered;
		let row = 0;
		for (let depth = 0; rendered !== undefined && depth < path.length; depth++) {
			const index = path[depth]!;
			if (index >= rendered.children.length) return undefined;
			row += rendered.offsets[index]!;
			const nested = Container.plainChild(rendered, index);
			if (depth < path.length - 1) {
				if (nested === undefined) return undefined;
				rendered = nested.rendered;
				continue;
			}
			if (nested !== undefined || rendered.children[index] !== anchor.component) return undefined;
			const lines = rendered.live.lines;
			const start = rendered.offsets[index]!;
			const height = rendered.heights[index]!;
			let line = 0;
			let count = 0;
			if (blankRowsAbove === undefined) {
				// The row holding the first character after the text above.
				while (line < height && count + countText(lines[start + line]!) <= textBefore) {
					count += countText(lines[start + line]!);
					line++;
				}
			} else {
				// The first row after the text above, then as many blank rows on as were above the anchor.
				while (line < height && count < textBefore) count += countText(lines[start + line++]!);
				for (let blank = 0; blank < blankRowsAbove && line + 1 < height; blank++) {
					if (countText(lines[start + line + 1]!) > 0) break;
					line++;
				}
			}
			// Text cut off at this width (code blocks, tool output) can leave less text than was above the anchor.
			return row + Math.min(line, Math.max(0, height - 1));
		}
		return undefined;
	}

	/** Height from the most recent layout, when this child still occupies the same index at this width. */
	protected renderedChildHeight(child: Component, index: number, width: number): number | undefined {
		const rendered = this.rendered;
		return rendered?.width === width && rendered.children[index] === child ? rendered.heights[index] : undefined;
	}

	/** Called when a child (or one of its descendants) handles a mouse event. */
	protected onChildMouseHandled?(child: Component): void;

	handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
		if (event.y < 0 || event.y >= event.height) return undefined;
		// The children as last drawn, at their drawn heights.
		const rendered = this.rendered?.width === event.width ? this.rendered : undefined;
		const children = rendered?.children ?? this.ownChildren();
		let childY = 0;
		for (let i = 0; i < children.length; i++) {
			const child = children[i]!;
			const childHeight = rendered ? rendered.heights[i]! : child.render(event.width).length;
			if (event.y >= childY && event.y < childY + childHeight) {
				const result = dispatchMouseEvent(child, {
					...event,
					y: event.y - childY,
					height: childHeight,
				});
				if (result) this.onChildMouseHandled?.(child);
				if (result?.focus && (this as Component).handleInput) return { ...result, focusTarget: this };
				return result;
			}
			childY += childHeight;
		}
		return undefined;
	}

	/**
	 * The children's lines, joined, as LiveLines: changed in place from the first line that changed. Only these children are
	 * rendered again: those that reported a change since the last render, those that do not report their changes
	 * (reportsChanges()), and those from the first place where the children are not the ones rendered the last time; the
	 * lines of the others are what they were, and are neither copied nor compared. Of those rendered, a child's lines are
	 * unchanged as childChangedFrom() says. The lines from the first one changed on are joined again: while a reply streams
	 * in at the end of the transcript, those are the last lines of the reply. So a frame costs time in proportion to what
	 * changed, not to the number of children.
	 */
	protected renderLiveChildren(width: number): LiveLineArray {
		this.changeReported = false;
		const children = this.ownChildren();
		const shadowed = children !== this.childList;
		const count = children.length;
		let state = this.rendered;
		if (state === undefined || state.width !== width) {
			if (state !== undefined) this.keepAnchor();
			state = emptyContainerLines(width);
			this.rendered = state;
		}
		const before = state;
		const joined = before.live.lines;
		const beforeCount = before.children.length;
		// (Reports made while this renders are for the next render.)
		const changed = this.changedChildren;
		if (changed.length > 0) this.changedChildren = [];
		const renderAll = this.changesUnlisted || shadowed;
		this.changesUnlisted = false;

		// From `tail` on, the children may not be those rendered at the same places.
		let tail = count;
		if (this.childrenUsed || renderAll || this.childrenExposed) {
			this.childrenUsed = false;
			const common = Math.min(count, beforeCount);
			let index = 0;
			while (index < common && children[index] === before.children[index]) index++;
			if (index < common || count !== beforeCount) tail = index;
		} else if (count > beforeCount) {
			// Only addChild() can extend the private list without flagging an arbitrary edit.
			tail = beforeCount;
		}

		// The children before `tail` to render again: those reported, and those that do not report their changes.
		let again: number[];
		if (renderAll) {
			again = [];
			for (let i = 0; i < tail; i++) again.push(i);
		} else {
			again = [];
			// (Indexed loops: for-of goes through the array iterator in compiled code, and this runs for every container on
			// every frame.)
			for (let i = 0; i < changed.length; i++) {
				const child = changed[i]!;
				if (!listChangedChild(before, child, tail, again)) dropRenderOwner(child, this);
			}
			const unreported = before.unreported;
			for (let i = 0; i < unreported.length; i++) {
				const index = unreported[i]!;
				if (index >= tail) break;
				again.push(index);
			}
			if (again.length > 1) {
				again.sort((a, b) => a - b);
				again = again.filter((index, i) => i === 0 || index !== again[i - 1]);
			}
		}

		let changeAt = Number.POSITIVE_INFINITY;
		let replacements: { index: number; from: number }[] | undefined;
		/** The first child whose recorded lines or height may differ from those of the render before. */
		let firstChanged = tail;
		let reportsChangedFrom = Number.POSITIVE_INFINITY;
		for (let i = 0; i < again.length; i++) {
			const index = again[i]!;
			const child = children[index]!;
			const rendered = renderChildForContainer(this, child, width);
			const changedFrom = childChangedFrom(before, index, child, rendered, joined, before.offsets[index]!);
			if (changedFrom !== Number.POSITIVE_INFINITY) {
				if (index < firstChanged && index + 1 < count && rendered.lines.length === before.heights[index]) {
					replacements ??= [];
					replacements.push({ index, from: changedFrom });
				} else {
					changeAt = Math.min(changeAt, before.offsets[index]! + changedFrom);
				}
			}
			if (rendered.lines.length !== before.heights[index]) firstChanged = Math.min(firstChanged, index);
			before.arrays[index] = rendered.lines;
			before.lives[index] = rendered.live;
			before.revisions[index] = rendered.revision;
			before.heights[index] = rendered.lines.length;
			const reports = reportsChanges(child);
			if (reports !== before.reports[index]) {
				before.reports[index] = reports;
				reportsChangedFrom = Math.min(reportsChangedFrom, index);
			}
		}

		if (tail < count || tail < beforeCount) {
			// The children from `tail` on: the ones rendered before (somewhere after `tail`) that reported no change are taken
			// as they were, the others rendered. While nothing before changed, each is compared with what was at its place.
			const moved = new Map<Component, number>();
			for (let i = beforeCount - 1; i >= tail; i--) moved.set(before.children[i]!, i);
			const changedSet = changed.length > 0 ? new Set(changed) : undefined;
			const tailChildren: Component[] = [];
			const tailLines: ChildLines[] = [];
			const tailReports: boolean[] = [];
			let offset =
				tail < beforeCount
					? before.offsets[tail]!
					: tail === 0
						? 0
						: before.offsets[tail - 1]! + before.heights[tail - 1]!;
			for (let i = tail; i < count; i++) {
				const child = children[i]!;
				const from = moved.get(child);
				let rendered: ChildLines;
				let reports: boolean;
				const live = from === undefined ? undefined : before.lives[from];
				if (
					from !== undefined &&
					!renderAll &&
					before.reports[from] === true &&
					changedSet?.has(child) !== true &&
					(live === undefined || live.revision === before.revisions[from])
				) {
					moved.delete(child);
					rendered = { lines: before.arrays[from]!, live, revision: before.revisions[from]! };
					reports = true;
				} else {
					if (from !== undefined) moved.delete(child);
					rendered = renderChildForContainer(this, child, width);
					reports = reportsChanges(child);
				}
				if (changeAt === Number.POSITIVE_INFINITY) {
					const changedFrom = childChangedFrom(before, i, child, rendered, joined, offset);
					if (changedFrom !== Number.POSITIVE_INFINITY) changeAt = offset + changedFrom;
				}
				tailChildren.push(child);
				tailLines.push(rendered);
				tailReports.push(reports);
				offset += rendered.lines.length;
			}
			if (changeAt === Number.POSITIVE_INFINITY && count !== beforeCount) changeAt = offset;
			if (before.positions && tail < before.positions.end) before.positions = undefined;
			before.children.length = tail;
			before.arrays.length = tail;
			before.lives.length = tail;
			before.revisions.length = tail;
			before.heights.length = tail;
			before.offsets.length = tail;
			before.reports.length = tail;
			for (let i = 0; i < tailChildren.length; i++) {
				const rendered = tailLines[i]!;
				before.children.push(tailChildren[i]!);
				before.arrays.push(rendered.lines);
				before.lives.push(rendered.live);
				before.revisions.push(rendered.revision);
				before.heights.push(rendered.lines.length);
				before.offsets.push(0);
				before.reports.push(tailReports[i]!);
			}
			reportsChangedFrom = Math.min(reportsChangedFrom, tail);
		}

		let firstReplacement = Number.POSITIVE_INFINITY;
		if (replacements) {
			// Render siblings before writing, so comparisons above always see the previous frame.
			for (const { index, from } of replacements) {
				const offset = before.offsets[index]!;
				const live = before.lives[index];
				if (live && live.revision !== before.revisions[index]) {
					// Another owner rendered the same live child. Restore its width and offsets in the suffix pass.
					changeAt = Math.min(changeAt, offset);
					firstChanged = Math.min(firstChanged, index);
					break;
				}
				const lines = before.arrays[index]!;
				for (let j = from; j < lines.length; j++) joined[offset + j] = lines[j]!;
				firstReplacement = Math.min(firstReplacement, offset + from);
			}
		}
		if (changeAt !== Number.POSITIVE_INFINITY) {
			// The first child whose lines are joined again: the one changeAt is in (or the first after it).
			let first = Math.min(firstChanged, count);
			while (first > 0 && before.offsets[first - 1]! + before.heights[first - 1]! > changeAt) first--;
			while (first < count && first < firstChanged && before.offsets[first]! + before.heights[first]! <= changeAt) {
				first++;
			}
			firstChanged = Math.min(firstChanged, first);
		}
		if (firstChanged < count) {
			// The lines of a child that renders live lines and was not rendered again here are what the array holds now only if it
			// is at the revision recorded: rendered again if not (someone else rendered it, at another width).
			let offset = firstChanged === 0 ? 0 : before.offsets[firstChanged - 1]! + before.heights[firstChanged - 1]!;
			for (let i = firstChanged; i < count; i++) {
				const live = before.lives[i];
				if (live !== undefined && live.revision !== before.revisions[i] && changeAt <= offset) {
					const rendered = renderChildForContainer(this, children[i]!, width);
					before.arrays[i] = rendered.lines;
					before.lives[i] = rendered.live;
					before.revisions[i] = rendered.revision;
					before.heights[i] = rendered.lines.length;
				}
				before.offsets[i] = offset;
				offset += before.heights[i]!;
			}
		}
		const firstEdit = Math.min(firstReplacement, changeAt);
		if (firstEdit !== Number.POSITIVE_INFINITY) before.live.markEdited(firstEdit);
		if (changeAt !== Number.POSITIVE_INFINITY) {
			joined.length = Math.min(joined.length, changeAt);
			for (let i = firstChanged; i < count; i++) {
				const end = before.offsets[i]! + before.heights[i]!;
				if (end <= changeAt) continue;
				const lines = before.arrays[i]!;
				for (let j = Math.max(0, changeAt - before.offsets[i]!); j < lines.length; j++) joined.push(lines[j]!);
			}
		}
		if (reportsChangedFrom !== Number.POSITIVE_INFINITY) {
			// The indexes are sorted. Appending a row preserves every earlier reporting decision.
			const unreported = before.unreported;
			while (unreported.length && unreported[unreported.length - 1]! >= reportsChangedFrom) unreported.pop();
			for (let i = reportsChangedFrom; i < count; i++) if (!before.reports[i]) unreported.push(i);
		}
		setSubtreeReportsChanges(this, !this.childrenExposed && !shadowed && before.unreported.length === 0);
		return before.live;
	}

	/**
	 * The children's lines, kept from one call to the next: the same array while no child's lines changed. The caller
	 * must not modify it; render() returns a copy. A subclass that adds to the children's lines overrides this, not
	 * render(), and keeps the same contract: it returns the same array again only when its lines are unchanged.
	 */
	renderShared(width: number): string[] {
		const live = this.renderLiveChildren(width);
		const shared = this.sharedLines;
		if (shared?.live === live && shared.revision === live.revision) return shared.lines;
		const lines = live.lines.slice();
		this.sharedLines = { live, revision: live.revision, lines };
		return lines;
	}

	render(width: number): readonly string[] {
		return this.renderShared(width).slice();
	}

	/** renderLiveLines() for a Container that does not override render() or renderShared(). */
	static renderLive(container: Container, width: number): LiveLines {
		return container.renderLiveChildren(width);
	}
}

// The render() plain containers have; compared by identity, so a later patch of Container.prototype.render counts as
// a render() of their own.
const containerRender = Container.prototype.render;

markLiveRender(Container.prototype.renderShared, function (this: Component, width: number) {
	return Container.renderLive(this as Container, width);
});
markReportsChanges(Container);

/** Ends every text line written to the terminal, so styles and hyperlinks never carry into the next line. */
export const SEGMENT_RESET = "\x1b[0m\x1b]8;;\x07";

/** Composite overlay content into a terminal line at a fixed column. */
export function compositeTuiLine(
	baseLine: string,
	overlayLine: string,
	startCol: number,
	overlayWidth: number,
	totalWidth: number,
): string {
	if (isImageLine(baseLine)) return baseLine;

	const afterStart = startCol + overlayWidth;
	const base = extractSegments(baseLine, startCol, afterStart, totalWidth - afterStart, true);
	const overlay = sliceWithWidth(overlayLine, 0, overlayWidth, true);
	const beforePad = Math.max(0, startCol - base.beforeWidth);
	const overlayPad = Math.max(0, overlayWidth - overlay.width);
	const actualBeforeWidth = Math.max(startCol, base.beforeWidth);
	const actualOverlayWidth = Math.max(overlayWidth, overlay.width);
	const afterTarget = Math.max(0, totalWidth - actualBeforeWidth - actualOverlayWidth);
	const afterPad = Math.max(0, afterTarget - base.afterWidth);
	const result =
		base.before +
		" ".repeat(beforePad) +
		SEGMENT_RESET +
		overlay.text +
		" ".repeat(overlayPad) +
		SEGMENT_RESET +
		base.after +
		" ".repeat(afterPad);

	return visibleWidth(result) <= totalWidth ? result : sliceByColumn(result, 0, totalWidth, true);
}

/**
 * Drop image placements that intersect an overlay rectangle (`row` is viewport-relative).
 * Terminals draw images above text, so an overlay cannot paint over them. The renderers delete a
 * placement once its line changes and draw it again when the overlay no longer covers it.
 * Images beside the overlay stay; on the row holding such an image's sequence the overlay is not
 * drawn, because `compositeTuiLine` passes image lines through.
 */
function hideImagesUnderOverlay(lines: string[], overlay: OverlayBounds, viewportStart: number): void {
	if (overlay.height === 0) return;
	// Kitty images extend downward, so an image line above the viewport can still reach into it.
	for (let index = Math.max(0, viewportStart - getMaxKittyImageRows()); index < lines.length; index++) {
		const line = lines[index]!;
		const extent = getImageLineExtent(line);
		if (!extent) continue;
		const firstRow = index + extent.firstRow - viewportStart;
		const lastRow = index + extent.lastRow - viewportStart;
		if (
			firstRow < overlay.row + overlay.height &&
			lastRow >= overlay.row &&
			extent.startCol < overlay.col + overlay.width &&
			extent.endCol > overlay.col
		) {
			lines[index] = stripImageSequences(line);
		}
	}
}

export type TuiMode = "regular" | "fullscreen";

export interface TuiStopOptions {
	/** Leave renderer output in place for another TUI taking over the same terminal. */
	preserveScreen?: boolean;
}

export interface TUI extends Component {
	readonly mode: TuiMode;
	children: Component[];
	terminal: Terminal;
	onDebug?: () => void;
	readonly fullRedraws: number;
	addChild(component: Component): void;
	removeChild(component: Component): void;
	clear(): void;
	getShowHardwareCursor(): boolean;
	setShowHardwareCursor(enabled: boolean): void;
	getClearOnShrink(): boolean;
	setClearOnShrink(enabled: boolean): void;
	setFocus(component: Component | null): void;
	showOverlay(component: Component, options?: OverlayOptions): OverlayHandle;
	hideOverlay(): void;
	hasOverlay(): boolean;
	start(): void;
	stop(options?: TuiStopOptions): void;
	renderNow(force?: boolean): void;
	requestRender(force?: boolean): void;
	/**
	 * A frame within `delayMs`: when any frame is drawn in that time it draws the change, and only when none is is one asked
	 * for (requestRender()) once the time is up. For a change that need not be drawn at once, such as a spinner's next step.
	 */
	requestRenderWithin?(delayMs: number): void;
	/**
	 * Writes `to` over `from`, which starts the styled text `text` on the screen, without drawing a frame: for a spinner's
	 * step, for which a frame would lay out and compare the whole screen to change one character. The component must have
	 * reported the change already, for the frames after it. False when it wrote nothing, and the change needs a frame: one is
	 * due anyway, or `text` is not on the screen exactly once, as it is given and drawn by the component that changed.
	 * `owner`: that component, which is then looked for once a frame and not at each call.
	 */
	replaceDrawnText?(text: string, from: string, to: string, owner?: Component): boolean;
	/**
	 * A frame on the next tick, not held by MIN_RENDER_INTERVAL_MS or the spacing of slow frames, as for a key: for a change
	 * someone waits to see, such as the end of a model's answer.
	 */
	requestImmediateRender?(): void;
	addInputListener(listener: TuiInputListener): () => void;
	removeInputListener(listener: TuiInputListener): void;
	onTerminalColorSchemeChange(listener: (scheme: TerminalColorScheme) => void): () => void;
	setTerminalColorSchemeNotifications(enabled: boolean): void;
	/**
	 * Sets the handler called on SIGTSTP while this TUI owns the terminal (from start() until stop()),
	 * or clears it with undefined.
	 * The listener is removed on stop(), so a child that owns the terminal afterwards is suspended normally.
	 */
	setSuspendSignalHandler(handler: (() => void) | undefined): void;
	queryTerminalColors(options: {
		timeoutMs: number;
		onLateReply?: (colors: TerminalColors) => void;
	}): Promise<TerminalColors>;
}

export const VIEWPORT_TUI = Symbol.for("@earendil-works/pi-tui/viewport");

export interface ViewportTUI extends TUI {
	readonly [VIEWPORT_TUI]: true;
	setLayoutRoot(component: Component | undefined): void;
}

export function isViewportTUI(tui: TUI): tui is ViewportTUI {
	return (tui as Partial<ViewportTUI>)[VIEWPORT_TUI] === true;
}

export abstract class TuiBase extends Container implements TUI {
	abstract readonly mode: TuiMode;
	public terminal: Terminal;
	private focusedComponent: Component | null = null;
	private inputListeners = new Set<TuiInputListener>();

	/** Global callback for debug key (Shift+Ctrl+D). Called before input is forwarded to focused component. */
	public onDebug?: () => void;
	private suspendSignalHandler: (() => void) | undefined;
	private readonly suspendSignalListener = (): void => this.suspendSignalHandler?.();
	// From start() until stop(). Unlike `stopped`, false before the first start().
	private ownsTerminal = false;
	private suspendSignalListening = false;
	private renderRequested = false;
	/**
	 * Whether a render request since the last frame may have changed component output. Only
	 * `requestViewRender()` leaves it false, so a renderer may reuse the previous frame's output.
	 */
	protected contentChanged = true;
	private immediateRenderScheduled = false;
	private renderTimer: NodeJS.Timeout | undefined;
	/** The timer of requestRenderWithin(), until a frame is drawn: that frame draws the changes it was set for. */
	private deferredRenderTimer: NodeJS.Timeout | undefined;
	/** When the deferredRenderTimer fires (renderClock()): a call with an earlier deadline starts a shorter timer. */
	private deferredRenderDeadline = 0;
	private lastRenderAt = 0;
	private static readonly MIN_RENDER_INTERVAL_MS = 16;
	/** How long the last frame took to draw (FRAME_SPACING_FACTOR). */
	private lastFrameDuration = 0;
	/** How long the last frames took, the newest last: one slow frame among fast ones spaces nothing. */
	private readonly frameDurations: number[] = [];
	/**
	 * The next frame is not spaced by the last one's duration, and its own does not space the one after it: the first frame,
	 * a resize's and a forced redraw's, which draw everything again, are drawn as soon as before.
	 */
	private nextFrameUnspaced = true;
	/**
	 * The next frame was asked for by input: it is not spaced by the last one's duration (its own duration spaces the frames
	 * after it, so a typist cannot keep the thread busy with frames the stream asked for).
	 */
	private nextFrameForInput = false;
	/** The next frame shows a scroll, a selection or another view change: not spaced by the last ones' duration either. */
	private nextFrameForView = false;
	/** Terminal input is being handled: frames asked for meanwhile are for input. */
	private handlingInput = false;
	/** When terminal input last arrived (renderClock()): streamed frames are capped only some time after it. */
	private lastInputAt = Number.NEGATIVE_INFINITY;
	/** The terminal reported that it lost focus (focus reporting, where it is on). */
	protected terminalUnfocused = false;
	/** When the next capped frame may be drawn (STREAMED_FRAME_INTERVAL_MS). */
	private streamedFrameDueAt = 0;
	/** Whether frames no input asked for are capped (capStreamedFrames()). */
	private streamedFramesCapped = false;
	/** Frames still to trace (PI_TTI_TRACE); 0 when tracing is off. */
	private framesToTrace = 0;
	private framesTraced = 0;
	private showHardwareCursor = false;
	private clearOnShrink = false;
	protected fullRedrawCount = 0;
	protected stopped = false;
	/**
	 * Color queries waiting for their DA1 reply, oldest first. Terminals answer in order, so color
	 * replies belong to the oldest one. Queries stay here after a timeout to collect late replies.
	 */
	private pendingTerminalColorQueries: PendingTerminalColorQuery[] = [];
	private terminalColorSchemeListeners = new Set<(scheme: TerminalColorScheme) => void>();
	private terminalColorSchemeNotificationsEnabled = false;
	/** Directory for debug/crash logs. When undefined, debug logging is disabled and crash dumps fall back to the OS temp directory. */
	protected readonly logDirectory: string | undefined;

	// Overlay stack for modal components rendered on top of base content
	private focusOrderCounter = 0;
	private overlayStack: OverlayStackEntry[] = [];
	private renderedOverlayLayouts: RenderedOverlayLayout[] = [];

	get hasOverlayEntries(): boolean {
		return this.overlayStack.length > 0;
	}
	private overlayFocusRestore: OverlayFocusRestoreState = { status: "inactive" };

	constructor(terminal: Terminal, showHardwareCursor?: boolean, logDirectory?: string) {
		super();
		this.terminal = terminal;
		this.logDirectory = logDirectory;
		if (showHardwareCursor !== undefined) {
			this.showHardwareCursor = showHardwareCursor;
		}
	}

	protected abstract doRender(): void;

	/** Render a frame; with PI_TTI_TRACE set, record when the first frames were handed to the terminal. */
	private renderFrame(): void {
		const start = renderClock();
		if (this.deferredRenderTimer) {
			clearTimeout(this.deferredRenderTimer);
			this.deferredRenderTimer = undefined;
		}
		this.doRender();
		if (this.nextFrameUnspaced) {
			this.lastFrameDuration = 0;
		} else {
			this.lastFrameDuration = renderClock() - start;
			this.frameDurations.push(this.lastFrameDuration);
			if (this.frameDurations.length > FRAME_DURATIONS_KEPT) this.frameDurations.shift();
		}
		this.nextFrameUnspaced = false;
		this.nextFrameForInput = false;
		this.nextFrameForView = false;
		if (this.framesToTrace > 0 && !this.stopped) {
			this.framesToTrace--;
			ttiTrace("frame.written", String(++this.framesTraced));
		}
	}

	protected resetRenderState(): void {}

	protected beforeTerminalStart(): void {}

	protected afterTerminalStart(): void {}

	protected beforeTerminalStop(_options: TuiStopOptions): void {}

	protected afterTerminalStop(_options: TuiStopOptions): void {}

	/** Mode resets written before the terminal's own resets when the process exits without stop(). */
	protected getExitRestorePrefix(): string {
		return `${this.terminalColorSchemeNotificationsEnabled ? "\x1b[?2031l" : ""}\x1b[?25h`;
	}

	/** Mode resets written after the terminal's own resets when the process exits without stop(). */
	protected getExitRestoreSuffix(): string {
		return "";
	}

	/**
	 * Last-resort restore for exit paths that skip stop(), e.g. a direct process.exit() (#11170).
	 * Hard kills and native aborts run no JavaScript and cannot be covered.
	 */
	private readonly exitRestoreHandler = (): void => {
		if (this.stopped) return;
		try {
			this.terminal.restoreOnExit?.(this.getExitRestorePrefix(), this.getExitRestoreSuffix());
		} catch {
			// Never throw from an exit handler.
		}
	};

	get fullRedraws(): number {
		return this.fullRedrawCount;
	}

	getShowHardwareCursor(): boolean {
		return this.showHardwareCursor;
	}

	setShowHardwareCursor(enabled: boolean): void {
		if (this.showHardwareCursor === enabled) return;
		this.showHardwareCursor = enabled;
		if (!enabled) {
			this.hideTerminalCursor();
		}
		this.requestRender();
	}

	getClearOnShrink(): boolean {
		return this.clearOnShrink;
	}

	/**
	 * Set whether to trigger full re-render when content shrinks.
	 * When true, empty rows are cleared when content shrinks.
	 * When false (default), empty rows remain (reduces redraws on slower terminals).
	 */
	setClearOnShrink(enabled: boolean): void {
		this.clearOnShrink = enabled;
	}

	getFocusedComponent(): Component | null {
		return this.focusedComponent;
	}

	setFocus(component: Component | null): void {
		this.setFocusInternal({ component, overlayFocusRestore: "clear" });
	}

	private setFocusInternal({
		component,
		overlayFocusRestore,
	}: {
		component: Component | null;
		overlayFocusRestore: OverlayFocusRestorePolicy;
	}): void {
		// Focused components draw a cursor, so a focus change must not reuse earlier output.
		this.contentChanged = true;
		const previousFocus = this.focusedComponent;
		let nextFocus = component;
		const previousFocusedOverlay = previousFocus
			? this.overlayStack.find((entry) => entry.component === previousFocus && this.isOverlayVisible(entry))
			: undefined;
		const nextFocusIsOverlay = nextFocus ? this.overlayStack.some((entry) => entry.component === nextFocus) : false;
		const restoreState = this.getVisibleOverlayFocusRestore();
		if (nextFocus && !nextFocusIsOverlay) {
			if (restoreState.status === "blocked" && restoreState.blockedBy === previousFocus) {
				if (restoreState.resume.status === "focus-target" || !this.isComponentMounted(restoreState.blockedBy)) {
					nextFocus = this.resolveBlockedOverlayFocusResume(restoreState);
				} else {
					this.overlayFocusRestore = {
						status: "blocked",
						overlay: restoreState.overlay,
						blockedBy: nextFocus,
						resume: restoreState.resume,
					};
				}
			} else if (
				previousFocusedOverlay &&
				restoreState.status !== "inactive" &&
				restoreState.overlay === previousFocusedOverlay &&
				!this.isOverlayFocusAncestor(previousFocusedOverlay, nextFocus)
			) {
				this.overlayFocusRestore = {
					status: "blocked",
					overlay: previousFocusedOverlay,
					blockedBy: nextFocus,
					resume: { status: "restore-overlay" },
				};
			}
		} else if (nextFocus === null) {
			if (restoreState.status === "blocked" && restoreState.blockedBy === previousFocus) {
				nextFocus = this.resolveBlockedOverlayFocusResume(restoreState);
			} else if (overlayFocusRestore === "clear") {
				this.clearOverlayFocusRestore();
			}
		}

		if (isFocusable(this.focusedComponent)) {
			this.focusedComponent.focused = false;
		}

		this.focusedComponent = nextFocus;

		if (isFocusable(nextFocus)) {
			nextFocus.focused = true;
		}

		const focusedOverlay = nextFocus
			? this.overlayStack.find((entry) => entry.component === nextFocus && this.isOverlayVisible(entry))
			: undefined;
		if (focusedOverlay) {
			this.overlayFocusRestore = { status: "eligible", overlay: focusedOverlay };
		}
	}

	private clearOverlayFocusRestore(): void {
		this.overlayFocusRestore = { status: "inactive" };
	}

	private clearOverlayFocusRestoreFor(overlay: OverlayStackEntry): void {
		if (this.overlayFocusRestore.status !== "inactive" && this.overlayFocusRestore.overlay === overlay) {
			this.clearOverlayFocusRestore();
		}
	}

	private resolveBlockedOverlayFocusResume(restoreState: BlockedOverlayFocusRestoreState): Component | null {
		if (restoreState.resume.status === "restore-overlay") return restoreState.overlay.component;
		this.clearOverlayFocusRestore();
		return restoreState.resume.target;
	}

	private getVisibleOverlayFocusRestore(): OverlayFocusRestoreState {
		const restoreState = this.overlayFocusRestore;
		if (restoreState.status === "inactive") return restoreState;
		if (!this.overlayStack.includes(restoreState.overlay) || !this.isOverlayVisible(restoreState.overlay)) {
			return { status: "inactive" };
		}
		return restoreState;
	}

	private isOverlayFocusAncestor(entry: OverlayStackEntry, component: Component): boolean {
		const visited = new Set<Component>();
		let current = entry.preFocus;
		while (current && !visited.has(current)) {
			visited.add(current);
			if (current === component) return true;
			current = this.overlayStack.find((overlay) => overlay.component === current)?.preFocus ?? null;
		}
		return false;
	}

	/** What had the focus before `entry`, and before the overlays that had it and are not visible either. */
	private focusBehindHiddenOverlays(entry: OverlayStackEntry): Component | null {
		const visited = new Set<OverlayStackEntry>();
		let current: OverlayStackEntry | undefined = entry;
		let target = entry.preFocus;
		while (current && !visited.has(current)) {
			visited.add(current);
			target = current.preFocus;
			current = this.overlayStack.find((o) => o.component === target && !this.isOverlayVisible(o));
		}
		return target;
	}

	private retargetOverlayPreFocus(removed: OverlayStackEntry): void {
		for (const overlay of this.overlayStack) {
			if (overlay !== removed && overlay.preFocus === removed.component) {
				overlay.preFocus = removed.preFocus;
			}
		}
	}

	protected getMountedRoots(): readonly Component[] {
		return this.childComponents();
	}

	private isComponentMounted(component: Component): boolean {
		return this.getMountedRoots().some((child) => this.containsComponent(child, component));
	}

	private containsComponent(root: Component, target: Component): boolean {
		if (root === target) return true;
		if (!(root instanceof Container)) return false;
		// Claim T1: `children` would mark every walked container as exposed (rendered again on every frame) and build
		// the whole fullscreen transcript.
		return root.childComponents().some((child) => this.containsComponent(child, target));
	}

	/**
	 * Show an overlay component with configurable positioning and sizing.
	 * Returns a handle to control the overlay's visibility.
	 */
	showOverlay(component: Component, options?: OverlayOptions): OverlayHandle {
		const entry: OverlayStackEntry = {
			component,
			...(options === undefined ? {} : { options }),
			preFocus: this.focusedComponent,
			hidden: false,
			focusOrder: ++this.focusOrderCounter,
		};
		this.overlayStack.push(entry);
		// Only focus if overlay is actually visible
		if (!options?.nonCapturing && this.isOverlayVisible(entry)) {
			this.setFocus(component);
		}
		this.hideTerminalCursor();
		this.requestRender();

		// Return handle for controlling this overlay
		return {
			hide: () => {
				const index = this.overlayStack.indexOf(entry);
				if (index !== -1) {
					this.clearOverlayFocusRestoreFor(entry);
					this.retargetOverlayPreFocus(entry);
					this.overlayStack.splice(index, 1);
					// Restore focus if this overlay had focus
					if (this.focusedComponent === component) {
						const topVisible = this.getTopmostVisibleOverlay();
						this.setFocus(topVisible?.component ?? entry.preFocus);
					}
					if (this.overlayStack.length === 0) this.hideTerminalCursor();
					this.requestRender();
				}
			},
			setHidden: (hidden: boolean) => {
				if (entry.hidden === hidden || !this.overlayStack.includes(entry)) return;
				entry.hidden = hidden;
				// Update focus when hiding/showing
				if (hidden) {
					this.clearOverlayFocusRestoreFor(entry);
					// If this overlay had focus, move focus to next visible or preFocus
					if (this.focusedComponent === component) {
						const topVisible = this.getTopmostVisibleOverlay();
						this.setFocus(topVisible?.component ?? entry.preFocus);
					}
				} else {
					// Restore focus to this overlay when showing (if it's actually visible)
					if (!options?.nonCapturing && this.isOverlayVisible(entry)) {
						entry.focusOrder = ++this.focusOrderCounter;
						this.setFocus(component);
					}
				}
				this.requestRender();
			},
			isHidden: () => entry.hidden,
			focus: () => {
				if (!this.overlayStack.includes(entry) || !this.isOverlayVisible(entry)) return;
				entry.focusOrder = ++this.focusOrderCounter;
				this.setFocus(component);
				this.requestRender();
			},
			unfocus: (unfocusOptions) => {
				const isFocused = this.focusedComponent === component;
				const restoreState = this.overlayFocusRestore;
				const hasPendingRestore = restoreState.status !== "inactive" && restoreState.overlay === entry;
				if (!isFocused && !hasPendingRestore) return;
				if (
					restoreState.status === "blocked" &&
					restoreState.overlay === entry &&
					this.focusedComponent === restoreState.blockedBy
				) {
					if (unfocusOptions) {
						this.overlayFocusRestore = {
							status: "blocked",
							overlay: entry,
							blockedBy: restoreState.blockedBy,
							resume: { status: "focus-target", target: unfocusOptions.target },
						};
					} else {
						this.clearOverlayFocusRestore();
					}
					this.requestRender();
					return;
				}
				this.clearOverlayFocusRestoreFor(entry);
				if (isFocused || unfocusOptions) {
					const topVisible = this.getTopmostVisibleOverlay();
					const fallbackTarget = topVisible && topVisible !== entry ? topVisible.component : entry.preFocus;
					this.setFocus(unfocusOptions ? unfocusOptions.target : fallbackTarget);
				}
				this.requestRender();
			},
			isFocused: () => this.focusedComponent === component,
			getBounds: () => {
				if (!this.overlayStack.includes(entry) || !this.isOverlayVisible(entry) || !entry.bounds) return undefined;
				return { ...entry.bounds };
			},
		};
	}

	/** Hide the topmost overlay and restore previous focus. */
	hideOverlay(): void {
		const overlay = this.overlayStack[this.overlayStack.length - 1];
		if (!overlay) return;
		this.clearOverlayFocusRestoreFor(overlay);
		this.retargetOverlayPreFocus(overlay);
		this.overlayStack.pop();
		if (this.focusedComponent === overlay.component) {
			// Find topmost visible overlay, or fall back to preFocus
			const topVisible = this.getTopmostVisibleOverlay();
			this.setFocus(topVisible?.component ?? overlay.preFocus);
		}
		if (this.overlayStack.length === 0) this.hideTerminalCursor();
		this.requestRender();
	}

	/** Hide the cursor while running. After stop(), the shell owns the cursor and it must stay visible. */
	protected hideTerminalCursor(): void {
		if (!this.stopped) this.terminal.hideCursor();
	}

	/** Check if there are any visible overlays */
	hasOverlay(): boolean {
		return this.overlayStack.some((o) => this.isOverlayVisible(o));
	}

	/** Whether the last frame drew `component` as an overlay. */
	protected isOverlayDrawn(component: Component): boolean {
		return this.renderedOverlayLayouts.some((layout) => layout.entry.component === component);
	}

	/** Check if the focused component is a visible overlay */
	protected isOverlayFocused(): boolean {
		return this.overlayStack.some(
			(entry) => entry.component === this.focusedComponent && this.isOverlayVisible(entry),
		);
	}

	/** Keep overlay containers as keyboard focus owners when a nested control is clicked. */
	protected resolveMouseFocusTarget(component: Component): Component {
		for (let index = this.overlayStack.length - 1; index >= 0; index--) {
			const overlay = this.overlayStack[index]!;
			if (this.isOverlayVisible(overlay) && this.containsComponent(overlay.component, component)) {
				return overlay.component;
			}
		}
		return component;
	}

	/** Dispatch to the visually topmost overlay under the pointer. */
	protected dispatchMouseToOverlay(event: TuiMouseEvent): {
		hit: boolean;
		/** The overlay that was hit. */
		overlay?: Component;
		result?: TuiMouseDispatchResult;
	} {
		for (let index = this.renderedOverlayLayouts.length - 1; index >= 0; index--) {
			const layout = this.renderedOverlayLayouts[index]!;
			if (
				event.screenX < layout.col ||
				event.screenX >= layout.col + layout.width ||
				event.screenY < layout.row ||
				event.screenY >= layout.row + layout.height
			) {
				continue;
			}
			const result = dispatchMouseEvent(layout.entry.component, {
				...event,
				x: event.screenX - layout.col,
				y: event.screenY - layout.row,
				width: layout.width,
				height: layout.height,
			});
			return result
				? {
						hit: true,
						overlay: layout.entry.component,
						result: result.focus ? { ...result, focusTarget: layout.entry.component } : result,
					}
				: { hit: true, overlay: layout.entry.component };
		}
		return { hit: false };
	}

	/** Check if an overlay entry is currently visible */
	private isOverlayVisible(entry: OverlayStackEntry): boolean {
		if (entry.hidden) return false;
		if (entry.options?.visible) {
			return entry.options.visible(this.terminal.columns, this.terminal.rows);
		}
		return true;
	}

	/** Find the visual-frontmost visible capturing overlay, if any */
	private getTopmostVisibleOverlay(): OverlayStackEntry | undefined {
		let topmost: OverlayStackEntry | undefined;
		for (const overlay of this.overlayStack) {
			if (overlay.options?.nonCapturing || !this.isOverlayVisible(overlay)) continue;
			if (!topmost || overlay.focusOrder > topmost.focusOrder) {
				topmost = overlay;
			}
		}
		return topmost;
	}

	override invalidate(): void {
		// (Also when no Markdown component is mounted to be told: what was rendered before may be taken up by a later one.)
		invalidateRenderedMarkdown();
		for (const root of this.getMountedRoots()) root.invalidate();
		for (const overlay of this.overlayStack) overlay.component.invalidate?.();
	}

	start(): void {
		this.stopped = false;
		this.nextFrameUnspaced = true;
		// (Whether the terminal has focus is not known again until it reports it.)
		this.terminalUnfocused = false;
		process.off("exit", this.exitRestoreHandler);
		process.on("exit", this.exitRestoreHandler);
		if (isTtiTraceEnabled()) {
			ttiTrace("tui.start", this.mode);
			this.framesToTrace = TTI_TRACED_FRAMES;
		}
		this.ownsTerminal = true;
		this.updateSuspendSignalListener();
		this.beforeTerminalStart();
		this.terminal.start(
			(data) => {
				this.handlingInput = true;
				this.lastInputAt = renderClock();
				try {
					this.handleTerminalInput(data);
				} finally {
					this.handlingInput = false;
				}
			},
			() => {
				// (A resize is drawn as soon as before, however slow frames are.)
				this.nextFrameUnspaced = true;
				// (A frame asked for before may still wait for as long as those are spaced.)
				if (this.renderTimer) {
					this.cancelRenderTimer();
					process.nextTick(() => this.scheduleRender());
				}
				this.requestRender();
			},
		);
		this.afterTerminalStart();
		this.terminal.hideCursor();
		if (this.terminalColorSchemeNotificationsEnabled) {
			this.terminal.write("\x1b[?2031h");
		}
		this.queryCellSize();
		this.requestRender();
	}

	addInputListener(listener: TuiInputListener): () => void {
		this.inputListeners.add(listener);
		return () => {
			this.inputListeners.delete(listener);
		};
	}

	removeInputListener(listener: TuiInputListener): void {
		this.inputListeners.delete(listener);
	}

	onTerminalColorSchemeChange(listener: (scheme: TerminalColorScheme) => void): () => void {
		this.terminalColorSchemeListeners.add(listener);
		return () => {
			this.terminalColorSchemeListeners.delete(listener);
		};
	}

	setTerminalColorSchemeNotifications(enabled: boolean): void {
		if (this.terminalColorSchemeNotificationsEnabled === enabled) {
			return;
		}
		this.terminalColorSchemeNotificationsEnabled = enabled;
		if (!this.stopped) {
			this.terminal.write(enabled ? "\x1b[?2031h" : "\x1b[?2031l");
		}
	}

	setSuspendSignalHandler(handler: (() => void) | undefined): void {
		this.suspendSignalHandler = handler;
		this.updateSuspendSignalListener();
	}

	// Listen only while the TUI owns the terminal. After stop(), a child (external editor,
	// interactive command) owns it, and a listener would keep SIGTSTP from stopping the process.
	// Only real changes touch the listener: removing the last one restores the default action,
	// so an off/on pair would let a SIGTSTP in between stop the process with the TUI running.
	private updateSuspendSignalListener(): void {
		const listen = this.ownsTerminal && this.suspendSignalHandler !== undefined;
		if (listen === this.suspendSignalListening) return;
		this.suspendSignalListening = listen;
		if (listen) process.on("SIGTSTP", this.suspendSignalListener);
		else process.off("SIGTSTP", this.suspendSignalListener);
	}

	private queryCellSize(): void {
		// Only query if terminal supports images (cell size is only used for image rendering)
		if (!getCapabilities().images) {
			return;
		}
		// Query terminal for cell size in pixels: CSI 16 t
		// Response format: CSI 6 ; height ; width t
		this.terminal.write("\x1b[16t");
	}

	stop(options: TuiStopOptions = {}): void {
		this.stopped = true;
		process.off("exit", this.exitRestoreHandler);
		this.cancelRenderTimer();
		if (this.deferredRenderTimer) {
			clearTimeout(this.deferredRenderTimer);
			this.deferredRenderTimer = undefined;
		}
		if (this.pendingTerminalColorQueries.length > 0) {
			const pending = this.pendingTerminalColorQueries.splice(0);
			for (const query of pending) {
				if (query.timedOut) {
					query.deliver = undefined;
					clearTimeout(query.timer);
				} else {
					this.completeTerminalColorQuery(query);
				}
			}
		}
		if (this.terminalColorSchemeNotificationsEnabled) {
			this.terminal.write("\x1b[?2031l");
		}
		this.beforeTerminalStop(options);
		this.terminal.showCursor();
		this.terminal.stop();
		this.afterTerminalStop(options);
		// Last, so a SIGTSTP during the restore above is caught (and dropped when the listener
		// goes) instead of stopping the process with the terminal half restored.
		this.ownsTerminal = false;
		this.updateSuspendSignalListener();
	}

	/**
	 * Draw frames that no input asked for at most 31 times a second while the user is not typing, and 10 while the terminal
	 * is not focused (STREAMED_FRAME_INTERVAL_MS). Frames for input and requestImmediateRender() are not held.
	 */
	capStreamedFrames(): void {
		this.streamedFramesCapped = true;
	}

	renderNow(force = false): void {
		if (force) this.resetRenderState();
		this.contentChanged = true;
		this.renderRequested = false;
		this.cancelRenderTimer();
		this.lastRenderAt = renderClock();
		this.renderFrame();
	}

	requestRender(force = false): void {
		if (force) {
			this.resetRenderState();
			this.nextFrameUnspaced = true;
			this.requestImmediateRender();
			return;
		}
		this.contentChanged = true;
		this.requestFrame();
	}

	/** Request a frame for a change that leaves component output unchanged, such as a scroll position. */
	protected requestViewRender(): void {
		if (!this.nextFrameForView) {
			this.nextFrameForView = true;
			if (this.renderTimer) {
				// The pending timer may wait for a content frame's longer interval.
				this.cancelRenderTimer();
				process.nextTick(() => this.scheduleRender());
			}
		}
		this.requestFrame();
	}

	private requestFrame(): void {
		if (this.handlingInput && !this.nextFrameForInput) {
			// A frame for input: not held by the spacing of slow frames (FRAME_SPACING_FACTOR), also when one waits already.
			this.nextFrameForInput = true;
			if (this.renderTimer) {
				this.cancelRenderTimer();
				process.nextTick(() => this.scheduleRender());
			}
		}
		if (this.renderRequested) return;
		this.renderRequested = true;
		process.nextTick(() => this.scheduleRender());
	}

	requestRenderWithin(delayMs: number): void {
		if (this.stopped) return;
		// The components changed: the next frame renders them again, also one asked for a view change (a scroll), which
		// would otherwise reuse their output and drop the change. (A frame asked for already draws the change, and so does
		// one asked for within the time already.)
		this.contentChanged = true;
		if (this.renderRequested) return;
		const now = renderClock();
		if (now - this.lastRenderAt > STREAMED_FRAME_INTERVAL_MS + 2) {
			// Nothing else is drawing (a command runs, or the model has yet to answer): no frame to wait for, nor a timer.
			this.requestRender();
			return;
		}
		const deadline = now + delayMs;
		if (this.deferredRenderTimer) {
			// Claim T4: a pending longer timer must not hold back a change asked for within a shorter time.
			if (deadline >= this.deferredRenderDeadline) return;
			clearTimeout(this.deferredRenderTimer);
		}
		this.deferredRenderDeadline = deadline;
		this.deferredRenderTimer = setTimeout(() => {
			this.deferredRenderTimer = undefined;
			this.requestRender();
		}, delayMs);
	}

	replaceDrawnText(text: string, from: string, to: string, owner?: Component): boolean {
		if (this.stopped || this.renderRequested) return false;
		// While frames are drawn for something else, one of them draws the change (requestRenderWithin()).
		if (renderClock() - this.lastRenderAt <= STREAMED_FRAME_INTERVAL_MS + 2) return false;
		if (!this.overwriteDrawnText(text, from, to, owner)) return false;
		this.contentChanged = true;
		return true;
	}

	/** replaceDrawnText() once no frame is due: a TUI that keeps what each row of the screen shows can do it. */
	protected overwriteDrawnText(_text: string, _from: string, _to: string, _owner?: Component): boolean {
		return false;
	}

	requestImmediateRender(): void {
		this.contentChanged = true;
		this.cancelRenderTimer();
		this.renderRequested = true;
		if (this.immediateRenderScheduled) return;
		this.immediateRenderScheduled = true;
		process.nextTick(() => {
			this.immediateRenderScheduled = false;
			if (this.stopped || !this.renderRequested) return;
			// A previously queued scheduleRender() can create a timer before this
			// callback runs. User input must preempt that throttled frame.
			this.cancelRenderTimer();
			this.renderRequested = false;
			this.lastRenderAt = renderClock();
			this.renderFrame();
		});
	}

	private cancelRenderTimer(): void {
		if (!this.renderTimer) return;
		clearTimeout(this.renderTimer);
		this.renderTimer = undefined;
	}

	private scheduleRender(): void {
		if (this.stopped || this.renderTimer || !this.renderRequested) {
			return;
		}
		const now = renderClock();
		const elapsed = now - this.lastRenderAt;
		const unforced = !this.nextFrameUnspaced && !this.nextFrameForInput && !this.nextFrameForView;
		const spacing = unforced ? FRAME_SPACING_FACTOR * this.usualFrameDuration() : 0;
		const interval =
			!unforced || !this.streamedFramesCapped
				? TuiBase.MIN_RENDER_INTERVAL_MS
				: this.terminalUnfocused
					? UNFOCUSED_FRAME_INTERVAL_MS
					: now - this.lastInputAt < RECENT_INPUT_MS
						? TuiBase.MIN_RENDER_INTERVAL_MS
						: Math.max(TuiBase.MIN_RENDER_INTERVAL_MS, this.streamedFrameDueAt - this.lastRenderAt);
		const delay = Math.max(0, Math.max(interval, spacing) - elapsed);
		if (delay === 0) {
			this.renderTimedFrame();
			return;
		}
		this.renderTimer = setTimeout(() => this.renderTimedFrame(), delay);
	}

	/** The last frame's duration, or the median of the last ones when that is less (a pause of the collector, say). */
	private usualFrameDuration(): number {
		const last = this.lastFrameDuration;
		if (FRAME_SPACING_FACTOR * last <= TuiBase.MIN_RENDER_INTERVAL_MS) return last;
		const sorted = this.frameDurations.slice().sort((a, b) => a - b);
		return Math.min(last, sorted[Math.floor(sorted.length / 2)] ?? last);
	}

	/** A frame from the timer of scheduleRender(), and the next one scheduled if more was requested meanwhile. */
	private renderTimedFrame(): void {
		this.renderTimer = undefined;
		if (this.stopped || !this.renderRequested) {
			return;
		}
		this.renderRequested = false;
		this.lastRenderAt = renderClock();
		// (No later than an interval from now: the frames of someone typing come sooner than they are due, and must not add up
		// to a time without frames once the typing ends.)
		this.streamedFrameDueAt = Math.min(
			Math.max(
				this.streamedFrameDueAt + STREAMED_FRAME_INTERVAL_MS,
				this.lastRenderAt + TuiBase.MIN_RENDER_INTERVAL_MS,
			),
			this.lastRenderAt + STREAMED_FRAME_INTERVAL_MS,
		);
		this.renderFrame();
		if (this.renderRequested) {
			this.scheduleRender();
		}
	}

	private handleTerminalInput(data: string): void {
		if (this.consumeTerminalColorResponse(data)) {
			return;
		}
		if (this.consumeTerminalColorSchemeReport(data)) {
			return;
		}

		if (this.inputListeners.size > 0) {
			let current = data;
			for (const listener of this.inputListeners) {
				const result = listener(current);
				if (result?.consume) {
					return;
				}
				if (result?.data !== undefined) {
					current = result.data;
				}
			}
			if (current.length === 0) {
				return;
			}
			data = current;
		}

		// Consume terminal cell size responses without blocking unrelated input.
		if (this.consumeCellSizeResponse(data)) {
			return;
		}

		// Global debug key handler (Shift+Ctrl+D)
		if (matchesKey(data, "shift+ctrl+d") && this.onDebug) {
			this.onDebug();
			return;
		}

		// If focused component is an overlay, verify it's still visible
		// (visibility can change due to terminal resize or visible() callback)
		const focusedOverlay = this.overlayStack.find((o) => o.component === this.focusedComponent);
		if (focusedOverlay && !this.isOverlayVisible(focusedOverlay)) {
			// Focused overlay is no longer visible, redirect to topmost visible overlay
			const topVisible = this.getTopmostVisibleOverlay();
			if (topVisible) {
				this.setFocus(topVisible.component);
			} else {
				this.setFocusInternal({
					component: this.focusBehindHiddenOverlays(focusedOverlay),
					overlayFocusRestore: "preserve",
				});
			}
		}

		const focusIsOverlay = this.overlayStack.some((o) => o.component === this.focusedComponent);
		if (!focusIsOverlay) {
			const restoreState = this.getVisibleOverlayFocusRestore();
			if (restoreState.status === "eligible") {
				this.setFocus(restoreState.overlay.component);
			} else if (restoreState.status === "blocked" && restoreState.blockedBy !== this.focusedComponent) {
				if (restoreState.resume.status === "restore-overlay") {
					this.setFocus(restoreState.overlay.component);
				} else {
					this.clearOverlayFocusRestore();
					this.setFocus(restoreState.resume.target);
				}
			}
		}

		// Pass input to focused component (including Ctrl+C)
		// The focused component can decide how to handle Ctrl+C
		if (this.focusedComponent?.handleInput) {
			// Filter out key release events unless component opts in
			if (isKeyRelease(data) && !this.focusedComponent.wantsKeyRelease) {
				return;
			}
			this.focusedComponent.handleInput(data);
			// Keyboard input is latency-sensitive. Avoid the throttled timer path,
			// where even setTimeout(0) can take a full 16 ms tick on Windows.
			this.requestImmediateRender();
		}
	}

	private consumeTerminalColorResponse(data: string): boolean {
		if (data.charCodeAt(0) !== 0x1b) return false;
		const query = this.pendingTerminalColorQueries[0];
		if (!query) {
			return false;
		}
		if (DEVICE_ATTRIBUTES_RESPONSE_PATTERN.test(data)) {
			this.pendingTerminalColorQueries.shift();
			this.completeTerminalColorQuery(query);
			return true;
		}

		const response = parseOscColorResponse(data);
		if (!response) {
			return false;
		}
		const { target, rgb } = response;
		const key = String(target);
		if (!query.deliver || query.replied.has(key)) {
			return true;
		}
		query.replied.add(key);
		if (target === "foreground") {
			query.foreground = rgb;
		} else if (target === "background") {
			query.background = rgb;
		} else if (target < TERMINAL_PALETTE_SIZE) {
			query.palette[target] = rgb;
		}
		if (query.replied.size === TERMINAL_COLOR_REPLY_COUNT) {
			this.completeTerminalColorQuery(query);
		}
		return true;
	}

	private terminalColorQueryResult(query: PendingTerminalColorQuery): TerminalColors {
		const palette = query.palette.every((color) => color !== undefined) ? (query.palette as RgbColor[]) : undefined;
		return { foreground: query.foreground, background: query.background, palette };
	}

	private completeTerminalColorQuery(query: PendingTerminalColorQuery): void {
		const deliver = query.deliver;
		query.deliver = undefined;
		clearTimeout(query.timer);
		ttiTrace(query.timedOut ? "colors.late-reply" : "colors.reply", `replies=${query.replied.size}`);
		deliver?.(this.terminalColorQueryResult(query));
	}

	private consumeTerminalColorSchemeReport(data: string): boolean {
		const scheme = parseTerminalColorSchemeReport(data);
		if (!scheme) {
			return false;
		}

		for (const listener of this.terminalColorSchemeListeners) {
			listener(scheme);
		}
		return true;
	}

	private consumeCellSizeResponse(data: string): boolean {
		if (data.charCodeAt(0) !== 0x1b) return false;
		// Response format: ESC [ 6 ; height ; width t
		const match = data.match(/^\x1b\[6;(\d+);(\d+)t$/);
		if (!match) {
			return false;
		}

		const heightPx = parseInt(match[1], 10);
		const widthPx = parseInt(match[2], 10);
		if (heightPx <= 0 || widthPx <= 0) {
			return true;
		}

		setCellDimensions({ widthPx, heightPx });
		// Invalidate all components so images re-render with correct dimensions.
		this.invalidate();
		this.requestRender();
		return true;
	}

	/**
	 * Resolve overlay layout from options.
	 * Returns { width, row, col, maxHeight } for rendering.
	 */
	private resolveOverlayLayout(
		options: OverlayOptions | undefined,
		overlayHeight: number,
		termWidth: number,
		termHeight: number,
	): { width: number; row: number; col: number; maxHeight: number | undefined } {
		const opt = options ?? {};

		// Parse margin (clamp to non-negative)
		const margin =
			typeof opt.margin === "number"
				? { top: opt.margin, right: opt.margin, bottom: opt.margin, left: opt.margin }
				: (opt.margin ?? {});
		const marginTop = Math.max(0, margin.top ?? 0);
		const marginRight = Math.max(0, margin.right ?? 0);
		const marginBottom = Math.max(0, margin.bottom ?? 0);
		const marginLeft = Math.max(0, margin.left ?? 0);

		// Available space after margins
		const availWidth = Math.max(1, termWidth - marginLeft - marginRight);
		const availHeight = Math.max(1, termHeight - marginTop - marginBottom);

		// === Resolve width ===
		let width = parseSizeValue(opt.width, termWidth) ?? Math.min(80, availWidth);
		// Apply minWidth
		if (opt.minWidth !== undefined) {
			width = Math.max(width, opt.minWidth);
		}
		// Clamp to available space
		width = Math.max(1, Math.min(width, availWidth));

		// === Resolve maxHeight ===
		let maxHeight = parseSizeValue(opt.maxHeight, termHeight);
		// Clamp to available space
		if (maxHeight !== undefined) {
			maxHeight = Math.max(1, Math.min(maxHeight, availHeight));
		}

		// Effective overlay height (may be clamped by maxHeight)
		const effectiveHeight = maxHeight !== undefined ? Math.min(overlayHeight, maxHeight) : overlayHeight;

		// === Resolve position ===
		let row: number;
		let col: number;

		if (opt.row !== undefined) {
			if (typeof opt.row === "string") {
				// Percentage: 0% = top, 100% = bottom (overlay stays within bounds)
				const match = opt.row.match(/^(\d+(?:\.\d+)?)%$/);
				if (match) {
					const maxRow = Math.max(0, availHeight - effectiveHeight);
					const percent = parseFloat(match[1]) / 100;
					row = marginTop + Math.floor(maxRow * percent);
				} else {
					// Invalid format, fall back to center
					row = this.resolveAnchorRow("center", effectiveHeight, availHeight, marginTop);
				}
			} else {
				// Absolute row position
				row = opt.row;
			}
		} else {
			// Anchor-based (default: center)
			const anchor = opt.anchor ?? "center";
			row = this.resolveAnchorRow(anchor, effectiveHeight, availHeight, marginTop);
		}

		if (opt.col !== undefined) {
			if (typeof opt.col === "string") {
				// Percentage: 0% = left, 100% = right (overlay stays within bounds)
				const match = opt.col.match(/^(\d+(?:\.\d+)?)%$/);
				if (match) {
					const maxCol = Math.max(0, availWidth - width);
					const percent = parseFloat(match[1]) / 100;
					col = marginLeft + Math.floor(maxCol * percent);
				} else {
					// Invalid format, fall back to center
					col = this.resolveAnchorCol("center", width, availWidth, marginLeft);
				}
			} else {
				// Absolute column position
				col = opt.col;
			}
		} else {
			// Anchor-based (default: center)
			const anchor = opt.anchor ?? "center";
			col = this.resolveAnchorCol(anchor, width, availWidth, marginLeft);
		}

		// Apply offsets
		if (opt.offsetY !== undefined) row += opt.offsetY;
		if (opt.offsetX !== undefined) col += opt.offsetX;

		// Clamp to terminal bounds (respecting margins)
		row = Math.max(marginTop, Math.min(row, termHeight - marginBottom - effectiveHeight));
		col = Math.max(marginLeft, Math.min(col, termWidth - marginRight - width));

		return { width, row, col, maxHeight };
	}

	private resolveAnchorRow(anchor: OverlayAnchor, height: number, availHeight: number, marginTop: number): number {
		switch (anchor) {
			case "top-left":
			case "top-center":
			case "top-right":
				return marginTop;
			case "bottom-left":
			case "bottom-center":
			case "bottom-right":
				return marginTop + availHeight - height;
			case "left-center":
			case "center":
			case "right-center":
				return marginTop + Math.floor((availHeight - height) / 2);
		}
	}

	private resolveAnchorCol(anchor: OverlayAnchor, width: number, availWidth: number, marginLeft: number): number {
		switch (anchor) {
			case "top-left":
			case "left-center":
			case "bottom-left":
				return marginLeft;
			case "top-right":
			case "right-center":
			case "bottom-right":
				return marginLeft + availWidth - width;
			case "top-center":
			case "center":
			case "bottom-center":
				return marginLeft + Math.floor((availWidth - width) / 2);
		}
	}

	/** Composite all overlays into content lines (sorted by focusOrder, higher = on top). */
	protected compositeOverlays(lines: string[], termWidth: number, termHeight: number, inPlace = false): string[] {
		if (this.overlayStack.length === 0) {
			this.renderedOverlayLayouts = [];
			return lines;
		}
		const result = inPlace ? lines : [...lines];

		for (const entry of this.overlayStack) entry.bounds = undefined;

		// Pre-render all visible overlays and calculate positions
		const rendered: { entry: OverlayStackEntry; overlayLines: string[]; row: number; col: number; w: number }[] = [];
		let minLinesNeeded = result.length;

		const visibleEntries = this.overlayStack.filter((e) => this.isOverlayVisible(e));
		visibleEntries.sort((a, b) => a.focusOrder - b.focusOrder);
		for (const entry of visibleEntries) {
			const { component, options } = entry;

			// Get layout with height=0 first to determine width and maxHeight
			// (width and maxHeight don't depend on overlay height)
			const { width, maxHeight } = this.resolveOverlayLayout(options, 0, termWidth, termHeight);

			// Render component at calculated width
			let overlayLines = this.resolveFakeCursors(component.render(width));

			// Apply maxHeight if specified
			if (maxHeight !== undefined && overlayLines.length > maxHeight) {
				overlayLines = overlayLines.slice(0, maxHeight);
			}

			// Get final row/col with actual overlay height
			const { row, col } = this.resolveOverlayLayout(options, overlayLines.length, termWidth, termHeight);
			entry.bounds = { row, col, width, height: overlayLines.length };

			rendered.push({ entry, overlayLines, row, col, w: width });
			minLinesNeeded = Math.max(minLinesNeeded, row + overlayLines.length);
		}
		this.renderedOverlayLayouts = rendered.map(({ entry, row, col, w, overlayLines }) => ({
			entry,
			row,
			col,
			width: w,
			height: overlayLines.length,
		}));

		// Pad to at least terminal height so overlays have screen-relative positions.
		// Excludes maxLinesRendered: the historical high-water mark caused self-reinforcing
		// inflation that pushed content into scrollback on terminal widen.
		const workingHeight = Math.max(result.length, termHeight, minLinesNeeded);

		// Extend result with empty lines if content is too short for overlay placement or working area
		while (result.length < workingHeight) {
			result.push("");
		}

		const viewportStart = Math.max(0, workingHeight - termHeight);

		// Composite each overlay, back to front. Hiding images per overlay also hides images drawn by overlays below it.
		for (const { overlayLines, row, col, w } of rendered) {
			hideImagesUnderOverlay(result, { row, col, width: w, height: overlayLines.length }, viewportStart);
			for (let i = 0; i < overlayLines.length; i++) {
				const idx = viewportStart + row + i;
				if (idx >= 0 && idx < result.length) {
					// Defensive: truncate overlay line to declared width before compositing
					// (components should already respect width, but this ensures it)
					const truncatedOverlayLine =
						visibleWidth(overlayLines[i]) > w ? sliceByColumn(overlayLines[i], 0, w, true) : overlayLines[i];
					result[idx] = this.compositeLineAt(result[idx], truncatedOverlayLine, col, w, termWidth);
				}
			}
		}

		return result;
	}

	protected applyLineResets(lines: string[]): string[] {
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i]!;
			// (Image lines and cursor markers begin with an escape: a line without one is only normalized.)
			if (!line.includes("\x1b") || !isImageLine(line)) lines[i] = this.prepareTextLine(line) + SEGMENT_RESET;
		}
		return lines;
	}

	/**
	 * Make a text line ready for the terminal, except for the SEGMENT_RESET that ends it: drop cursor
	 * markers and normalize it. Returns the same string when there is nothing to change.
	 */
	protected prepareTextLine(line: string): string {
		// Cursor markers are internal render metadata and must never reach terminal output.
		return normalizeTerminalOutput(line.includes(CURSOR_MARKER) ? line.replaceAll(CURSOR_MARKER, "") : line);
	}

	private compositeLineAt(
		baseLine: string,
		overlayLine: string,
		startCol: number,
		overlayWidth: number,
		totalWidth: number,
	): string {
		return compositeTuiLine(baseLine, overlayLine, startCol, overlayWidth, totalWidth);
	}

	/**
	 * Find and extract cursor position from rendered lines.
	 * Searches for CURSOR_MARKER, calculates its position, and strips it from the output.
	 * Only scans the bottom terminal height lines (visible viewport).
	 * @param lines - Rendered lines to search
	 * @param height - Terminal height (visible viewport size)
	 * @returns Cursor position { row, col } or null if no marker found
	 */
	protected extractCursorPosition(lines: string[], height: number): { row: number; col: number } | null {
		// Only scan the bottom `height` lines (visible viewport)
		const viewportTop = Math.max(0, lines.length - height);
		for (let row = lines.length - 1; row >= viewportTop; row--) {
			const line = lines[row];
			const markerIndex = line.indexOf(CURSOR_MARKER);
			if (markerIndex !== -1) {
				// Calculate visual column (width of text before marker)
				const beforeMarker = line.slice(0, markerIndex);
				const col = visibleWidth(beforeMarker);

				// Strip all markers from the selected line. The first marker determines the
				// hardware cursor position; any others are stale internal sentinels.
				const rest = line.slice(markerIndex + CURSOR_MARKER.length);
				lines[row] = rest.includes(CURSOR_MARKER)
					? beforeMarker + rest.replaceAll(CURSOR_MARKER, "")
					: beforeMarker + rest;

				return { row, col };
			}
		}
		return null;
	}

	/**
	 * Resolve fake cursor markers to reverse video. When the hardware cursor is shown, a fake cursor
	 * directly after CURSOR_MARKER is dropped because the terminal cursor is drawn there. Fake cursors
	 * of components without focus have no CURSOR_MARKER and stay visible.
	 */
	protected resolveFakeCursors(lines: readonly string[]): string[] {
		return lines.map((line) => this.resolveFakeCursor(line));
	}

	/** Resolve the fake cursor markers of one line; see resolveFakeCursors(). */
	protected resolveFakeCursor(line: string): string {
		if (!line.includes(FAKE_CURSOR_START)) return line;
		const resolved = this.showHardwareCursor ? line.replace(FOCUSED_FAKE_CURSOR, "$1$2") : line;
		return resolved.replaceAll(FAKE_CURSOR_START, "\x1b[7m").replaceAll(FAKE_CURSOR_END, "\x1b[27m");
	}

	/**
	 * Query the terminal's theme colors: the default foreground (OSC 10), the default background
	 * (OSC 11), and ANSI colors 0-15 (OSC 4), followed by a DA1 request that marks the end of the
	 * replies. Resolves when the DA1 reply or all color replies arrive, or when the timeout expires.
	 * Colors the terminal did not report are undefined; the palette is only set when all 16 arrived.
	 * @param timeoutMs Query timeout in milliseconds, for terminals that do not answer DA1 either.
	 * @param onLateReply Receives the replies if the query completes after the timeout, e.g. over slow links.
	 */
	queryTerminalColors({
		timeoutMs,
		onLateReply,
	}: {
		timeoutMs: number;
		onLateReply?: (colors: TerminalColors) => void;
	}): Promise<TerminalColors> {
		return new Promise((resolve) => {
			const query: PendingTerminalColorQuery = {
				palette: Array.from({ length: TERMINAL_PALETTE_SIZE }, () => undefined),
				replied: new Set(),
				deliver: resolve,
				timer: undefined,
				timedOut: false,
			};
			// Resolve with the replies so far, and keep collecting late replies for `onLateReply`.
			query.timer = setTimeout(() => {
				query.timedOut = true;
				query.deliver = onLateReply;
				ttiTrace("colors.timeout", `${timeoutMs}ms replies=${query.replied.size}`);
				resolve(this.terminalColorQueryResult(query));
			}, timeoutMs);
			this.pendingTerminalColorQueries.push(query);
			this.terminal.write(TERMINAL_COLOR_QUERY);
			ttiTrace("colors.query-sent");
		});
	}
}
