/**
 * Component for displaying bash command execution with streaming output.
 */

import {
	Container,
	Loader,
	markReportsChanges,
	markStableRender,
	reportRenderChange,
	Spacer,
	Text,
	type TUI,
} from "@earendil-works/pi-tui";
import { bashTruncationNote } from "../../../core/messages.ts";
import {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	type TruncationResult,
	truncateTail,
} from "../../../core/tools/truncate.ts";
import { stripAnsi } from "../../../utils/ansi.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint, keyText } from "./keybinding-hints.ts";
import { truncateToVisualLines } from "./visual-truncate.ts";

// Preview line limit when not expanded (matches tool execution behavior)
const PREVIEW_LINES = 20;
/**
 * Output characters kept for display. Every character is at least one UTF-8 byte, so this tail holds more than the
 * DEFAULT_MAX_BYTES that the context truncation below keeps, and truncating it gives the same result as truncating
 * the whole output.
 */
const RETAINED_OUTPUT_CHARS = DEFAULT_MAX_BYTES * 2;

class BashPreviewBlock {
	private cachedWidth: number | undefined;
	private cachedLines: readonly string[] | undefined;
	private styledInput: string;
	private outputPad: number;
	private hint: string | undefined;

	/** `hint` is shown below when the rows of the wrapped text do not all fit in the preview. */
	constructor(styledInput: string, outputPad: number, hint?: string) {
		this.styledInput = styledInput;
		this.outputPad = outputPad;
		this.hint = hint;
	}

	render(width: number): readonly string[] {
		if (this.cachedLines === undefined || this.cachedWidth !== width) {
			const result = truncateToVisualLines(this.styledInput, PREVIEW_LINES, width, this.outputPad);
			// (The first row is empty: skipping only that hides nothing.)
			this.cachedLines =
				this.hint !== undefined && result.skippedCount > 1
					? [...result.visualLines, ...new Text(`\n${this.hint}`, this.outputPad, 0).render(width)]
					: result.visualLines;
			this.cachedWidth = width;
		}
		return this.cachedLines;
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
		reportRenderChange(this);
	}
}
markStableRender(BashPreviewBlock);
markReportsChanges(BashPreviewBlock);

/**
 * The last `maxLines` lines of `text` (bounded by `maxBytes`) as truncateTail() leaves them, without splitting all of it:
 * a line feed at the end is an empty line, except in a text that truncateTail() cuts, so completing the command does not
 * move the rows.
 */
function tailPreviewLines(text: string, maxLines: number, maxBytes: number): string[] {
	if (!text) return [];
	const end = text.length > maxBytes && text.endsWith("\n") ? text.length - 1 : text.length;
	let start = end;
	let lineEnd = end;
	for (let found = 0; found < maxLines; found++) {
		const newline = lineEnd === 0 ? -1 : text.lastIndexOf("\n", lineEnd - 1);
		if (found > 0 && end - newline - 1 > maxBytes) break;
		start = newline + 1;
		if (newline === -1) break;
		lineEnd = newline;
	}
	return text.slice(start, end).split("\n");
}

export class BashExecutionComponent extends Container {
	private command: string;
	/** The end of the output, at most 2 * RETAINED_OUTPUT_CHARS characters. */
	private output = "";
	/** Whether the start of the output was dropped from `output`. */
	private outputDropped = false;
	/** Output arrived since the content was last rebuilt; it is rebuilt on the next render. */
	private displayDirty = false;
	private status: "running" | "complete" | "cancelled" | "error" = "running";
	private exitCode: number | undefined = undefined;
	private loader: Loader;
	private truncationResult?: TruncationResult;
	private fullOutputPath?: string;
	private fullOutputError?: string;
	private expanded = false;
	/** The rows between the borders: the command, its output and the status (updateDisplay()). */
	private content: Container;
	/** `dim` marks `!!` commands, whose output is excluded from the model context. */
	private readonly colorKey: "dim" | "bashMode";
	private outputPad: number;

	constructor(command: string, ui: TUI, excludeFromContext = false, outputPad = 1) {
		super();
		this.command = command;
		this.colorKey = excludeFromContext ? "dim" : "bashMode";
		this.outputPad = outputPad;
		const borderColor = (str: string) => theme.fg(this.colorKey, str);

		// Add spacer
		this.addChild(new Spacer(1));

		// Top border
		const topBorder = new DynamicBorder(borderColor);
		topBorder.setColorReported(true);
		this.addChild(topBorder);

		// Content container (holds dynamic content between borders)
		this.content = new Container();
		this.addChild(this.content);

		this.loader = new Loader(
			ui,
			(spinner) => theme.fg(this.colorKey, spinner),
			(text) => theme.fg("muted", text),
			`Running... (${keyText("app.interrupt")} to cancel)`, // Plain text for loader
		);

		// Bottom border
		const bottomBorder = new DynamicBorder(borderColor);
		bottomBorder.setColorReported(true);
		this.addChild(bottomBorder);

		this.updateDisplay();
	}

	/**
	 * Set whether the output is expanded (shows full output) or collapsed (preview only).
	 */
	setExpanded(expanded: boolean): void {
		if (this.expanded === expanded) return;
		this.expanded = expanded;
		this.updateDisplay();
	}

	setOutputPad(outputPad: number): void {
		if (this.outputPad === outputPad) return;
		this.outputPad = outputPad;
		this.updateDisplay();
	}

	override invalidate(): void {
		super.invalidate();
		this.updateDisplay();
	}

	appendOutput(chunk: string): void {
		// Strip ANSI codes and normalize line endings
		// Note: binary data is already sanitized in tui-renderer.ts executeBashCommand
		const clean = stripAnsi(chunk).replace(/\r\n/g, "\n").replace(/\r/g, "\n");

		// Keep only the tail that can be shown: rebuilding the display from all output on every chunk makes a command
		// printing N bytes cost O(N^2), and holding all of it keeps the whole output in memory.
		this.output += clean;
		if (this.output.length > RETAINED_OUTPUT_CHARS * 2) {
			this.output = this.output.slice(-RETAINED_OUTPUT_CHARS);
			this.outputDropped = true;
		}

		// Many chunks can arrive between two frames; rebuild once per frame.
		this.displayDirty = true;
		reportRenderChange(this);
	}

	override renderShared(width: number): string[] {
		if (this.displayDirty) this.updateDisplay();
		return super.renderShared(width);
	}

	/**
	 * The rows between the borders, with all output received so far, as upstream Pi builds them in appendOutput(): rebuilt
	 * now if output arrived since the last render. For extensions that read or restyle the rows (#339).
	 */
	get contentContainer(): Container {
		if (this.displayDirty) this.updateDisplay();
		return this.content;
	}

	/**
	 * As upstream, which mounts its container once and fills whatever the field holds: the next updates fill `container`,
	 * and the row keeps drawing the container mounted at construction, with what it held last.
	 */
	set contentContainer(container: Container) {
		// (Upstream filled the mounted container with the output received so far: so does this, first.)
		if (this.displayDirty) this.updateDisplay();
		this.content = container;
	}

	setComplete(
		exitCode: number | undefined,
		cancelled: boolean,
		truncationResult?: TruncationResult,
		fullOutputPath?: string,
		fullOutputError?: string,
	): void {
		this.exitCode = exitCode;
		this.status = cancelled
			? "cancelled"
			: exitCode !== 0 && exitCode !== undefined && exitCode !== null
				? "error"
				: "complete";
		this.truncationResult = truncationResult;
		this.fullOutputPath = fullOutputPath;
		this.fullOutputError = fullOutputError;

		// Stop loader
		this.loader.stop();

		this.updateDisplay();
	}

	private updateDisplay(): void {
		this.displayDirty = false;
		reportRenderChange(this);

		let availableLines: string[];
		let previewLogicalLines: string[];
		let hiddenLineCount = 0;
		let contextTruncated = false;

		if (this.status === "running" && !this.expanded) {
			// While streaming collapsed, only inspect the last PREVIEW_LINES instead of truncating 200KB every frame.
			previewLogicalLines = tailPreviewLines(this.output, PREVIEW_LINES, DEFAULT_MAX_BYTES);
			availableLines = previewLogicalLines;
		} else {
			// Apply truncation for LLM context limits (same limits as bash tool)
			const contextTruncation = truncateTail(this.output, {
				maxLines: DEFAULT_MAX_LINES,
				maxBytes: DEFAULT_MAX_BYTES,
			});
			contextTruncated = contextTruncation.truncated;

			// Get the lines to potentially display (after context truncation)
			availableLines = contextTruncation.content ? contextTruncation.content.split("\n") : [];

			// Apply preview truncation based on expanded state
			previewLogicalLines = availableLines.slice(-PREVIEW_LINES);
			hiddenLineCount = availableLines.length - previewLogicalLines.length;
		}

		// Rebuild content container
		this.content.clear();

		// Command header
		const header = new Text(theme.fg(this.colorKey, theme.bold(`$ ${this.command}`)), this.outputPad, 0);
		this.content.addChild(header);

		// Output
		if (availableLines.length > 0) {
			if (this.expanded) {
				// Show all lines
				const displayText = availableLines.map((line) => theme.fg("muted", line)).join("\n");
				this.content.addChild(new Text(`\n${displayText}`, this.outputPad, 0));
			} else {
				// Use shared visual truncation utility with width-aware caching
				const styledOutput = previewLogicalLines.map((line) => theme.fg("muted", line)).join("\n");
				const hint =
					this.status === "running" || hiddenLineCount > 0
						? undefined
						: `${theme.fg("muted", "... start of the output hidden (")}${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
				this.content.addChild(new BashPreviewBlock(`\n${styledOutput}`, this.outputPad, hint));
			}
		}

		// Loader or status
		if (this.status === "running") {
			this.content.addChild(this.loader);
		} else {
			const statusParts: string[] = [];

			// Show how many lines are hidden (collapsed preview)
			if (hiddenLineCount > 0) {
				if (this.expanded) {
					statusParts.push(
						`${theme.fg("muted", "(")}${keyHint("app.tools.expand", "to collapse")}${theme.fg("muted", ")")}`,
					);
				} else {
					statusParts.push(
						`${theme.fg("muted", `... ${hiddenLineCount} more lines (`)}${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`,
					);
				}
			}

			if (this.status === "cancelled") {
				statusParts.push(theme.fg("warning", "(cancelled)"));
			} else if (this.status === "error") {
				statusParts.push(theme.fg("error", `(exit ${this.exitCode})`));
			}

			// Add truncation warning (context truncation, not preview truncation)
			const wasTruncated = this.truncationResult?.truncated || contextTruncated || this.outputDropped;
			if (wasTruncated) {
				statusParts.push(
					theme.fg(
						"warning",
						bashTruncationNote({ fullOutputPath: this.fullOutputPath, fullOutputError: this.fullOutputError }),
					),
				);
			}

			if (statusParts.length > 0) {
				this.content.addChild(new Text(`\n${statusParts.join("\n")}`, this.outputPad, 0));
			}
		}
	}

	/**
	 * Get the output for creating BashExecutionMessage: its last 2 * RETAINED_OUTPUT_CHARS characters at most.
	 */
	getOutput(): string {
		return this.output;
	}

	/**
	 * Get the command that was executed.
	 */
	getCommand(): string {
		return this.command;
	}
}
markReportsChanges(BashExecutionComponent);
