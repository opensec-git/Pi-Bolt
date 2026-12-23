import assert from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import { VStack } from "../src/components/v-stack.ts";
import { type Component, CURSOR_MARKER, type Focusable } from "../src/tui.ts";
import { TuiAltScreen, type TuiAltScreenOptions } from "../src/tui-alt-screen.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

/** Follows whether the hardware cursor is shown. */
class CursorTerminal extends VirtualTerminal {
	cursor = false;
	override write(data: string): void {
		for (const match of data.matchAll(/\x1b\[\?25([hl])/g)) this.cursor = match[1] === "h";
		super.write(data);
	}
	override hideCursor(): void {
		this.cursor = false;
		super.hideCursor();
	}
}

describe("fullscreen", () => {
	let tui: TuiAltScreen;
	let terminal: CursorTerminal;
	let copied: string[];

	const start = (columns: number, rows: number, root?: Component, options: TuiAltScreenOptions = {}) => {
		terminal = new CursorTerminal(columns, rows);
		tui = new TuiAltScreen(terminal, true, undefined, {
			copySelection: async (text) => {
				copied.push(text);
				return true;
			},
			copyOnSelect: false,
			...options,
		});
		if (root) tui.addChild(root);
		tui.start();
		tui.renderNow();
	};
	const selectRow = (row: number, columns: number) => {
		terminal.sendInput(`\x1b[<0;1;${row}M`);
		terminal.sendInput(`\x1b[<32;${columns};${row}M`);
		terminal.sendInput(`\x1b[<0;${columns};${row}m`);
		tui.renderNow();
	};

	beforeEach(() => {
		copied = [];
	});
	afterEach(() => tui.stop());

	it("does not copy other text after a new width moved the selected text", async () => {
		start(20, 8, new Text("alpha beta gamma\nDELTA\nomega", 0, 0));
		selectRow(2, 5);
		await tui.copyActiveSelectionToClipboard();
		terminal.resize(12, 8);
		tui.renderNow();
		await tui.copyActiveSelectionToClipboard();
		assert.deepStrictEqual(copied, ["DELTA"]);
		assert.strictEqual(tui.hasActiveSelection(), false);
	});

	it("keeps the selection when a new width leaves the text where it is", async () => {
		start(20, 8, new Text("alpha beta\nDELTA\nomega", 0, 0));
		selectRow(2, 5);
		terminal.resize(15, 8);
		tui.renderNow();
		await tui.copyActiveSelectionToClipboard();
		assert.deepStrictEqual(copied, ["DELTA"]);
	});

	it("scrolls nothing behind a view that contains its scrolling", () => {
		for (const overscroll of ["contain", "chain"] as const) {
			start(20, 4, undefined, { wheelScrollLines: 3 });
			const inner = new ScrollView(new Text("i1\ni2\ni3\ni4\ni5\ni6", 0, 0), { overscroll });
			const tail = new Text("p1\np2\np3\np4\np5\np6\np7", 0, 0);
			const primary = new ScrollView(new VStack([{ component: inner, basis: 2 }, tail]), { primary: true });
			tui.setLayoutRoot(primary);
			tui.renderNow();
			for (let i = 0; i < 2; i++) {
				terminal.sendInput("\x1b[<65;1;1M");
				tui.renderNow();
			}
			assert.deepStrictEqual([inner.scrollTop, primary.scrollTop], [4, overscroll === "contain" ? 0 : 2]);
			if (overscroll === "contain") tui.stop();
		}
	});

	it("moves one match on for each Enter, also for two before a frame", async () => {
		start(100, 10, { render: () => ["X", "X", "X", "X"], invalidate() {} });
		terminal.sendInput("\x1b[102;6u");
		terminal.sendInput("X");
		tui.renderNow();
		terminal.sendInput("\r");
		terminal.sendInput("\r");
		tui.renderNow();
		await terminal.flush();
		assert.match(terminal.getViewport().join(""), /3\/4/);
	});

	it("shows the cursor again after an overlay that is not visible came and went", () => {
		const editor: Component & Focusable = {
			focused: false,
			render: () => [`text${CURSOR_MARKER}`],
			invalidate() {},
		};
		start(80, 5, editor);
		tui.setFocus(editor);
		tui.renderNow();
		assert.strictEqual(terminal.cursor, true);
		const overlay = tui.showOverlay(new Text("wide", 0, 0), {
			nonCapturing: true,
			visible: (columns) => columns > 100,
		});
		tui.renderNow();
		assert.strictEqual(terminal.cursor, true);
		overlay.hide();
		tui.renderNow();
		assert.strictEqual(terminal.cursor, true);
	});
});
