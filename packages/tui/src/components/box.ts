import {
	type Component,
	dispatchMouseEvent,
	markReportsChanges,
	markStableRender,
	type RenderedChildren,
	renderChildren,
	reportRenderChange,
	reportsChanges,
	setRenderOwner,
	setSubtreeReportsChanges,
	type TuiMouseDispatchResult,
	type TuiMouseEvent,
} from "../tui.ts";
import { applyBackgroundAround, flattenLines, INTERNED_LINE_LENGTH, internLine, visibleWidth } from "../utils.ts";

type RenderCache = {
	childLines: readonly string[];
	width: number;
	lines: string[];
};

/**
 * Box component - a container that applies padding and background to all children
 */
export class Box implements Component {
	private childList: Component[] = [];
	private childrenExposed = false;
	private paddingX: number;
	private paddingY: number;
	private bgFn?: (text: string) => string;

	// Cache for rendered output
	private cache?: RenderCache;
	private rendered?: RenderedChildren;
	private readonly emptyLines: string[] = [];

	constructor(paddingX = 1, paddingY = 1, bgFn?: (text: string) => string) {
		this.paddingX = paddingX;
		this.paddingY = paddingY;
		this.bgFn = bgFn;
	}

	/** The children. Using the array, which may change it, is reported as a change (markReportsChanges()). */
	get children(): Component[] {
		this.childrenExposed = true;
		reportRenderChange(this);
		return this.childList;
	}

	set children(children: Component[]) {
		this.childList = children;
		this.childrenExposed = true;
		reportRenderChange(this);
	}

	/** Read-only view of the children without disabling change reporting. */
	childComponents(): readonly Component[] {
		return this.ownChildren();
	}

	/**
	 * The children, without reporting a use: a subclass that defines `children` as a property of its own (a class field in
	 * JavaScript) has its array read, and is then rendered as one that does not report its changes.
	 */
	private ownChildren(): Component[] {
		return Object.hasOwn(this, "children") ? (this as { children: Component[] }).children : this.childList;
	}

	addChild(component: Component): void {
		this.ownChildren().push(component);
		this.invalidateCache();
	}

	removeChild(component: Component): void {
		const children = this.ownChildren();
		const index = children.indexOf(component);
		if (index !== -1) {
			children.splice(index, 1);
			this.invalidateCache();
		}
	}

	clear(): void {
		if (Object.hasOwn(this, "children")) (this as { children: Component[] }).children = [];
		else this.childList = [];
		this.childrenExposed = false;
		this.invalidateCache();
	}

	/**
	 * Set the background function and paint the lines again, like Text.setCustomBgFn(). A function whose output changes
	 * without being set again, such as one reading the theme, needs invalidate().
	 */
	setBgFn(bgFn?: (text: string) => string): void {
		this.bgFn = bgFn;
		this.cache = undefined;
		reportRenderChange(this);
	}

	/** setBgFn() unless `bgFn` is the function in use, whose output has not changed (or invalidate() follows). */
	replaceBgFn(bgFn?: (text: string) => string): void {
		if (this.bgFn !== bgFn) this.setBgFn(bgFn);
	}

	/** For components that call it: every box takes its background as reported (setBgFn()). Paints the lines again. */
	setBackgroundReported(_reported: boolean): void {
		this.cache = undefined;
		reportRenderChange(this);
	}

	setPaddingX(paddingX: number): void {
		if (this.paddingX === paddingX) return;
		this.paddingX = paddingX;
		this.invalidateCache();
	}

	private invalidateCache(): void {
		this.cache = undefined;
		this.rendered = undefined;
		reportRenderChange(this);
	}

	invalidate(): void {
		this.invalidateCache();
		for (const child of this.ownChildren()) {
			child.invalidate?.();
		}
	}

	/** The side padding at `width`: less than paddingX where that and one column of content would not fit (Text's too). */
	private sidePadding(width: number): number {
		return Math.min(this.paddingX, Math.max(0, Math.floor((width - 1) / 2)));
	}

	handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
		const paddingX = this.sidePadding(event.width);
		const contentWidth = Math.max(1, event.width - paddingX * 2);
		const contentY = event.y - this.paddingY;
		const contentX = event.x - paddingX;
		if (contentY < 0 || contentX < 0 || contentX >= contentWidth) return undefined;

		// The children as last drawn, at their drawn heights.
		const rendered = this.rendered?.width === contentWidth ? this.rendered : undefined;
		const children = rendered?.children ?? this.ownChildren();
		let childY = 0;
		for (let i = 0; i < children.length; i++) {
			const child = children[i]!;
			const childHeight = rendered ? rendered.heights[i]! : child.render(contentWidth).length;
			if (contentY >= childY && contentY < childY + childHeight) {
				return dispatchMouseEvent(child, {
					...event,
					x: contentX,
					y: contentY - childY,
					width: contentWidth,
					height: childHeight,
				});
			}
			childY += childHeight;
		}
		return undefined;
	}

	render(width: number): string[] {
		const children = this.ownChildren();
		if (children.length === 0) {
			setSubtreeReportsChanges(this, !this.childrenExposed && children === this.childList);
			return this.emptyLines;
		}

		const paddingX = this.sidePadding(width);
		const contentWidth = Math.max(1, width - paddingX * 2);

		// Render all children. Keep the child lines unpadded: children usually return the same string
		// objects every frame, so the cache check below is a cheap identity comparison per line.
		// Padding here would create new strings that must be compared character by character.
		const rendered = renderChildren(children, contentWidth, this.rendered);
		this.rendered = rendered;
		// (Told of the children's changes; its own are reported only if theirs all are.)
		let reports = !this.childrenExposed && children === this.childList;
		for (const child of children) {
			setRenderOwner(child, this);
			if (!reportsChanges(child)) reports = false;
		}
		setSubtreeReportsChanges(this, reports);
		const childLines = rendered.lines;

		if (childLines.length === 0) {
			return this.emptyLines;
		}

		// Calling bgFn here to detect a theme change cost a string per box per frame, which added up over the tool rows of
		// a long transcript; theme changes invalidate() instead.
		// What was rendered at this width: still good for the child lines that are the same.
		const cache = this.cache?.width === width ? this.cache : undefined;
		if (cache?.childLines === childLines) {
			return cache.lines;
		}

		// Apply background and padding
		const leftPad = " ".repeat(paddingX);
		const result: string[] = [];
		let reused = cache !== undefined && cache.childLines.length === childLines.length;

		// Top padding
		for (let i = 0; i < this.paddingY; i++) {
			result.push(cache ? cache.lines[i]! : this.applyBg("", width));
		}

		// Content
		let firstChanged = -1;
		for (let i = 0; i < childLines.length; i++) {
			const line = childLines[i]!;
			if (cache !== undefined && i < cache.childLines.length && cache.childLines[i] === line) {
				result.push(cache.lines[this.paddingY + i]!);
			} else {
				if (firstChanged === -1) firstChanged = i;
				reused = false;
				result.push(this.applyBg(leftPad + line, width));
			}
		}

		// Bottom padding
		for (let i = 0; i < this.paddingY; i++) {
			result.push(cache ? cache.lines[cache.lines.length - this.paddingY + i]! : this.applyBg("", width));
		}

		// Every line is what it was: keep the array, so the parent sees this box unchanged.
		if (reused) {
			cache!.childLines = childLines;
			return cache!.lines;
		}

		// Update cache
		flattenLines(result, cache !== undefined && firstChanged >= 0 ? this.paddingY + firstChanged : 0);
		this.cache = { childLines, width, lines: result };

		return result;
	}

	private applyBg(line: string, width: number): string {
		const visLen = visibleWidth(line);
		const padNeeded = Math.max(0, width - visLen);
		const padded = line + " ".repeat(padNeeded);
		// Already padded to width, so apply the background directly instead of measuring the line again.
		const result = this.bgFn ? applyBackgroundAround(padded, this.bgFn) : padded;
		// (Padding and blank lines are drawn alike in every box: one copy of each, internLine().)
		return line.length <= INTERNED_LINE_LENGTH ? internLine(result) : result;
	}
}

markStableRender(Box);
markReportsChanges(Box);
