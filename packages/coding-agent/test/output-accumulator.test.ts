import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as OutputFiles from "../src/utils/output-files.ts";

const scratch = mkdtempSync(join(tmpdir(), "pi-output-accumulator-"));

// The full output file with a size limit of 1000 bytes, as the real one is past 1 GiB.
vi.mock("../src/utils/output-files.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof OutputFiles>();
	let files = 0;
	return {
		...actual,
		createOutputFile: () => new actual.OutputFile(join(scratch, `out-${files++}.log`), 1000),
	};
});

import { OutputAccumulator } from "../src/core/tools/output-accumulator.ts";
import { truncateTail } from "../src/core/tools/truncate.ts";

describe("OutputAccumulator.readFullOutput", () => {
	afterEach(() => {
		rmSync(scratch, { recursive: true, force: true });
	});

	it("ends with the output's real end when the full output file reached its size limit", async () => {
		const output = new OutputAccumulator({ maxBytes: 100 });
		output.append(Buffer.from("first line\n"));
		for (let i = 0; i < 30; i++) output.append(Buffer.from(`${"y".repeat(99)}\n`));
		output.append(Buffer.from("TESTS: 3 failed\n"));
		output.finish();
		output.closeTempFile();

		const full = await output.readFullOutput(200);

		expect(full.truncated).toBe(true);
		const [head, omitted, tail] = full.content.split(/\n\n\[\.\.\. (\d+) bytes omitted \.\.\.\]\n\n/);
		expect(head.startsWith("first line\n")).toBe(true);
		expect(tail).toMatch(/TESTS: 3 failed\n?$/);
		expect(full.content).not.toContain("was not saved");
		// Of all the output, not of the file.
		expect(Number(omitted)).toBe(11 + 30 * 100 + 16 - head.length - tail.length);
	});

	it.each(["\u{1f600}", "日", "é", "ab"])(
		"counts every byte it leaves out when the cut is inside %s",
		async (character) => {
			mkdirSync(scratch, { recursive: true });
			// A whole file, and one that reached its size limit.
			for (const end of [40, 2000]) {
				const text = `${"a".repeat(19)}${character}${"b".repeat(end)}`;
				const output = new OutputAccumulator({ maxBytes: 10 });
				output.append(Buffer.from(text));
				output.finish();
				output.closeTempFile();

				const { content } = await output.readFullOutput(40);

				const [head, omitted, tail] = content.split(/\n\n\[\.\.\. (\d+) bytes omitted \.\.\.\]\n\n/);
				expect(Number(omitted)).toBe(Buffer.byteLength(text) - Buffer.byteLength(head) - Buffer.byteLength(tail));
			}
		},
	);
});

describe("OutputAccumulator.append", () => {
	it("keeps the output when the caller uses its buffer again", async () => {
		mkdirSync(scratch, { recursive: true });
		const output = new OutputAccumulator({ maxBytes: 100 });
		const buffer = Buffer.alloc(40);
		for (const letter of "abcd") output.append(buffer.fill(letter));
		output.finish();
		output.closeTempFile();
		const expected = [..."abcd"].map((letter) => letter.repeat(40)).join("");
		expect((await output.readFullOutput(1000)).content).toBe(expected);
		const file = output.snapshot().fullOutputFile;
		expect(file?.kind === "saved" && readFileSync(file.path, "utf-8")).toBe(expected);
		rmSync(scratch, { recursive: true, force: true });
	});
});

describe("OutputAccumulator.snapshot", () => {
	afterEach(() => {
		rmSync(scratch, { recursive: true, force: true });
	});

	/** A deterministic pseudo-random sequence (mulberry32), so a failure can be reproduced. */
	function random(seed: number): () => number {
		let a = seed;
		return () => {
			a = (a + 0x6d2b79f5) | 0;
			let t = Math.imul(a ^ (a >>> 15), 1 | a);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	}

	function lines(count: number, width: number, extra = ""): string {
		let text = "";
		for (let i = 0; i < count; i++) text += `line ${i} ${"x".repeat(width)}${i % 97 === 0 ? extra : ""}\n`;
		return text;
	}

	/** The output in pieces: one, of 256 KB (a pipe's reads), or of random sizes cut anywhere, inside characters too. */
	function chunkings(bytes: Buffer): Buffer[][] {
		const fixed: Buffer[] = [];
		for (let at = 0; at < bytes.length; at += 256 * 1024) fixed.push(bytes.subarray(at, at + 256 * 1024));
		const next = random(bytes.length);
		const varied: Buffer[] = [];
		for (let at = 0; at < bytes.length; ) {
			const size = next() < 0.3 ? Math.floor(next() * 64) + 1 : Math.floor(next() * 300 * 1024) + 1;
			varied.push(bytes.subarray(at, at + size));
			at += size;
		}
		return [[bytes], fixed, varied];
	}

	// The tail kept for a command's output is the same however the output arrives, and what truncating all of it keeps.
	it.each([
		["ASCII, cut by bytes", lines(40_000, 70)],
		["ASCII, cut by lines", lines(40_000, 5)],
		["non-ASCII now and then", lines(40_000, 70, "é😀")],
		["ASCII, then a non-ASCII end", `${lines(20_000, 70)}${lines(10, 70, "日本語")}`],
		["ASCII without a final newline", `${lines(20_000, 70)}no newline at the end`],
		["one long last line", `${lines(5_000, 70)}${"z".repeat(300 * 1024)}`],
	])("%s", (_name, text) => {
		const bytes = Buffer.from(text, "utf-8");
		const expected = truncateTail(text);
		for (const chunks of chunkings(bytes)) {
			const output = new OutputAccumulator();
			for (const chunk of chunks) output.append(chunk);
			output.finish();
			const { content, truncation } = output.snapshot();
			output.closeTempFile();
			if (!expected.lastLinePartial) expect(content).toBe(expected.content);
			expect(truncation.totalLines).toBe(expected.totalLines);
			expect(truncation.totalBytes).toBe(expected.totalBytes);
			expect(truncation.truncated).toBe(expected.truncated);
		}
	});

	it("preserves streamed UTF-8, interior BOMs, and malformed sequences across large chunks", () => {
		const budget = { maxBytes: 500, maxLines: 1000 };
		const output = new OutputAccumulator(budget);
		const reference = new TextDecoder();
		let text = "";
		try {
			const body = Buffer.from("é日本😀\n".repeat(1200));
			const parts = [
				Buffer.from([0xef]),
				Buffer.concat([Buffer.from([0xbb, 0xbf]), body, Buffer.from([0xf0, 0x9f])]),
				Buffer.concat([Buffer.from([0x98, 0x80, 0x0a]), body, Buffer.from("\ufeffinside\n")]),
				Buffer.concat([body, Buffer.from([0x80, 0x0a, 0xff, 0xf0])]),
				Buffer.from([0x9f]),
			];
			for (const part of parts) {
				output.append(part);
				text += reference.decode(part, { stream: true });
				expect(output.snapshot().truncation).toEqual(truncateTail(text, budget));
				expect(output.getLastLineBytes()).toBe(Buffer.byteLength(text.slice(text.lastIndexOf("\n") + 1)));
			}
			output.finish();
			text += reference.decode();
			expect(output.snapshot().truncation).toEqual(truncateTail(text, budget));
			expect(output.getLastLineBytes()).toBe(Buffer.byteLength(text.slice(text.lastIndexOf("\n") + 1)));
		} finally {
			output.closeTempFile();
		}
	});

	it("keeps the same tail with ASCII chunks larger than the rolling window as with small ones", () => {
		const text = lines(30_000, 70);
		const bytes = Buffer.from(text, "utf-8");
		const results = chunkings(bytes).map((chunks) => {
			const output = new OutputAccumulator();
			for (const chunk of chunks) output.append(chunk);
			output.finish();
			const snapshot = output.snapshot();
			output.closeTempFile();
			// (The file's result names its own path; whether it was saved is what has to agree.)
			return {
				snapshot: { ...snapshot, fullOutputFile: snapshot.fullOutputFile?.kind },
				lastLineBytes: output.getLastLineBytes(),
			};
		});
		for (const result of results.slice(1)) expect(result).toEqual(results[0]);
	});

	it.each([
		["lines of one length", [100], 1],
		["short and long lines", [40, 100], 0],
		["short and long lines, with previews", [40, 100], 1],
	])("adds %s to a long output without copying its tail", (_name, sizes, previewEvery) => {
		const output = new OutputAccumulator();
		output.append(Buffer.from(lines(2000, 70)));
		output.append(Buffer.from(lines(2, 70)));
		const chunks = Array.from({ length: 60 }, (_, i) => Buffer.from(`${"x".repeat(sizes[i % sizes.length] - 1)}\n`));
		let converted = 0;
		const from = Buffer.from as unknown as (...args: unknown[]) => Buffer;
		const counting = (...args: unknown[]) => {
			const result = from.apply(Buffer, args);
			converted += result.length;
			return result;
		};
		for (const [i, chunk] of chunks.entries()) {
			Buffer.from = counting as unknown as typeof Buffer.from;
			try {
				output.append(chunk);
			} finally {
				Buffer.from = from as unknown as typeof Buffer.from;
			}
			if (previewEvery > 0 && i % previewEvery === 0) output.snapshot();
		}
		output.finish();
		const { content } = output.snapshot();
		output.closeTempFile();
		// The tail is 100 KB: a copy for each line would be 6 MB.
		expect(converted).toBeLessThan(400_000);
		expect(content.endsWith(chunks.slice(-10).join("").slice(0, -1))).toBe(true);
	});

	it.each([
		["one line", "done\n"],
		["blank lines at the end", "done\n\n"],
		["as many lines as are shown", "a\n".repeat(2000)],
	])("shows the same after an over-long line however the output arrives: %s", (_name, end) => {
		const text = `${"h".repeat(102_401)}${"e".repeat(64)}\n${end}`;
		const expected = truncateTail(text);
		for (const cuts of [[], [102_401], [102_401, 102_466], [50_000, 102_401]]) {
			for (const preview of [false, true]) {
				const output = new OutputAccumulator();
				let from = 0;
				for (const cut of [...cuts, text.length]) {
					output.append(Buffer.from(text.slice(from, cut)));
					from = cut;
					if (preview) output.snapshot();
				}
				output.finish();
				const { truncation } = output.snapshot();
				output.closeTempFile();
				expect(truncation).toEqual(expected);
			}
		}
	});
});
