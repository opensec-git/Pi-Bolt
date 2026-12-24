import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
