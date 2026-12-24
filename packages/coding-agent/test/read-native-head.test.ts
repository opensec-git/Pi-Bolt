// The addon's read of a small file returns only the start of a text longer than a read shows (read.ts, nativeHeadMeta).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const reads = vi.hoisted(() => ({
	readFileSmallAsync: vi.fn<(file: string, maxBytes: number, headLimit?: number) => Promise<unknown>>(),
}));

vi.mock("../src/core/native-byte-scans.ts", async (importOriginal) => ({
	...(await importOriginal<object>()),
	nativeByteScans: () => reads,
}));

import { createReadTool } from "../src/core/tools/read.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pibolt-native-head-"));
	reads.readFileSmallAsync.mockImplementation(async (file, _maxBytes, headLimit) => {
		const data = readFileSync(file);
		const truncatedToHead = headLimit !== undefined && headLimit > 0 && data.length > headLimit;
		return {
			status: "ok",
			data: truncatedToHead ? data.subarray(0, headLimit) : data,
			size: data.length,
			totalNewlines: data.filter((byte) => byte === 10).length,
			firstLineBytes: data.indexOf(10) === -1 ? data.length : data.indexOf(10),
			truncatedToHead,
			endsWithNewline: data[data.length - 1] === 10,
		};
	});
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An uncompressed 24-bit BMP. */
function bmp(width: number, height: number): Buffer {
	const row = Math.ceil((width * 3) / 4) * 4;
	const data = Buffer.alloc(54 + row * height, 0x7f);
	data.fill(0, 0, 54);
	data.write("BM", 0, "latin1");
	data.writeUInt32LE(data.length, 2);
	data.writeUInt32LE(54, 10);
	data.writeUInt32LE(40, 14);
	data.writeInt32LE(width, 18);
	data.writeInt32LE(height, 22);
	data.writeUInt16LE(1, 26);
	data.writeUInt16LE(24, 28);
	data.writeUInt32LE(row * height, 34);
	return data;
}

test("a BMP larger than the text a read shows is read whole", async () => {
	const file = join(dir, "image.bmp");
	writeFileSync(file, bmp(160, 128));
	const { content } = await createReadTool(dir).execute("t", { path: file });
	expect(content.map((block) => block.type)).toEqual(["text", "image"]);
});

test("a text of that size is shown from its start", async () => {
	const file = join(dir, "log.txt");
	writeFileSync(file, "a line of text\n".repeat(5000));
	const { content, details } = await createReadTool(dir).execute("t", { path: file });
	expect(content).toHaveLength(1);
	expect(details?.truncation).toMatchObject({ truncated: true, totalLines: 5000, totalBytes: 75_000 });
});
