import {
	type Component,
	Loader,
	markReportsChanges,
	markStableRender,
	reportRenderChange,
	type TUI,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import type { WorkingIndicatorOptions } from "../../../core/extensions/index.ts";
import { theme } from "../theme/theme.ts";
import { CountdownTimer } from "./countdown-timer.ts";
import { keyText } from "./keybinding-hints.ts";

export type StatusIndicatorKind = "working" | "retry" | "compaction" | "branchSummary";

export class StatusIndicator extends Loader {
	readonly kind: StatusIndicatorKind;
	/**
	 * renderInBorder() at `borderWidth`, by the loader's text. The editor draws its border on every frame, and the text
	 * cycles through the spinner's frames: each frame's line is wrapped and truncated once, not on every tick.
	 */
	private borderTexts = new Map<string, string>();
	private borderWidth = -1;

	constructor(
		kind: StatusIndicatorKind,
		ui: TUI,
		spinnerColorFn: (str: string) => string,
		messageColorFn: (str: string) => string,
		message: string,
		indicator?: WorkingIndicatorOptions,
	) {
		super(ui, spinnerColorFn, messageColorFn, message, indicator);
		this.kind = kind;
	}

	renderInBorder(width: number): string {
		if (width !== this.borderWidth) {
			this.borderTexts.clear();
			this.borderWidth = width;
		}
		const key = this.getDisplayText();
		let text = this.borderTexts.get(key);
		if (text === undefined) {
			const line = super.render(width + 2)[1] ?? "";
			text = truncateToWidth(line.startsWith(" ") ? line.slice(1).trimEnd() : line.trimEnd(), width, "");
			// (A message that changes, such as a retry's countdown, adds a text a second.)
			if (this.borderTexts.size >= 64) this.borderTexts.clear();
			this.borderTexts.set(key, text);
		}
		return text;
	}

	override invalidate(): void {
		this.borderTexts.clear();
		super.invalidate();
	}

	// (setPaddingX() invalidates.)
	override setCustomBgFn(customBgFn?: (text: string) => string): void {
		this.borderTexts.clear();
		super.setCustomBgFn(customBgFn);
	}

	renderSpinnerInBorder(width: number): string {
		return truncateToWidth(this.getRenderedIndicator(), width, "");
	}

	dispose(): void {
		this.stop();
	}
}

export class WorkingStatusIndicator extends StatusIndicator {
	constructor(ui: TUI, message: string, indicator?: WorkingIndicatorOptions, colorFn?: (text: string) => string) {
		super(
			"working",
			ui,
			colorFn ?? ((text) => theme.fg("accent", text)),
			colorFn ?? ((text) => theme.fg("muted", text)),
			message,
			indicator,
		);
	}
}

export class RetryStatusIndicator extends StatusIndicator {
	private countdown: CountdownTimer | undefined;

	constructor(ui: TUI, attempt: number, maxAttempts: number, delayMs: number) {
		const retryMessage = (seconds: number) =>
			`Retrying (${attempt}/${maxAttempts}) in ${seconds}s... (${keyText("app.interrupt")} to cancel)`;
		super(
			"retry",
			ui,
			(spinner) => theme.fg("warning", spinner),
			(text) => theme.fg("muted", text),
			retryMessage(Math.ceil(delayMs / 1000)),
		);
		this.countdown = new CountdownTimer(
			delayMs,
			ui,
			(seconds) => {
				this.setMessage(retryMessage(seconds));
			},
			() => {
				this.countdown = undefined;
			},
		);
	}

	override dispose(): void {
		this.countdown?.dispose();
		this.countdown = undefined;
		super.dispose();
	}
}

export type CompactionStatusReason = "manual" | "threshold" | "overflow";

export class CompactionStatusIndicator extends StatusIndicator {
	constructor(ui: TUI, reason: CompactionStatusReason, colorFn?: (text: string) => string) {
		const cancelHint = `(${keyText("app.interrupt")} to cancel)`;
		const label =
			reason === "manual"
				? `Compacting context... ${cancelHint}`
				: `${reason === "overflow" ? "Context overflow detected, " : ""}Auto-compacting... ${cancelHint}`;
		super(
			"compaction",
			ui,
			colorFn ?? ((spinner) => theme.fg("accent", spinner)),
			colorFn ?? ((text) => theme.fg("muted", text)),
			label,
		);
	}
}

export class BranchSummaryStatusIndicator extends StatusIndicator {
	constructor(ui: TUI) {
		super(
			"branchSummary",
			ui,
			(spinner) => theme.fg("accent", spinner),
			(text) => theme.fg("muted", text),
			`Summarizing branch... (${keyText("app.interrupt")} to cancel)`,
		);
	}
}

export class IdleStatus implements Component {
	private cachedWidth = -1;
	private cachedLines: string[] = [];

	invalidate(): void {
		this.cachedWidth = -1;
		this.cachedLines = [];
		reportRenderChange(this);
	}

	render(width: number): string[] {
		if (width === this.cachedWidth) return this.cachedLines;
		const emptyLine = " ".repeat(width);
		this.cachedWidth = width;
		this.cachedLines = [emptyLine, emptyLine];
		return this.cachedLines;
	}
}

markStableRender(IdleStatus);
markReportsChanges(IdleStatus);
