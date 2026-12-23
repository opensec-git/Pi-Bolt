import type * as NodeFs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DefaultPackageManager } from "../src/core/package-manager.ts";
import { loadPromptTemplates } from "../src/core/prompt-templates.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { loadSkillsFromDir } from "../src/core/skills.ts";

// Node lists a folder by name, Bun (the runtime of Pi-Bolt) in the file system's order: here the reverse.
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof NodeFs>();
	const readdirSync = ((...args: Parameters<typeof actual.readdirSync>) =>
		actual.readdirSync(...args).reverse()) as unknown as typeof actual.readdirSync;
	return { ...actual, readdirSync, default: { ...actual, readdirSync } };
});

describe("discovery order", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-order-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	const names = ["C", "a", "b", "z"];
	const skill = (name: string) => `---\nname: ${name.toLowerCase()}\ndescription: ${name}\n---\nbody\n`;

	it("finds extensions, skills, prompts and themes by name", async () => {
		const agentDir = join(dir, "agent");
		const cwd = join(dir, "work");
		for (const kind of ["extensions", "skills", "prompts", "themes"])
			mkdirSync(join(agentDir, kind), { recursive: true });
		mkdirSync(cwd);
		for (const name of names) {
			writeFileSync(join(agentDir, "extensions", `${name}.ts`), "export default () => {};\n");
			mkdirSync(join(agentDir, "skills", `${name}${name}`));
			writeFileSync(join(agentDir, "skills", `${name}${name}`, "SKILL.md"), skill(name));
			writeFileSync(join(agentDir, "prompts", `${name}.md`), "prompt\n");
			writeFileSync(join(agentDir, "themes", `${name}.json`), "{}");
		}
		const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager: SettingsManager.inMemory() });
		const resolved = await manager.resolve();
		const found = (resources: Array<{ path: string }>, name: (path: string) => string) =>
			resources
				.map((resource) => resource.path)
				.filter((path) => path.startsWith(agentDir))
				.map(name);

		expect(found(resolved.extensions, (path) => basename(path, ".ts"))).toEqual(names);
		expect(found(resolved.prompts, (path) => basename(path, ".md"))).toEqual(names);
		expect(found(resolved.themes, (path) => basename(path, ".json"))).toEqual(names);
		expect(found(resolved.skills, (path) => basename(dirname(path))[0]!)).toEqual(names);
		expect(
			loadSkillsFromDir({ dir: join(agentDir, "skills"), source: "user" }).skills.map((entry) => entry.description),
		).toEqual(names);
		expect(
			loadPromptTemplates({
				cwd,
				agentDir,
				promptPaths: [join(agentDir, "prompts")],
				includeDefaults: false,
			}).templates.map((template) => template.name),
		).toEqual(names);
	});
});
