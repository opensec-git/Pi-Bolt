import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEditTool } from "../src/core/tools/edit.ts";
import { computeEditsDiff } from "../src/core/tools/edit-diff.ts";
import { createReadTool } from "../src/core/tools/read.ts";

const REFUSAL =
	"It is not valid UTF-8 (for example UTF-16, or a legacy encoding such as Windows-1252 or GBK). The edit tool only writes UTF-8, so editing it would corrupt it. The file was left unchanged. To change it, use a shell command that keeps its encoding.";

describe("edit tool with files that are not UTF-8", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-edit-non-utf8-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	// earendil-works/pi#10349, #5797
	it("refuses legacy encodings and UTF-16 and leaves the file unchanged", async () => {
		const utf16le = Buffer.from("\uFEFFTIMEOUT = 30\n", "utf16le");
		const files = {
			"windows-1252.cpp": Buffer.from("// \xe4\xf6\xdf\nTIMEOUT = 30\n", "latin1"),
			"gbk.py": Buffer.from([0x23, 0x20, 0xc5, 0xe4, 0xd6, 0xc3, 0x0a, ...Buffer.from("TIMEOUT = 30\n")]),
			"utf16le.txt": utf16le,
			"utf16be.txt": Buffer.from(utf16le).swap16(),
		};
		const tool = createEditTool(dir);
		for (const [name, bytes] of Object.entries(files)) {
			const path = join(dir, name);
			writeFileSync(path, bytes);
			const edits = [{ oldText: "TIMEOUT = 30", newText: "TIMEOUT = 60" }];

			await expect(tool.execute("edit-non-utf8", { path, edits }), name).rejects.toThrow(
				`Could not edit file: ${path}. ${REFUSAL}`,
			);
			expect(readFileSync(path).equals(bytes), name).toBe(true);
			expect(await computeEditsDiff(path, edits, dir), name).toEqual({
				error: `Could not edit file: ${path}. ${REFUSAL}`,
			});
		}
	});

	it("still edits UTF-8 files with a byte order mark or a replacement character of their own", async () => {
		const path = join(dir, "bom.txt");
		writeFileSync(path, "\uFEFFcaf\u00e9 \ufffd\nTIMEOUT = 30\n");

		await createEditTool(dir).execute("edit-utf8", {
			path,
			edits: [{ oldText: "TIMEOUT = 30", newText: "TIMEOUT = 60" }],
		});

		expect(readFileSync(path, "utf-8")).toBe("\uFEFFcaf\u00e9 \ufffd\nTIMEOUT = 60\n");
	});

	it.each([
		["\n", "keeps"],
		["\r\n", "keeps"],
		["\n", "omits"],
	])(
		"edits a first line copied with its byte order mark (line end %j, the new text %s the mark)",
		async (eol, mark) => {
			const path = join(dir, "marks.csv");
			const csv = ["name,age", "Ada,42", "\uFEFFname,age", "John,31", ""].join(eol);
			writeFileSync(path, `\uFEFF${csv}`);
			const shown = await createReadTool(dir).execute("read", { path, limit: 1 });
			const text = shown.content[0];
			if (text?.type !== "text") throw new Error("Expected text");
			const oldText = text.text.split(/\r?\n/)[0]!;
			expect(oldText).toBe("\uFEFFname,age");

			// Both headers have the text: neither is changed.
			await expect(
				createEditTool(dir).execute("edit", { path, edits: [{ oldText, newText: "\uFEFFname,years" }] }),
			).rejects.toThrow("Found 2 occurrences");
			expect(readFileSync(path, "utf-8")).toBe(`\uFEFF${csv}`);

			const single = csv.replace("\uFEFFname,age", "\uFEFFname,height");
			writeFileSync(path, `\uFEFF${single}`);
			const edits = [
				{ oldText, newText: `${mark === "keeps" ? "\uFEFF" : ""}name,years` },
				{ oldText: "John,31", newText: "John,32" },
			];
			const preview = await computeEditsDiff(path, edits, dir);
			const result = await createEditTool(dir).execute("edit", { path, edits });
			expect(readFileSync(path, "utf-8")).toBe(
				`\uFEFF${single.replace("name,age", "name,years").replace("John,31", "John,32")}`,
			);
			expect(result.details?.diff).toContain("+1 name,years");
			expect(preview).toEqual({ diff: result.details?.diff, firstChangedLine: 1 });
		},
	);

	it("reports no change when an edit only leaves out the byte order mark", async () => {
		const path = join(dir, "mark.txt");
		writeFileSync(path, "\uFEFFfirst\n");
		await expect(
			createEditTool(dir).execute("edit", { path, edits: [{ oldText: "\uFEFFfirst", newText: "first" }] }),
		).rejects.toThrow("No changes made");
	});
});
