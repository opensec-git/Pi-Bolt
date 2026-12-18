/**
 * Presentation for the shell tools.
 *
 * Renderers live apart from the implementation so a process that only displays tool output does not
 * load the execution path or its typebox parameter schema. `bash.ts` spreads these into the shell
 * tool definition, so the tool's public shape is unchanged.
 */

import { Container, Spacer, Text } from "@earendil-works/pi-tui";
import { keyHint } from "../../../modes/interactive/components/keybinding-hints.ts";
import { VisualLinePreview } from "../../../modes/interactive/components/visual-truncate.ts";
import { theme } from "../../../modes/interactive/theme/theme.ts";
import type { ToolDefinition, ToolRenderResultOptions } from "../../extensions/types.ts";
import type { BashToolDetails } from "../bash.ts";
import { getTextOutput, invalidArgText, startToolTimer, str, toolTimerText } from "../render-utils.ts";
import { DEFAULT_MAX_BYTES, formatSize } from "../truncate.ts";
import { declarePlainRenderers } from "./highlighting.ts";

const BASH_PREVIEW_LINES = 5;
export const BASH_UPDATE_THROTTLE_MS = 100;
function formatShellCall(args: { command?: string; timeout?: number } | undefined, prompt: string): string {
	const command = str(args?.command);
	const timeout = args?.timeout as number | undefined;
	const timeoutSuffix = timeout ? theme.fg("muted", ` (timeout ${timeout}s)`) : "";
	const commandDisplay = command === null ? invalidArgText(theme) : command ? command : theme.fg("toolOutput", "...");
	return theme.fg("toolTitle", theme.bold(`${prompt} ${commandDisplay}`)) + timeoutSuffix;
}
class BashResultContainer extends Container {
	lastContent: unknown;
	lastDetails: BashToolDetails | undefined;
	lastExpanded = false;
	lastIsPartial = false;
	lastShowImages = false;
	lastThemeStamp = "";
	lastTimerText: string | undefined;
	timerComponent: Text | undefined;
}

function rebuildBashResultRenderComponent(
	component: BashResultContainer,
	result: {
		content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
		details?: BashToolDetails;
	},
	options: ToolRenderResultOptions,
	showImages: boolean,
	timerText: string | undefined,
): boolean {
	const themeStamp = `${theme.fg("toolOutput", "")}\0${theme.fg("muted", "")}\0${theme.fg("warning", "")}`;
	const bodySame =
		component.lastThemeStamp === themeStamp &&
		component.lastContent === result.content &&
		component.lastDetails === result.details &&
		component.lastExpanded === options.expanded &&
		component.lastIsPartial === options.isPartial &&
		component.lastShowImages === showImages;

	if (bodySame) {
		if (component.lastTimerText === timerText) {
			return false;
		}
		component.lastTimerText = timerText;
		if (timerText) {
			const formatted = `\n${theme.fg("muted", timerText)}`;
			if (component.timerComponent) {
				component.timerComponent.setText(formatted);
			} else {
				const text = new Text(formatted, 0, 0);
				component.timerComponent = text;
				component.addChild(text);
			}
		} else if (component.timerComponent) {
			component.removeChild(component.timerComponent);
			component.timerComponent = undefined;
		}
		return false;
	}

	component.clear();
	component.timerComponent = undefined;
	component.lastContent = result.content;
	component.lastDetails = result.details;
	component.lastExpanded = options.expanded;
	component.lastIsPartial = options.isPartial;
	component.lastShowImages = showImages;
	component.lastThemeStamp = themeStamp;
	component.lastTimerText = timerText;

	let output = getTextOutput(result as any, showImages).trim();
	const truncation = result.details?.truncation;
	const fullOutputPath = result.details?.fullOutputPath;
	const fullOutputError = result.details?.fullOutputError;
	// The model's footer names the file or why it could not be saved; the warning below says the same.
	const footerMarker = fullOutputPath ?? fullOutputError;
	if (!options.isPartial && truncation?.truncated && footerMarker && output.endsWith("]")) {
		const footerStart = output.lastIndexOf("\n\n[");
		if (footerStart !== -1 && output.slice(footerStart).includes(footerMarker)) {
			output = output.slice(0, footerStart).trimEnd();
		}
	}

	if (output) {
		const styleLine = (line: string) => theme.fg("toolOutput", line);
		if (options.expanded) {
			const styledOutput = output.split("\n").map(styleLine).join("\n");
			component.addChild(new Text(`\n${styledOutput}`, 0, 0));
		} else {
			// (Collapsed: only the lines shown are styled and wrapped.)
			component.addChild(new Spacer(1));
			component.addChild(
				new VisualLinePreview({
					kind: "plain",
					text: output,
					styleLine,
					maxVisualLines: BASH_PREVIEW_LINES,
					keep: "end",
					formatHint: (hidden) =>
						theme.fg("muted", `... (${hidden} earlier lines,`) +
						` ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`,
				}),
			);
		}
	}

	if (truncation?.truncated || fullOutputPath || fullOutputError) {
		const warnings: string[] = [];
		if (fullOutputPath) {
			warnings.push(`Full output: ${fullOutputPath}`);
		} else if (fullOutputError) {
			warnings.push(`Could not save the full output: ${fullOutputError}`);
		}
		if (truncation?.truncated) {
			if (truncation.truncatedBy === "lines") {
				warnings.push(`Truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines`);
			} else {
				warnings.push(
					`Truncated: ${truncation.outputLines} lines shown (${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit)`,
				);
			}
		}
		component.addChild(new Text(`\n${theme.fg("warning", `[${warnings.join(". ")}]`)}`, 0, 0));
	}

	if (timerText) {
		const text = new Text(`\n${theme.fg("muted", timerText)}`, 0, 0);
		component.timerComponent = text;
		component.addChild(text);
	}
	return true;
}

/** Shell renderers are shared by bash and powershell, which differ only in the prompt they display. */
export function createShellRenderers(prompt: string): Pick<ToolDefinition<any, any>, "renderCall" | "renderResult"> {
	const renderers: Pick<ToolDefinition<any, any>, "renderCall" | "renderResult"> = {
		renderCall(args, _theme, context) {
			startToolTimer(context);
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(formatShellCall(args as { command?: string; timeout?: number } | undefined, prompt));
			return text;
		},
		renderResult(result, options, _theme, context) {
			const timerText = toolTimerText(context, options.isPartial);
			const component =
				context.lastComponent instanceof BashResultContainer ? context.lastComponent : new BashResultContainer();
			const rebuilt = rebuildBashResultRenderComponent(
				component,
				result as any,
				options,
				context.showImages,
				timerText,
			);
			if (rebuilt) component.invalidate();
			return component;
		},
	};
	declarePlainRenderers(renderers);
	return renderers;
}
