import type { ScrollView } from "./components/scroll-view.ts";
import { allocateStackSizes, visibleStackEntries } from "./components/stack.ts";
import { VStack } from "./components/v-stack.ts";
import { getLayoutNode } from "./layout-node.ts";
import { cropKittyImageLine, getKittyImageMetadata, getMaxKittyImageRows, isImageLine } from "./terminal-image.ts";
import { type Component, CURSOR_MARKER, compositeTuiLine, renderLiveLines, renderSharedLines } from "./tui.ts";
import {
	extractAnsiCode,
	getActiveBackgroundAnsi,
	getGraphemeCellRange,
	sliceByColumn,
	sliceWithWidth,
	visibleWidth,
} from "./utils.ts";

const OSC133_ZONE_PREFIX = /^(?:\x1b\]133;[ABC](?:\x07|\x1b\\))+/;

export interface LayoutRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface LayoutBox {
	component: Component;
	rect: LayoutRect;
	clip: LayoutRect;
	children: LayoutBox[];
	parent?: LayoutBox;
	lines?: readonly string[];
	lineOffset?: number;
	scrollView?: ScrollView;
	scrollContentLines?: readonly string[];
	layer: number;
}

/** Component output by width, as rendered for one layout frame. */
export type LayoutRenderCache = Map<Component, RenderedAt>;

export interface LayoutFrame {
	root: LayoutBox;
	width: number;
	height: number;
	lines: string[];
	primaryScrollView?: ScrollView;
	/** Output of every component this frame rendered; pass it to a later frame whose content did not change. */
	renderCache: LayoutRenderCache;
}

export interface ScrollbarGeometry {
	column: number;
	trackTop: number;
	trackHeight: number;
	thumbTop: number;
	thumbHeight: number;
	maxScrollTop: number;
}

/** A component's lines at the width it was rendered at first this frame, and at any other widths it was rendered at. */
export interface RenderedAt {
	width: number;
	lines: readonly string[];
	others?: Map<number, readonly string[]>;
}

function linesAt(rendered: RenderedAt | undefined, width: number): readonly string[] | undefined {
	if (rendered === undefined) return undefined;
	return rendered.width === width ? rendered.lines : rendered.others?.get(width);
}

interface LayoutContext {
	viewport: { width: number; height: number };
	renderCache: LayoutRenderCache;
	/** Output of an earlier frame with the same content; entries are copied into `renderCache` when used. */
	reusableOutput: LayoutRenderCache | undefined;
	/** measureHeight() in this context, for VStack.measureHeight(): made once a frame. */
	heightOf: (component: Component, width: number) => number;
	requestRender: () => void;
	primaryScrollView: ScrollView | undefined;
}

function intersect(a: LayoutRect, b: LayoutRect): LayoutRect {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	const right = Math.min(a.x + a.width, b.x + b.width);
	const bottom = Math.min(a.y + a.height, b.y + b.height);
	return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

function renderCached(context: LayoutContext, component: Component, width: number): readonly string[] {
	const safeWidth = Math.max(1, Math.floor(width));
	const known = context.renderCache.get(component);
	const knownLines = linesAt(known, safeWidth);
	if (knownLines !== undefined) return knownLines;
	// (Shared lines, or live lines that change at the next render: the layout reads them for this frame only, and the
	// frame's boxes until the next one is laid out. An earlier frame's are what they were while nothing was rendered since.)
	const lines =
		linesAt(context.reusableOutput?.get(component), safeWidth) ??
		renderLiveLines(component, safeWidth)?.lines ??
		renderSharedLines(component, safeWidth);
	if (known === undefined) context.renderCache.set(component, { width: safeWidth, lines });
	else {
		known.others ??= new Map();
		known.others.set(safeWidth, lines);
	}
	return lines;
}

/**
 * The height of `component`'s lines at `width`. A VStack that renders as VStack does is measured from its children's
 * heights: its own render() would render the children again, after which laying them out renders them a second time
 * (in Pi, the whole input dock: editor, status and footer, twice a frame).
 */
function measureHeight(context: LayoutContext, component: Component, width: number): number {
	if (component instanceof VStack && component.render === VStack.prototype.render) {
		return component.measureHeight(Math.max(1, Math.floor(width)), context.heightOf);
	}
	return renderCached(context, component, width).length;
}

function measureWidth(context: LayoutContext, component: Component, width: number): number {
	return renderCached(context, component, width).reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
}

function withParent(box: LayoutBox, parent: LayoutBox): LayoutBox {
	box.parent = parent;
	return box;
}

function translateBox(box: LayoutBox, deltaY: number): void {
	box.rect.y += deltaY;
	const children = box.children;
	for (let i = 0; i < children.length; i++) translateBox(children[i]!, deltaY);
}

function updateClips(box: LayoutBox, parentClip: LayoutRect): void {
	box.clip = intersect(parentClip, box.rect);
	const children = box.children;
	for (let i = 0; i < children.length; i++) updateClips(children[i]!, box.clip);
}

function layoutComponent(
	context: LayoutContext,
	component: Component,
	x: number,
	y: number,
	width: number,
	height: number | undefined,
	clip: LayoutRect,
): LayoutBox {
	const safeWidth = Math.max(1, Math.floor(width));
	const node = getLayoutNode(component);
	if (!node) {
		const lines = renderCached(context, component, safeWidth);
		const allocatedHeight = height === undefined ? lines.length : Math.max(0, Math.floor(height));
		let lineOffset = 0;
		if (lines.length > allocatedHeight && allocatedHeight > 0) {
			let cursorLine = -1;
			for (let i = 0; i < lines.length; i++) {
				if (lines[i]!.includes(CURSOR_MARKER)) {
					cursorLine = i;
					break;
				}
			}
			if (cursorLine >= allocatedHeight) lineOffset = cursorLine - allocatedHeight + 1;
		}
		const rect = { x, y, width: safeWidth, height: allocatedHeight };
		return {
			component,
			rect,
			clip: intersect(clip, rect),
			children: [],
			lines,
			lineOffset,
			layer: 0,
		};
	}

	if (node.type === "scroll") {
		const previousScrollTop = node.state.scrollTop;
		const contentWidth = node.state.getContentWidth(safeWidth);
		const childBox = layoutComponent(
			context,
			node.component,
			x,
			y - previousScrollTop,
			contentWidth,
			undefined,
			clip,
		);
		const contentHeight = childBox.rect.height;
		const viewportHeight = height === undefined ? contentHeight : Math.max(0, Math.floor(height));
		node.state.updateLayout(contentHeight, viewportHeight, context.requestRender);
		const scrollDelta = previousScrollTop - node.state.scrollTop;
		if (scrollDelta !== 0) translateBox(childBox, scrollDelta);
		const scrollView = node.state as ScrollView;
		if (node.state.primary || !context.primaryScrollView) context.primaryScrollView = scrollView;
		const rect = { x, y, width: safeWidth, height: viewportHeight };
		const childClip = intersect(clip, rect);
		const box: LayoutBox = {
			component,
			rect,
			clip: childClip,
			children: [childBox],
			scrollView,
			scrollContentLines: childBox.lines ?? renderCached(context, node.component, contentWidth),
			layer: 0,
		};
		childBox.parent = box;
		updateClips(childBox, childClip);
		return box;
	}

	const entries = visibleStackEntries(node.entries, context.viewport);
	if (node.type === "vstack") {
		// (Loops rather than map() and reduce() with closures: a frame lays out every stack.)
		const intrinsicHeights: number[] = [];
		for (let index = 0; index < entries.length; index++) {
			const entry = entries[index]!;
			intrinsicHeights.push(
				typeof entry.basis === "number" ? entry.basis : measureHeight(context, entry.component, safeWidth),
			);
		}
		const sizes = allocateStackSizes(entries, intrinsicHeights, height, node.gap);
		let allocatedHeight = 0;
		if (height === undefined) {
			for (let index = 0; index < sizes.length; index++) allocatedHeight += sizes[index]!;
			allocatedHeight += Math.max(0, entries.length - 1) * node.gap;
		} else {
			allocatedHeight = Math.max(0, Math.floor(height));
		}
		const rect = { x, y, width: safeWidth, height: allocatedHeight };
		const box: LayoutBox = {
			component,
			rect,
			clip: intersect(clip, rect),
			children: [],
			layer: 0,
		};
		let childY = y;
		for (let index = 0; index < entries.length; index++) {
			box.children.push(
				withParent(
					layoutComponent(context, entries[index]!.component, x, childY, safeWidth, sizes[index]!, box.clip),
					box,
				),
			);
			childY += sizes[index]! + node.gap;
		}
		return box;
	}

	const intrinsicWidths: number[] = [];
	for (let index = 0; index < entries.length; index++) {
		const entry = entries[index]!;
		intrinsicWidths.push(
			typeof entry.basis === "number" ? entry.basis : measureWidth(context, entry.component, safeWidth),
		);
	}
	const widths = allocateStackSizes(entries, intrinsicWidths, safeWidth, node.gap);
	const intrinsicHeights: number[] = [];
	let maxChildHeight = 0;
	for (let index = 0; index < entries.length; index++) {
		const h = measureHeight(context, entries[index]!.component, Math.max(1, widths[index]!));
		intrinsicHeights.push(h);
		if (h > maxChildHeight) maxChildHeight = h;
	}
	const allocatedHeight = height === undefined ? maxChildHeight : Math.max(0, height);
	const rect = { x, y, width: safeWidth, height: allocatedHeight };
	const box: LayoutBox = {
		component,
		rect,
		clip: intersect(clip, rect),
		children: [],
		layer: 0,
	};
	let childX = x;
	for (let index = 0; index < entries.length; index++) {
		const naturalChildHeight = intrinsicHeights[index]!;
		const childHeight = node.align === "stretch" ? allocatedHeight : Math.min(allocatedHeight, naturalChildHeight);
		let childY = y;
		if (node.align === "center") childY += Math.floor((allocatedHeight - childHeight) / 2);
		else if (node.align === "end") childY += allocatedHeight - childHeight;
		const childWidth = widths[index]!;
		if (childWidth === 0) {
			box.children.push({
				component: entries[index]!.component,
				rect: { x: childX, y: childY, width: 0, height: childHeight },
				clip: { x: childX, y: childY, width: 0, height: 0 },
				children: [],
				parent: box,
				layer: 0,
			});
		} else {
			box.children.push(
				withParent(
					layoutComponent(context, entries[index]!.component, childX, childY, childWidth, childHeight, box.clip),
					box,
				),
			);
		}
		childX += childWidth + node.gap;
	}
	return box;
}

function replaceScrollbarCell(
	line: string,
	column: number,
	totalWidth: number,
	replacement: string,
	preserveTargetBackground: boolean,
	atRightEdge: boolean,
	emptyPrefix: string,
): string {
	if (line.length === 0) {
		return emptyPrefix + replacement;
	}
	if (isImageLine(line)) return line;
	if (atRightEdge && !line.includes("\x1b_")) {
		const w = visibleWidth(line);
		if ((!preserveTargetBackground && w <= column) || (preserveTargetBackground && w < column)) {
			return `${line}${" ".repeat(column - w)}\x1b[0m\x1b]8;;\x07${replacement}`;
		}
		// Fast path for full-width padded lines ending with a plain ASCII space (Markdown.renderBlock pads every line to width),
		// including shaded rows (code blocks, tool boxes, user messages) whose trailing space is followed by a closing SGR reset.
		if (w === column + 1) {
			let trimEnd = line.length;
			let trailingReset = false;
			if (line.endsWith("\x1b[49m")) {
				trimEnd -= 5;
				trailingReset = true;
			} else if (line.endsWith("\x1b[0m")) {
				trimEnd -= 4;
				trailingReset = true;
			}
			if (trimEnd > 0 && line.charCodeAt(trimEnd - 1) === 32) {
				const lastEsc = line.lastIndexOf("\x1b", trimEnd - 1);
				if (lastEsc === -1) {
					return `${line.slice(0, trimEnd - 1)}\x1b[0m\x1b]8;;\x07${replacement}`;
				}
				const lastAnsi = extractAnsiCode(line, lastEsc);
				if (lastAnsi !== null && lastEsc + lastAnsi.length < trimEnd - 1) {
					const before = line.slice(0, trimEnd - 1);
					const bg = preserveTargetBackground ? getActiveBackgroundAnsi(before) : "";
					return `${before}\x1b[0m\x1b]8;;\x07${bg}${replacement}`;
				}
				if (trailingReset && lastAnsi !== null && lastEsc + lastAnsi.length === trimEnd - 1) {
					// Space was the only character after the ANSI sequence; background before trimEnd - 1 applies to the space.
					const before = line.slice(0, trimEnd - 1);
					const bg = preserveTargetBackground ? getActiveBackgroundAnsi(before) : "";
					return `${before}\x1b[0m\x1b]8;;\x07${bg}${replacement}`;
				}
			}
		}
	}

	const graphemeRange = getGraphemeCellRange(line, column);
	const start = graphemeRange?.start ?? column;
	const end = graphemeRange?.end ?? column + 1;
	const beforeSlice = sliceWithWidth(line, 0, start, true);
	const before = beforeSlice.text;
	const after = end >= totalWidth ? "" : sliceByColumn(line, end, totalWidth - end, true);

	let bg = "";
	if (preserveTargetBackground) {
		const target = sliceByColumn(line, start, end - start, true);
		let targetPrefix = "";
		let targetIndex = 0;
		while (targetIndex < target.length) {
			const ansi = extractAnsiCode(target, targetIndex);
			if (!ansi) break;
			targetPrefix += ansi.code;
			targetIndex += ansi.length;
		}
		bg = getActiveBackgroundAnsi(targetPrefix);
	}
	const beforePadding = start > beforeSlice.width ? " ".repeat(start - beforeSlice.width) : "";
	const cellPaddingBefore = column > start ? " ".repeat(column - start) : "";
	const cellPaddingAfter = end > column + 1 ? " ".repeat(end - column - 1) : "";
	return `${before}${beforePadding}\x1b[0m\x1b]8;;\x07${bg}${cellPaddingBefore}${replacement}${cellPaddingAfter}${after}`;
}

export function getScrollbarGeometry(box: LayoutBox, includeHiddenAuto = false): ScrollbarGeometry | undefined {
	if (!box.scrollView || box.rect.width <= 0 || box.rect.height <= 0) return undefined;

	const prefixHeight = box.scrollView.estimatedPrefixHeight?.() ?? 0;
	const contentHeight = prefixHeight + (box.children[0]?.rect.height ?? box.scrollContentLines?.length ?? 0);
	const trackHeight = box.rect.height;
	const canRevealHiddenAuto = includeHiddenAuto && box.scrollView.scrollbar === "auto" && contentHeight > trackHeight;
	if (!box.scrollView.isScrollbarVisible && !canRevealHiddenAuto) return undefined;

	const minThumbHeight = Math.min(2, trackHeight);
	const thumbHeight = Math.max(
		minThumbHeight,
		Math.min(trackHeight, Math.round((trackHeight * trackHeight) / contentHeight)),
	);
	const maxScrollTop = Math.max(0, contentHeight - trackHeight);
	const maxThumbTop = trackHeight - thumbHeight;
	const top = prefixHeight + box.scrollView.scrollTop;
	const thumbOffset = maxScrollTop === 0 ? 0 : Math.round((top / maxScrollTop) * maxThumbTop);
	const column = box.rect.x + box.rect.width - 1;
	if (column < box.clip.x || column >= box.clip.x + box.clip.width) return undefined;

	return {
		column,
		trackTop: box.rect.y,
		trackHeight,
		thumbTop: box.rect.y + thumbOffset,
		thumbHeight,
		maxScrollTop,
	};
}

interface ScrollbarRowCache {
	column: number;
	totalWidth: number;
	preserveBg: boolean;
	srcs: Array<string | undefined>;
	reps: Array<string | undefined>;
	outs: Array<string | undefined>;
}
const scrollbarCacheByView = new WeakMap<object, ScrollbarRowCache>();

function paintScrollbar(box: LayoutBox, screen: string[], totalWidth: number): void {
	const geometry = getScrollbarGeometry(box);
	if (!geometry || !box.scrollView) return;

	const thumbGlyph = box.scrollView.scrollbarThumbStyle(box.scrollView.isScrollbarActive ? "█" : "┃");
	const trackGlyph = box.scrollView.scrollbarTrackStyle("│");
	const preserveBg = box.scrollView.scrollbar !== "always";
	const atRightEdge = geometry.column + 1 >= totalWidth;
	const thumbEnd = geometry.thumbTop + geometry.thumbHeight;
	const clipTop = Math.max(box.clip.y, 0);
	const clipBottom = Math.min(box.clip.y + box.clip.height, screen.length);
	const emptyPrefix = `${" ".repeat(geometry.column)}\x1b[0m\x1b]8;;\x07`;

	let cache = scrollbarCacheByView.get(box.scrollView);
	if (
		!cache ||
		cache.column !== geometry.column ||
		cache.totalWidth !== totalWidth ||
		cache.preserveBg !== preserveBg
	) {
		cache = { column: geometry.column, totalWidth, preserveBg, srcs: [], reps: [], outs: [] };
		scrollbarCacheByView.set(box.scrollView, cache);
	}
	const { srcs, reps, outs } = cache;

	for (let offset = 0; offset < geometry.trackHeight; offset++) {
		const row = geometry.trackTop + offset;
		if (row < clipTop || row >= clipBottom) continue;
		const src = screen[row] ?? "";
		const replacement = row >= geometry.thumbTop && row < thumbEnd ? thumbGlyph : trackGlyph;
		let out: string;
		if (srcs[row] === src && reps[row] === replacement) {
			out = outs[row]!;
		} else {
			out = replaceScrollbarCell(
				src,
				geometry.column,
				totalWidth,
				replacement,
				preserveBg,
				atRightEdge,
				emptyPrefix,
			);
			srcs[row] = src;
			reps[row] = replacement;
			outs[row] = out;
		}
		screen[row] = out;
	}
	if (srcs.length > screen.length) {
		srcs.length = screen.length;
		reps.length = screen.length;
		outs.length = screen.length;
	}
}

function paintBox(box: LayoutBox, screen: string[], totalWidth: number): void {
	const maxImageRows = getMaxKittyImageRows();
	if (box.lines) {
		const offset = box.lineOffset ?? 0;
		const firstRow = Math.max(box.rect.y, box.clip.y, 0);
		const lastRow = Math.min(box.rect.y + box.rect.height, box.clip.y + box.clip.height, screen.length);
		for (let row = firstRow; row < lastRow; row++) {
			const sourceLine = box.lines[offset + row - box.rect.y];
			if (sourceLine === undefined) continue;
			// (The first character is looked at first: startsWith() is a call into the runtime, for every row of every frame.)
			let line =
				sourceLine.charCodeAt(0) === 0x1b && sourceLine.startsWith("\x1b]133;")
					? sourceLine.replace(OSC133_ZONE_PREFIX, "")
					: sourceLine;
			if (maxImageRows > 0) {
				const imageMetadata = getKittyImageMetadata(line);
				if (imageMetadata) {
					const clipBottom = Math.min(screen.length, box.clip.y + box.clip.height);
					const visibleRows = Math.min(imageMetadata.rows, clipBottom - row);
					if (visibleRows < imageMetadata.rows) line = cropKittyImageLine(line, 0, visibleRows);
				}
			}
			// Fast path: a full-width box painting onto an untouched row can use the
			// source line reference directly. Compositing here would rebuild the row
			// string through ANSI/grapheme segmentation every frame; padding is
			// unnecessary because rows are written with erase-line and the final
			// width clamp still truncates over-wide lines.
			if (
				box.rect.x === 0 &&
				box.rect.width >= totalWidth &&
				(!screen[row] || (maxImageRows > 0 && isImageLine(line)))
			) {
				screen[row] = line;
			} else {
				screen[row] = compositeTuiLine(screen[row] ?? "", line, box.rect.x, box.rect.width, totalWidth);
			}
		}
	}
	const children = box.children;
	for (let i = 0; i < children.length; i++) paintBox(children[i]!, screen, totalWidth);

	if (
		box.scrollView &&
		box.scrollContentLines &&
		box.scrollView.scrollTop > 0 &&
		box.rect.height > 0 &&
		maxImageRows > 0
	) {
		// Find the nearest image line above the viewport. Placeholder rows below an
		// image line may contain padding, borders, or side-by-side text, so the search
		// is bounded by the tallest registered image instead of by row content.
		const scrollTop = box.scrollView.scrollTop;
		const minRow = Math.max(0, scrollTop - maxImageRows);
		for (let imageRow = scrollTop - 1; imageRow >= minRow; imageRow--) {
			const imageLine = box.scrollContentLines[imageRow] ?? "";
			if (!isImageLine(imageLine)) continue;
			const metadata = getKittyImageMetadata(imageLine);
			if (!metadata) continue;
			const hiddenRows = scrollTop - imageRow;
			if (hiddenRows < metadata.rows) {
				const visibleRows = Math.min(box.rect.height, metadata.rows - hiddenRows);
				const cropped = cropKittyImageLine(imageLine, hiddenRows, visibleRows);
				if (box.rect.x === 0 && box.rect.width >= totalWidth) screen[box.rect.y] = cropped;
			}
			break;
		}
	}

	if (box.scrollView) paintScrollbar(box, screen, totalWidth);
}

/**
 * Lay out and paint one frame.
 *
 * `reusableOutput` is an earlier frame's `renderCache`; its output is used instead of calling
 * `render()`. Pass it only when no component changed since that frame, e.g. when only a scroll
 * position moved: the frame then costs O(viewport) instead of re-rendering the whole scrollable
 * document. Each frame keeps only the output it used, so reuse never accumulates across frames.
 */
export function renderLayoutFrame(
	root: Component,
	width: number,
	height: number,
	requestRender: () => void,
	reusableOutput?: LayoutRenderCache,
): LayoutFrame {
	const safeWidth = Math.max(1, Math.floor(width));
	const safeHeight = Math.max(1, Math.floor(height));
	const renderCache: LayoutRenderCache = new Map();
	const context: LayoutContext = {
		viewport: { width: safeWidth, height: safeHeight },
		renderCache,
		reusableOutput,
		heightOf: (component, width) => measureHeight(context, component, width),
		requestRender,
		primaryScrollView: undefined,
	};
	const rootBox = layoutComponent(context, root, 0, 0, safeWidth, safeHeight, {
		x: 0,
		y: 0,
		width: safeWidth,
		height: safeHeight,
	});
	// (A loop: Array.from() with a mapping function runs as a generic builtin, on every frame.)
	const lines: string[] = [];
	for (let row = 0; row < safeHeight; row++) lines.push("");
	paintBox(rootBox, lines, safeWidth);
	return {
		root: rootBox,
		width: safeWidth,
		height: safeHeight,
		lines,
		primaryScrollView: context.primaryScrollView,
		renderCache,
	};
}

function containsPoint(rect: LayoutRect, x: number, y: number): boolean {
	return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

/** Return the visual hit path from the deepest component to the layout root. */
export function getLayoutBoxesAt(frame: LayoutFrame, x: number, y: number): LayoutBox[] {
	const result: Array<{ box: LayoutBox; depth: number }> = [];
	const visit = (box: LayoutBox, depth: number): void => {
		if (!containsPoint(box.clip, x, y)) return;
		result.push({ box, depth });
		for (const child of box.children) visit(child, depth + 1);
	};
	visit(frame.root, 0);
	result.sort((a, b) => b.box.layer - a.box.layer || b.depth - a.depth);
	return result.map(({ box }) => box);
}

export function getScrollViewBox(frame: LayoutFrame, scrollView: ScrollView): LayoutBox | undefined {
	const visit = (box: LayoutBox): LayoutBox | undefined => {
		if (box.scrollView === scrollView) return box;
		for (const child of box.children) {
			const match = visit(child);
			if (match) return match;
		}
		return undefined;
	};
	return visit(frame.root);
}

export function getScrollViewsAt(frame: LayoutFrame, x: number, y: number): ScrollView[] {
	const result: Array<{ scrollView: ScrollView; depth: number }> = [];
	const visit = (box: LayoutBox, depth: number): void => {
		if (!containsPoint(box.clip, x, y)) return;
		if (box.scrollView && containsPoint(box.rect, x, y)) result.push({ scrollView: box.scrollView, depth });
		for (const child of box.children) visit(child, depth + 1);
	};
	visit(frame.root, 0);
	result.sort((a, b) => b.depth - a.depth);
	return result.map((entry) => entry.scrollView);
}
