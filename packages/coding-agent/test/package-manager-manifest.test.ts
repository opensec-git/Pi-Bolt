import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DefaultPackageManager } from "../src/core/package-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

describe("filtering package resources", () => {
	let cwd: string;
	let pkg: string;

	beforeEach(() => {
		cwd = mkdtempSync(join(tmpdir(), "pi-package-manifest-"));
		pkg = join(cwd, "pkg");
		mkdirSync(join(pkg, "extensions"), { recursive: true });
		mkdirSync(join(pkg, "prompts"));
		writeFileSync(join(pkg, "extensions", "helper.ts"), "export const value = 1;");
		writeFileSync(join(pkg, "prompts", "ask.md"), "Ask");
		writeFileSync(join(pkg, "package.json"), JSON.stringify({ pi: { prompts: ["./prompts/ask.md"] } }));
	});

	afterEach(() => {
		rmSync(cwd, { recursive: true, force: true });
	});

	it.each([{ filter: {} }, { filter: { extensions: ["+extensions/helper.ts"] } }, { filter: { prompts: ["*.md"] } }])(
		"keeps undeclared resources out of a filtered package with $filter",
		async ({ filter }) => {
			const settingsManager = SettingsManager.inMemory({ packages: [{ source: pkg, ...filter }] });
			const manager = new DefaultPackageManager({ cwd, agentDir: join(cwd, "agent"), settingsManager });

			const result = await manager.resolve(undefined, undefined, new Set(["extensions", "prompts"]));
			expect(result.prompts.map((r) => r.path)).toEqual([join(pkg, "prompts", "ask.md")]);
			expect(result.extensions).toEqual([]);
		},
	);

	it("limits a project's additions to extensions declared by the package", async () => {
		const settingsManager = SettingsManager.inMemory({ packages: [pkg] });
		settingsManager.setProjectPackages([{ source: pkg, autoload: false, extensions: ["+extensions/helper.ts"] }]);
		const manager = new DefaultPackageManager({ cwd, agentDir: join(cwd, "agent"), settingsManager });

		const result = await manager.resolve(undefined, undefined, new Set(["extensions"]));
		expect(result.extensions).toEqual([]);
	});

	it("keeps convention-based resources for metadata-only manifests", async () => {
		writeFileSync(join(pkg, "package.json"), JSON.stringify({ pi: { messages: "read-only" } }));
		const settingsManager = SettingsManager.inMemory({ packages: [{ source: pkg, extensions: ["*.ts"] }] });
		const manager = new DefaultPackageManager({ cwd, agentDir: join(cwd, "agent"), settingsManager });

		const result = await manager.resolve(undefined, undefined, new Set(["extensions", "prompts"]));
		expect(result.prompts.map((r) => r.path)).toEqual([join(pkg, "prompts", "ask.md")]);
		expect(result.extensions.map((r) => r.path)).toEqual([join(pkg, "extensions", "helper.ts")]);
	});

	it.each(["index.ts", "index.js"])("loads a local directory and its %s entry only once", async (file) => {
		const entry = join(cwd, file);
		writeFileSync(entry, "export default function() {}");
		const settingsManager = SettingsManager.inMemory({ packages: [cwd, entry] });
		const manager = new DefaultPackageManager({ cwd, agentDir: join(cwd, "agent"), settingsManager });

		const result = await manager.resolve();
		expect(result.extensions.map((r) => r.path)).toEqual([entry]);
	});

	it("respects the requested resource types for local files and directories", async () => {
		const entry = join(cwd, "index.ts");
		writeFileSync(entry, "export default function() {}");
		const settingsManager = SettingsManager.inMemory({ packages: [cwd, entry] });
		const manager = new DefaultPackageManager({ cwd, agentDir: join(cwd, "agent"), settingsManager });

		const result = await manager.resolve(undefined, undefined, new Set(["prompts"]));
		expect(result.extensions).toEqual([]);
	});

	it("preserves module resolution order for a bare directory with both JavaScript and TypeScript", async () => {
		const js = join(cwd, "index.js");
		writeFileSync(js, "export default function() {}");
		writeFileSync(join(cwd, "index.ts"), "export default function() {}");
		const settingsManager = SettingsManager.inMemory({ packages: [cwd] });
		const manager = new DefaultPackageManager({ cwd, agentDir: join(cwd, "agent"), settingsManager });

		const result = await manager.resolve();
		expect(result.extensions.map((r) => r.path)).toEqual([js]);
	});

	it("lets a project delta disable a user's local directory entry", async () => {
		const entry = join(cwd, "index.ts");
		writeFileSync(entry, "export default function() {}");
		const settingsManager = SettingsManager.inMemory({ packages: [cwd] });
		settingsManager.setProjectPackages([{ source: cwd, autoload: false, extensions: ["-index.ts"] }]);
		const manager = new DefaultPackageManager({ cwd, agentDir: join(cwd, "agent"), settingsManager });

		const result = await manager.resolve();
		expect(result.extensions).toMatchObject([{ path: entry, enabled: false, metadata: { scope: "project" } }]);
	});

	it.each([
		{ filter: { prompts: [] }, enabled: true },
		{ filter: { extensions: ["*.ts"] }, enabled: true },
		{ filter: { extensions: ["-index.ts"] }, enabled: false },
		{ filter: { extensions: [] }, enabled: false },
		{ filter: { extensions: ["-"] }, enabled: false },
	])("applies $filter to a local directory entry", async ({ filter, enabled }) => {
		const entry = join(cwd, "index.ts");
		writeFileSync(entry, "export default function() {}");
		const settingsManager = SettingsManager.inMemory({ packages: [{ source: cwd, ...filter }] });
		const manager = new DefaultPackageManager({ cwd, agentDir: join(cwd, "agent"), settingsManager });

		const result = await manager.resolve();
		expect(result.extensions).toMatchObject([{ path: entry, enabled }]);
	});
});
