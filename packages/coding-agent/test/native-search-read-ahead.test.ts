import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { nativeByteScans } from "../src/core/native-byte-scans.ts";
import { nativeGrep } from "../src/core/tools/native-search.ts";

type Addon = NonNullable<ReturnType<typeof nativeByteScans>>;

const native = vi.hoisted(() => ({ addon: undefined as unknown }));
vi.mock("../src/core/native-byte-scans.ts", () => ({
	nativeByteScans: () => native.addon,
	loadedNativeByteScans: () => native.addon,
}));

const source = resolve(import.meta.dirname, "../../../scripts/lib/count-lines.c");
const include = [resolve(process.execPath, "../../include/node"), "/usr/include/node"].find((dir) =>
	existsSync(join(dir, "node_api.h")),
);

// The search addon reads many files in one pass. It reads no further than the files with enough matches.
describe.skipIf(process.platform === "win32" || include === undefined)("files read past the last match shown", () => {
	const MISSES = 2112;
	const FILES = 4600;
	let dir: string;
	let addon: Addon;
	const paths: string[] = [];
	const pack = (files: string[]) => Buffer.from(files.map((file) => `${file}\0`).join(""));

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-read-ahead-"));
		const output = join(dir, "addon.node");
		const flags = ["-shared", "-fPIC", "-O2", "-pthread", "-DNAPI_VERSION=8"];
		if (process.platform === "darwin") flags.push("-undefined", "dynamic_lookup");
		execFileSync(process.env.CC || "cc", [...flags, `-I${include}`, source, "-o", output]);
		addon = createRequire(import.meta.url)(output) as Addon;
		native.addon = addon;
		// Hard links, a few hundred to an original: thousands of files that take little time and space to make.
		mkdirSync(join(dir, "tree"));
		let original = "";
		for (let i = 0; i < FILES; i++) {
			if (i % 500 === 0 || i === MISSES) {
				original = join(dir, `original-${i}`);
				writeFileSync(original, i < MISSES ? "nothing here\n" : "a needle 42\n".repeat(65));
			}
			paths.push(join(dir, "tree", `f${String(i).padStart(5, "0")}.txt`));
			linkSync(original, paths[i]!);
		}
	}, 120_000);

	afterAll(() => {
		native.addon = undefined;
		rmSync(dir, { recursive: true, force: true });
	}, 120_000);

	test("grepFilesAsync ends once the files together have the limit", async () => {
		// A UTF-16 file is left to the caller; after one, the result has the lines of every file that was searched.
		const utf16 = join(dir, "utf16.txt");
		writeFileSync(utf16, Buffer.from("\ufeffneedle\n", "utf16le"));
		const files = [utf16, ...paths.slice(MISSES)];
		const result = await addon.grepFilesAsync!(pack(files), [Buffer.from("needle")], false, 2 ** 21, 101, 500, 0);
		const searched = new Set(result!.fileIndices);
		expect([...result!.fallbackIndices]).toEqual([0]);
		expect(searched.has(1) && searched.has(2)).toBe(true);
		expect(searched.size).toBeLessThan(1500);
	});

	test("filterFilesAsync ends after enough files, and returns the flags of those it read", async () => {
		const needles = [Buffer.from("needle")];
		const some = await addon.filterFilesAsync!(pack(paths), needles, false, 2 ** 21, 128);
		expect(some!.length).toBeGreaterThanOrEqual(MISSES + 128);
		expect(some!.length).toBeLessThan(MISSES + 1500);
		expect(some!.indexOf(1)).toBe(MISSES);
		expect(some!.subarray(MISSES).every((flag) => flag === 1)).toBe(true);
		expect((await addon.filterFilesAsync!(pack(paths), needles, false, 2 ** 21))!.length).toBe(FILES);
	});

	test.each(["needle", "needle \\d+"])("a search for %s after a long run of misses", async (pattern) => {
		const options = { root: join(dir, "tree"), isDirectory: true, pattern, keepChars: 500 };
		const { matches, limitReached } = await nativeGrep({ ...options, limit: 101 });
		expect(limitReached).toBe(true);
		expect(matches.map((match) => [match.filePath, match.lineNumber])).toEqual(
			Array.from({ length: 101 }, (_, i) => [paths[MISSES + Math.floor(i / 65)], (i % 65) + 1]),
		);
		const all = await nativeGrep({ ...options, limit: 1_000_000 });
		expect(all.limitReached).toBe(false);
		expect(all.matches.length).toBe((FILES - MISSES) * 65);
	});

	test("a folder of a few hundred files takes two passes, however many have the text", async () => {
		const small = join(dir, "small");
		mkdirSync(small);
		for (let i = 0; i < 400; i++) linkSync(paths[MISSES + i]!, join(small, `${i}.txt`));
		const passes = vi.spyOn(addon, "filterFilesAsync");
		const options = { root: small, isDirectory: true, limit: 101, keepChars: 500 };
		expect((await nativeGrep({ ...options, pattern: "needle [a-z]" })).matches).toEqual([]);
		expect(passes).toHaveBeenCalledTimes(2);
	});

	test("every file is searched when the ones with the text do not match", async () => {
		writeFileSync(join(dir, "tree", "z.txt"), "needle x\n");
		const options = { root: join(dir, "tree"), isDirectory: true, limit: 101, keepChars: 500 };
		const search = async () =>
			(await nativeGrep({ ...options, pattern: "needle [a-z]" })).matches.map((match) => match.filePath);
		expect(await search()).toEqual([join(dir, "tree", "z.txt")]);
		// Searches at the same time share their passes, whose chunks are smaller.
		expect(await Promise.all([search(), search(), search()])).toEqual(
			Array.from({ length: 3 }, () => [join(dir, "tree", "z.txt")]),
		);
	});
});
