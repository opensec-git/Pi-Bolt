// vitest: isolated (relies on which grammars are registered)
import { stripTerminalSequences, type TUI } from "@earendil-works/pi-tui";
import { beforeAll, expect, test } from "vitest";
import { writeRenderers } from "../src/core/tools/renderers/write.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { loadAllHighlightLanguages, loadAllHighlightLanguagesOnDemand } from "../src/utils/syntax-highlight.ts";

const tui = { requestRender: () => {} } as unknown as TUI;

function writeRow(lines: number): ToolExecutionComponent {
	return writeCall("a.sql", "SELECT id FROM items WHERE id = 1;\n".repeat(lines));
}

function writeCall(path: string, content: string): ToolExecutionComponent {
	const row = new ToolExecutionComponent("write", "id", { path, content }, {}, writeRenderers, tui, "/");
	row.setArgsComplete();
	row.markExecutionStarted();
	row.updateResult({ content: [], isError: false });
	return row;
}

beforeAll(() => {
	initTheme("dark");
});

test("a collapsed write call drawn before its grammar was there looks like a new one once it is", async () => {
	loadAllHighlightLanguagesOnDemand(() => {});
	const rows = [10, 25].map((lines) => {
		const row = writeRow(lines);
		return { lines, row, before: row.render(100).join("\n") };
	});
	await loadAllHighlightLanguages();
	for (const { lines, row, before } of rows) {
		row.invalidate();
		const after = row.render(100).join("\n");
		expect(after).not.toBe(before);
		expect(after).toBe(writeRow(lines).render(100).join("\n"));
	}
});

test.each(["a.json", "a.txt"])("a collapsed write of a file that is one long line stays short: %s", (path) => {
	const line = JSON.stringify(Array.from({ length: 4000 }, (_, i) => ({ id: i, name: `item ${i}` })));
	for (const content of [line, `${line}\n${"[]\n".repeat(30)}`]) {
		const row = writeCall(path, content);
		const collapsed = row.render(100);
		expect(collapsed.length).toBeLessThan(45);
		expect(collapsed.map(stripTerminalSequences).join(" ").replace(/\s+/g, " ")).toMatch(
			new RegExp(`\\(${line.length - 2000} more characters, .*to expand\\)`),
		);

		row.setExpanded(true);
		expect(row.render(100).length).toBeGreaterThan(line.length / 100);
	}
	// A long paragraph is shown whole.
	const paragraph = `${"word ".repeat(300)}end`;
	expect(stripTerminalSequences(writeCall("a.md", paragraph).render(100).join(" "))).not.toContain("more characters");
});
