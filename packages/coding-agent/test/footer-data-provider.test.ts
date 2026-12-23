import { execFile, spawnSync } from "child_process";
import { EventEmitter } from "events";
import type * as FsModule from "fs";
import fs, {
	existsSync,
	type FSWatcher,
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	statfsSync,
	writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let resolvedBranch = "main";
// Tests that drive watcher events by hand turn native watchers off: macOS FSEvents can deliver the fixture's own
// writes after the watch starts, which schedules an extra refresh the test did not emit.
let nativeWatchers = true;

async function mockFs(importOriginal: () => Promise<typeof FsModule>): Promise<typeof FsModule> {
	const actual = await importOriginal();
	const watch = ((path: string, listener: (eventType: string, filename: string | null) => void) => {
		if (nativeWatchers) return actual.watch(path, listener);
		const watcher = new EventEmitter() as FSWatcher;
		watcher.on("change", listener);
		watcher.close = () => {};
		return watcher;
	}) as typeof actual.watch;
	const watchFile = ((...args: Parameters<typeof actual.watchFile>) => {
		if (nativeWatchers) return actual.watchFile(...args);
	}) as typeof actual.watchFile;
	const statfsSync = vi.fn(actual.statfsSync) as typeof actual.statfsSync;
	return { ...actual, default: actual, watch, watchFile, statfsSync } as typeof actual;
}

vi.mock("fs", mockFs);

vi.mock("child_process", () => ({
	execFile: vi.fn(
		(
			_command: string,
			args: readonly string[],
			_options: unknown,
			callback: (error: Error | null, stdout: string, stderr: string) => void,
		) => {
			if (args[1] === "symbolic-ref") {
				setTimeout(
					() =>
						callback(
							resolvedBranch ? null : new Error("detached"),
							resolvedBranch ? `${resolvedBranch}\n` : "",
							"",
						),
					0,
				);
				return;
			}
			setTimeout(() => callback(new Error("unsupported"), "", ""), 0);
		},
	),
	spawnSync: vi.fn((_command: string, args: readonly string[]) => {
		if (args[1] === "symbolic-ref") {
			return { status: resolvedBranch ? 0 : 1, stdout: resolvedBranch ? `${resolvedBranch}\n` : "", stderr: "" };
		}
		return { status: 1, stdout: "", stderr: "" };
	}),
}));

import { FooterDataProvider } from "../src/core/footer-data-provider.ts";

type WorktreeFixture = {
	worktreeDir: string;
	reftableDir: string;
};

function createPlainReftableRepo(tempDir: string): string {
	const repoDir = join(tempDir, "repo");
	mkdirSync(join(repoDir, ".git", "reftable"), { recursive: true });
	writeFileSync(join(repoDir, ".git", "HEAD"), "ref: refs/heads/.invalid\n");
	return repoDir;
}

function createPlainRepo(tempDir: string): string {
	const repoDir = join(tempDir, "repo");
	mkdirSync(join(repoDir, ".git"), { recursive: true });
	writeFileSync(join(repoDir, ".git", "HEAD"), "ref: refs/heads/main\n");
	return repoDir;
}

function createReftableWorktree(tempDir: string): WorktreeFixture {
	const repoDir = join(tempDir, "repo");
	const commonGitDir = join(repoDir, ".git");
	const gitDir = join(commonGitDir, "worktrees", "src");
	const worktreeDir = join(tempDir, "worktree");
	const reftableDir = join(commonGitDir, "reftable");

	mkdirSync(gitDir, { recursive: true });
	mkdirSync(reftableDir, { recursive: true });
	mkdirSync(worktreeDir, { recursive: true });

	writeFileSync(join(worktreeDir, ".git"), `gitdir: ${gitDir}\n`);
	writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/.invalid\n");
	writeFileSync(join(gitDir, "commondir"), "../..\n");
	writeFileSync(join(reftableDir, "tables.list"), "0\n");

	return { worktreeDir, reftableDir };
}

function emitReftableChange(provider: FooterDataProvider): void {
	const { reftableWatchers } = provider as unknown as { reftableWatchers: FSWatcher[] };
	expect(reftableWatchers.length).toBeGreaterThan(0);
	reftableWatchers.at(-1)?.emit("change", "change", "tables.list");
}

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
	const startedAt = Date.now();
	while (!condition()) {
		if (Date.now() - startedAt > timeoutMs) {
			throw new Error("Timed out waiting for condition");
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

describe("FooterDataProvider reftable branch detection", () => {
	let originalCwd: string;
	let tempDir: string;

	beforeEach(() => {
		originalCwd = process.cwd();
		tempDir = mkdtempSync(join(tmpdir(), "footer-data-provider-"));
		resolvedBranch = "main";
		nativeWatchers = true;
		vi.mocked(spawnSync).mockClear();
		vi.mocked(execFile).mockClear();
	});

	afterEach(() => {
		process.chdir(originalCwd);
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it("uses HEAD directly in a regular repo from a nested directory", () => {
		const repoDir = createPlainRepo(tempDir);
		const nestedDir = join(repoDir, "src", "nested");
		mkdirSync(nestedDir, { recursive: true });
		process.chdir(nestedDir);

		const provider = new FooterDataProvider(nestedDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
			expect(vi.mocked(spawnSync)).not.toHaveBeenCalled();
		} finally {
			provider.dispose();
		}
	});

	it("resolves the branch via git when HEAD is .invalid in a reftable repo", () => {
		const repoDir = createPlainReftableRepo(tempDir);
		process.chdir(repoDir);

		const provider = new FooterDataProvider(repoDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
			expect(vi.mocked(spawnSync)).toHaveBeenCalledWith(
				"git",
				["--no-optional-locks", "symbolic-ref", "--quiet", "--short", "HEAD"],
				expect.objectContaining({
					cwd: expect.stringMatching(/repo$/),
					encoding: "utf8",
					stdio: ["ignore", "pipe", "ignore"],
				}),
			);
		} finally {
			provider.dispose();
		}
	});

	it("resolves the branch via git in a reftable-backed worktree", () => {
		const { worktreeDir } = createReftableWorktree(tempDir);
		process.chdir(worktreeDir);

		const provider = new FooterDataProvider(worktreeDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
		} finally {
			provider.dispose();
		}
	});

	it("treats an unresolved .invalid reftable HEAD as detached", () => {
		const repoDir = createPlainReftableRepo(tempDir);
		process.chdir(repoDir);
		resolvedBranch = "";

		const provider = new FooterDataProvider(repoDir);
		try {
			expect(provider.getGitBranch()).toBe("detached");
		} finally {
			provider.dispose();
		}
	});

	// Drive debounce behavior explicitly; native fs.watch delivery can race watcher startup.
	it("does not notify listeners when reftable updates keep the same branch", async () => {
		vi.useFakeTimers();
		nativeWatchers = false;
		const { worktreeDir } = createReftableWorktree(tempDir);
		process.chdir(worktreeDir);

		const provider = new FooterDataProvider(worktreeDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
			vi.mocked(spawnSync).mockClear();
			const onBranchChange = vi.fn();
			provider.onBranchChange(onBranchChange);

			emitReftableChange(provider);
			await vi.advanceTimersByTimeAsync(501);

			expect(vi.mocked(execFile)).toHaveBeenCalledTimes(1);
			expect(vi.mocked(spawnSync)).not.toHaveBeenCalled();
			expect(provider.getGitBranch()).toBe("main");
			expect(onBranchChange).not.toHaveBeenCalled();
		} finally {
			provider.dispose();
			vi.useRealTimers();
		}
	});

	it("debounces rapid reftable updates into a single async refresh", async () => {
		vi.useFakeTimers();
		nativeWatchers = false;
		const { worktreeDir } = createReftableWorktree(tempDir);
		process.chdir(worktreeDir);

		const provider = new FooterDataProvider(worktreeDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
			vi.mocked(execFile).mockClear();

			emitReftableChange(provider);
			emitReftableChange(provider);
			emitReftableChange(provider);
			await vi.advanceTimersByTimeAsync(499);
			expect(vi.mocked(execFile)).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(2);
			expect(vi.mocked(execFile)).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(650);
			expect(vi.mocked(execFile)).toHaveBeenCalledTimes(1);
		} finally {
			provider.dispose();
			vi.useRealTimers();
		}
	});

	it("ignores an outstanding git reply after changing projects", async () => {
		vi.useFakeTimers();
		const { worktreeDir } = createReftableWorktree(tempDir);
		const other = createPlainRepo(join(tempDir, "other"));
		const provider = new FooterDataProvider(worktreeDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
			resolvedBranch = "previous-project";
			emitReftableChange(provider);
			await vi.advanceTimersByTimeAsync(500);
			expect(execFile).toHaveBeenCalledTimes(1);
			provider.setCwd(other);
			expect(provider.getGitBranch()).toBe("main");
			await vi.advanceTimersByTimeAsync(10);
			expect(provider.getGitBranch()).toBe("main");
		} finally {
			provider.dispose();
			vi.useRealTimers();
		}
	});

	it("updates the cached branch when the reftable directory changes", async () => {
		const { worktreeDir, reftableDir } = createReftableWorktree(tempDir);
		process.chdir(worktreeDir);

		const provider = new FooterDataProvider(worktreeDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
			resolvedBranch = "foo";
			const onBranchChange = vi.fn();
			provider.onBranchChange(onBranchChange);

			// Real fs watcher events can arrive late under full-suite load, and macOS FSEvents drops a change made
			// before its stream runs (it starts asynchronously after fs.watch returns): change the file again until a
			// refresh starts.
			for (let change = 1; vi.mocked(execFile).mock.calls.length === 0; change++) {
				expect(change, "no refresh after 10 changes of tables.list").toBeLessThanOrEqual(10);
				writeFileSync(join(reftableDir, "tables.list"), `${change}\n`);
				await waitFor(() => vi.mocked(execFile).mock.calls.length > 0, 2_000).catch(() => {});
			}
			await waitFor(() => provider.getGitBranch() === "foo", 10_000);

			expect(provider.getGitBranch()).toBe("foo");
			expect(onBranchChange).toHaveBeenCalledTimes(1);
		} finally {
			provider.dispose();
		}
	});

	it("catches worktree-private table changes during deferral and after an atomic replacement", async () => {
		const { worktreeDir, reftableDir } = createReftableWorktree(tempDir);
		const local = join(reftableDir, "..", "worktrees", "src", "reftable");
		mkdirSync(local);
		const list = join(local, "tables.list");
		writeFileSync(list, "0\n");
		const provider = new FooterDataProvider(worktreeDir, { deferGitWatcher: true });
		try {
			expect(provider.getGitBranch()).toBe("main");
			resolvedBranch = "before-watch";
			writeFileSync(list, "1\n");
			provider.startGitWatcher();
			await waitFor(() => provider.getGitBranch() === "before-watch");
			resolvedBranch = "after-watch";
			writeFileSync(join(local, "next-list"), "2\n");
			renameSync(join(local, "next-list"), list);
			await waitFor(() => provider.getGitBranch() === "after-watch");
		} finally {
			provider.dispose();
		}
	});

	it("continues watching a reftable directory replaced under a running provider", async () => {
		const repo = createPlainReftableRepo(tempDir);
		const tables = join(repo, ".git", "reftable");
		writeFileSync(join(tables, "tables.list"), "0\n");
		const provider = new FooterDataProvider(repo);
		try {
			expect(provider.getGitBranch()).toBe("main");
			renameSync(tables, join(repo, ".git", "former-tables"));
			mkdirSync(tables);
			resolvedBranch = "replaced";
			writeFileSync(join(tables, "tables.list"), "1\n");
			await waitFor(() => provider.getGitBranch() === "replaced");
			resolvedBranch = "next";
			writeFileSync(join(tables, "tables.list"), "2\n");
			await waitFor(() => provider.getGitBranch() === "next");
		} finally {
			provider.dispose();
		}
	});

	it("keeps other polling listeners when a provider leaves an unfamiliar filesystem", () => {
		const repoDir = createPlainReftableRepo(tempDir);
		const list = join(repoDir, ".git", "reftable", "tables.list");
		writeFileSync(list, "0\n");
		const listener = vi.fn();
		const sharedWatcher = fs.watchFile(list, { interval: 250 }, listener);
		vi.mocked(statfsSync).mockImplementation(() => {
			throw new Error("filesystem type unavailable");
		});
		const provider = new FooterDataProvider(repoDir);
		try {
			expect(sharedWatcher.listenerCount("change")).toBe(2);
			provider.dispose();
			expect(sharedWatcher.listeners("change")).toEqual([listener]);
		} finally {
			provider.dispose();
			fs.unwatchFile(list, listener);
			vi.mocked(statfsSync).mockReset();
		}
	});

	it("retries git watchers 5 seconds after an async fs.watch error", async () => {
		vi.useFakeTimers();
		const repoDir = createPlainRepo(tempDir);
		process.chdir(repoDir);

		const provider = new FooterDataProvider(repoDir);
		try {
			const providerWithInternals = provider as unknown as {
				headWatcher: FSWatcher | null;
			};
			const originalWatcher = providerWithInternals.headWatcher;
			expect(originalWatcher).not.toBeNull();
			expect(originalWatcher?.listenerCount("error")).toBeGreaterThan(0);

			originalWatcher?.emit("error", new Error("simulated EMFILE"));
			expect(providerWithInternals.headWatcher).toBeNull();

			await vi.advanceTimersByTimeAsync(4999);
			expect(providerWithInternals.headWatcher).toBeNull();

			await vi.advanceTimersByTimeAsync(1);
			expect(providerWithInternals.headWatcher).not.toBeNull();
			expect(providerWithInternals.headWatcher).not.toBe(originalWatcher);
		} finally {
			provider.dispose();
			vi.useRealTimers();
		}
	});
});

describe("FooterDataProvider deferred git watcher", () => {
	let originalCwd: string;
	let tempDir: string;

	type WatcherInternals = { headWatcher: FSWatcher | null; reftableWatchers: FSWatcher[] };
	const internals = (provider: FooterDataProvider) => provider as unknown as WatcherInternals;

	beforeEach(() => {
		originalCwd = process.cwd();
		tempDir = mkdtempSync(join(tmpdir(), "footer-data-provider-"));
		resolvedBranch = "main";
		vi.mocked(spawnSync).mockClear();
		vi.mocked(execFile).mockClear();
	});

	afterEach(() => {
		process.chdir(originalCwd);
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it("reads the branch from HEAD without attaching a watcher until startGitWatcher()", () => {
		const repoDir = createPlainRepo(tempDir);
		const provider = new FooterDataProvider(repoDir, { deferGitWatcher: true });
		try {
			expect(provider.getGitBranch()).toBe("main");
			expect(internals(provider).headWatcher).toBeNull();
			provider.startGitWatcher();
			expect(internals(provider).headWatcher).not.toBeNull();
		} finally {
			provider.dispose();
		}
	});

	it("reports a branch switch made before the watcher attached", async () => {
		const repoDir = createPlainRepo(tempDir);
		const provider = new FooterDataProvider(repoDir, { deferGitWatcher: true });
		try {
			expect(provider.getGitBranch()).toBe("main");
			const onBranchChange = vi.fn();
			provider.onBranchChange(onBranchChange);
			writeFileSync(join(repoDir, ".git", "HEAD"), "ref: refs/heads/feature\n");

			provider.startGitWatcher();
			await waitFor(() => provider.getGitBranch() === "feature");
			expect(onBranchChange).toHaveBeenCalledTimes(1);
		} finally {
			provider.dispose();
		}
	});

	it("does not notify when the branch did not change before the watcher attached", async () => {
		vi.useFakeTimers();
		const repoDir = createPlainRepo(tempDir);
		const provider = new FooterDataProvider(repoDir, { deferGitWatcher: true });
		try {
			expect(provider.getGitBranch()).toBe("main");
			const onBranchChange = vi.fn();
			provider.onBranchChange(onBranchChange);
			provider.startGitWatcher();
			await vi.advanceTimersByTimeAsync(10);
			expect(provider.getGitBranch()).toBe("main");
			expect(onBranchChange).not.toHaveBeenCalled();
		} finally {
			provider.dispose();
			vi.useRealTimers();
		}
	});

	it("attaches the reftable watcher in a worktree (.git is a file)", () => {
		const { worktreeDir } = createReftableWorktree(tempDir);
		const provider = new FooterDataProvider(worktreeDir, { deferGitWatcher: true });
		try {
			expect(internals(provider).reftableWatchers).toHaveLength(0);
			provider.startGitWatcher();
			expect(internals(provider).headWatcher).not.toBeNull();
			expect(internals(provider).reftableWatchers.length).toBeGreaterThan(0);
		} finally {
			provider.dispose();
		}
	});

	it("runs no git at start in an unchanged reftable repository", async () => {
		vi.useFakeTimers();
		const { worktreeDir } = createReftableWorktree(tempDir);
		const provider = new FooterDataProvider(worktreeDir, { deferGitWatcher: true });
		try {
			expect(provider.getGitBranch()).toBe("main");
			const onBranchChange = vi.fn();
			provider.onBranchChange(onBranchChange);
			provider.startGitWatcher();
			await vi.advanceTimersByTimeAsync(10);
			expect(execFile).not.toHaveBeenCalled();
			expect(onBranchChange).not.toHaveBeenCalled();
		} finally {
			provider.dispose();
			vi.useRealTimers();
		}
	});

	it("reports a reftable branch switch made before the watcher attached", async () => {
		const { worktreeDir, reftableDir } = createReftableWorktree(tempDir);
		const provider = new FooterDataProvider(worktreeDir, { deferGitWatcher: true });
		try {
			expect(provider.getGitBranch()).toBe("main");
			const onBranchChange = vi.fn();
			provider.onBranchChange(onBranchChange);
			resolvedBranch = "feature";
			writeFileSync(join(reftableDir, "tables.list"), "0\n1\n");

			provider.startGitWatcher();
			await waitFor(() => provider.getGitBranch() === "feature");
			expect(execFile).toHaveBeenCalledTimes(1);
			expect(onBranchChange).toHaveBeenCalledTimes(1);
		} finally {
			provider.dispose();
		}
	});

	it("ignores a queued directory event after disposal", () => {
		const provider = new FooterDataProvider(createPlainRepo(tempDir));
		const watcher = internals(provider).headWatcher;
		expect(watcher).not.toBeNull();
		provider.dispose();
		watcher?.emit("change", "rename", "reftable");
		expect(internals(provider).headWatcher).toBeNull();
	});

	it("reattaches the directory watches when an event omits the changed entry name", () => {
		const provider = new FooterDataProvider(createPlainReftableRepo(tempDir));
		try {
			const before = internals(provider).headWatcher;
			expect(before).not.toBeNull();
			before?.emit("change", "rename", null);
			expect(internals(provider).headWatcher).not.toBeNull();
			expect(internals(provider).headWatcher).not.toBe(before);
			expect(internals(provider).reftableWatchers).toHaveLength(1);
		} finally {
			provider.dispose();
		}
	});

	it("keeps the watcher deferred across setCwd()", () => {
		const repoDir = createPlainRepo(tempDir);
		const otherDir = join(tempDir, "other");
		mkdirSync(join(otherDir, ".git"), { recursive: true });
		writeFileSync(join(otherDir, ".git", "HEAD"), "ref: refs/heads/other\n");
		const provider = new FooterDataProvider(repoDir, { deferGitWatcher: true });
		try {
			provider.setCwd(otherDir);
			expect(provider.getGitBranch()).toBe("other");
			expect(internals(provider).headWatcher).toBeNull();
			provider.startGitWatcher();
			expect(internals(provider).headWatcher).not.toBeNull();
		} finally {
			provider.dispose();
		}
	});

	it("never attaches a watcher when disposed before startGitWatcher()", () => {
		const repoDir = createPlainRepo(tempDir);
		const provider = new FooterDataProvider(repoDir, { deferGitWatcher: true });
		provider.dispose();
		provider.startGitWatcher();
		expect(internals(provider).headWatcher).toBeNull();
	});

	it("attaches nothing outside a repository", () => {
		const provider = new FooterDataProvider(tempDir, { deferGitWatcher: true });
		try {
			provider.startGitWatcher();
			expect(provider.getGitBranch()).toBeNull();
			expect(internals(provider).headWatcher).toBeNull();
		} finally {
			provider.dispose();
		}
	});
});
