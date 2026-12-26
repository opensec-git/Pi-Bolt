// The in-process grep on search workers (search-pool.ts, search-worker.ts): the same matches, limit, slow lines and errors as
// a search of the files one after another on the main thread.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type NativeGrepOptions, nativeGrep } from "../src/core/tools/native-search.ts";
import { releaseSearchMemory, searchPool } from "../src/core/tools/search-pool.ts";

let root: string;

function write(rel: string, contents: string | Buffer): void {
	const file = join(root, rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, contents);
}

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "pibolt-search-pool-"));
	write(".gitignore", "ignored/\n");
	mkdirSync(join(root, ".git"));
	// 700 files over 7 folders: matches in some, none in most; binary files, CRLF lines, a UTF-16 file and large ones.
	for (let k = 0; k < 700; k++) {
		const folder = `dir${k % 7}`;
		let text = `file ${k}\n`;
		if (k % 3 === 0) text += `const needle${k} = ${k};\r\nfunction findNeedle() {}\n`;
		if (k % 50 === 0) text += `${"x".repeat(5000)} needle in a long line\n`;
		if (k % 11 === 0) text += "TODO: something\nFIXME later\n";
		write(`${folder}/f${String(k).padStart(4, "0")}.ts`, text);
	}
	write("dir1/binary.bin", Buffer.from("needle\0binary\n"));
	write("dir2/utf16.txt", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("a needle here\n", "utf16le")]));
	write("dir3/large.log", `${"pad line\n".repeat(400_000)}needle at the end\n`);
	write("ignored/needle.ts", "needle\n");
	// #342: a line the expression could take too long on.
	write("dir4/test.map", `operation ${`get ${"x".repeat(200)} key ${"y".repeat(200)}`.repeat(800)}`);
});

afterAll(() => {
	searchPool(2)?.close();
	rmSync(root, { recursive: true, force: true });
});

const search = (options: Partial<NativeGrepOptions> & { pattern: string }, workers: boolean) =>
	nativeGrep({
		root,
		isDirectory: true,
		limit: 100_000,
		keepChars: 200,
		...options,
		workers: workers ? () => searchPool(2) : undefined,
		parallelMinFiles: 1,
		inProcessMs: 0,
	});

describe("search workers", () => {
	test("the same results as the files searched one after another", async () => {
		for (const query of [
			{ pattern: "needle" },
			{ pattern: "NEEDLE", ignoreCase: true },
			{ pattern: "needle", literal: true, limit: 1 },
			{ pattern: "needle", limit: 7 },
			{ pattern: "needle", limit: 250 },
			{ pattern: "TODO|FIXME" },
			{ pattern: "function \\w+Needle\\(" },
			{ pattern: "^file \\d+$" },
			{ pattern: "\\d{3}" },
			{ pattern: "end$", glob: "*.log" },
			{ pattern: "zzz-nothing" },
		]) {
			const inProcess = await search(query, false);
			const onWorkers = await search(query, true);
			expect(onWorkers, JSON.stringify(query)).toEqual(inProcess);
		}
		// (Searched on the workers, not in-process after a worker failed.)
		expect(searchPool(2)?.failed).toBe(false);
	});

	test("the same slow lines, skipped or ending the search", async () => {
		const pattern = "Retrieve.*key.*operation|Get.*Key.*Operation|only key operation";
		for (const slowLines of ["skip", "stop"] as const) {
			const inProcess = await search({ pattern, ignoreCase: true, slowLines }, false);
			expect(inProcess.slowLineCount).toBe(1);
			expect(await search({ pattern, ignoreCase: true, slowLines }, true)).toEqual(inProcess);
		}
	});

	test("a process waiting on a search is kept alive by its workers", () => {
		// (Between searches the workers are unreferenced; while one runs, nothing else may be waiting in the process.)
		const module = new URL("../src/core/tools/native-search.ts", import.meta.url).href;
		const pool = new URL("../src/core/tools/search-pool.ts", import.meta.url).href;
		const script = `const { nativeGrep } = await import(${JSON.stringify(module)});
const { searchPool } = await import(${JSON.stringify(pool)});
const found = await nativeGrep({ root: ${JSON.stringify(root)}, isDirectory: true, pattern: "TODO", limit: 1000, keepChars: 100,
	workers: () => searchPool(2), parallelMinFiles: 1, inProcessMs: 0 });
console.log("found", found.matches.length);`;
		const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
			encoding: "utf8",
			timeout: 60_000,
		});
		expect(run.status, run.stderr).toBe(0);
		expect(run.stdout.trim()).toBe("found 64");
	});

	test("an abort ends the search", async () => {
		const controller = new AbortController();
		controller.abort();
		await expect(search({ pattern: "needle", signal: controller.signal }, true)).rejects.toThrow("Operation aborted");
		// (The pool goes on serving searches.)
		expect((await search({ pattern: "TODO" }, true)).matches.length).toBe(64);
	});

	test("the workers can be closed right after an abort", async () => {
		releaseSearchMemory();
		const unhandled: unknown[] = [];
		const note = (error: unknown) => unhandled.push(error);
		process.on("unhandledRejection", note);
		try {
			const files = Array.from({ length: 96 }, () => join(root, "dir0", "f0000.ts"));
			const template = { pattern: { pattern: "needle" }, keepChars: 200, slowLines: "stop" as const };
			const abort = new AbortController();
			const inProcess = () => Promise.reject(new Error("not searched in-process"));
			const first = searchPool(1)!
				.search(files, template, () => 100, inProcess, abort.signal)
				.next();
			abort.abort();
			await expect(first).rejects.toThrow("Operation aborted");
			releaseSearchMemory();
			await new Promise((resolve) => setImmediate(resolve));
			expect(unhandled).toEqual([]);
			expect(searchPool(1)).toBeDefined();
		} finally {
			process.off("unhandledRejection", note);
		}
	});

	test("a search that ends in its first files starts no worker", async () => {
		releaseSearchMemory();
		const pool = () => searchPool(3);
		const found = await nativeGrep({
			root,
			isDirectory: true,
			pattern: "needle",
			limit: 5,
			keepChars: 200,
			workers: pool,
		});
		expect(found.limitReached).toBe(true);
		expect(found.matches.length).toBe(5);
		expect(pool()?.started).toBe(0);
	});

	test("workers start once the in-process search has gone through its first files without the limit", async () => {
		releaseSearchMemory();
		const pool = () => searchPool(3);
		const options = { root, isDirectory: true, pattern: "TODO|FIXME", limit: 100_000, keepChars: 200 };
		const inProcess = await nativeGrep(options);
		const handedOn = await nativeGrep({ ...options, workers: pool, inProcessFiles: 40, inProcessMs: 60_000 });
		expect(handedOn).toEqual(inProcess);
		expect(pool()?.started).toBe(3);
	});

	test("as many workers as the files left make worth starting, up to the most", async () => {
		releaseSearchMemory();
		const pool = () => searchPool(3);
		// 100 files of one folder, past the first: 4 chunks of 32 files, one worker.
		const options = { root, isDirectory: true, pattern: "needle", limit: 100_000, keepChars: 200, glob: "dir0/**" };
		const inProcess = await nativeGrep(options);
		const few = await nativeGrep({ ...options, workers: pool, parallelMinFiles: 1, inProcessMs: 0 });
		expect(few).toEqual(inProcess);
		expect(pool()?.started).toBe(1);
		// All 700 files and more: 22 chunks, the most (3).
		await nativeGrep({
			root,
			isDirectory: true,
			pattern: "needle",
			limit: 100_000,
			keepChars: 200,
			workers: pool,
			parallelMinFiles: 1,
			inProcessMs: 0,
		});
		expect(pool()?.started).toBe(3);
		releaseSearchMemory();
		expect(pool()?.started).toBe(0);
	});
});
