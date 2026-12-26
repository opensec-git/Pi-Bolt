// What the in-process grep and find (native-search.ts) return where ripgrep and fd, which Pi runs, are the reference:
// cases a differential test against them found to differ. Each test names its finding of the w132 hunt (hunt-tools-N).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createGrepTool } from "../src/core/tools/grep.ts";
import { NAMED_FILE_NULS, nativeFind, nativeGrep, ripgrepOnlySyntax } from "../src/core/tools/native-search.ts";
import { requiredLiterals } from "../src/core/tools/regex-literals.ts";

let root: string;

function write(rel: string, contents: string | Buffer = "needle\n"): void {
	const file = join(root, rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, contents);
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pibolt-parity-"));
	// git's global excludes file is looked for under HOME and XDG_CONFIG_HOME: none unless a test writes one.
	vi.stubEnv("HOME", join(root, "home"));
	vi.stubEnv("XDG_CONFIG_HOME", join(root, "home", ".config"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

const grep = async (pattern: string, extra: Partial<Parameters<typeof nativeGrep>[0]> = {}) =>
	(
		await nativeGrep({ root: join(root, "ws"), isDirectory: true, pattern, limit: 100, keepChars: 4000, ...extra })
	).matches.map((m) => `${m.filePath.slice(join(root, "ws").length + 1)}:${m.lineNumber}:${m.lineText}`);

const find = (pattern: string) => nativeFind({ root: join(root, "ws"), pattern, limit: 100 });

describe("find", () => {
	// hunt-tools-1: Pi runs fd with its smart case: a pattern without capital letters matches names in any case.
	test("a pattern in lower case matches names in any case; one with a capital letter only its own case", async () => {
		write("ws/README.md");
		write("ws/Dockerfile");
		write("ws/docs/Guide.MD");
		write("ws/readme.txt");
		expect(await find("readme*")).toEqual(["README.md", "readme.txt"]);
		expect(await find("*dockerfile*")).toEqual(["Dockerfile"]);
		expect(await find("docs/*.md")).toEqual(["docs/Guide.MD"]);
		expect(await find("README*")).toEqual(["README.md"]);
		expect(await find("*.MD")).toEqual(["docs/Guide.MD"]);
	});

	// hunt-tools-3: fd applies git's global excludes file also outside a repository (Pi passes --no-require-git there).
	test("git's global excludes file applies outside a repository", async () => {
		write("home/.config/git/ignore", "*.log\n");
		write("ws/a.log");
		write("ws/b.txt");
		expect(await find("*")).toEqual(["b.txt"]);
	});

	// hunt-tools-4: outside a repository fd runs with --no-require-git, and the .gitignore files above a nested repository
	// still apply inside it.
	test("outside a repository, the .gitignore files above a nested repository apply inside it", async () => {
		write("ws/.gitignore", "*.log\n");
		mkdirSync(join(root, "ws", "proj", ".git"), { recursive: true });
		write("ws/a.log");
		write("ws/proj/b.log");
		write("ws/proj/c.txt");
		expect(await find("*.log")).toEqual([]);
	});
});

describe("grep", () => {
	test("an abort during the read of a named file cancels the search", async () => {
		write("ws/a.txt");
		const controller = new AbortController();
		const pending = grep("needle", {
			root: join(root, "ws", "a.txt"),
			isDirectory: false,
			signal: controller.signal,
		});
		controller.abort();
		await expect(pending).rejects.toThrow("Operation aborted");
	});

	// hunt-tools-2: ripgrep matches its --glob against folders too: `!vendor` leaves the folder out, and a glob that takes a
	// folder's name walks it even when an ignore file leaves it out.
	test("a glob is matched against folders as well as files", async () => {
		mkdirSync(join(root, "ws", ".git"), { recursive: true });
		write("ws/.gitignore", "gen/\n");
		write("ws/vendor/a.ts");
		write("ws/node_modules/b.js");
		write("ws/src/c.ts");
		write("ws/gen/d.ts");
		expect(await grep("needle", { glob: "!vendor" })).toEqual(["node_modules/b.js:1:needle", "src/c.ts:1:needle"]);
		expect(await grep("needle", { glob: "!node_modules" })).toEqual(["src/c.ts:1:needle", "vendor/a.ts:1:needle"]);
		expect(await grep("needle", { glob: "*" })).toEqual([
			"gen/d.ts:1:needle",
			"node_modules/b.js:1:needle",
			"src/c.ts:1:needle",
			"vendor/a.ts:1:needle",
		]);
	});

	// hunt-tools-3: ripgrep applies git's global excludes file in every repository, nested ones and ones below a search
	// folder that is in none.
	test("git's global excludes file applies in nested repositories and in repositories below the search folder", async () => {
		write("home/.config/git/ignore", "*.log\n");
		mkdirSync(join(root, "ws", "outer", ".git"), { recursive: true });
		mkdirSync(join(root, "ws", "outer", "inner", ".git"), { recursive: true });
		write("ws/outer/a.log");
		write("ws/outer/inner/b.log");
		write("ws/outer/inner/c.txt");
		write("ws/loose.log");
		expect(await grep("needle")).toEqual(["loose.log:1:needle", "outer/inner/c.txt:1:needle"]);
		expect(await grep("needle", { root: join(root, "ws", "outer") })).toEqual(["outer/inner/c.txt:1:needle"]);
	});

	// hunt-tools-5: a `]` escaped inside a class does not end it. `[\]a-z]+bc` has no literal "a-z]" every match contains.
	test("an escaped ] inside a class", async () => {
		expect(requiredLiterals("[\\]a-z]+bc", false)).toBeUndefined();
		expect(requiredLiterals("[\\]x]yzw", false)).toEqual(["yzw"]);
		write("ws/a.txt", "]abc\nfoo\n");
		expect(await grep("[\\]a-z]+bc")).toEqual(["a.txt:1:]abc"]);
		expect(await grep("[\\]x]abc")).toEqual(["a.txt:1:]abc"]);
	});

	// hunt-tools-6: a CR is not a line break: in a file with CRLF line endings `^$` finds the empty lines only (JavaScript's
	// multiline mode let `^` match after the CR of every line), and `$` still matches before a line's CRLF.
	test("^ and $ in a file with CRLF line endings, and a lone CR inside a line", async () => {
		write("ws/crlf.txt", "first\r\n\r\nthird bar\r\n  \r\nfoo\rbar\r\n");
		write("ws/pad.txt", `${"x\r\n".repeat(20000)}\r\nend\r\n`);
		expect(await grep("^$", { glob: "crlf.txt" })).toEqual(["crlf.txt:2:"]);
		expect(await grep("^\\s*$", { glob: "crlf.txt" })).toEqual(["crlf.txt:2:", "crlf.txt:4:  "]);
		expect(await grep("bar$")).toEqual(["crlf.txt:3:third bar", "crlf.txt:5:foo\rbar"]);
		expect(await grep("^bar")).toEqual([]);
		expect(await grep("\\r$", { glob: "crlf.txt" })).toEqual([
			"crlf.txt:1:first",
			"crlf.txt:2:",
			"crlf.txt:3:third bar",
			"crlf.txt:4:  ",
			"crlf.txt:5:foo\rbar",
		]);
		// An expression without a literal, searched a window of lines at a time.
		expect(await grep("^$", { glob: "pad.txt" })).toEqual(["pad.txt:20001:"]);
	});

	// hunt-tools-8: ripgrep leaves out a UTF-8 byte order mark and searches UTF-16 files that start with one.
	test("byte order marks", async () => {
		write("ws/bom8.cs", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("using System;\nusing X;\n")]));
		write(
			"ws/utf16le.txt",
			Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("first line\r\nusing utf16\r\n", "utf16le")]),
		);
		const be = Buffer.from("using big endian\n", "utf16le").swap16();
		write("ws/utf16be.txt", Buffer.concat([Buffer.from([0xfe, 0xff]), be]));
		expect(await grep("^using")).toEqual([
			"bom8.cs:1:using System;",
			"bom8.cs:2:using X;",
			"utf16be.txt:1:using big endian",
			"utf16le.txt:2:using utf16",
		]);
	});

	// hunt-tools-7: ripgrep's POSIX classes, `\<` and `\>`, and a `]` first in a class.
	test("forms of ripgrep's own syntax that have a JavaScript counterpart", async () => {
		write("ws/a.txt", "hello  there\nthere\nthereafter\n]x\n");
		expect(await grep("[[:space:]]{2}")).toEqual(["a.txt:1:hello  there"]);
		expect(await grep("^[[:alpha:]]+$")).toEqual(["a.txt:2:there", "a.txt:3:thereafter"]);
		expect(await grep("\\<there\\>")).toEqual(["a.txt:1:hello  there", "a.txt:2:there"]);
		expect(await grep("\\<\\w+after\\>")).toEqual(["a.txt:3:thereafter"]);
		expect(await grep("[]]x")).toEqual(["a.txt:4:]x"]);
	});

	// hunt-tools-4: outside a repository, ripgrep reads the .ignore files of the folders above the search folder; and a
	// .ignore file decides over a .gitignore file, a deeper one too.
	test("the .ignore files above the search folder outside a repository, and .ignore over .gitignore", async () => {
		write("top/.ignore", "*.tmp\n");
		write("top/ws/a.tmp");
		write("top/ws/b.txt");
		const below = await nativeGrep({
			root: join(root, "top", "ws"),
			isDirectory: true,
			pattern: "needle",
			limit: 10,
			keepChars: 100,
		});
		expect(below.matches.map((m) => m.filePath.slice(root.length + 1))).toEqual(["top/ws/b.txt"]);
		mkdirSync(join(root, "ws", ".git"), { recursive: true });
		write("ws/.ignore", "!keep.log\n");
		write("ws/sub/.gitignore", "*.log\n");
		write("ws/sub/keep.log");
		write("ws/sub/other.log");
		expect(await grep("needle")).toEqual(["sub/keep.log:1:needle"]);
	});

	// hunt-tools-6: a line of many CRs is passed over at once when it has no match, not tested again from each place.
	test("an anchored expression over lines of many CRs ends quickly", async () => {
		write("ws/cr.txt", `${"x\r".repeat(4000)}y\n`.repeat(200));
		const start = performance.now();
		expect(await grep("y?x$")).toEqual([]);
		expect(performance.now() - start).toBeLessThan(2000);
	});

	// hunt-tools-8: the context lines of a match in a file with a byte order mark, and a UTF-8 one in a file read a piece at
	// a time.
	test("context lines and large files with a byte order mark", async () => {
		write(
			"ws/utf16.txt",
			Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("one\r\ntwo needle\r\nthree\r\n", "utf16le")]),
		);
		write("ws/bom8.txt", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("one\nneedle two\n")]));
		const result = await createGrepTool(join(root, "ws"), { native: true }).execute("t", {
			pattern: "needle",
			context: 1,
		});
		expect((result.content[0] as { text: string }).text).toBe(
			[
				"bom8.txt-1- one",
				"bom8.txt:2: needle two",
				"utf16.txt-1- one",
				"utf16.txt:2: two needle",
				"utf16.txt-3- three",
			].join("\n"),
		);
		write(
			"ws/big.txt",
			Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`start\n${"line\n".repeat(1_000_000)}`)]),
		);
		expect(await grep("^start", { wholeFileBytes: 1024, pieceBytes: 4096 })).toEqual(["big.txt:1:start"]);
	});

	test("a glob with ! and a / at its end leaves out folders", async () => {
		for (const name of ["dist/a.ts", "src/dist/b.ts", "src/c.ts", "x/dist"]) write(`ws/${name}`, "needle\n");
		for (const [glob, files] of [
			["!dist/", ["src/c.ts", "x/dist"]],
			["!**/dist/", ["src/c.ts", "x/dist"]],
			["!/dist/", ["src/c.ts", "src/dist/b.ts", "x/dist"]],
			["!src/dist/", ["dist/a.ts", "src/c.ts", "x/dist"]],
			["!dist", ["src/c.ts"]],
		] as const) {
			// (The second time, from the kept walk.)
			for (let k = 0; k < 2; k++) {
				expect(await grep("needle", { glob }), glob).toEqual(files.map((file) => `${file}:1:needle`));
			}
		}
	});

	test("a repeated character past U+FFFF is repeated as a whole", async () => {
		write("ws/a.txt", "ab\na😀b\na😀😀b\n");
		expect(await grep("a😀?b")).toEqual(["a.txt:1:ab", "a.txt:2:a😀b"]);
		expect(await grep("a😀*b")).toEqual(["a.txt:1:ab", "a.txt:2:a😀b", "a.txt:3:a😀😀b"]);
		expect(await grep("a😀{2}b")).toEqual(["a.txt:3:a😀😀b"]);
		expect(await grep("a😀b")).toEqual(["a.txt:2:a😀b"]);
	});

	test("a pattern with a line break is refused, as a match is within one line", async () => {
		write("ws/a.txt", "foo\nbar\nfoo bar\n");
		for (const pattern of ["foo\\nbar", "foo\nbar", "foo|bar\\r?\\n"]) {
			await expect(grep(pattern), pattern).rejects.toThrow("within one line");
		}
		await expect(grep("foo\nbar", { literal: true })).rejects.toThrow("within one line");
		expect(await grep("foo\n", { literal: true })).toEqual(["a.txt:1:foo"]);
		expect(await grep("foo[^\\n]bar")).toEqual(["a.txt:3:foo bar"]);
		expect(await grep("foo[ \\n]bar")).toEqual(["a.txt:3:foo bar"]);
		expect(await grep("\\\\n")).toEqual([]);
	});

	test("characters past U+FFFF in a class", async () => {
		write("ws/a.txt", "\u{1F600}\n\u{1F603}\n?:()\nab\n]\n");
		expect(await grep("[\u{1F600}]")).toEqual(["a.txt:1:\u{1F600}"]);
		expect(await grep("[\\x{1F600}]")).toEqual(["a.txt:1:\u{1F600}"]);
		expect(await grep("^[\\u{1F600}a\u{1F603}]b?$")).toEqual([
			"a.txt:1:\u{1F600}",
			"a.txt:2:\u{1F603}",
			"a.txt:4:ab",
		]);
		expect(await grep("[]\u{1F603}-]")).toEqual(["a.txt:2:\u{1F603}", "a.txt:5:]"]);
		for (const pattern of ["[\u{1F600}-\u{1F603}]", "[\\x{1F600}-\\x{1F603}]", "[^\u{1F600}]", "[a-\u{1F600}]"]) {
			expect(ripgrepOnlySyntax(pattern), pattern).toBeDefined();
		}
	});

	test.each(["utf16le", "utf16be"])("a %s file that is not read whole", async (encoding) => {
		const lines = ["one target", ..."abc".repeat(20).split(""), "two target"];
		const bytes = Buffer.from(`\ufeff${lines.join("\n")}\n`, "utf16le");
		write("ws/large.txt", encoding === "utf16be" ? bytes.swap16() : bytes);
		const expected = ["large.txt:1:one target", "large.txt:62:two target"];
		const large = { wholeFileBytes: 64, pieceBytes: 32 };
		expect(await grep("target", large)).toEqual(expected);
		expect(await grep("t\\w+t$", large)).toEqual(expected);
		const named = await grep("target", { ...large, root: join(root, "ws", "large.txt"), isDirectory: false });
		expect(named).toEqual(expected);
		// The first read may return just the first byte of the mark.
		expect(await grep("target", { ...large, pieceBytes: 1 })).toEqual(expected);
	});

	// hunt-tools-9: ripgrep and fd stop at their limit; the walk of the whole tree came first, and took minutes in a home
	// folder. A part of the walk that has the results is the last one walked: "0/0x" in the second part is not reached.
	test("a search that has its results in the first part of the walk walks no further", async () => {
		for (const name of ["x1", "x2", "x3", "x4", "x5"]) write(`ws/${name}`);
		write("ws/0/0x");
		const parts = { walkPartEntries: 3 };
		expect(await nativeFind({ root: join(root, "ws"), pattern: "*x*", limit: 3, ...parts })).toEqual([
			"x1",
			"x2",
			"x3",
		]);
		expect(await grep("needle", { limit: 3, ...parts })).toEqual(["x1:1:needle", "x2:1:needle", "x3:1:needle"]);
		// Within one part, as without parts: in path order.
		expect(await nativeFind({ root: join(root, "ws"), pattern: "*x*", limit: 3 })).toEqual(["0/0x", "x1", "x2"]);
	});

	// hunt-tools-10: ripgrep searches a file named on its own even when it has NUL bytes; a file with one that the walk finds
	// is passed over, as before. How depends on how it reads the file (NAMED_FILE_NULS): on macOS each NUL byte is a line
	// break and the lines are numbered so; on Linux and Windows, where it maps the file into memory, the NUL bytes are
	// characters of their lines. (Linux CI, ripgrep 14.1.0, failed the macOS expectation: PR #351.)
	test("a file named on its own with NUL bytes", async () => {
		write("ws/bin.dat", Buffer.from("needle one\nabc\0def needle\nneedle two\nx\0\0y\nlast needle"));
		const asLineBreaks = ["1:needle one", "3:def needle", "4:needle two", "8:last needle"];
		const asText = ["1:needle one", "2:abc\0def needle", "3:needle two", "5:last needle"];
		const named = {
			root: join(root, "ws", "bin.dat"),
			isDirectory: false,
			pattern: "needle",
			limit: 10,
			keepChars: 100,
		};
		const lines = (result: Awaited<ReturnType<typeof nativeGrep>>) =>
			result.matches.map((m) => `${m.lineNumber}:${m.lineText}`);
		for (const [namedFileNuls, expected] of [
			["nulIsLineBreak", asLineBreaks],
			["nulIsText", asText],
		] as const) {
			expect(lines(await nativeGrep({ ...named, namedFileNuls }))).toEqual(expected);
			const pieces = { ...named, namedFileNuls, wholeFileBytes: 8, pieceBytes: 16 };
			expect(lines(await nativeGrep(pieces))).toEqual(expected);
		}
		expect(NAMED_FILE_NULS).toBe(process.platform === "darwin" ? "nulIsLineBreak" : "nulIsText");
		expect(await grep("needle")).toEqual([]);
		const withContext = await createGrepTool(join(root, "ws"), { native: true }).execute("t", {
			pattern: "needle",
			path: "bin.dat",
			context: 1,
		});
		const text = (withContext.content[0] as { text: string }).text;
		expect(text).toBe(
			(NAMED_FILE_NULS === "nulIsLineBreak"
				? [
						"bin.dat:1: needle one",
						"bin.dat-2- abc",
						"bin.dat:3: def needle",
						"bin.dat:4: needle two",
						"bin.dat-5- x",
						"bin.dat-7- y",
						"bin.dat:8: last needle",
					]
				: [
						"bin.dat:1: needle one",
						"bin.dat:2: abc\0def needle",
						"bin.dat:3: needle two",
						"bin.dat-4- x\0\0y",
						"bin.dat:5: last needle",
					]
			).join("\n"),
		);
		if (spawnSync("rg", ["--version"], { stdio: "ignore" }).status === 0) {
			const withRg = await createGrepTool(join(root, "ws"), { native: false }).execute("t", {
				pattern: "needle",
				path: "bin.dat",
				context: 1,
			});
			expect((withRg.content[0] as { text: string }).text).toBe(text);
		}
	});
});

// Compared with ripgrep 15.2.0 and fd 10.5.0, as Pi runs them.
describe("ignore files", () => {
	test("a byte order mark is not part of the first pattern", async () => {
		mkdirSync(join(root, "ws", ".git"), { recursive: true });
		write("ws/.gitignore", "\ufeffnode_modules\ndist\n");
		write("ws/node_modules/a.js");
		write("ws/dist/b.js");
		write("ws/c.js");
		expect(await grep("needle")).toEqual(["c.js:1:needle"]);
		expect(await find("*.js")).toEqual(["c.js"]);
	});

	test("whitespace after a pattern is not part of it, but for an escaped space", async () => {
		write("ws/.gitignore", "dist\t\nout \t \nkeep\\ \n");
		write("ws/dist/a.js");
		write("ws/out/b.js");
		write("ws/keep/c.js");
		write("ws/keep /d.js");
		expect(await find("*.js")).toEqual(["keep/c.js"]);
	});

	test("braces are alternatives, and a pattern that does not parse is passed over", async () => {
		write("ws/.gitignore", "*.{log,tmp}\n*.{js\n{gen,out}/\n");
		for (const file of ["a.log", "b.tmp", "c.js", "gen/d.ts", "out/e.ts", "f.ts"]) write(`ws/${file}`);
		expect(await find("*")).toEqual([".gitignore", "c.js", "f.ts"]);
	});

	test("the global excludes file that git's configuration in ~/.config names", async () => {
		mkdirSync(join(root, "ws", ".git"), { recursive: true });
		write("home/.config/git/config", "[core]\n\texcludesFile = ~/excludes\n");
		write("home/excludes", "*.log\n");
		write("home/.config/git/ignore", "*.txt\n");
		write("ws/a.log");
		write("ws/b.txt");
		expect(await grep("needle")).toEqual(["b.txt:1:needle"]);
		// ~/.gitconfig decides over it; a change of either is seen by the next search.
		write("home/.gitconfig", `[core]\n\texcludesFile = "${join(root, "home", ".config", "git", "ignore")}"\n`);
		expect(await grep("needle")).toEqual(["a.log:1:needle"]);
	});
});

describe("globs", () => {
	test("braces with one alternative, and braces in a class", async () => {
		write("ws/a.ts");
		write("ws/b.js");
		write("ws/{q}.md");
		expect(await find("*.{ts}")).toEqual(["a.ts"]);
		expect(await grep("needle", { glob: "*.{ts}" })).toEqual(["a.ts:1:needle"]);
		expect(await grep("needle", { glob: "!*.{ts}" })).toEqual(["b.js:1:needle", "{q}.md:1:needle"]);
		expect(await find("[{]q[}].md")).toEqual(["{q}.md"]);
	});

	test("** within a name does not cross folders", async () => {
		write("ws/src/a.ts");
		write("ws/src/sub/b.ts");
		expect(await find("src/**.ts")).toEqual(["src/a.ts"]);
		expect(await grep("needle", { glob: "src/**.ts" })).toEqual(["src/a.ts:1:needle"]);
		expect(await find("**.ts")).toEqual(["src/a.ts", "src/sub/b.ts"]);
	});

	test("one that does not parse is an error, not a search without results", async () => {
		write("ws/a.ts");
		for (const [glob, error] of [
			["*.{ts,js", "unclosed alternate group"],
			["*.ts}", "unopened alternate group"],
			["app/[id/*.ts", "unclosed character class"],
			["a\\", "dangling"],
			["*[9-0].ts", "invalid range; '9' > '0'"],
			["{a,[!b-a]}.ts", "invalid range; 'b' > 'a'"],
		] as const) {
			await expect(find(glob)).rejects.toThrow(error);
			await expect(grep("needle", { glob })).rejects.toThrow(error);
		}
		for (const glob of ["[]-a].ts", "[--a].ts", "[a-].ts", "[a-a].ts", "[!0-9-].ts"]) {
			expect(await find(glob), glob).toEqual(["a.ts"]);
		}
	});

	test("an empty alternative matches nothing, also in an ignore file", async () => {
		mkdirSync(join(root, "ws", ".git"), { recursive: true });
		write("ws/index.ts");
		write("ws/index.test.ts");
		expect(await find("*.{test.,}ts")).toEqual(["index.test.ts"]);
		expect(await grep("needle", { glob: "*.{test.,}ts" })).toEqual(["index.test.ts:1:needle"]);
		write("ws/.gitignore", "*.{test.,}ts\n");
		expect(await find("*.ts")).toEqual(["index.ts"]);
		expect(await grep("needle")).toEqual(["index.ts:1:needle"]);
	});

	test("an empty pattern, or the search folder itself, finds everything", async () => {
		write("ws/src/a.ts");
		expect(await find("")).toEqual(["src/", "src/a.ts"]);
		expect(await find("./")).toEqual(["src/", "src/a.ts"]);
	});
});

describe("expressions", () => {
	test("a dot crosses a CR and Unicode separators within a line, never an LF", async () => {
		write("ws/a.txt", "a\rb\na\u2028b\na\u2029b\na\nb\na.b\n");
		const matches = ["a.txt:1:a\rb", "a.txt:2:a\u2028b", "a.txt:3:a\u2029b", "a.txt:6:a.b"];
		expect(await grep("a.b")).toEqual(matches);
		expect(await grep("^a.*b$", { wholeFileBytes: 0, pieceBytes: 3 })).toEqual(matches);
		expect(await grep("a[.]b")).toEqual(["a.txt:6:a.b"]);
		expect(await grep("a\\.b")).toEqual(["a.txt:6:a.b"]);
	});

	test("decimal digits include any script, also inside classes", async () => {
		const numbers = ["zip:12", "zip:١٢", "zip:१२", "zip:４", "zip:𝟘"];
		write("ws/a.txt", [...numbers, "zip:Ⅳ", "zip:X"].join("\n"));
		const expected = numbers.map((line, i) => `a.txt:${i + 1}:${line}`);
		for (const pattern of ["zip:\\d+$", "^zip:[\\d]+$", "zip:[^\\D]+$", "^zip:[\\W\\d]+$"]) {
			expect(await grep(pattern), pattern).toEqual(expected);
		}
		expect(await grep("zip:\\D+$")).toEqual(["a.txt:6:zip:Ⅳ", "a.txt:7:zip:X"]);
		expect(await grep("^zip:[0-9]+$")).toEqual(["a.txt:1:zip:12"]);
	});

	test("Unicode whitespace includes NEXT LINE and excludes a zero-width no-break space", async () => {
		write("ws/a.txt", "a\u0085b\na\ufeffb\n");
		expect(await grep("a\\sb")).toEqual(["a.txt:1:a\u0085b"]);
		expect(await grep("a[\\s]b")).toEqual(["a.txt:1:a\u0085b"]);
		expect(await grep("a\\Sb")).toEqual(["a.txt:2:a\ufeffb"]);
		expect(await grep("a[^\\s]b")).toEqual(["a.txt:2:a\ufeffb"]);
	});

	test("one that ripgrep refuses is an error, not a search for another text", async () => {
		write("ws/a.ts", "*.ts Z h x{,3}\n");
		await expect(grep("*.ts")).rejects.toThrow("Nothing to repeat");
		await expect(grep("foo|*.ts")).rejects.toThrow("Nothing to repeat");
		await expect(grep("needle\\Z")).rejects.toThrow("unrecognized escape sequence \\Z");
		await expect(grep("\\h")).rejects.toThrow("unrecognized escape sequence \\h");
		await expect(grep("x{,3}")).rejects.toThrow("lower bound");
		// (A brace that starts no repetition is taken as text.)
		write("ws/b.ts", "import { a }\n");
		expect(await grep("import {")).toEqual(["b.ts:1:import { a }"]);
	});

	test("escapes of a character by its number, and of the bell", async () => {
		write("ws/a.txt", "A\nxQ1\na\n\u0007\nU00000041\n\u{1F600}\n");
		for (const pattern of ["\\x41", "\\u0041", "\\U00000041", "\\U{41}", "\\x{0000000041}", "[\\x41]"]) {
			expect(await grep(`^${pattern}$`), pattern).toEqual(["a.txt:1:A"]);
		}
		expect(await grep("\\a")).toEqual(["a.txt:4:\u0007"]);
		expect(await grep("[\\a]")).toEqual(["a.txt:4:\u0007"]);
		expect(await grep("^\\U0001F600$")).toEqual(["a.txt:6:\u{1F600}"]);
		for (const pattern of ["\\xQ1", "\\x4", "\\u004", "\\U0041", "\\x{}", "\\x{110000}", "\\u{d800}", "[\\xQ]"]) {
			await expect(grep(pattern), pattern).rejects.toThrow("needs the hexadecimal number");
		}
	});

	test("words of any script in a long line, as in a short one", async () => {
		const lines = [2233, 2234, 60_000].flatMap((length) => ["日".repeat(length), `${"日".repeat(length)}!`]);
		write("ws/a.txt", `${lines.join("\n")}\n`);
		const found = async (pattern: string) => {
			const result = await nativeGrep({
				root: join(root, "ws"),
				isDirectory: true,
				pattern,
				limit: 100,
				keepChars: 10,
				slowLines: "skip",
			});
			const numbers = (of: { lineNumber: number }[]) => of.map((line) => line.lineNumber);
			return { matched: numbers(result.matches), slow: numbers(result.slowLines) };
		};
		// (A line that could take too long is left to ripgrep, not searched for ASCII words.)
		expect(await found("^\\w+$")).toEqual({ matched: [1, 3], slow: [5, 6] });
		expect(await found("\\w\\W")).toEqual({ matched: [2, 4, 6], slow: [] });
		expect(await found("\\b!")).toEqual({ matched: [2, 4, 6], slow: [] });
	});

	test("a \\W in a class is of words of any script", async () => {
		const lines = ["日本!", "日本語", "Hello!", "é-", "é.", "é_", "é]", "日 本", "😀"];
		write("ws/a.txt", `${lines.join("\n")}\n`);
		const found = async (pattern: string) => (await grep(pattern)).map((line) => line.split(":").slice(2).join(":"));
		expect(await found("^\\w+[\\W.]$")).toEqual(["日本!", "Hello!", "é-", "é.", "é]"]);
		expect(await found("^é[\\W_]$")).toEqual(["é-", "é.", "é_", "é]"]);
		expect(await found("^é[^\\W_]?$")).toEqual([]);
		expect(await found("^é[^\\W-]$")).toEqual(["é_"]);
		expect(await found("^[^\\W]+$")).toEqual(["日本語", "é_"]);
		expect(await found("^\\w[\\W-]\\w$")).toEqual(["日 本"]);
		expect(await found("^[\\Wa-c]$")).toEqual(["😀"]);
		expect(await found("^é[\\W\\]]?[(&]?$")).toEqual(["é-", "é.", "é]"]);
	});

	test("words of any script", async () => {
		const lines = [
			"name: Über",
			"name: 日本",
			"name: -",
			"éfoo",
			"foo é",
			"привет мир",
			"мирный",
			"x.foo-é",
			"foo {ü}",
		];
		write("ws/a.txt", `${lines.join("\n")}\n`);
		const found = async (pattern: string) => (await grep(pattern)).map((line) => line.split(":").slice(2).join(":"));
		expect(await found("name: \\w+")).toEqual(["name: Über", "name: 日本"]);
		expect(await found("name: [\\w.-]+")).toEqual(["name: Über", "name: 日本", "name: -"]);
		expect(await found("\\bfoo\\b")).toEqual(["foo é", "x.foo-é", "foo {ü}"]);
		expect(await found("\\Bfoo")).toEqual(["éfoo"]);
		expect(await found("\\bмир\\b")).toEqual(["привет мир"]);
		expect(await found("при\\w+ \\w")).toEqual(["привет мир"]);
		expect(await found("foo\\W\\{\\w}")).toEqual(["foo {ü}"]);
		// (Without a text every match contains, a window of lines is searched at once.)
		expect(await found("^\\w+$")).toEqual(["éfoo", "мирный"]);
		expect(await found("\\{\\w\\}")).toEqual(["foo {ü}"]);
		expect(await found("^\\w+ \\w+$")).toEqual(["foo é", "привет мир"]);
		expect(await found("\\w\\W$")).toEqual(["foo {ü}"]);
	});

	test("a non-boundary never falls between the two halves of a character", async () => {
		write("ws/a.txt", "𐐀\na💙b\n𐐀a\n💙\n\n");
		expect(await grep("\\B")).toEqual(["a.txt:3:𐐀a", "a.txt:4:💙", "a.txt:5:"]);
	});

	test("an emoji is one character", async () => {
		const lines = ["icon: 🚀 go", "icon: x go", "'😀'", "'é'", "中文😀", "😀"];
		write("ws/a.txt", `${lines.join("\n")}\n`);
		write("ws/b.txt", "'z'\n");
		const found = async (pattern: string) => (await grep(pattern)).map((line) => line.split(":").slice(2).join(":"));
		for (const one of [".", "\\S", "\\D", "[^ ]"]) {
			expect(await found(`icon: ${one} go`), one).toEqual(["icon: 🚀 go", "icon: x go"]);
			expect(await found(`'${one}'`), one).toEqual(["'😀'", "'é'", "'z'"]);
		}
		expect(await found("^.$")).toEqual(["😀"]);
		expect(await found("^[^\\x00-\\x7f]{3}$")).toEqual(["中文😀"]);
		expect(await found("[^\\x00-\\x7f]{4}")).toEqual([]);
		expect(await found("'[😀🚀]'")).toEqual(["'😀'"]);
	});

	test("an empty text in either case matches each line once", async () => {
		write("ws/a.txt", "one\ntwo\n");
		expect(await grep("", { literal: true, ignoreCase: true })).toEqual(["a.txt:1:one", "a.txt:2:two"]);
	});
});

test("a context far larger than the files ends with them", async () => {
	const expected: string[] = [];
	for (let i = 10; i < 30; i++) {
		write(`ws/${i}.txt`, "before\nneedle\nafter\n");
		expected.push(`${i}.txt-1- before`, `${i}.txt:2: needle`, `${i}.txt-3- after`);
	}
	const start = performance.now();
	const result = await createGrepTool(join(root, "ws"), { native: true }).execute("t", {
		pattern: "needle",
		context: 30_000_000,
	});
	expect((result.content[0] as { text: string }).text).toBe(expected.join("\n"));
	expect(performance.now() - start).toBeLessThan(2000);
});
