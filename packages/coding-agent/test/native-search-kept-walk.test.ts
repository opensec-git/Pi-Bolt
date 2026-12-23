// A walk kept for the next search (native-search.ts, keptWalks): a later grep or find of the same folder finds what a fresh
// walk finds after each kind of change to the tree.
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	keptWalkStats,
	nativeFind,
	nativeGrep,
	releaseKeptWalks,
	walkInParts,
} from "../src/core/tools/native-search.ts";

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
	vi.useRealTimers();
	releaseKeptWalks();
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

const ws = () => join(root, "ws");
const find = () => nativeFind({ root: ws(), pattern: "*", limit: 1000 });
const grep = async () =>
	(await nativeGrep({ root: ws(), isDirectory: true, pattern: "needle", limit: 1000, keepChars: 100 })).matches.map(
		(m) => m.filePath.slice(ws().length + 1),
	);

/**
 * A kept walk is first used only if its folders changed some seconds before it started (FOLDER_TIME_SLACK_MS); these tests
 * move the clock ahead instead of waiting. A change made then, between a walk and its first use, would look older than the
 * walk: each test uses the walk before it changes the tree.
 */
function clockAhead(): void {
	// (Advancing with the real clock too: a search that runs long lets the event loop run with a setTimeout.)
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
	vi.setSystemTime(Date.now() + 10_000);
}

const ALL = ["a.ts", "src/b.ts", "src/deep/c.ts"];
const FOUND = [".gitignore", "a.ts", "src/", "src/b.ts", "src/deep/", "src/deep/c.ts"];

/** Three searches of a folder: its walk kept by the first, and used by the others. */
async function warm(search: () => Promise<string[]>, expected: string[]): Promise<void> {
	for (let k = 0; k < 3; k++) expect(await search()).toEqual(expected);
}

describe("a walk under way", () => {
	const names = Array.from({ length: 600 }, (_, i) => `d${String(i).padStart(3, "0")}/e/f/target.ts`);
	const search = () => nativeFind({ root: ws(), pattern: "*.ts", limit: 2000 });
	const others = ["a.ts", "src/b.ts", "src/deep/c.ts"];

	/** Starts a walk in parts, and stops after its first part: the rest of the folders are still to be read. */
	async function begin() {
		const walk = walkInParts({ root: ws(), requireGit: false }, 1);
		await walk.next();
		return walk;
	}

	test.each(["file", "rule", "removed rule"])(
		"is not used by a search that starts after a change: a %s",
		async (change) => {
			for (const name of names) write(`ws/${name}`);
			if (change === "removed rule") write("ws/.gitignore", "d000/\n");
			const walk = await begin();
			if (change === "file") write("ws/new.ts");
			if (change === "rule") write("ws/.gitignore", "d000/\n");
			if (change === "removed rule") write("ws/.gitignore", "# none\n");
			const expected = [
				...(change === "rule" ? names.slice(1) : names),
				...others,
				...(change === "file" ? ["new.ts"] : []),
			];
			// (Two at once: they share one new walk.)
			const found = await Promise.all([search(), search()]);
			await walk.return(undefined);
			for (const one of found) expect([...one].sort()).toEqual(expected.sort());
		},
	);
});

describe("a kept walk", () => {
	test("the same results when nothing changed, and a file's new contents", async () => {
		await warm(grep, ALL);
		write("ws/src/b.ts", "no longer\n");
		expect(await grep()).toEqual(["a.ts", "src/deep/c.ts"]);
	});

	test("a file added, removed or renamed deep in the tree", async () => {
		await warm(find, FOUND);
		write("ws/src/deep/d.ts");
		expect(await grep()).toEqual(["a.ts", "src/b.ts", "src/deep/c.ts", "src/deep/d.ts"]);
		rmSync(join(root, "ws/src/b.ts"));
		renameSync(join(root, "ws/src/deep/c.ts"), join(root, "ws/src/deep/e.ts"));
		expect(await grep()).toEqual(["a.ts", "src/deep/d.ts", "src/deep/e.ts"]);
		expect(await find()).toEqual([".gitignore", "a.ts", "src/", "src/deep/", "src/deep/d.ts", "src/deep/e.ts"]);
	});

	test("an ignore file edited in place, added below, or above the search folder", async () => {
		await warm(grep, ALL);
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
		await warm(grep, ALL);
		rmSync(join(root, "ws/src/deep"), { recursive: true });
		write("ws/src/deep", "needle\n");
		expect(await grep()).toEqual(["a.ts", "src/b.ts", "src/deep"]);
	});
});

describe("a kept walk, after its first use", () => {
	beforeEach(clockAhead);

	test("answers the next searches, while nothing changed", async () => {
		const replays = keptWalkStats().replays;
		await warm(grep, ALL);
		expect(keptWalkStats().replays).toBe(replays + 2);
		write("ws/src/b.ts", "no longer\n");
		expect(await grep()).toEqual(["a.ts", "src/deep/c.ts"]);
		expect(keptWalkStats().replays).toBe(replays + 3);
	});

	test("a file added, removed or renamed deep in the tree", async () => {
		await warm(find, FOUND);
		await warm(grep, ALL);
		write("ws/src/deep/d.ts");
		expect(await grep()).toEqual(["a.ts", "src/b.ts", "src/deep/c.ts", "src/deep/d.ts"]);
		await warm(grep, ["a.ts", "src/b.ts", "src/deep/c.ts", "src/deep/d.ts"]);
		rmSync(join(root, "ws/src/b.ts"));
		renameSync(join(root, "ws/src/deep/c.ts"), join(root, "ws/src/deep/e.ts"));
		expect(await grep()).toEqual(["a.ts", "src/deep/d.ts", "src/deep/e.ts"]);
		expect(await find()).toEqual([".gitignore", "a.ts", "src/", "src/deep/", "src/deep/d.ts", "src/deep/e.ts"]);
	});

	test("a search that starts after an edit finds it while an earlier one still runs", async () => {
		const names = Array.from({ length: 80 }, (_, i) => `gen${String(i).padStart(2, "0")}/target.ts`);
		for (const name of names) write(`ws/${name}`);
		write("ws/.gitignore", "*.log\n");
		clockAhead();
		const search = () => nativeFind({ root: ws(), pattern: "target.ts", limit: 1000 });
		await search();
		expect(await search()).toEqual(names);
		const { replays } = keptWalkStats();
		// Searches that start together share one check, and all use the kept walk.
		expect(await Promise.all([search(), search(), search()])).toEqual([names, names, names]);
		expect(keptWalkStats().replays).toBe(replays + 3);
		const beforeRule = search();
		await Promise.resolve();
		write("ws/.gitignore", "gen00/\n");
		const afterRule = search();
		await beforeRule;
		expect(await afterRule).toEqual(names.slice(1));
	});

	test("rules of the repository's exclude file and a .gitignore above the search folder, one of them removed", async () => {
		write("ws/.git/info/exclude", "# none\n");
		write("ws/.gitignore", "b.ts\n");
		const search = () => nativeFind({ root: join(ws(), "src"), pattern: "*.ts", limit: 1000 });
		expect(await search()).toEqual(["deep/c.ts"]);
		write("ws/.gitignore", "# no rule now\n");
		expect((await search()).sort()).toEqual(["b.ts", "deep/c.ts"]);
	});

	test("another exclude file, once a linked worktree's files name another common folder", async () => {
		for (const [name, rule] of [
			["one", "# none\n"],
			["two", "src/\n"],
			["three", "deep/\n"],
		]) {
			write(`${name}/info/exclude`, rule);
			write(`${name}/worktrees/ws/commondir`, "../..\n");
		}
		rmSync(join(root, "ws", ".git"), { recursive: true });
		write("ws/.git", `gitdir: ${join(root, "one", "worktrees", "ws")}\n`);
		clockAhead();
		const globbed = async () =>
			(
				await nativeGrep({
					root: ws(),
					isDirectory: true,
					pattern: "needle",
					glob: "*.ts",
					limit: 1000,
					keepChars: 100,
				})
			).matches.map((m) => m.filePath.slice(ws().length + 1));
		await warm(globbed, ALL);
		await warm(grep, ALL);
		write("one/worktrees/ws/commondir", join(root, "two"));
		expect(await globbed()).toEqual(["a.ts"]);
		expect(await grep()).toEqual(["a.ts"]);
		write("ws/.git", `gitdir: ${join(root, "three", "worktrees", "ws")}\n`);
		expect(await globbed()).toEqual(["a.ts", "src/b.ts"]);
		expect(await grep()).toEqual(["a.ts", "src/b.ts"]);
	});

	test("an ignore file edited, or a folder replaced by a file", async () => {
		await warm(grep, ALL);
		write("ws/.gitignore", "*.log\na.ts\n");
		expect(await grep()).toEqual(["src/b.ts", "src/deep/c.ts"]);
		await warm(grep, ["src/b.ts", "src/deep/c.ts"]);
		rmSync(join(root, "ws/src/deep"), { recursive: true });
		write("ws/src/deep", "needle\n");
		expect(await grep()).toEqual(["src/b.ts", "src/deep"]);
	});

	test("let go after a while without a search, and when released", async () => {
		await grep();
		expect(keptWalkStats().walks).toBe(1);
		vi.advanceTimersByTime(20_000);
		await grep();
		vi.advanceTimersByTime(20_000);
		// (Used 20 s ago: still kept.)
		expect(keptWalkStats().walks).toBe(1);
		vi.advanceTimersByTime(15_000);
		expect(keptWalkStats()).toMatchObject({ walks: 0, bytes: 0 });
		await grep();
		expect(keptWalkStats().walks).toBe(1);
		releaseKeptWalks();
		expect(keptWalkStats().walks).toBe(0);
	});

	test("at most four, the least recently used let go first", async () => {
		for (const name of ["p", "q", "r", "s", "t"]) write(`ws/${name}/x.ts`);
		const findIn = (name: string) => nativeFind({ root: join(ws(), name), pattern: "*", limit: 10 });
		for (const name of ["p", "q", "r", "s"]) await findIn(name);
		await findIn("p");
		expect(keptWalkStats().walks).toBe(4);
		const replays = keptWalkStats().replays;
		await findIn("t");
		expect(keptWalkStats().walks).toBe(4);
		await findIn("p");
		await findIn("q");
		// (p was used last: q went first.)
		expect(keptWalkStats().replays).toBe(replays + 1);
	});
});

// A small tree's folders are checked on the main thread, a large one's on the thread pool (SYNC_CHECKED_FOLDERS).
describe.each([20, 200])("a kept walk of %i folders", (count) => {
	beforeEach(clockAhead);

	test("the walk without a glob stays when four globs are searched for after it", async () => {
		await find();
		await find();
		const { replays } = keptWalkStats();
		for (const glob of ["*.a", "*.b", "*.c", "*.d"]) {
			await nativeGrep({ root: ws(), isDirectory: true, pattern: "needle", glob, limit: 10, keepChars: 100 });
		}
		expect(keptWalkStats()).toMatchObject({ walks: 4, replays });
		expect(await find()).toEqual(FOUND);
		expect(keptWalkStats().replays).toBe(replays + 1);
	});

	test("answers while nothing changed, and not after a change in any folder", async () => {
		const names = Array.from({ length: count }, (_, k) => `src/m${String(k).padStart(3, "0")}/f.ts`);
		for (const name of names) write(`ws/${name}`);
		const files = [...ALL, ...names].sort();
		const search = async () => (await grep()).sort();
		const replays = keptWalkStats().replays;
		await warm(search, files);
		expect(keptWalkStats().replays).toBe(replays + 2);

		const last = names[count - 1]!;
		write(`ws/${last.replace("f.ts", "g.ts")}`);
		files.push(last.replace("f.ts", "g.ts"));
		await warm(search, files.sort());

		rmSync(join(ws(), dirname(names[0]!)), { recursive: true });
		files.splice(files.indexOf(names[0]!), 1);
		await warm(search, files);

		write(`ws/${dirname(names[1]!)}/.gitignore`, "f.ts\n");
		files.splice(files.indexOf(names[1]!), 1);
		await warm(search, files);
	});
});

describe("a kept walk, before its first use", () => {
	test("is not used when a folder changed just before the walk started", async () => {
		// (The tree was made just now, on the real clock: its folders may have changed after a coarse timestamp says.)
		const replays = keptWalkStats().replays;
		await warm(grep, ALL);
		write("ws/src/deep/d.ts");
		expect(await grep()).toEqual(["a.ts", "src/b.ts", "src/deep/c.ts", "src/deep/d.ts"]);
		expect(keptWalkStats().replays).toBe(replays);
	});
});
