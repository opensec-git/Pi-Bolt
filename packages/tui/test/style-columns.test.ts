import assert from "node:assert";
import { describe, it } from "node:test";
import { styleColumns } from "../src/utils.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

const COLUMNS = 60;
const mark = (text: string) => `\x1b[4;41m${text}\x1b[24;49m`;

async function cells(line: string): Promise<string[]> {
	const terminal = new VirtualTerminal(COLUMNS, 1);
	terminal.write(line);
	await terminal.flush();
	return terminal.getStyledViewport()[0]!;
}

describe("styleColumns", () => {
	it("styles the ranges and leaves the other cells as they are", async () => {
		const lines = [
			"plain text with words",
			"\x1b[31mred \x1b[1mbold\x1b[22m\x1b[39m \x1b[44mblue ground\x1b[49m \x1b[4munder line\x1b[24m end",
			"wide \u4f60\u597d\u4e16\u754c \x1b[32mgreen \u4f60\u597d\x1b[0m e\u0301 end of it",
			"\x1b[38;5;120;48;5;17mall in one style from start to end\x1b[0m",
		];
		const ranges = [
			{ startCol: 0, endCol: 2 },
			{ startCol: 5, endCol: 9 },
			{ startCol: 9, endCol: 11 },
			{ startCol: 15, endCol: 20 },
			{ startCol: 50, endCol: 55 },
		];
		for (const line of lines) {
			const before = await cells(line);
			const after = await cells(styleColumns(line, ranges, mark));
			const marked = await cells(mark("x"));
			const ground = marked[0]!.split("|")[2];
			for (let col = 0; col < COLUMNS; col++) {
				const inRange = ranges.some(({ startCol, endCol }) => col >= startCol && col < endCol);
				const label = `${JSON.stringify(line)} column ${col}`;
				if (!inRange) assert.strictEqual(after[col], before[col], label);
				// (The text and its color; past the end of the line there is nothing to style.)
				else assert.deepStrictEqual(after[col]!.split("|").slice(0, 2), before[col]!.split("|").slice(0, 2), label);
			}
			assert.strictEqual(after[0]!.split("|")[2], ground);
		}
	});

	it("gives a line in proportion to the line, not to the number of ranges times the styles before them", () => {
		const count = 200;
		const line = "\x1b[32m0\x1b[0m ".repeat(count);
		const ranges = Array.from({ length: count }, (_, index) => ({ startCol: index * 2, endCol: index * 2 + 1 }));
		const styled = styleColumns(line, ranges, mark);
		assert.ok(styled.length < line.length + count * 30, `${styled.length} characters`);
	});
});
