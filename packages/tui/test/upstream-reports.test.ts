import assert from "node:assert";
import { describe, it } from "node:test";
import { CombinedAutocompleteProvider } from "../src/autocomplete.ts";
import { Box } from "../src/components/box.ts";
import { Markdown } from "../src/components/markdown.ts";
import { MouseRegion } from "../src/components/mouse-region.ts";
import { Text } from "../src/components/text.ts";
import { TruncatedText } from "../src/components/truncated-text.ts";
import type { Component } from "../src/tui.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { stripTerminalSequences, visibleWidth, wrapTextWithAnsi } from "../src/utils.ts";
import { defaultMarkdownTheme } from "./test-themes.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

describe("faults reported to upstream", () => {
	it("a component without invalidate() inside a MouseRegion (earendil-works/pi#13029)", () => {
		const rowsObject = { render: () => ["ok"] } as unknown as Component;
		assert.doesNotThrow(() => new MouseRegion(rowsObject, () => undefined).invalidate());
	});

	it("an autocomplete item without a label (earendil-works/pi#13362)", () => {
		const provider = new CombinedAutocompleteProvider([], "/tmp");
		const item = { value: "on" } as { value: string; label: string };
		assert.deepStrictEqual(provider.applyCompletion(["/cmd o"], 0, 6, item, "o"), {
			lines: ["/cmd on"],
			cursorLine: 0,
			cursorCol: 7,
		});
	});

	it("a box still has setBackgroundReported() for components that call it", () => {
		let mark = "a";
		const box = new Box(0, 0, (text) => `${mark}${text}`);
		box.addChild(new Text("x", 0, 0));
		box.setBackgroundReported(true);
		assert.match(box.render(5)[0]!, /^ax/);
		mark = "b";
		box.setBackgroundReported(true);
		assert.match(box.render(5)[0]!, /^bx/);
	});

	it("no component is wider than a terminal too narrow for its padding (earendil-works/pi#13144)", () => {
		const box = new Box(2, 1);
		box.addChild(new Text("hello", 0, 0));
		const components = [
			box,
			new Markdown("hello\n\n```\ncode\n```", 2, 1, defaultMarkdownTheme),
			new TruncatedText("hello", 2, 1),
		];
		for (let width = 1; width <= 7; width++) {
			for (const component of components) {
				for (const line of component.render(width)) {
					assert.ok(
						visibleWidth(line) <= width,
						`${component.constructor.name} at ${width}: ${JSON.stringify(line)}`,
					);
				}
			}
		}
	});

	it("inverse text that wraps ends at the line's end (earendil-works/pi#13150)", () => {
		assert.deepStrictEqual(wrapTextWithAnsi("\x1b[31mhello \x1b[7mworld foo\x1b[27m bar\x1b[39m", 12), [
			"\x1b[31mhello \x1b[7mworld\x1b[27m",
			"\x1b[7;31mfoo\x1b[27m bar\x1b[39m",
		]);
	});

	it("a squeezed table keeps two columns for a two-column character (earendil-works/pi#13039)", () => {
		const table = "| Flag | 值 |\n| --- | --- |\n| ENABLE_EXPERIMENTAL_FEATURE | 否 |\n| X | 是 |";
		const rows = new Markdown(table, 1, 0, defaultMarkdownTheme).render(32).map((row) => stripTerminalSequences(row));
		assert.ok(
			rows.some((row) => /│ X +│ 是 │/.test(row)),
			rows.join("\n"),
		);
		for (const row of rows) assert.strictEqual(visibleWidth(row.trimEnd()), 31, rows.join("\n"));
	});

	it("a selection stops scrolling when a component takes the release (earendil-works/pi#13357)", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.setCopyOnSelect(false);
		const rows = (count: number) => new Text(Array(count).fill("row").join("\n"), 0, 0);
		tui.addChild(new MouseRegion(rows(40), (event) => (event.type === "release" ? { handled: true } : undefined)));
		tui.addChild(rows(4));
		tui.start();
		try {
			tui.renderNow();
			const start = tui.viewportTop;
			terminal.sendInput("\x1b[<0;1;3M");
			terminal.sendInput("\x1b[<32;1;1M");
			await new Promise((resolve) => setTimeout(resolve, 175));
			terminal.sendInput("\x1b[<0;1;1m");
			const released = tui.viewportTop;
			assert.ok(released < start, "the drag scrolled");
			await new Promise((resolve) => setTimeout(resolve, 175));
			assert.strictEqual(tui.viewportTop, released);
		} finally {
			tui.stop();
		}
	});

	it("pointer motion reported with a wheel button does not scroll (earendil-works/pi#13377)", () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		const types: string[] = [];
		tui.addChild(
			new MouseRegion(new Text(Array(40).fill("row").join("\n"), 0, 0), (event) => {
				types.push(event.type);
				return undefined;
			}),
		);
		tui.start();
		try {
			tui.renderNow();
			terminal.sendInput("\x1b[<64;1;2M");
			tui.renderNow();
			const scrolled = tui.viewportTop;
			for (const x of [2, 3, 4]) terminal.sendInput(`\x1b[<96;${x};2M`);
			terminal.sendInput('\x1b[M\x80!"');
			tui.renderNow();
			assert.strictEqual(tui.viewportTop, scrolled);
			assert.deepStrictEqual(types, ["wheel", "move", "move", "move"]);
		} finally {
			tui.stop();
		}
	});
});
