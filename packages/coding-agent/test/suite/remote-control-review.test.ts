import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "../../src/core/session-manager.ts";
import { generateKeyPair } from "../../src/remote-control/noise.ts";
import { isSecretPath, REVIEW_LIMITS } from "../../src/remote-control/review.ts";
import { RemoteControlServer } from "../../src/remote-control/server.ts";
import { RemoteControlStore } from "../../src/remote-control/store.ts";
import { createHarness } from "./harness.ts";
import { connectTestClient, type TestClient } from "./remote-control-client.ts";

type Data = Record<string, unknown>;

describe("remote control review", () => {
	const cleanups: Array<() => unknown> = [];

	afterEach(async () => {
		while (cleanups.length > 0) await cleanups.pop()?.();
	});

	function tempDir(prefix = "pi-review-"): string {
		const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		return dir;
	}

	function git(cwd: string, ...args: string[]): string {
		return execFileSync(
			"git",
			["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
			{ cwd, encoding: "utf8" },
		);
	}

	/** A repository with two commits, then: `a.txt` modified, `new.txt` staged, `notes.md` untracked, `old.txt` renamed. */
	function makeRepo(): string {
		const repo = tempDir();
		git(repo, "init", "-q", "-b", "main");
		writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
		writeFileSync(join(repo, "old.txt"), "moving\n");
		mkdirSync(join(repo, "sub"));
		writeFileSync(join(repo, "sub", "x.ts"), "export const x = 1;\n");
		git(repo, "add", ".");
		git(repo, "commit", "-q", "-m", "first");
		writeFileSync(join(repo, "a.txt"), "one\ntwo\nthree\n");
		writeFileSync(join(repo, ".env"), "TOKEN=hunter2\n");
		git(repo, "add", ".");
		git(repo, "commit", "-q", "-m", "second", "-m", "with a body");
		writeFileSync(join(repo, "a.txt"), "one\n2\nthree\n");
		writeFileSync(join(repo, "new.txt"), "fresh\n");
		git(repo, "add", "new.txt");
		git(repo, "mv", "old.txt", "moved.txt");
		writeFileSync(join(repo, "notes.md"), "# notes\n");
		return repo;
	}

	async function connect(
		cwd: string,
		options: { readSecretFiles?: boolean } = {},
	): Promise<{ phone: TestClient; hello: Data }> {
		const harness = await createHarness({ sessionManager: SessionManager.inMemory(cwd) });
		cleanups.push(() => harness.cleanup());
		const server = new RemoteControlServer({
			store: new RemoteControlStore(tempDir("pi-review-store-")),
			getSession: () => harness.session,
			hostName: "test-host",
			version: "9.9.9",
			bindAddress: "127.0.0.1",
			readSecretFiles: () => options.readSecretFiles === true,
		});
		const port = await server.start();
		cleanups.push(() => server.stop());
		const phone = await connectTestClient(server.pairingUri([`ws://127.0.0.1:${port}/rc`]), generateKeyPair());
		cleanups.push(() => phone.close());
		const hello = await phone.waitFor((message) => message.type === "remote_hello");
		return { phone, hello };
	}

	async function ok(phone: TestClient, command: Data): Promise<Data> {
		const response = await phone.request(command);
		expect(response, JSON.stringify(response)).toMatchObject({ type: "response", success: true });
		return response.data as Data;
	}

	async function refused(phone: TestClient, command: Data): Promise<string> {
		const response = await phone.request(command);
		expect(response.success, JSON.stringify(response)).toBe(false);
		return String(response.error);
	}

	it("says it can review in remote_hello", async () => {
		const { hello } = await connect(tempDir());
		expect(hello.host).toMatchObject({ review: true });
	});

	it("reports branch, entries with kinds and line counts, and the total", async () => {
		const repo = makeRepo();
		const { phone } = await connect(repo);
		const status = await ok(phone, { type: "rc_git_status" });
		expect(status.repo).toBe(true);
		expect(status.truncated).toBe(false);
		expect(status.branch).toMatchObject({ head: "main", upstream: null, ahead: 0, behind: 0 });
		const entries = status.entries as Data[];
		const byPath = Object.fromEntries(entries.map((entry) => [entry.path, entry]));
		expect(byPath["a.txt"]).toMatchObject({
			index: null,
			worktree: "M",
			kind: "modified",
			staged: null,
			unstaged: { added: 1, removed: 1 },
		});
		expect(byPath["new.txt"]).toMatchObject({
			index: "A",
			worktree: null,
			kind: "added",
			staged: { added: 1, removed: 0 },
		});
		expect(byPath["notes.md"]).toMatchObject({ index: null, worktree: "?", kind: "untracked" });
		expect(byPath["moved.txt"]).toMatchObject({ index: "R", kind: "renamed", origPath: "old.txt" });
		expect(status.total).toEqual({ added: 2, removed: 1 });
	});

	it("keeps status, diffs and history inside a subfolder cwd, with paths relative to it", async () => {
		const repo = makeRepo();
		writeFileSync(join(repo, "sub", "x.ts"), "export const x = 2;\n");
		const { phone } = await connect(join(repo, "sub"));
		const status = await ok(phone, { type: "rc_git_status" });
		expect((status.entries as Data[]).map((entry) => entry.path)).toEqual(["x.ts"]);
		const diff = await ok(phone, { type: "rc_git_diff", path: "x.ts" });
		expect(diff.diff).toContain("+++ b/x.ts");
		const log = await ok(phone, { type: "rc_git_log" });
		expect((log.commits as Data[]).map((commit) => commit.subject)).toEqual(["first"]);
	});

	it("answers outside a repository without failing", async () => {
		const { phone } = await connect(tempDir());
		expect(await ok(phone, { type: "rc_git_status" })).toEqual({
			repo: false,
			branch: null,
			entries: [],
			total: { added: 0, removed: 0 },
			truncated: false,
		});
		expect(await ok(phone, { type: "rc_git_log" })).toEqual({ repo: false, commits: [], more: false });
	});

	it("diffs the unstaged, staged and untracked sides", async () => {
		const repo = makeRepo();
		const { phone } = await connect(repo);
		const unstaged = await ok(phone, { type: "rc_git_diff", path: "a.txt" });
		expect(unstaged).toMatchObject({ path: "a.txt", staged: false, untracked: false, truncated: false });
		expect(unstaged.diff).toContain("-two\n+2\n");
		const staged = await ok(phone, { type: "rc_git_diff", path: "new.txt", staged: true });
		expect(staged.diff).toContain("+fresh");
		const renamed = await ok(phone, { type: "rc_git_diff", path: "moved.txt", origPath: "old.txt", staged: true });
		expect(renamed.diff).toContain("rename from old.txt");
		const untracked = await ok(phone, { type: "rc_git_diff", path: "notes.md" });
		expect(untracked).toMatchObject({ untracked: true });
		expect(untracked.diff).toContain("+# notes");
	});

	it("cuts a large diff at a line end", async () => {
		const repo = makeRepo();
		const line = `${"x".repeat(99)}\n`;
		writeFileSync(join(repo, "big.txt"), line.repeat(Math.ceil((REVIEW_LIMITS.diffBytes * 1.5) / line.length)));
		const { phone } = await connect(repo);
		const diff = await ok(phone, { type: "rc_git_diff", path: "big.txt" });
		expect(diff.truncated).toBe(true);
		const text = String(diff.diff);
		expect(Buffer.byteLength(text)).toBeLessThanOrEqual(REVIEW_LIMITS.diffBytes);
		expect(text.endsWith("\n")).toBe(true);
	});

	it("refuses paths that leave the folder, by .., absolute path or symlink", async () => {
		const repo = makeRepo();
		const outside = tempDir("pi-review-outside-");
		writeFileSync(join(outside, "private.txt"), "private\n");
		symlinkSync(outside, join(repo, "link-dir"));
		symlinkSync(join(outside, "private.txt"), join(repo, "link-file"));
		const { phone } = await connect(repo);
		for (const type of ["rc_read_file", "rc_git_diff", "rc_list_dir"]) {
			expect(await refused(phone, { type, path: "../x" })).toContain("leaves the session's folder");
			expect(await refused(phone, { type, path: "sub/../../x" })).toContain("leaves the session's folder");
			expect(await refused(phone, { type, path: join(outside, "private.txt") })).toContain("relative");
		}
		expect(await refused(phone, { type: "rc_read_file", path: "link-file" })).toContain("leaves");
		expect(await refused(phone, { type: "rc_read_file", path: "link-dir/private.txt" })).toContain("leaves");
		expect(await refused(phone, { type: "rc_list_dir", path: "link-dir" })).toContain("leaves");
		expect(await refused(phone, { type: "rc_git_diff", path: "link-dir/private.txt" })).toContain("leaves");
		expect(await refused(phone, { type: "rc_read_file", path: 42 })).toContain("path must be a string");
	});

	it("lists a folder with kinds, sizes and symlinks", async () => {
		const repo = makeRepo();
		const outside = tempDir("pi-review-outside-");
		symlinkSync(outside, join(repo, "away"));
		symlinkSync(join(repo, "sub"), join(repo, "here"));
		const { phone } = await connect(repo);
		const listing = await ok(phone, { type: "rc_list_dir" });
		expect(listing.path).toBe("");
		const byName = Object.fromEntries((listing.entries as Data[]).map((entry) => [entry.name, entry]));
		expect(byName["a.txt"]).toMatchObject({ kind: "file", size: 12 });
		expect(byName.sub).toMatchObject({ kind: "dir" });
		expect(byName.here).toMatchObject({ kind: "dir", symlink: true });
		expect(byName.away).toMatchObject({ symlink: true, outside: true });
		expect(byName[".git"]).toMatchObject({ kind: "dir" });
		const nested = await ok(phone, { type: "rc_list_dir", path: "sub" });
		expect((nested.entries as Data[]).map((entry) => entry.name)).toEqual(["x.ts"]);
		expect(await refused(phone, { type: "rc_list_dir", path: "a.txt" })).toContain("not a folder");
	});

	it("reads text, flags binary files, and caps large ones", async () => {
		const repo = makeRepo();
		writeFileSync(join(repo, "image.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
		// A multi-byte character straddles the cap: the content stops before it.
		writeFileSync(join(repo, "large.txt"), `${"a".repeat(REVIEW_LIMITS.fileBytes - 1)}é and more`);
		const { phone } = await connect(repo);
		expect(await ok(phone, { type: "rc_read_file", path: "a.txt" })).toMatchObject({
			path: "a.txt",
			size: 12,
			binary: false,
			truncated: false,
			content: "one\n2\nthree\n",
		});
		const binary = await ok(phone, { type: "rc_read_file", path: "image.bin" });
		expect(binary).toMatchObject({ binary: true, truncated: false, size: 6 });
		expect(binary.content).toBeUndefined();
		const large = await ok(phone, { type: "rc_read_file", path: "large.txt" });
		expect(large.truncated).toBe(true);
		expect(large.content).toBe("a".repeat(REVIEW_LIMITS.fileBytes - 1));
		expect(await refused(phone, { type: "rc_read_file", path: "sub" })).toContain("not a file");
		if (process.platform !== "win32") {
			// Opening a FIFO for reading would wait for a writer.
			execFileSync("mkfifo", [join(repo, "pipe")]);
			expect(await refused(phone, { type: "rc_read_file", path: "pipe" })).toContain("not a file");
		}
		expect(await refused(phone, { type: "rc_read_file", path: "missing.txt" })).toContain("does not exist");
	});

	it("refuses secret files unless the user opted in, and withholds them from commits", async () => {
		const repo = makeRepo();
		mkdirSync(join(repo, "keys"));
		writeFileSync(join(repo, "keys", "id_ed25519"), "PRIVATE\n");
		writeFileSync(join(repo, "server.pem"), "PEM\n");
		const { phone } = await connect(repo);
		for (const path of [".env", "keys/id_ed25519", "server.pem", ".git/config"]) {
			expect(await refused(phone, { type: "rc_read_file", path })).toContain("looks like a secret file");
		}
		expect(await refused(phone, { type: "rc_git_diff", path: ".env" })).toContain("looks like a secret file");
		const log = await ok(phone, { type: "rc_git_log", limit: 1 });
		const second = (log.commits as Data[])[0];
		const shown = await ok(phone, { type: "rc_git_show", hash: second.hash });
		expect(shown.withheld).toEqual([".env"]);
		expect(shown.diff).toContain("+three");
		expect(shown.diff).not.toContain("hunter2");

		const { phone: trusting } = await connect(repo, { readSecretFiles: true });
		expect(await ok(trusting, { type: "rc_read_file", path: ".env" })).toMatchObject({ content: "TOKEN=hunter2\n" });
		const all = await ok(trusting, { type: "rc_git_show", hash: second.hash });
		expect(all.withheld).toEqual([]);
		expect(all.diff).toContain("hunter2");
	});

	it("refuses a folder path in a diff, so files below it are not shown past the secret check", async () => {
		const repo = makeRepo();
		mkdirSync(join(repo, "config"));
		writeFileSync(join(repo, "config", ".env"), "TOKEN=old\n");
		git(repo, "add", "config");
		git(repo, "commit", "-q", "-m", "config");
		writeFileSync(join(repo, "config", ".env"), "TOKEN=changed\n");
		const { phone } = await connect(repo);
		expect(await refused(phone, { type: "rc_git_diff", path: "config" })).toContain("not a file");
		git(repo, "add", "config");
		expect(await refused(phone, { type: "rc_git_diff", path: "config", staged: true })).toContain("not a file");
		// A deleted folder no longer exists on disk, but git still matches the files below it.
		git(repo, "rm", "-q", "-r", "-f", "config");
		expect(await refused(phone, { type: "rc_git_diff", path: "config", staged: true })).toContain("not a file");
		expect(await ok(phone, { type: "rc_git_diff", path: "a.txt" })).toMatchObject({ path: "a.txt" });
	});

	it("shows a submodule as commit ids even when the repository asks for its full diff", async () => {
		const repo = makeRepo();
		const module = join(repo, "module");
		mkdirSync(module);
		git(module, "init", "-q", "-b", "main");
		writeFileSync(join(module, ".env"), "TOKEN=module-old\n");
		git(module, "add", ".env");
		git(module, "commit", "-q", "-m", "one");
		// The nested repository is added as a gitlink, like a submodule.
		git(repo, "update-index", "--add", "--cacheinfo", `160000,${git(module, "rev-parse", "HEAD").trim()},module`);
		git(repo, "commit", "-q", "-m", "add module");
		git(repo, "config", "diff.submodule", "diff");
		writeFileSync(join(module, ".env"), "TOKEN=module-new\n");
		git(module, "commit", "-q", "-am", "two");
		const { phone } = await connect(repo);
		const unstaged = await ok(phone, { type: "rc_git_diff", path: "module" });
		expect(unstaged.diff).toContain("Subproject commit");
		expect(unstaged.diff).not.toContain("TOKEN");
		git(repo, "add", "module");
		const staged = await ok(phone, { type: "rc_git_diff", path: "module", staged: true });
		expect(staged.diff).not.toContain("TOKEN");
		git(repo, "commit", "-q", "-m", "bump module");
		const shown = await ok(phone, { type: "rc_git_show", hash: git(repo, "rev-parse", "HEAD").trim() });
		expect(shown.diff).toContain("Subproject commit");
		expect(shown.diff).not.toContain("TOKEN");
	});

	it.skipIf(process.platform === "win32")("never runs the repository's content filters", async () => {
		const repo = makeRepo();
		const markers = tempDir("pi-review-markers-");
		writeFileSync(join(repo, ".gitattributes"), "visible.txt filter=probe\nother.txt filter=pro.be\n");
		writeFileSync(join(repo, "visible.txt"), "one\n");
		writeFileSync(join(repo, "other.txt"), "one\n");
		git(repo, "add", ".gitattributes", "visible.txt", "other.txt");
		git(repo, "commit", "-q", "-m", "filtered files");
		git(repo, "config", "filter.probe.clean", `touch '${join(markers, "clean")}'; cat`);
		git(repo, "config", "filter.probe.required", "true");
		git(repo, "config", "filter.pro.be.process", `touch '${join(markers, "process")}'`);
		writeFileSync(join(repo, "visible.txt"), "two\n");
		writeFileSync(join(repo, "other.txt"), "two\n");
		writeFileSync(join(repo, "untracked.txt"), "new\n");
		const { phone } = await connect(repo);
		const status = await ok(phone, { type: "rc_git_status" });
		expect((status.entries as Data[]).map((entry) => entry.path)).toEqual(
			expect.arrayContaining(["visible.txt", "other.txt"]),
		);
		expect((await ok(phone, { type: "rc_git_diff", path: "visible.txt" })).diff).toContain("+two");
		expect((await ok(phone, { type: "rc_git_diff", path: "other.txt" })).diff).toContain("+two");
		git(repo, "-c", "filter.probe.clean=cat", "-c", "filter.pro.be.process=", "add", "visible.txt", "other.txt");
		await ok(phone, { type: "rc_git_diff", path: "visible.txt", staged: true });
		expect(readdirSync(markers)).toEqual([]);
	});

	it("refuses a folder as the source of a staged rename", async () => {
		const repo = makeRepo();
		mkdirSync(join(repo, "config"));
		const rest = Array.from({ length: 20 }, (_, i) => `SETTING_${i}=${i}\n`).join("");
		writeFileSync(join(repo, "config", ".env"), `TOKEN=old-secret\n${rest}`);
		git(repo, "add", "config");
		git(repo, "commit", "-q", "-m", "config");
		git(repo, "mv", "config/.env", "public.txt");
		const { phone } = await connect(repo);
		const error = await refused(phone, { type: "rc_git_diff", path: "public.txt", origPath: "config", staged: true });
		expect(error).toContain("not a file");
		expect(error).not.toContain("old-secret");
	});

	it("shows only commits, not a blob or tree by its id", async () => {
		const repo = makeRepo();
		const { phone } = await connect(repo);
		for (const object of ["HEAD:.env", "HEAD^{tree}"]) {
			const id = git(repo, "rev-parse", object).trim();
			const error = await refused(phone, { type: "rc_git_show", hash: id });
			expect(error).toContain("is not a commit");
			expect(error).not.toContain("hunter2");
		}
	});

	it("withholds a whole rename when either side is a secret file", async () => {
		const repo = makeRepo();
		mkdirSync(join(repo, "config"));
		// Enough unchanged lines that git detects the rename (50% similar).
		const rest = Array.from({ length: 20 }, (_, i) => `SETTING_${i}=${i}\n`).join("");
		writeFileSync(join(repo, "config", ".env"), `TOKEN=old-secret\n${rest}`);
		git(repo, "add", "config");
		git(repo, "commit", "-q", "-m", "config");
		git(repo, "mv", "config/.env", "config/public.txt");
		writeFileSync(join(repo, "config", "public.txt"), `TOKEN=changed\n${rest}`);
		writeFileSync(join(repo, "visible.txt"), "visible\n");
		git(repo, "add", "-A", "config", "visible.txt");
		git(repo, "commit", "-q", "-m", "rename");
		const { phone } = await connect(repo);
		const shown = await ok(phone, { type: "rc_git_show", hash: git(repo, "rev-parse", "HEAD").trim() });
		expect(shown.withheld).toEqual(["config/.env", "config/public.txt"]);
		expect(shown.diff).toContain("+visible");
		expect(shown.diff).not.toContain("TOKEN");
	});

	/** Commits files by their content, on top of what is staged, without writing them to disk. Returns the commit. */
	function commitFiles(repo: string, files: Record<string, string[]>): string {
		for (const [content, paths] of Object.entries(files)) {
			const options = { cwd: repo, encoding: "utf8" } as const;
			const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { ...options, input: content }).trim();
			const input = paths.map((path) => `100644 ${blob}\t${path}\0`).join("");
			execFileSync("git", ["update-index", "-z", "--add", "--index-info"], { ...options, input });
		}
		git(repo, "commit", "-q", "-m", "files");
		return git(repo, "rev-parse", "HEAD").trim();
	}

	/** Names of 226 characters: 12,000 of them are more than a command line takes by default on any system. */
	const longNames = (extension = "") =>
		Array.from({ length: 12_000 }, (_, i) => `${String(i).padStart(5, "0")}-${"n".repeat(220)}${extension}`);

	it("shows a commit with more paths than one command line takes, without its secret files", async () => {
		const repo = tempDir();
		git(repo, "init", "-q", "-b", "main");
		const rest = Array.from({ length: 20 }, (_, i) => `SETTING_${i}=${i}\n`).join("");
		writeFileSync(join(repo, ".env"), `TOKEN=hunter2\n${rest}`);
		git(repo, "add", "-f", ".env");
		git(repo, "commit", "-q", "-m", "first");
		git(repo, "mv", ".env", "00000-public.txt");
		const paths = longNames();
		const hash = commitFiles(repo, { "visible\n": paths, "hunter2\n": ["00001-dir/.npmrc"] });
		const { phone } = await connect(repo);
		const shown = await ok(phone, { type: "rc_git_show", hash });
		expect([...(shown.withheld as string[])].sort()).toEqual([".env", "00000-public.txt", "00001-dir/.npmrc"]);
		expect(shown.truncated).toBe(true);
		const diff = String(shown.diff);
		expect(diff).not.toContain("SETTING_");
		expect(diff).not.toContain("hunter2");
		// In order and none missing, across the groups of paths.
		const files = [...diff.matchAll(/^diff --git a\/(\S+) b\//gm)].map((match) => match[1]);
		expect(files.length).toBeGreaterThan(1000);
		expect(files).toEqual(paths.slice(0, files.length));
	});

	it("shows the other files of a commit whose secret files alone are more than one command line takes", async () => {
		const repo = tempDir();
		git(repo, "init", "-q", "-b", "main");
		const secrets = longNames(".pem");
		const hash = commitFiles(repo, { "hunter2\n": secrets, "visible\n": ["visible.txt"] });
		const { phone } = await connect(repo);
		const shown = await ok(phone, { type: "rc_git_show", hash });
		expect(shown.withheld).toHaveLength(secrets.length);
		expect(shown.diff).toContain("+visible");
		expect(shown.diff).not.toContain("hunter2");
	});

	// (Windows takes too few paths at once for the first commit.)
	it.skipIf(process.platform === "win32")(
		"shows each file once when a file became a folder in a commit with many paths",
		async () => {
			const repo = tempDir();
			git(repo, "init", "-q", "-b", "main");
			commitFiles(repo, { "old\n": ["zz"] });
			git(repo, "rm", "-q", "--cached", "zz");
			const paths = [...longNames().slice(0, 1000), "zz/a.txt", "zz/b.txt"];
			const hash = commitFiles(repo, { "visible\n": paths, "hunter2\n": [".npmrc"] });
			const { phone } = await connect(repo);
			const shown = await ok(phone, { type: "rc_git_show", hash });
			const files = [...String(shown.diff).matchAll(/^diff --git a\/(\S+) b\//gm)].map((match) => match[1]);
			expect(files.sort()).toEqual([...paths, "zz"].sort());

			git(repo, "rm", "-q", "--cached", "zz/a.txt", "zz/b.txt");
			commitFiles(repo, { "old\n": ["zz"] });
			git(repo, "rm", "-q", "--cached", "zz");
			// 7.4 MB of paths: Linux takes up to 6 MiB, and the list of a commit is read up to 8 MiB.
			const folder = `zz/${`${"d".repeat(199)}/`.repeat(8)}`;
			const below = longNames()
				.slice(0, 4000)
				.map((name) => folder + name);
			const large = commitFiles(repo, { "visible\n": below, "hunter3\n": [".npmrc"] });
			const error = await refused(phone, { type: "rc_git_show", hash: large });
			expect(error).toBe("The commit changes too many files to show");
		},
	);

	// (Windows allows no such names.)
	it.skipIf(process.platform === "win32")("takes the names in a commit literally", async () => {
		const repo = tempDir();
		git(repo, "init", "-q", "-b", "main");
		const secrets = [":(top)x/.env", "*/.env", "a b/.env", "\u00fc/.env", "-x/.env", "[a]/id_rsa", ":!b/.env"];
		const visible = [":(glob)**", ":!nothing", "-p", "[b]", "?", "a b.txt", "\u00fc.txt"];
		const hash = commitFiles(repo, { "hunter2\n": secrets, "visible\n": visible });
		const { phone } = await connect(repo);
		const shown = await ok(phone, { type: "rc_git_show", hash });
		expect([...(shown.withheld as string[])].sort()).toEqual([...secrets].sort());
		expect(String(shown.diff).match(/^\+visible$/gm)).toHaveLength(visible.length);
		expect(shown.diff).not.toContain("hunter2");
	});

	it("shows the same patch whatever the user's git config says", async () => {
		const repo = makeRepo();
		writeFileSync(join(repo, "a.txt"), "one\n\ntwo\n");
		git(repo, "commit", "-q", "-m", "blank line", "a.txt");
		writeFileSync(join(repo, "a.txt"), "one\n\n2\n");
		const { phone } = await connect(repo);
		const [second, first] = ["HEAD~1", "HEAD~2"].map((name) => git(repo, "rev-parse", name).trim());
		const patches = async () => [
			(await ok(phone, { type: "rc_git_diff", path: "a.txt" })).diff,
			(await ok(phone, { type: "rc_git_diff", path: "notes.md" })).diff,
			(await ok(phone, { type: "rc_git_show", hash: second })).diff,
			(await ok(phone, { type: "rc_git_show", hash: first })).diff,
		];
		const expected = await patches();
		for (const [name, value] of [
			["color.diff", "always"],
			["diff.srcPrefix", "old/"],
			["diff.dstPrefix", "new/"],
			["diff.suppressBlankEmpty", "true"],
			["log.showRoot", "false"],
		]) {
			git(repo, "config", name, value);
		}
		expect(await patches()).toEqual(expected);
		expect(expected[0]).toContain("--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n one\n \n-two\n+2\n");
		expect(expected[3]).toContain("+++ b/old.txt");
	});

	it("withholds a file that becomes a folder holding a secret file", async () => {
		const repo = makeRepo();
		writeFileSync(join(repo, "cfg"), "plain\n");
		git(repo, "add", "cfg");
		git(repo, "commit", "-q", "-m", "cfg file");
		git(repo, "rm", "-q", "cfg");
		mkdirSync(join(repo, "cfg"));
		writeFileSync(join(repo, "cfg", ".env"), "TOKEN=nested\n");
		git(repo, "add", "cfg");
		git(repo, "commit", "-q", "-m", "cfg folder");
		const { phone } = await connect(repo);
		const shown = await ok(phone, { type: "rc_git_show", hash: git(repo, "rev-parse", "HEAD").trim() });
		expect(shown.withheld).toEqual(expect.arrayContaining(["cfg", "cfg/.env"]));
		expect(shown.diff).not.toContain("nested");
	});

	it.skipIf(process.platform === "win32")("refuses a symlink that resolves to a secret file", async () => {
		const repo = makeRepo();
		mkdirSync(join(repo, "config"));
		writeFileSync(join(repo, "config", ".env"), "TOKEN=linked\n");
		mkdirSync(join(repo, ".ssh"));
		writeFileSync(join(repo, ".ssh", "config"), "Host x\n");
		symlinkSync(join(repo, "config", ".env"), join(repo, "alias.txt"));
		symlinkSync(join(repo, ".ssh"), join(repo, "keys-link"));
		const { phone } = await connect(repo);
		for (const path of ["alias.txt", "keys-link/config"]) {
			expect(await refused(phone, { type: "rc_read_file", path })).toContain("looks like a secret file");
			expect(await refused(phone, { type: "rc_git_diff", path })).toContain("looks like a secret file");
		}
		const { phone: trusting } = await connect(repo, { readSecretFiles: true });
		expect(await ok(trusting, { type: "rc_read_file", path: "alias.txt" })).toMatchObject({
			content: "TOKEN=linked\n",
		});
	});

	it("pages the history and shows a commit", async () => {
		const repo = makeRepo();
		const { phone } = await connect(repo);
		const first = await ok(phone, { type: "rc_git_log", limit: 1 });
		expect(first.more).toBe(true);
		const [newest] = first.commits as Data[];
		expect(newest).toMatchObject({
			subject: "second",
			body: "with a body",
			author: "Test",
			email: "test@example.com",
		});
		expect(newest.refs).toEqual(["HEAD -> main"]);
		const rest = await ok(phone, { type: "rc_git_log", limit: 10, skip: 1 });
		expect(rest.more).toBe(false);
		const [oldest] = rest.commits as Data[];
		expect(oldest).toMatchObject({ subject: "first", parents: [] });
		expect(newest.parents).toEqual([oldest.hash]);

		const shown = await ok(phone, { type: "rc_git_show", hash: String(oldest.short) });
		expect((shown.commit as Data).hash).toBe(oldest.hash);
		expect(shown.diff).toContain("+++ b/old.txt");
		expect(shown.truncated).toBe(false);
	});

	it("takes only a hex commit hash", async () => {
		const repo = makeRepo();
		const { phone } = await connect(repo);
		for (const hash of ["HEAD", "--output=/tmp/pwned", "main", "abc", "ABCDEF12", 7]) {
			expect(await refused(phone, { type: "rc_git_show", hash })).toContain("hash must be a commit hash");
		}
		expect(await refused(phone, { type: "rc_git_show", hash: "deadbeefdeadbeef" })).toBeTruthy();
	});

	it("matches the secret patterns", () => {
		for (const path of [
			".env",
			".env.local",
			"app/.envrc",
			"id_rsa",
			"home/.ssh/config",
			"a/.git/config",
			"cert.PEM",
			"store.p12",
			".npmrc",
			"auth.json",
			"id_ed25519.pub",
		]) {
			expect(isSecretPath(path), path).toBe(true);
		}
		for (const path of ["src/env.ts", "id_card.tsx", "README.md", "keys.ts", "environment/a.txt", "gitignore"]) {
			expect(isSecretPath(path), path).toBe(false);
		}
	});
});
