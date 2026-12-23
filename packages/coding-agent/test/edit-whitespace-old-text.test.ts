import { describe, expect, it } from "vitest";
import { applyEditsToNormalizedContent, fuzzyFindText } from "../src/core/tools/edit-diff.ts";

const edit = (content: string, ...oldTexts: string[]): string =>
	applyEditsToNormalizedContent(
		content,
		oldTexts.map((oldText, index) => ({ oldText, newText: `<${index}>` })),
		"file.txt",
	).newContent;

describe("edit with an oldText of only whitespace (earendil-works/pi#13131)", () => {
	it("reports it as missing instead of inserting at the start of the file", () => {
		expect(() => edit("a\n", "   ")).toThrow("Could not find the exact text");
		expect(() => edit("a", "\t")).toThrow("Could not find the exact text");
		expect(() => edit("", " ")).toThrow("Could not find the exact text");
		expect(() => edit("“a”\nb\n", '"a"', "   ")).toThrow("Could not find edits[1]");
		expect(fuzzyFindText("a\n", "   ").found).toBe(false);
	});

	it("replaces its one exact occurrence, and counts exact ones", () => {
		expect(edit("a   b\n", "   ")).toBe("a<0>b\n");
		expect(edit("a   \nb\n", "   ")).toBe("a<0>\nb\n");
		expect(() => edit("a   b   c\n", "   ")).toThrow("Found 2 occurrences");
	});
});
