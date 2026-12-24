import { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const limit = vi.hoisted(() => ({ bytes: Number.POSITIVE_INFINITY }));

// A write past `limit.bytes` fails as one past a file size limit does: with what fits already in the file.
vi.mock("fs/promises", async (importOriginal) => {
	const original = await importOriginal<typeof FsPromises>();
	return {
		...original,
		writeFile: async (path: string, data: string | Buffer) => {
			const bytes = Buffer.from(data as string);
			await original.writeFile(path, bytes.subarray(0, limit.bytes));
			if (bytes.length > limit.bytes)
				throw Object.assign(new Error("EFBIG: file too large, write"), { code: "EFBIG" });
		},
	};
});

import { createEditTool } from "../src/core/tools/edit.ts";
import { createWriteTool } from "../src/core/tools/write.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pibolt-edit-failure-"));
	limit.bytes = Number.POSITIVE_INFINITY;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("an edit that cannot be written leaves the file as it was", async () => {
	const file = join(dir, "a.txt");
	const before = `first\r\n${"line\n".repeat(100)}`;
	writeFileSync(file, before);
	limit.bytes = 1000;
	const edits = [{ oldText: "first", newText: "x".repeat(2000) }];
	await expect(createEditTool(dir).execute("t", { path: file, edits })).rejects.toThrow("EFBIG");
	expect(readFileSync(file, "utf8")).toBe(before);
	await createEditTool(dir).execute("t", { path: file, edits: [{ oldText: "first", newText: "second" }] });
	expect(readFileSync(file, "utf8")).toBe(before.replace("first", "second"));
});

test("a write that fails part way leaves the file as it was", async () => {
	const file = join(dir, "a.txt");
	const before = "line\n".repeat(100);
	writeFileSync(file, before);
	limit.bytes = 1000;
	const write = createWriteTool(dir);
	await expect(write.execute("t", { path: file, content: "x".repeat(2000) })).rejects.toThrow("EFBIG");
	expect(readFileSync(file, "utf8")).toBe(before);
	await write.execute("t", { path: file, content: "new" });
	expect(readFileSync(file, "utf8")).toBe("new");
});

test.skipIf(process.platform === "win32")(
	"a write keeps the file's links and permissions, also when it fails",
	async () => {
		const file = join(dir, "a.sh");
		writeFileSync(file, "before");
		chmodSync(file, 0o750);
		const hard = join(dir, "hard.sh");
		const symbolic = join(dir, "symbolic.sh");
		linkSync(file, hard);
		symlinkSync(file, symbolic);
		const { ino } = statSync(file);
		limit.bytes = 10;
		const write = createWriteTool(dir);
		for (const [content, expected] of [
			["x".repeat(20), "before"],
			["after", "after"],
		] as const) {
			await write.execute("t", { path: symbolic, content }).catch(() => {});
			expect(readFileSync(hard, "utf8")).toBe(expected);
			expect(statSync(symbolic)).toMatchObject({ ino, mode: 0o100750, nlink: 2 });
		}
	},
);
