import assert from "node:assert";
import { describe, it } from "node:test";
import { Text } from "../src/components/text.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

describe("regular screen", () => {
	it("draws a wide character in a terminal too narrow for it", async () => {
		for (const columns of [1, 2, 3, 4]) {
			const terminal = new VirtualTerminal(columns, 4);
			const tui = new TuiMainScreen(terminal);
			const text = new Text("A", 1, 0);
			tui.addChild(text);
			tui.start();
			try {
				tui.renderNow();
				text.setText("\u6f22");
				tui.renderNow();
				tui.renderNow(true);
				await terminal.flush();
				assert.strictEqual(terminal.getViewport().filter((line) => line.trim() !== "").length <= 1, true);
			} finally {
				tui.stop();
			}
		}
	});
});
