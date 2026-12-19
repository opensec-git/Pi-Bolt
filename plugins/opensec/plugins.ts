/**
 * OpenSec's extensions compiled into Pi-Bolt's release executables: opensec-pi-subagents and opensec-pi-todo, at the versions
 * extensions.txt pins (package.json, package-lock.json: `npm ci --ignore-scripts`, then `node prepare.mjs`, here before building).
 *
 * Build:  scripts\build-pi.ps1 -Plugins plugins\opensec\plugins.ts -Out out\pi-bolt   (scripts\package-release.ps1 does)
 *
 * Each package's own entry (dist-bun/index.js) hands Pi's modules to its core (dist-bun/core.cjs) on a global and loads the core
 * by a path it works out at run time, which a compiled executable has no file for. This does the same with the core imported,
 * so that it is compiled ahead of time with Pi. Being named and built-in, each can be turned off (`-builtin:<name>` in the
 * `extensions` setting, or `pi-bolt config`), and a copy installed from npm replaces it (replaceable) rather than conflicting.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";

type HostModuleLoaders = Record<string, () => unknown>;

/**
 * What each package's entry does first: its core asks this global for the modules Pi provides.
 * Resolving lazily via cached loaders avoids eagerly evaluating modules (such as the full
 * `@earendil-works/pi-coding-agent` barrel or unused `typebox/value`) at startup.
 */
function provideHostModules(packageAndVersion: string, loaders: HostModuleLoaders): void {
	const cache = new Map<string, unknown>();
	(globalThis as Record<symbol, unknown>)[Symbol.for(`${packageAndVersion}:host-modules`)] = (id: string) => {
		if (cache.has(id)) return cache.get(id);
		const load = loaders[id];
		if (load === undefined) throw new Error(`${packageAndVersion}: host module ${id} is not available`);
		const mod = load();
		cache.set(id, mod);
		return mod;
	};
}

/** Matches coding-agent's `getAgentDir()` without importing the full `@earendil-works/pi-coding-agent` barrel. */
function resolveAgentDir(): string {
	const envDir = process.env.PI_CODING_AGENT_DIR;
	if (envDir) {
		if (envDir === "~") return homedir();
		if (envDir.startsWith("~/") || envDir.startsWith("~\\")) return join(homedir(), envDir.slice(2));
		return envDir;
	}
	return join(homedir(), ".pi", "agent");
}

/**
 * The folder opensec-pi-todo reads its translations from (registerLocales(): `<url>/locales/<code>.json`). The package folder it
 * expects is not there in an executable: the files are written once, from the copies compiled in, to the agent directory's cache.
 * Locale JSONs are required lazily only on the cold-cache write so warm startups parse zero locale JSONs.
 */
function todoLocalesUrl(agentDir: string): string {
	const root = join(agentDir, "cache", "opensec-pi-todo-2.13.1");
	const locales = join(root, "locales");
	if (!existsSync(join(locales, "zh.json"))) {
		mkdirSync(locales, { recursive: true });
		const entries: ReadonlyArray<readonly [string, unknown]> = [
			["de", require("./node_modules/opensec-pi-todo/locales/de.json")],
			["en", require("./node_modules/opensec-pi-todo/locales/en.json")],
			["es", require("./node_modules/opensec-pi-todo/locales/es.json")],
			["fr", require("./node_modules/opensec-pi-todo/locales/fr.json")],
			["pt", require("./node_modules/opensec-pi-todo/locales/pt.json")],
			["pt-BR", require("./node_modules/opensec-pi-todo/locales/pt-BR.json")],
			["ru", require("./node_modules/opensec-pi-todo/locales/ru.json")],
			["uk", require("./node_modules/opensec-pi-todo/locales/uk.json")],
			["zh", require("./node_modules/opensec-pi-todo/locales/zh.json")],
		];
		for (const [code, strings] of entries) {
			writeFileSync(join(locales, `${code}.json`), JSON.stringify(strings));
		}
	}
	return pathToFileURL(`${root}/`).href;
}

const subagents: InlineExtension = {
	name: "opensec-pi-subagents",
	builtin: true,
	replaceable: true,
	// (Pi's modules loaded lazily when the extension or its core accesses them, not at executable start.)
	factory: (pi) => {
		provideHostModules("opensec-pi-subagents@0.21.0", {
			"@earendil-works/pi-coding-agent": () => require("@earendil-works/pi-coding-agent"),
			"@earendil-works/pi-tui": () => require("@earendil-works/pi-tui"),
			typebox: () => require("typebox"),
			"typebox/value": () => require("typebox/value"),
		});
		const core = require("./vendor/opensec-pi-subagents.core.cjs");
		return core.default(pi);
	},
};

let todoLocalesRegisteredDir: string | undefined;

const todo: InlineExtension = {
	name: "opensec-pi-todo",
	builtin: true,
	replaceable: true,
	factory: (pi) => {
		provideHostModules("opensec-pi-todo@2.13.1", {
			"@earendil-works/pi-ai": () => require("@earendil-works/pi-ai"),
			"@earendil-works/pi-tui": () => require("@earendil-works/pi-tui"),
			typebox: () => require("typebox"),
			"typebox/value": () => require("typebox/value"),
		});
		const core = require("./vendor/opensec-pi-todo.core.cjs");
		const agentDir = resolveAgentDir();
		if (todoLocalesRegisteredDir !== agentDir) {
			core.registerLocales(todoLocalesUrl(agentDir));
			todoLocalesRegisteredDir = agentDir;
		}
		return core.default(pi);
	},
};

const plugins: InlineExtension[] = [subagents, todo];

export default plugins;
