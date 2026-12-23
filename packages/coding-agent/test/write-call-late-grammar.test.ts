// vitest: isolated (relies on which grammars are registered)
import type { TUI } from "@earendil-works/pi-tui";
import { beforeAll, expect, test } from "vitest";
import { writeRenderers } from "../src/core/tools/renderers/write.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { loadAllHighlightLanguages, loadAllHighlightLanguagesOnDemand } from "../src/utils/syntax-highlight.ts";

const tui = { requestRender: () => {} } as unknown as TUI;

function writeRow(lines: number): ToolExecutionComponent {
	const content = "SELECT id FROM items WHERE id = 1;\n".repeat(lines);
	const row = new ToolExecutionComponent("write", "id", { path: "a.sql", content }, {}, writeRenderers, tui, "/");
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
