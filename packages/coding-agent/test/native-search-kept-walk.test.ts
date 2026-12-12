// A walk kept for the next search (native-search.ts, keptWalks): a later grep or find of the same folder finds what a fresh
// walk finds after each kind of change to the tree.
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { nativeFind, nativeGrep } from "../src/core/tools/native-search.ts";

let root: string;

function write(rel: string, contents = "needle\n"): void {
	const file = join(root, rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, contents);
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pibolt-kept-walk-"));
	vi.stubEnv("HOME", join(root, "home"));
	vi.stubEnv("XDG_CONFIG_HOME", join(root, "home", ".config"));
	mkdirSync(join(root, "ws", ".git"), { recursive: true });
	write("ws/.gitignore", "*.log\n");
	write("ws/a.ts");
	write("ws/src/b.ts");
	write("ws/src/deep/c.ts");
	write("ws/x.log");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

const ws = () => join(root, "ws");
const find = () => nativeFind({ root: ws(), pattern: "*", limit: 1000 });
const grep = async () =>
	(await nativeGrep({ root: ws(), isDirectory: true, pattern: "needle", limit: 1000, keepChars: 100 })).matches.map(
		(m) => m.filePath.slice(ws().length + 1),
	);

describe("a kept walk", () => {
	test("the same results when nothing changed, and a file's new contents", async () => {
		expect(await grep()).toEqual(["a.ts", "src/b.ts", "src/deep/c.ts"]);
		expect(await grep()).toEqual(["a.ts", "src/b.ts", "src/deep/c.ts"]);
		write("ws/src/b.ts", "no longer\n");
		expect(await grep()).toEqual(["a.ts", "src/deep/c.ts"]);
	});

	test("a file added, removed or renamed deep in the tree", async () => {
		expect(await find()).toEqual([".gitignore", "a.ts", "src/", "src/b.ts", "src/deep/", "src/deep/c.ts"]);
		write("ws/src/deep/d.ts");
		expect(await grep()).toEqual(["a.ts", "src/b.ts", "src/deep/c.ts", "src/deep/d.ts"]);
		rmSync(join(root, "ws/src/b.ts"));
		renameSync(join(root, "ws/src/deep/c.ts"), join(root, "ws/src/deep/e.ts"));
		expect(await grep()).toEqual(["a.ts", "src/deep/d.ts", "src/deep/e.ts"]);
		expect(await find()).toEqual([".gitignore", "a.ts", "src/", "src/deep/", "src/deep/d.ts", "src/deep/e.ts"]);
	});

	test("an ignore file edited in place, added below, or above the search folder", async () => {
		expect(await grep()).toEqual(["a.ts", "src/b.ts", "src/deep/c.ts"]);
		write("ws/.gitignore", "*.log\na.ts\n");
		expect(await grep()).toEqual(["src/b.ts", "src/deep/c.ts"]);
		write("ws/src/deep/.gitignore", "c.ts\n");
		expect(await grep()).toEqual(["src/b.ts"]);
		const below = () => nativeFind({ root: join(ws(), "src"), pattern: "*.ts", limit: 1000 });
		expect(await below()).toEqual(["b.ts"]);
		write("ws/.ignore", "b.ts\n");
		expect(await below()).toEqual([]);
		write("ws/x.log", "needle\n");
		write("home/.config/git/ignore", "src/\n");
		expect(await grep()).toEqual([]);
	});

	test("a folder replaced by a file of the same name", async () => {
		expect(await grep()).toEqual(["a.ts", "src/b.ts", "src/deep/c.ts"]);
		rmSync(join(root, "ws/src/deep"), { recursive: true });
		write("ws/src/deep", "needle\n");
		expect(await grep()).toEqual(["a.ts", "src/b.ts", "src/deep"]);
	});
});
