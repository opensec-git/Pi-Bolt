import type * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import { createGrepTool } from "../src/core/tools/grep.ts";
import * as search from "../src/core/tools/native-search.ts";

const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("node:fs/promises", async (importOriginal) => ({
	...(await importOriginal<typeof fs>()),
	open: mocks.open,
}));

test.each([1, 2])("grep stops when cancelled during piece read %i, even at EOF", async (abortAt) => {
	const controller = new AbortController();
	let reads = 0;
	const close = vi.fn(async () => {});
	mocks.open.mockResolvedValue({
		stat: async () => ({ isFile: () => true }),
		read: async (buffer: Buffer) => {
			await Promise.resolve();
			if (++reads === abortAt) controller.abort();
			return { bytesRead: reads === 1 ? buffer.write("needle\n") : 0 };
		},
		close,
	});
	await expect(
		search.nativeGrep({
			root: fileURLToPath(import.meta.url),
			isDirectory: false,
			wholeFileBytes: 0,
			pieceBytes: 8,
			pattern: "needle",
			keepChars: 10,
			limit: 10,
			signal: controller.signal,
		}),
	).rejects.toThrow("Operation aborted");
	expect(reads).toBe(abortAt);
	expect(close).toHaveBeenCalledOnce();
});

// Large files supply matches but no in-memory context. A cancellation while their context is read in parallel
// must settle all the reads. A rejection from any of the other reads would be unhandled and fail the run.
test("grep cancels all the context reads together", async () => {
	const root = tmpdir();
	const matches = ["a", "b", "c"].map((name) => ({ filePath: join(root, name), lineNumber: 2, lineText: "needle" }));
	vi.spyOn(search, "nativeGrep").mockResolvedValueOnce({
		matches,
		limitReached: false,
		slowLines: [],
		slowLineCount: 0,
	});
	const controller = new AbortController();
	const release = Promise.withResolvers<void>();
	let reads = 0;
	const close = vi.fn(async () => {});
	mocks.open.mockResolvedValue({
		read: async (buffer: Buffer) => {
			if (++reads === matches.length) {
				controller.abort();
				release.resolve();
			}
			await release.promise;
			return { bytesRead: buffer.write("start\n") };
		},
		close,
	});

	const tool = createGrepTool(root, { native: true });
	await expect(tool.execute("grep", { pattern: "needle", context: 1 }, controller.signal)).rejects.toThrow(
		"Operation aborted",
	);
	await new Promise((resolve) => setImmediate(resolve));
	expect(close).toHaveBeenCalledTimes(matches.length);
});
