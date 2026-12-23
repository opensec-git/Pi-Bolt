import { markReportsChanges, markStableRender, type TUI } from "../tui.ts";
import { Text } from "./text.ts";

export interface LoaderIndicatorOptions {
	/** Animation frames. Use an empty array to hide the indicator. */
	frames?: string[];
	/** Frame interval in milliseconds for animated indicators. */
	intervalMs?: number;
}

const DEFAULT_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const DEFAULT_INTERVAL_MS = 80;
/**
 * How long the frame for an animation step may wait for a frame drawn for something else (TUI.requestRenderWithin()): while a
 * reply streams in, frames are drawn every few dozen milliseconds, and a step drawn by one of them needs no frame of its own.
 * Shorter than a step, so that each is drawn.
 */
const STEP_FRAME_DELAY_MS = 40;

/**
 * Loader component that updates with an optional spinning animation.
 */
export class Loader extends Text {
	private frames = [...DEFAULT_FRAMES];
	private intervalMs = DEFAULT_INTERVAL_MS;
	private currentFrame = 0;
	private intervalId: NodeJS.Timeout | null = null;
	private ui: TUI | null = null;
	private renderIndicatorVerbatim = false;
	private spinnerColorFn: (str: string) => string;
	private messageColorFn: (str: string) => string;
	private message: string = "Loading...";
	/** The text last set: the indicator and the message, as drawn. */
	private displayText = "";
	/** The indicator `displayText` starts with. */
	private displayedIndicator = "";
	private cachedSuperLines?: readonly string[];
	private cachedLoaderLines?: string[];
	private cachedFrameTexts?: string[];
	private cachedRenderedFrames?: (string[] | undefined)[];
	private cachedRenderedWidth = -1;
	private cachedRenderedKey?: {
		message: string;
		spinnerColorFn: (str: string) => string;
		messageColorFn: (str: string) => string;
		renderIndicatorVerbatim: boolean;
		frames: string[];
	};
	private settingFromUpdateDisplay = false;
	private cachedFrameKey?: {
		message: string;
		spinnerColorFn: (str: string) => string;
		messageColorFn: (str: string) => string;
		renderIndicatorVerbatim: boolean;
		frames: string[];
	};

	constructor(
		ui: TUI,
		spinnerColorFn: (str: string) => string,
		messageColorFn: (str: string) => string,
		message: string = "Loading...",
		indicator?: LoaderIndicatorOptions,
	) {
		super("", 1, 0);
		this.ui = ui;
		this.spinnerColorFn = spinnerColorFn;
		this.messageColorFn = messageColorFn;
		this.message = message;
		this.setIndicator(indicator);
	}

	render(width: number): string[] {
		const key = this.cachedFrameKey;
		if (key !== undefined && this.cachedRenderedKey === key && this.cachedRenderedWidth === width) {
			const cached = this.cachedRenderedFrames?.[this.currentFrame];
			if (cached !== undefined) {
				return cached;
			}
		}
		const superLines = super.render(width);
		if (superLines === this.cachedSuperLines && this.cachedLoaderLines !== undefined) {
			return this.cachedLoaderLines;
		}
		this.cachedSuperLines = superLines;
		this.cachedLoaderLines = ["", ...superLines];
		if (key !== undefined) {
			if (this.cachedRenderedKey !== key || this.cachedRenderedWidth !== width || !this.cachedRenderedFrames) {
				this.cachedRenderedKey = key;
				this.cachedRenderedWidth = width;
				this.cachedRenderedFrames = new Array(this.frames.length);
			}
			this.cachedRenderedFrames[this.currentFrame] = this.cachedLoaderLines;
		}
		return this.cachedLoaderLines;
	}

	start(): void {
		this.updateDisplay();
		this.restartAnimation();
	}

	stop(): void {
		if (this.intervalId) {
			clearInterval(this.intervalId);
			this.intervalId = null;
		}
	}

	override setCustomBgFn(customBgFn?: (text: string) => string): void {
		this.cachedRenderedFrames = undefined;
		this.cachedRenderedKey = undefined;
		super.setCustomBgFn(customBgFn);
	}

	override setText(text: string): void {
		this.displayText = text;
		if (!this.settingFromUpdateDisplay) {
			this.cachedFrameKey = undefined;
			this.cachedRenderedKey = undefined;
			this.cachedRenderedFrames = undefined;
		}
		super.setText(text);
	}

	/** The text the loader draws (the indicator and the message): what its lines are made of, apart from the width. */
	protected getDisplayText(): string {
		return this.displayText;
	}

	setMessage(message: string): void {
		this.message = message;
		this.updateDisplay();
	}

	override invalidate(): void {
		this.cachedFrameTexts = undefined;
		this.cachedFrameKey = undefined;
		this.cachedRenderedFrames = undefined;
		this.cachedRenderedKey = undefined;
		super.invalidate();
		this.updateDisplay();
	}

	setIndicator(indicator?: LoaderIndicatorOptions): void {
		this.renderIndicatorVerbatim = indicator !== undefined;
		this.frames = indicator?.frames !== undefined ? [...indicator.frames] : [...DEFAULT_FRAMES];
		this.intervalMs = indicator?.intervalMs && indicator.intervalMs > 0 ? indicator.intervalMs : DEFAULT_INTERVAL_MS;
		this.currentFrame = 0;
		this.start();
	}

	private restartAnimation(): void {
		this.stop();
		if (this.frames.length <= 1) {
			return;
		}
		this.intervalId = setInterval(() => {
			this.currentFrame = (this.currentFrame + 1) % this.frames.length;
			this.updateDisplay(Math.min(STEP_FRAME_DELAY_MS, this.intervalMs / 2));
		}, this.intervalMs);
	}

	protected getRenderedIndicator(): string {
		const frame = this.frames[this.currentFrame] ?? "";
		return this.renderIndicatorVerbatim ? frame : this.spinnerColorFn(frame);
	}

	/** Sets the text and asks for a frame: at once, or within `frameDelayMs` (an animation step). */
	private updateDisplay(frameDelayMs?: number): void {
		const canCacheFrames = this.getRenderedIndicator === Loader.prototype.getRenderedIndicator;
		const previousText = this.displayText;
		const previousIndicator = this.displayedIndicator;
		let text: string;
		if (canCacheFrames) {
			const key = this.cachedFrameKey;
			if (
				!this.cachedFrameTexts ||
				!key ||
				key.message !== this.message ||
				key.spinnerColorFn !== this.spinnerColorFn ||
				key.messageColorFn !== this.messageColorFn ||
				key.renderIndicatorVerbatim !== this.renderIndicatorVerbatim ||
				key.frames !== this.frames
			) {
				this.cachedFrameTexts = new Array(this.frames.length);
				this.cachedFrameKey = {
					message: this.message,
					spinnerColorFn: this.spinnerColorFn,
					messageColorFn: this.messageColorFn,
					renderIndicatorVerbatim: this.renderIndicatorVerbatim,
					frames: this.frames,
				};
			}
			const cachedText = this.cachedFrameTexts[this.currentFrame];
			if (cachedText !== undefined) {
				text = cachedText;
			} else {
				const renderedFrame = this.getRenderedIndicator();
				const indicator = renderedFrame.length > 0 ? `${renderedFrame} ` : "";
				text = `${indicator}${this.messageColorFn(this.message)}`;
				this.cachedFrameTexts[this.currentFrame] = text;
			}
		} else {
			this.cachedFrameTexts = undefined;
			this.cachedFrameKey = undefined;
			this.cachedRenderedFrames = undefined;
			this.cachedRenderedKey = undefined;
			const renderedFrame = this.getRenderedIndicator();
			const indicator = renderedFrame.length > 0 ? `${renderedFrame} ` : "";
			text = `${indicator}${this.messageColorFn(this.message)}`;
		}
		this.settingFromUpdateDisplay = true;
		try {
			this.setText(text);
		} finally {
			this.settingFromUpdateDisplay = false;
		}
		this.displayedIndicator = canCacheFrames ? this.getRenderedIndicator() : "";
		if (!this.ui) return;
		if (
			frameDelayMs !== undefined &&
			previousIndicator !== "" &&
			this.displayedIndicator !== "" &&
			this.ui.replaceDrawnText?.(previousText, previousIndicator, this.displayedIndicator, this)
		) {
			return;
		}
		if (frameDelayMs !== undefined && this.ui.requestRenderWithin) this.ui.requestRenderWithin(frameDelayMs);
		else this.ui.requestRender();
	}
}

markStableRender(Loader);
markReportsChanges(Loader);
