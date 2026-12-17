import {
	type Component,
	markReportsChanges,
	markStableRender,
	reportRenderChange,
	setSubtreeReportsChanges,
} from "@earendil-works/pi-tui";
import { theme } from "../theme/theme.ts";

const defaultBorderColor = (str: string) => theme.fg("border", str);

/**
 * Dynamic border component that adjusts to viewport width.
 *
 * Note: When used from extensions loaded via jiti, the global `theme` may be undefined
 * because jiti creates a separate module cache. Always pass an explicit color
 * function when using DynamicBorder in components exported for extension use.
 */
export class DynamicBorder implements Component {
	private color: (str: string) => string;
	private cachedWidth = -1;
	private cachedSample?: string;
	private cachedLines?: string[];
	private colorReported: boolean;

	constructor(color: (str: string) => string = defaultBorderColor) {
		this.color = color;
		this.colorReported = color === defaultBorderColor;
		setSubtreeReportsChanges(this, this.colorReported);
	}

	setColorReported(reported: boolean): void {
		this.colorReported = reported;
		setSubtreeReportsChanges(this, reported);
	}

	invalidate(): void {
		this.cachedWidth = -1;
		this.cachedSample = undefined;
		this.cachedLines = undefined;
		reportRenderChange(this);
	}

	render(width: number): string[] {
		const clampedWidth = Math.max(1, width);
		const sample = this.colorReported ? undefined : this.color("─");
		if (
			this.cachedLines !== undefined &&
			this.cachedWidth === clampedWidth &&
			(this.colorReported || this.cachedSample === sample)
		) {
			return this.cachedLines;
		}
		this.cachedWidth = clampedWidth;
		this.cachedSample = sample;
		this.cachedLines = [this.color("─".repeat(clampedWidth))];
		return this.cachedLines;
	}
}

markStableRender(DynamicBorder);
markReportsChanges(DynamicBorder);
