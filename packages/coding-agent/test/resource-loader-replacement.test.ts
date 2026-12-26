import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEventBus } from "../src/core/event-bus.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

describe("replacing an extension during discovery", () => {
	let cwd: string;

	beforeEach(() => {
		cwd = mkdtempSync(join(tmpdir(), "pi-replaced-extension-"));
	});

	afterEach(() => {
		rmSync(cwd, { recursive: true, force: true });
	});

	it("keeps only the active extension's listeners after a successful or aborted reload", async () => {
		const eventBus = createEventBus();
		const seen: string[] = [];
		eventBus.on("ready", () => seen.push("host"));
		let generation = 0;
		let failOverride = false;
		const loader = new DefaultResourceLoader({
			cwd,
			agentDir: join(cwd, "agent"),
			settingsManager: SettingsManager.inMemory(),
			noContextFiles: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			eventBus,
			extensionsOverride: (base) => {
				if (failOverride) throw new Error("bad override");
				return base;
			},
			extensionFactories: [
				(pi) => {
					const current = String(++generation);
					pi.events.on("ready", () => seen.push(current));
				},
			],
		});

		await loader.reload();
		await loader.reload();
		await expect(
			loader.reload({
				resolveProjectTrust: async () => {
					throw new Error("cancelled");
				},
			}),
		).rejects.toThrow("cancelled");
		eventBus.emit("ready", undefined);
		expect(seen).toEqual(["host", "2"]);
		failOverride = true;
		await expect(loader.reload()).rejects.toThrow("bad override");
		failOverride = false;
		await loader.reload();
		eventBus.emit("ready", undefined);
		expect(seen).toEqual(["host", "2", "host", "5"]);
	});

	it("leaves the extensions of an open session working when its loader is reloaded for another session", async () => {
		const agentDir = join(cwd, "agent");
		const settingsManager = SettingsManager.inMemory();
		const eventBus = createEventBus();
		const seen: string[] = [];
		let generation = 0;
		const loader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager,
			noContextFiles: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			eventBus,
			extensionFactories: [
				(pi) => {
					const current = String(++generation);
					pi.events.on("ready", () => seen.push(current));
					pi.registerCommand("mark", { handler: async () => pi.appendEntry("mark", current) });
				},
			],
		});
		const open = async () => {
			const options = { cwd, agentDir, settingsManager, resourceLoader: loader };
			return (await createAgentSession({ ...options, sessionManager: SessionManager.inMemory(cwd) })).session;
		};
		const marks = (session: Awaited<ReturnType<typeof open>>) =>
			session.sessionManager.getEntries().flatMap((entry) => (entry.type === "custom" ? [entry.data] : []));

		await loader.reload();
		const first = await open();
		await loader.reload();
		const second = await open();
		await first.prompt("/mark");
		await second.prompt("/mark");
		expect([marks(first), marks(second)]).toEqual([["1"], ["2"]]);

		first.dispose();
		eventBus.emit("ready", undefined);
		expect(seen).toEqual(["2"]);
		second.dispose();
	});

	it.each([
		{ builtin: true, preflight: false },
		{ builtin: true, preflight: true },
		{ builtin: false, preflight: false },
		{ builtin: false, preflight: true },
	])(
		"keeps only the winner's listeners and defaults (builtin $builtin, preflight $preflight)",
		async ({ builtin, preflight }) => {
			const eventBus = createEventBus();
			const seen: string[] = [];
			const loader = new DefaultResourceLoader({
				cwd,
				agentDir: join(cwd, "agent"),
				settingsManager: SettingsManager.inMemory(),
				noContextFiles: true,
				noSkills: true,
				noPromptTemplates: true,
				noThemes: true,
				eventBus,
				extensionFactories: [
					{
						name: "fallback",
						builtin,
						replaceable: true,
						factory(pi) {
							pi.events.on("ready", () => seen.push("fallback"));
							pi.registerFlag("shared", { type: "boolean", default: false });
							pi.registerFlag("fallback-only", { type: "boolean", default: true });
						},
					},
					{
						name: "winner",
						factory(pi) {
							pi.events.on("ready", () => seen.push("winner"));
							pi.registerFlag("shared", { type: "boolean", default: true });
						},
					},
				],
			});

			await loader.reload(preflight ? { resolveProjectTrust: async () => true } : undefined);
			const { extensions, runtime } = loader.getExtensions();
			expect(extensions.map((e) => e.path)).toEqual(["<inline:winner>"]);
			eventBus.emit("ready", undefined);
			expect({ seen, defaults: Object.fromEntries(runtime.flagValues) }).toEqual({
				seen: ["winner"],
				defaults: { shared: true },
			});
		},
	);
});
