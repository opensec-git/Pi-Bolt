import type * as Fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getThemesDir } from "../src/config.ts";
import {
	getThemeInstance,
	initTheme,
	initThemeOnFirstUse,
	liveTheme,
	theme,
} from "../src/modes/interactive/theme/theme.ts";

// The print, JSON and RPC modes name their theme at start (initThemeOnFirstUse) and load it only when something reads it:
// the same theme initTheme() would have loaded, without reading and resolving its file at every start.

const { reads } = vi.hoisted(() => ({ reads: [] as string[] }));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof Fs>();
	return {
		...actual,
		readFileSync: ((file: Fs.PathOrFileDescriptor, ...rest: unknown[]) => {
			if (typeof file === "string") reads.push(file);
			return (actual.readFileSync as (...args: unknown[]) => unknown)(file, ...rest);
		}) as typeof actual.readFileSync,
	};
});

function themeFilesRead(): string[] {
	return reads
		.filter((file) => dirname(file) === getThemesDir() && file.endsWith(".json"))
		.map((file) => basename(file));
}

describe("a theme loaded when first used", () => {
	let agentDir: string;

	beforeAll(() => {
		agentDir = mkdtempSync(join(tmpdir(), "pi-theme-first-use-"));
		vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
	});

	afterAll(() => {
		vi.unstubAllEnvs();
		rmSync(agentDir, { recursive: true, force: true });
	});

	afterEach(() => {
		reads.length = 0;
	});

	it("reads no theme file until the theme is read, then the one named", () => {
		initThemeOnFirstUse("nord");
		expect(themeFilesRead()).toEqual([]);
		const styled = liveTheme.fg("accent", "x");
		expect(themeFilesRead()).toEqual(["nord.json"]);
		expect(getThemeInstance()).toBeDefined();
		// The module's own binding is the theme itself from then on, as after initTheme().
		expect(theme).toBe(getThemeInstance());
		expect(theme.fg("accent", "x")).toBe(styled);
	});

	it("gives what initTheme() gives for the same name", () => {
		initTheme("tokyo-night");
		const loaded = getThemeInstance();
		const expected = loaded?.fg("error", "e");
		initThemeOnFirstUse("tokyo-night");
		expect(getThemeInstance()?.fg("error", "e")).toBe(expected);
	});

	it("is replaced by a theme set before it is used", () => {
		initThemeOnFirstUse("nord");
		initTheme("dark");
		reads.length = 0;
		liveTheme.fg("accent", "x");
		expect(themeFilesRead()).toEqual([]);
		expect(getThemeInstance()).toBe(theme);
		initThemeOnFirstUse("dark");
		expect(getThemeInstance()?.fg("accent", "x")).toBe(theme.fg("accent", "x"));
	});

	it("falls back to the system theme for a theme that does not exist, as initTheme() does", () => {
		initThemeOnFirstUse("no-such-theme");
		expect(() => liveTheme.fg("accent", "x")).not.toThrow();
		expect(getThemeInstance()).toBeDefined();
	});
});
