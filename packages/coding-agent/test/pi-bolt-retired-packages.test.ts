import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DefaultPackageManager } from "../src/core/package-manager.ts";
import { defaultToolNamesFor, SettingsManager } from "../src/core/settings-manager.ts";
import type * as PiBolt from "../src/pi-bolt.ts";
import { resolveCompilePackages } from "../src/pi-bolt-compile.ts";

// A Pi-Bolt build (scripts/build-pi.sh defines PIBOLT_BUILD); the tests run as Pi otherwise. (vi.mock runs before the imports.)
vi.mock("../src/pi-bolt.ts", async (importOriginal) => ({
	...(await importOriginal<typeof PiBolt>()),
	PIBOLT: { version: "1.7.3", variant: "x64", jit: false },
}));

describe("a retired package that settings still list (opensec-pi-fff)", () => {
	let dir: string;
	let agentDir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-bolt-retired-"));
		agentDir = join(dir, "agent");
		mkdirSync(agentDir);
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	function installed(name: string): string {
		const root = join(agentDir, "npm", "node_modules", name);
		mkdirSync(root, { recursive: true });
		writeFileSync(
			join(root, "package.json"),
			JSON.stringify({ name, version: "0.11.3", pi: { extensions: ["index.js"] } }),
		);
		writeFileSync(join(root, "index.js"), 'throw new Error("bun:ffi requires the JIT");\n');
		return join(root, "index.js");
	}

	function manager(settings: object): DefaultPackageManager {
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify(settings));
		return new DefaultPackageManager({ cwd: dir, agentDir, settingsManager: SettingsManager.create(dir, agentDir) });
	}

	test.each([
		["in packages", { packages: ["npm:opensec-pi-fff", "npm:other"] }],
		["pinned", { packages: ["npm:opensec-pi-fff@0.11.0", "npm:other"] }],
		["filtered", { packages: [{ source: "npm:opensec-pi-fff@0.11.3", skills: [] }, "npm:other"] }],
		[
			"in piBolt.packages",
			{ packages: ["npm:other"], piBolt: { packages: ["npm:opensec-pi-fff@0.11.3"], packagesOverlay: true } },
		],
	])("is not loaded, %s, and grep and find stay on", async (_where, settings) => {
		const entry = installed("opensec-pi-fff");
		const other = installed("other");
		const { extensions, installFailures } = await manager(settings).resolve();
		const paths = extensions.map((extension) => extension.path);
		expect(paths).toContain(other);
		expect(paths).not.toContain(entry);
		expect(installFailures).toEqual([]);
		expect(defaultToolNamesFor(paths)).toEqual(["read", "bash", "edit", "write", "grep", "find"]);
	});

	test("is neither installed when missing nor updated, and its entry and files stay", async () => {
		const settings = { packages: ["npm:opensec-pi-fff"] };
		const onMissing = vi.fn(async () => "error" as const);
		expect((await manager(settings).resolve(onMissing)).extensions).toEqual([]);
		expect(onMissing).not.toHaveBeenCalled();

		const entry = installed("opensec-pi-fff");
		const packages = manager(settings);
		const progress = vi.fn();
		packages.setProgressCallback(progress);
		await packages.update();
		await packages.update("npm:opensec-pi-fff");
		expect(progress).not.toHaveBeenCalled();
		expect(await packages.checkForAvailableUpdates()).toEqual([]);
		expect(existsSync(entry)).toBe(true);
		// (In piBolt.packages: Pi-Bolt moves OpenSec's packages there from Pi's list.)
		expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")).piBolt.packages).toEqual(
			settings.packages,
		);
		expect(packages.listConfiguredPackages().map((pkg) => pkg.source)).toEqual(settings.packages);
	});

	test("installing it says why not", async () => {
		await expect(manager({}).install("npm:opensec-pi-fff@0.11.3")).rejects.toThrow("no longer used by Pi-Bolt");
	});

	test("pi-bolt compile passes over it", async () => {
		installed("opensec-pi-fff");
		manager({ packages: ["npm:opensec-pi-fff"] });
		const { packages, passedOver } = await resolveCompilePackages(agentDir, dir);
		expect(packages).toEqual([]);
		expect(passedOver).toEqual([{ path: "npm:opensec-pi-fff", reason: "no longer used by Pi-Bolt" }]);
	});

	test("a package that only has its name in its own is loaded", async () => {
		const entry = installed("opensec-pi-fff-extras");
		const { extensions } = await manager({ packages: ["npm:opensec-pi-fff-extras"] }).resolve();
		expect(extensions.map((extension) => extension.path)).toEqual([entry]);
	});
});
