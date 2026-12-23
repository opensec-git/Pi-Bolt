import { Container, Text, TuiAltScreen, TuiMainScreen, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { defaultEditorTheme } from "../../tui/test/test-themes.ts";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { createChatViewport } from "../src/modes/interactive/chat-viewport.ts";
import { CustomEditor } from "../src/modes/interactive/components/custom-editor.ts";
import { StatusIndicator } from "../src/modes/interactive/components/status-indicator.ts";

class BorderEditor extends CustomEditor {
	drawTopBorder(width: number, hiddenLineCount = 0): string {
		return this.renderTopBorder(width, hiddenLineCount);
	}
}

describe("CustomEditor status border", () => {
	it("uses the latest status and style with the same geometry", () => {
		const tui = new TuiMainScreen(new VirtualTerminal());
		const editor = new BorderEditor(tui, defaultEditorTheme, new KeybindingsManager(), { embedWorkingStatus: true });
		const indicator = new StatusIndicator(
			"working",
			tui,
			(text) => text,
			(text) => text,
			"",
			{ frames: [] },
		);
		let status = "wait";
		let color = "\x1b[31m";
		indicator.renderInBorder = () => status;
		editor.setWorkingStatusIndicator(indicator);
		editor.borderColor = (text) => `${color + text}\x1b[39m`;

		expect(editor.drawTopBorder(20)).toBe("\x1b[31m── \x1b[39mwait\x1b[31m ────────────\x1b[39m");
		status = "done";
		color = "\x1b[32m";
		expect(editor.drawTopBorder(20)).toBe("\x1b[32m── \x1b[39mdone\x1b[32m ────────────\x1b[39m");
		status = "done!";
		expect(editor.drawTopBorder(20)).toBe("\x1b[32m── \x1b[39mdone!\x1b[32m ───────────\x1b[39m");
		editor.setWorkingStatusIndicator(undefined);
		expect(editor.drawTopBorder(20)).toBe(`\x1b[32m${"─".repeat(20)}\x1b[39m`);
	});

	it("falls back to the current spinner when overflow takes up room", () => {
		const tui = new TuiMainScreen(new VirtualTerminal());
		const editor = new BorderEditor(tui, defaultEditorTheme, new KeybindingsManager(), { embedWorkingStatus: true });
		const indicator = new StatusIndicator(
			"working",
			tui,
			(text) => text,
			(text) => text,
			"",
			{ frames: [] },
		);
		indicator.renderInBorder = () => "waiting for upstream";
		let spinner = "s";
		indicator.renderSpinnerInBorder = () => spinner;
		editor.setWorkingStatusIndicator(indicator);
		editor.borderColor = (text) => text;

		const border = editor.drawTopBorder(40, 7);
		expect(border).toContain("── s ");
		expect(border).toContain(" ↑ 7 more ");
		expect(visibleWidth(border)).toBe(40);
		spinner = "t";
		expect(editor.drawTopBorder(8, 7)).toBe("── t ───");
		expect(editor.drawTopBorder(4)).toBe("───t");
	});

	it("draws the spinner's steps in the input dock without a frame", async () => {
		vi.useFakeTimers();
		const terminal = new VirtualTerminal(60, 12);
		const tui = new TuiAltScreen(terminal);
		const editor = new CustomEditor(tui, defaultEditorTheme, new KeybindingsManager(), { embedWorkingStatus: true });
		const indicator = new StatusIndicator(
			"working",
			tui,
			(text) => `\x1b[33m${text}\x1b[39m`,
			(text) => `\x1b[2m${text}\x1b[22m`,
			"Working...",
			{ frames: ["\x1b[33ma\x1b[39m", "\x1b[33mb\x1b[39m"], intervalMs: 80 },
		);
		try {
			editor.setWorkingStatusIndicator(indicator);
			const dock = new Container();
			dock.addChild(editor);
			tui.setLayoutRoot(
				createChatViewport({
					document: new Text("hello", 0, 0),
					pendingMessages: new Container(),
					status: new Container(),
					editor: dock,
					footer: new Text("footer", 0, 0),
				}).root,
			);
			tui.setFocus(editor);
			tui.start();
			tui.renderNow();
			vi.advanceTimersByTime(79);
			const border = () => tui.getScreenLines().find((line) => line.includes("Working..."));
			const first = border();
			const steps = vi.spyOn(tui, "replaceDrawnText");
			const writes = vi.spyOn(terminal, "write");
			vi.advanceTimersByTime(81);
			expect(steps.mock.results.map((result) => result.value)).toEqual([true, true]);
			expect(writes).toHaveBeenCalledTimes(2);
			expect(border()).toBe(first);
		} finally {
			indicator.dispose();
			tui.stop();
			vi.useRealTimers();
		}
	});
});
