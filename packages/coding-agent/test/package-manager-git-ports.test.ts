import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DefaultPackageManager } from "../src/core/package-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

const PORT_8443 = "https://git.example.org:8443/team/tools.git";
const PORT_9443 = "https://git.example.org:9443/team/tools.git";
const DEFAULT_PORT = "https://git.example.org/team/tools.git";

function git(args: string[], cwd: string): void {
	const result = spawnSync("git", args, { cwd, encoding: "utf-8" });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

describe("git packages on hosts with several ports", () => {
	let tempDir: string;
	let agentDir: string;
	let gitRoot: string;

	/** One repository per port, which git reads instead of the example URLs. Each has a file `name` with its port. */
	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "pi-git-ports-"));
		agentDir = join(tempDir, "agent");
		gitRoot = join(agentDir, "git");
		mkdirSync(agentDir);
		const config = join(tempDir, "gitconfig");
		vi.stubEnv("GIT_CONFIG_GLOBAL", config);
		for (const [name, url] of Object.entries({ "8443": PORT_8443, "9443": PORT_9443, default: DEFAULT_PORT })) {
			const repo = join(tempDir, "remotes", name);
			mkdirSync(repo, { recursive: true });
			git(["init", "-q", "--initial-branch=main"], repo);
			writeFileSync(join(repo, "name"), name);
			git(["add", "name"], repo);
			git(["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", name], repo);
			git(["config", "--file", config, `url.${repo}.insteadOf`, url], tempDir);
		}
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	function createManager(packages: string[]) {
		const settings = SettingsManager.inMemory({ packages });
		return { settings, manager: new DefaultPackageManager({ cwd: tempDir, agentDir, settingsManager: settings }) };
	}

	/** Clones `url` to the folder `host` of the user's packages, as an install before did. */
	function cloneTo(host: string, url: string): string {
		const checkout = join(gitRoot, host, "team", "tools");
		mkdirSync(join(checkout, ".."), { recursive: true });
		git(["clone", "-q", url, checkout], tempDir);
		return checkout;
	}

	const nameIn = (checkout: string | undefined) => checkout && readFileSync(join(checkout, "name"), "utf-8");

	// Upstream #13906. Only the enclosing project has a .git directory.
	it("does not treat a parent repository as an incomplete package checkout", async () => {
		const { manager } = createManager([]);
		git(["clone", "-q", DEFAULT_PORT, gitRoot], tempDir);
		mkdirSync(join(gitRoot, "git.example.org", "team", "tools"), { recursive: true });
		await expect(manager.install(DEFAULT_PORT)).rejects.toThrow();
		expect(nameIn(gitRoot)).toBe("default");
	});

	it("keeps the checkouts and settings entries of two ports apart", async () => {
		const { settings, manager } = createManager([]);
		await manager.installAndPersist(PORT_8443);
		await manager.installAndPersist(PORT_9443);

		expect(settings.getPackages()).toEqual([PORT_8443, PORT_9443]);
		expect(nameIn(manager.getInstalledPath(PORT_8443, "user"))).toBe("8443");
		expect(nameIn(manager.getInstalledPath(PORT_9443, "user"))).toBe("9443");

		expect(await manager.removeAndPersist(PORT_9443)).toBe(true);
		expect(settings.getPackages()).toEqual([PORT_8443]);
		expect(manager.getInstalledPath(PORT_9443, "user")).toBeUndefined();
		expect(nameIn(manager.getInstalledPath(PORT_8443, "user"))).toBe("8443");
	});

	it("uses, updates and removes a checkout in the folder without the port", async () => {
		const checkout = cloneTo("git.example.org", PORT_8443);
		const { manager } = createManager([PORT_8443]);
		expect(manager.getInstalledPath(PORT_8443, "user")).toBe(checkout);
		expect(manager.getInstalledPath(PORT_9443, "user")).toBeUndefined();

		const remote = join(tempDir, "remotes", "8443");
		writeFileSync(join(remote, "name"), "8443 again");
		git(["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qam", "again"], remote);
		await manager.install(PORT_8443);
		expect(nameIn(checkout)).toBe("8443 again");

		expect(await manager.removeAndPersist(PORT_9443)).toBe(false);
		expect(existsSync(checkout)).toBe(true);
		expect(await manager.removeAndPersist(PORT_8443)).toBe(true);
		expect(existsSync(checkout)).toBe(false);
	});

	it.skipIf(process.platform === "win32")("uses the checkout of a shorthand source in host:port", () => {
		const checkout = cloneTo("git.example.org:8443", PORT_8443);
		const { manager } = createManager([]);
		expect(manager.getInstalledPath("git:git.example.org:8443/team/tools", "user")).toBe(checkout);
	});

	it("gives the default port a checkout of its own beside one that is in its folder", async () => {
		const checkout = cloneTo("git.example.org", PORT_8443);
		const { manager } = createManager([PORT_8443]);
		await manager.install(DEFAULT_PORT);

		expect(manager.getInstalledPath(DEFAULT_PORT, "user")).toBe(checkout);
		expect(nameIn(checkout)).toBe("default");
		expect(manager.getInstalledPath(PORT_8443, "user")).toBe(join(gitRoot, "git.example.org+8443", "team", "tools"));
		expect(nameIn(manager.getInstalledPath(PORT_8443, "user"))).toBe("8443");
	});

	it("keeps the package working from the checkout of another port when its own cannot be cloned", async () => {
		const checkout = cloneTo("git.example.org", PORT_8443);
		vi.stubEnv("PI_OFFLINE", "");
		const { manager } = createManager([DEFAULT_PORT]);
		const remote = join(tempDir, "remotes", "default");
		renameSync(remote, `${remote}-gone`);

		await expect(manager.install(DEFAULT_PORT)).rejects.toThrow();
		await expect(manager.update(DEFAULT_PORT)).rejects.toThrow();
		expect(manager.getInstalledPath(DEFAULT_PORT, "user")).toBe(checkout);
		expect(nameIn(checkout)).toBe("8443");
		expect(existsSync(join(gitRoot, "git.example.org+8443"))).toBe(false);
	});

	it("does not delete a checkout of another repository", async () => {
		const checkout = cloneTo("git.example.org", PORT_8443);
		const { settings, manager } = createManager([DEFAULT_PORT]);
		const messages: Array<string | undefined> = [];
		manager.setProgressCallback((event) => messages.push(event.type === "progress" ? event.message : undefined));

		expect(await manager.removeAndPersist(DEFAULT_PORT)).toBe(true);
		expect(settings.getPackages()).toEqual([]);
		expect(nameIn(checkout)).toBe("8443");
		expect(messages).toContain(`Kept ${checkout}: it is a checkout of git.example.org:8443/team/tools`);
	});
});
