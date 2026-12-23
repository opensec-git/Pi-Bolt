import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModel } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

describe("AgentSession.reload() while the extensions load", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-reload-overlap-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	/** A session whose extension takes until `finish` to load again; `log` has its loads, starts and ends. */
	async function createSession() {
		const log: string[] = [];
		let loads = 0;
		let started = () => {};
		let finish = () => {};
		const loading = new Promise<void>((resolve) => {
			started = resolve;
		});
		const held = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const settingsManager = SettingsManager.inMemory();
		const resourceLoader = new DefaultResourceLoader({
			cwd: dir,
			agentDir: dir,
			settingsManager,
			extensionFactories: [
				async (pi) => {
					const load = ++loads;
					pi.on("session_start", () => void log.push(`start ${load}`));
					pi.on("session_shutdown", () => void log.push(`end ${load}`));
					if (load !== 2) return;
					started();
					await held;
				},
			],
		});
		await resourceLoader.reload();
		const { session } = await createAgentSession({
			cwd: dir,
			agentDir: dir,
			model: getModel("anthropic", "claude-sonnet-4-6")!,
			settingsManager,
			sessionManager: SessionManager.inMemory(),
			resourceLoader,
		});
		await session.bindExtensions({});
		return { session, log, loading, finish };
	}

	it("refuses another reload", async () => {
		const { session, log, loading, finish } = await createSession();
		const reload = session.reload();
		await loading;
		await expect(session.reload()).rejects.toThrow("Wait for the current reload to finish");
		finish();
		await reload;
		expect(log).toEqual(["start 1", "end 1", "start 2"]);
		await session.reload();
		expect(log.slice(3)).toEqual(["end 2", "start 3"]);
		session.dispose();
	});

	it("keeps the extensions when a package.json cannot be parsed", async () => {
		const { session, log, finish } = await createSession();
		finish();
		mkdirSync(join(dir, "package", "extensions"), { recursive: true });
		writeFileSync(join(dir, "package", "extensions", "extra.ts"), "export default function() {}");
		writeFileSync(join(dir, "package", "package.json"), "{");
		session.settingsManager.setPackages([join(dir, "package")]);
		await session.reload();
		expect(log).toEqual(["start 1", "end 1", "start 2"]);
		const { extensions, warnings } = session.resourceLoader.getExtensions();
		expect(extensions).toHaveLength(2);
		expect(warnings?.map(({ path }) => path)).toEqual([join(dir, "package", "package.json")]);
		session.dispose();
	});

	it("starts no extension in a session closed meanwhile", async () => {
		const { session, log, loading, finish } = await createSession();
		const reload = session.reload();
		await loading;
		session.dispose();
		finish();
		await reload;
		expect(log).toEqual(["start 1", "end 1"]);
	});
});
