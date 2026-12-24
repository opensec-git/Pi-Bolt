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

describe("edit with an oldText that overlaps itself in the file", () => {
	const replace = (content: string, oldText: string, newText: string): string =>
		applyEditsToNormalizedContent(content, [{ oldText, newText }], "file.txt").newContent;

	it("is refused where the result depends on which place is replaced", () => {
		expect(() => replace("path/to/to/to/dir\n", "to/to", "x")).toThrow("Found 2 occurrences");
		expect(() => replace("10000\n", "000", "7")).toThrow("Found 2 occurrences");
		expect(() => replace("a    b\n", "   ", "\t")).toThrow("Found 2 occurrences");
	});

	it("is applied where every place gives the same result", () => {
		expect(replace("a\na\na\nb\n", "a\na\n", "a\n")).toBe("a\na\nb\n");
		expect(replace("x\n\n\n\ny\n", "\n\n\n", "\n\n")).toBe("x\n\n\ny\n");
		expect(replace(`${"=".repeat(5000)}\n`, "=".repeat(4000), "=".repeat(3000))).toBe(`${"=".repeat(4000)}\n`);
	});
});

it("adjacent edits that cancel each other are no change", () => {
	const edits = [
		{ oldText: "ab", newText: "a" },
		{ oldText: "c", newText: "bc" },
	];
	expect(() => applyEditsToNormalizedContent("abc\n", edits, "file.txt")).toThrow("No changes made");
	expect(applyEditsToNormalizedContent("abc\n", edits.slice(0, 1), "file.txt").newContent).toBe("ac\n");
});
