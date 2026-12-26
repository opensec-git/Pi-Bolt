import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

describe("resources discovered by extensions", () => {
	let cwd: string;

	beforeEach(() => {
		cwd = mkdtempSync(join(tmpdir(), "pi-resource-discovery-"));
	});

	afterEach(() => {
		rmSync(cwd, { recursive: true, force: true });
	});

	it("keeps distinct warnings from one extension and folds identical ones across discovery passes", async () => {
		const path = join(cwd, "capabilities.js");
		writeFileSync(
			path,
			`export default function(pi) {
				pi.registerCapabilities({ colours: true, sizes: true });
				pi.registerCapabilities({ colours: true });
			}`,
		);
		const loader = new DefaultResourceLoader({
			cwd,
			agentDir: join(cwd, "agent"),
			settingsManager: SettingsManager.inMemory({ extensions: [path] }),
			noContextFiles: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
		});

		await loader.reload({ resolveProjectTrust: async () => true });
		expect(loader.getExtensions().warnings).toEqual([
			{ path, warning: expect.stringContaining('unknown capability "colours"') },
			{ path, warning: expect.stringContaining('unknown capability "sizes"') },
		]);
	});

	it("reports a null package manifest on reload and keeps the other extensions running", async () => {
		const pkg = join(cwd, "package");
		mkdirSync(join(pkg, "extensions"), { recursive: true });
		writeFileSync(join(pkg, "extensions", "main.ts"), "export default function() {}");
		const manifest = join(pkg, "package.json");
		writeFileSync(manifest, "{}");
		const loader = new DefaultResourceLoader({
			cwd,
			agentDir: join(cwd, "agent"),
			settingsManager: SettingsManager.inMemory({ packages: [pkg] }),
			noContextFiles: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			extensionFactories: [{ name: "other", factory: () => {} }],
		});
		await loader.reload();
		writeFileSync(manifest, "null");
		await loader.reload();
		expect(loader.getExtensions().extensions.map((e) => e.path)).toContain("<inline:other>");
		expect(loader.getExtensions().warnings).toContainEqual({
			path: manifest,
			warning: expect.stringContaining("Cannot read the package manifest"),
		});
	});

	it("respects disabled resource types and keeps the explicit paths on startup and reload", async () => {
		const base = JSON.parse(
			readFileSync(new URL("../src/modes/interactive/theme/dark.json", import.meta.url), "utf-8"),
		) as Record<string, unknown>;
		const resources = (name: string) => {
			const skill = join(cwd, `${name}-skill.md`);
			const prompt = join(cwd, `${name}-prompt.md`);
			const theme = join(cwd, `${name}-theme.json`);
			writeFileSync(skill, `---\nname: ${name}-skill\ndescription: A skill\n---\nContent`);
			writeFileSync(prompt, "Prompt");
			writeFileSync(theme, JSON.stringify({ ...base, name: `${name}-theme` }));
			return { skill, prompt, theme };
		};
		const explicit = resources("explicit");
		const discovered = resources("discovered");
		const loader = new DefaultResourceLoader({
			cwd,
			agentDir: join(cwd, "agent"),
			settingsManager: SettingsManager.inMemory(),
			noContextFiles: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			additionalSkillPaths: [explicit.skill],
			additionalPromptTemplatePaths: [explicit.prompt],
			additionalThemePaths: [explicit.theme],
		});

		const metadata = { source: "extension:discovery", scope: "temporary", origin: "top-level" } as const;
		for (let i = 0; i < 2; i++) {
			await loader.reload();
			loader.extendResources({
				skillPaths: [{ path: discovered.skill, metadata }],
				promptPaths: [{ path: discovered.prompt, metadata }],
				themePaths: [{ path: discovered.theme, metadata }],
			});
			expect({
				skills: loader.getSkills().skills.map((s) => s.name),
				prompts: loader.getPrompts().prompts.map((p) => p.name),
				themes: loader.getThemes().themes.map((t) => t.name),
			}).toEqual({ skills: ["explicit-skill"], prompts: ["explicit-prompt"], themes: ["explicit-theme"] });
		}
	});
});
