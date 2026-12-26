import * as fs from "node:fs";
import * as path from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
	backgroundAnsi,
	type Color,
	colorToHex,
	colorToOklch,
	type EditorTheme,
	foregroundAnsi,
	getTerminalColorMode,
	indexedColor,
	type MarkdownTheme,
	mixColors,
	parseColor,
	type RgbColor,
	rgbColor,
	type SelectListTheme,
	type SettingsListTheme,
	styleTextWithAnsi,
	type TerminalColorMode,
	type TerminalColors,
	type TextAttributes,
} from "@earendil-works/pi-tui";
import { getCustomThemesDir, getThemesDir } from "../../../config.ts";
import type { SourceInfo } from "../../../core/source-info.ts";
import { closeWatcher, watchWithErrorHandler } from "../../../utils/fs-watch.ts";
import { loadChalk } from "../../../utils/lazy-packages.ts";
import {
	GrowingHighlighter,
	getHighlightLanguageCount,
	highlight,
	supportsLanguage,
} from "../../../utils/syntax-highlight.ts";
import { stripBom } from "../../../utils/text.ts";
import { generateSystemThemeColors, SYSTEM_THEME_NAME, terminalAppearance } from "./system-theme.ts";
import {
	type ResolvedThemeColorValues,
	THEME_TOKENS,
	type ThemeBg,
	type ThemeColor,
	type ThemeColorValues,
	type ThemeToken,
} from "./theme-tokens.ts";

export { SYSTEM_THEME_NAME } from "./system-theme.ts";

// ============================================================================
// Types & Schema
// ============================================================================

/** The schema that validates this shape lives in `theme-schema.ts`; importing the type is free. */
import type { ThemeColorValue as ColorValue, ValidatedThemeJson as ThemeJson } from "./theme-schema.ts";

export type { ValidatedThemeJson as ThemeJson } from "./theme-schema.ts";
export type { ThemeBg, ThemeColor, ThemeToken } from "./theme-tokens.ts";

/**
 * Tokens are only accepted in their own slot, because "" (terminal default) means the default foreground
 * or background depending on the slot. Use `theme.colors[token]` to use a token's color in the other slot.
 */
export interface ThemeStyle extends TextAttributes {
	fg?: ThemeColor | Color;
	bg?: ThemeBg | Color;
}

export type ThemeJsonValidator = (label: string, json: unknown) => ThemeJson;

let themeJsonValidator: ThemeJsonValidator | undefined;

/**
 * Install document validation for user-authored themes. Built-in themes use their packaged documents directly.
 */
export function setThemeJsonValidator(validator: ThemeJsonValidator): void {
	themeJsonValidator = validator;
}

// ============================================================================
// Color Utilities
// ============================================================================

function resolveVarRefs(value: ColorValue, vars: Record<string, ColorValue>, visited?: Set<string>): string | number {
	if (typeof value === "number" || value === "" || value.startsWith("#") || /^ok(lch|hsl)\(/i.test(value)) {
		return value;
	}
	if (visited?.has(value)) {
		throw new Error(`Circular variable reference detected: ${value}`);
	}
	if (!(value in vars)) {
		throw new Error(`Variable reference not found: ${value}`);
	}
	visited ??= new Set();
	visited.add(value);
	return resolveVarRefs(vars[value], vars, visited);
}

function resolveThemeColors<T extends Record<string, ColorValue>>(
	colors: T,
	vars: Record<string, ColorValue> = {},
): Record<keyof T, string | number> {
	const resolved: Record<string, string | number> = {};
	for (const [key, value] of Object.entries(colors)) {
		resolved[key] = resolveVarRefs(value, vars);
	}
	return resolved as Record<keyof T, string | number>;
}

function withThemeTokenFallbacks<Value>(values: ThemeColorValues<Value>): ResolvedThemeColorValues<Value> {
	const resolved = { ...values } as Partial<ResolvedThemeColorValues<Value>>;
	for (const [rawName, descriptor] of Object.entries(THEME_TOKENS)) {
		if (!("fallback" in descriptor)) continue;
		const name = rawName as ThemeToken;
		if (resolved[name] !== undefined) continue;
		const fallback = descriptor.fallback as ThemeToken;
		const fallbackValue = resolved[fallback];
		if (fallbackValue === undefined) {
			throw new Error(`Theme token ${rawName} has unresolved fallback ${descriptor.fallback}`);
		}
		resolved[name] = fallbackValue;
	}
	return resolved as ResolvedThemeColorValues<Value>;
}

// ============================================================================
// Appearance & Terminal Default Colors
// ============================================================================

/** The background a theme is designed for. */
export type ThemeAppearance = TerminalTheme;

// The terminal's reported colors. Replaced (never mutated) on update, so themes can cache resolved colors
// by identity.
let terminalColors: TerminalColors = {};
// While the terminal color query is in flight, the system theme renders in grayscale.
let terminalColorsPending = false;
// The terminal's last light/dark report (mode 2031). Only used while it has not reported a background.
let terminalColorScheme: TerminalTheme | undefined;

/**
 * Record the terminal's reported colors. Themes use the default colors for tokens set to "" (terminal
 * default); the system theme is generated from all of them. Ends the pending state.
 */
export function setTerminalColors(colors: TerminalColors): void {
	terminalColors = { ...colors };
	terminalColorsPending = false;
}

/** Record the terminal's light/dark report, the fallback for terminals that do not report their background. */
export function setTerminalColorScheme(scheme: TerminalTheme | undefined): void {
	terminalColorScheme = scheme;
}

/** Render the system theme in grayscale until `setTerminalColors()` reports the terminal's colors. */
export function markTerminalColorsPending(): void {
	terminalColorsPending = true;
}

/** Assumed terminal default colors when the terminal does not report them. */
const GUESSED_DEFAULT_COLORS: Record<ThemeAppearance, { foreground: Color; background: Color }> = {
	dark: { foreground: parseColor("#e5e5e7"), background: parseColor("#000000") },
	light: { foreground: parseColor("#000000"), background: parseColor("#ffffff") },
};

function averageLightness(colors: Color[]): number | undefined {
	// Palette colors 0-15 follow the user's terminal palette, so they say nothing about the theme.
	const fixed = colors.filter((color) => color.kind !== "indexed" || color.index >= 16);
	if (fixed.length === 0) return undefined;
	return fixed.reduce((sum, color) => sum + colorToOklch(color).l, 0) / fixed.length;
}

/** Detect the background a theme is designed for from the lightness of its own colors. */
function detectAppearance(foregrounds: Color[], backgrounds: Color[]): ThemeAppearance | undefined {
	const fg = averageLightness(foregrounds);
	const bg = averageLightness(backgrounds);
	if (fg !== undefined && bg !== undefined) return bg < fg ? "dark" : "light";
	if (bg !== undefined) return bg < 0.5 ? "dark" : "light";
	if (fg !== undefined) return fg > 0.5 ? "dark" : "light";
	return undefined;
}

// ============================================================================
// Theme Class
// ============================================================================

export class Theme {
	readonly name?: string;
	readonly sourcePath?: string;
	sourceInfo?: SourceInfo;
	private mode: TerminalColorMode;
	// Precomputed escape sequences keep fg()/bg() on the render hot path to a lookup and concat.
	private readonly fgAnsi = new Map<ThemeColor, string>();
	private readonly bgAnsi = new Map<ThemeBg, string>();
	// Tokens set to "" have no color of their own; `colors` fills them from the terminal defaults.
	private readonly concreteColors: Partial<Record<ThemeToken, Color>> = {};
	private readonly defaultForegroundTokens: ThemeToken[] = [];
	private readonly defaultBackgroundTokens: ThemeToken[] = [];
	// Foreground tokens rendered faint (SGR 2) on top of their color.
	private readonly dimTokens: ReadonlySet<ThemeColor>;
	private readonly ownAppearance: ThemeAppearance | undefined;
	private resolvedColors: { terminal: TerminalColors; colors: Readonly<Record<ThemeToken, Color>> } | undefined;

	constructor(
		fgColors: Pick<ThemeColorValues<string | number>, ThemeColor>,
		bgColors: Pick<ThemeColorValues<string | number>, ThemeBg>,
		mode: TerminalColorMode,
		options: {
			name?: string;
			sourcePath?: string;
			sourceInfo?: SourceInfo;
			appearance?: ThemeAppearance;
			/** Foreground tokens to render faint (SGR 2). */
			dim?: readonly ThemeColor[];
		} = {},
	) {
		this.name = options.name;
		this.sourcePath = options.sourcePath;
		this.sourceInfo = options.sourceInfo;
		this.mode = mode;
		this.dimTokens = new Set(options.dim);
		const tokens = Object.entries(withThemeTokenFallbacks({ ...fgColors, ...bgColors })) as [
			ThemeToken,
			string | number,
		][];
		const concreteForegrounds: Color[] = [];
		const concreteBackgrounds: Color[] = [];
		// Returns the escape sequence for the token's own slot.
		const addToken = (token: ThemeToken, value: string | number, isBackground: boolean): string => {
			if (value === "") {
				(isBackground ? this.defaultBackgroundTokens : this.defaultForegroundTokens).push(token);
				return isBackground ? "\x1b[49m" : "\x1b[39m";
			}
			const color = parseColor(value);
			this.concreteColors[token] = color;
			(isBackground ? concreteBackgrounds : concreteForegrounds).push(color);
			return isBackground ? backgroundAnsi(color, mode) : foregroundAnsi(color, mode);
		};
		// Theme.colors enumerates concrete foregrounds first, including any supplied by fallbacks.
		for (const [token, value] of tokens) {
			if (THEME_TOKENS[token].slot !== "background") {
				this.fgAnsi.set(token as ThemeColor, addToken(token, value, false));
			}
		}
		for (const [token, value] of tokens) {
			if (THEME_TOKENS[token].slot === "background") {
				this.bgAnsi.set(token as ThemeBg, addToken(token, value, true));
			}
		}
		this.ownAppearance = options.appearance ?? detectAppearance(concreteForegrounds, concreteBackgrounds);
	}

	/**
	 * The background the theme is designed for: declared in the theme JSON, detected from its colors,
	 * or, for themes without usable colors, the terminal's appearance.
	 */
	get appearance(): ThemeAppearance {
		return this.ownAppearance ?? getTerminalTheme();
	}

	/**
	 * Concrete colors for all tokens. Tokens set to "" (terminal default) use the terminal's reported
	 * default colors, or a guess based on `appearance` when the terminal did not report them. Faint
	 * tokens are approximated by mixing their color toward the background.
	 */
	get colors(): Readonly<Record<ThemeToken, Color>> {
		const terminal = terminalColors;
		if (this.resolvedColors?.terminal !== terminal) {
			const guess = GUESSED_DEFAULT_COLORS[this.appearance];
			const toColor = (rgb: RgbColor | undefined, fallback: Color) =>
				rgb ? rgbColor(rgb.r, rgb.g, rgb.b) : fallback;
			const foreground = toColor(terminal.foreground, guess.foreground);
			const background = toColor(terminal.background, guess.background);
			const colors = { ...this.concreteColors };
			for (const token of this.defaultForegroundTokens) colors[token] = foreground;
			for (const token of this.defaultBackgroundTokens) colors[token] = background;
			for (const token of this.dimTokens) {
				const color = colors[token];
				if (color) colors[token] = mixColors(color, background, 0.4);
			}
			this.resolvedColors = { terminal, colors: Object.freeze(colors as Record<ThemeToken, Color>) };
		}
		return this.resolvedColors.colors;
	}

	style(text: string, options: ThemeStyle): string {
		const { fg, bg } = options;
		if (typeof fg === "string" && this.dimTokens.has(fg)) options = { ...options, dim: true };
		return styleTextWithAnsi(
			text,
			fg === undefined
				? undefined
				: typeof fg === "string"
					? this.tokenAnsi(this.fgAnsi, fg)
					: foregroundAnsi(fg, this.mode),
			bg === undefined
				? undefined
				: typeof bg === "string"
					? this.tokenAnsi(this.bgAnsi, bg)
					: backgroundAnsi(bg, this.mode),
			options,
		);
	}

	fg(color: ThemeColor, text: string): string {
		const ansi = this.tokenAnsi(this.fgAnsi, color);
		if (this.dimTokens.has(color)) return `${ansi}\x1b[2m${text}\x1b[22;39m`;
		return `${ansi}${text}\x1b[39m`;
	}

	bg(color: ThemeBg, text: string): string {
		const ansi = this.tokenAnsi(this.bgAnsi, color);
		return `${ansi}${text}\x1b[49m`;
	}

	private tokenAnsi<T extends ThemeToken>(ansi: Map<T, string>, token: T): string {
		const value = ansi.get(token);
		if (value === undefined) throw new Error(`Unknown theme color: ${token}`);
		return value;
	}

	bold(text: string): string {
		return loadChalk().bold(text);
	}

	italic(text: string): string {
		return loadChalk().italic(text);
	}

	underline(text: string): string {
		return loadChalk().underline(text);
	}

	inverse(text: string): string {
		return loadChalk().inverse(text);
	}

	strikethrough(text: string): string {
		return loadChalk().strikethrough(text);
	}

	/** Opening escape sequence for a foreground token. Faint tokens include SGR 2, which `\x1b[22m` closes. */
	getFgAnsi(color: ThemeColor): string {
		const ansi = this.tokenAnsi(this.fgAnsi, color);
		return this.dimTokens.has(color) ? `${ansi}\x1b[2m` : ansi;
	}

	getBgAnsi(color: ThemeBg): string {
		return this.tokenAnsi(this.bgAnsi, color);
	}

	getColorMode(): TerminalColorMode {
		return this.mode;
	}

	getThinkingBorderColor(level: ThinkingLevel): (str: string) => string {
		// Map thinking levels to dedicated theme colors
		switch (level) {
			case "off":
				return (str: string) => this.fg("thinkingOff", str);
			case "minimal":
				return (str: string) => this.fg("thinkingMinimal", str);
			case "low":
				return (str: string) => this.fg("thinkingLow", str);
			case "medium":
				return (str: string) => this.fg("thinkingMedium", str);
			case "high":
				return (str: string) => this.fg("thinkingHigh", str);
			case "xhigh":
				return (str: string) => this.fg("thinkingXhigh", str);
			case "max":
				return (str: string) => this.fg("thinkingMax", str);
			default:
				return (str: string) => this.fg("thinkingOff", str);
		}
	}

	getBashModeBorderColor(): (str: string) => string {
		return (str: string) => this.fg("bashMode", str);
	}
}

// ============================================================================
// Theme Loading
// ============================================================================

let BUILTIN_THEME_NAMES: string[] | undefined;
const builtinThemeCache = new Map<string, ThemeJson>();

/** Every `*.json` file in the themes directory is a built-in theme named after its file. */
function getBuiltinThemeNames(): string[] {
	BUILTIN_THEME_NAMES ??= fs
		.readdirSync(getThemesDir())
		.filter((file) => file.endsWith(".json"))
		.map((file) => file.slice(0, -".json".length));
	return BUILTIN_THEME_NAMES;
}

function getBuiltinTheme(name: string): ThemeJson | undefined {
	let theme = builtinThemeCache.get(name);
	if (!theme && getBuiltinThemeNames().includes(name)) {
		theme = JSON.parse(stripBom(fs.readFileSync(path.join(getThemesDir(), `${name}.json`), "utf-8"))) as ThemeJson;
		builtinThemeCache.set(name, theme);
	}
	return theme;
}

export function getAvailableThemes(): string[] {
	return getAvailableThemesWithPaths().map(({ name }) => name);
}

export interface ThemeInfo {
	name: string;
	path: string | undefined;
}

export function getAvailableThemesWithPaths(): ThemeInfo[] {
	const themesDir = getThemesDir();
	const result: ThemeInfo[] = [];
	const seen = new Set<string>();
	const addTheme = (themeInfo: ThemeInfo) => {
		if (seen.has(themeInfo.name)) {
			return;
		}
		seen.add(themeInfo.name);
		result.push(themeInfo);
	};

	// The system theme is generated, so it has no file.
	addTheme({ name: SYSTEM_THEME_NAME, path: undefined });

	// Custom and registered themes come before the built-ins: one with a built-in's name replaces it, listed once.
	for (const themeInfo of getCustomThemeInfos()) {
		addTheme(themeInfo);
	}

	for (const [name, theme] of registeredThemes.entries()) {
		addTheme({ name, path: theme.sourcePath });
	}

	for (const name of getBuiltinThemeNames()) {
		addTheme({ name, path: path.join(themesDir, `${name}.json`) });
	}

	// The system theme comes first: it is the default and adapts to every terminal.
	return result.sort((a, b) =>
		a.name === SYSTEM_THEME_NAME ? -1 : b.name === SYSTEM_THEME_NAME ? 1 : a.name.localeCompare(b.name),
	);
}

function getCustomThemeInfos(): ThemeInfo[] {
	const customThemesDir = getCustomThemesDir();
	const result: ThemeInfo[] = [];
	if (!fs.existsSync(customThemesDir)) {
		return result;
	}

	for (const file of fs.readdirSync(customThemesDir).sort()) {
		if (!file.endsWith(".json")) {
			continue;
		}
		const themePath = path.join(customThemesDir, file);
		try {
			const customTheme = loadThemeFromPath(themePath);
			if (customTheme.name) {
				result.push({ name: customTheme.name, path: themePath });
			}
		} catch {
			// Invalid themes are ignored here; the resource loader reports them
			// during normal startup/reload.
		}
	}
	return result;
}

function assertThemeNameIsValid(name: string): void {
	if (name.includes("/")) {
		throw new Error(
			`Invalid theme name "${name}": theme names cannot contain "/" because it is reserved for automatic light/dark theme settings.`,
		);
	}
}

function parseThemeJson(label: string, json: unknown): ThemeJson {
	if (themeJsonValidator) return themeJsonValidator(label, json);
	if (typeof json !== "object" || json === null || !("colors" in json)) {
		throw new Error(`Invalid theme "${label}": expected an object with a "colors" map.`);
	}
	return json as ThemeJson;
}

function parseThemeJsonContent(label: string, content: string): ThemeJson {
	let json: unknown;
	try {
		json = JSON.parse(stripBom(content));
	} catch (error) {
		throw new Error(`Failed to parse theme ${label}: ${error}`);
	}
	return parseThemeJson(label, json);
}

function loadThemeJson(name: string): ThemeJson {
	// A registered theme (one theme discovery found: the user's or a trusted project's, by the name it declares) wins over
	// a built-in of the same name. A custom file of a built-in's name replaces it only that way, so `--no-themes`, which
	// turns discovery off, gives back the built-in.
	const registeredTheme = registeredThemes.get(name);
	if (registeredTheme?.sourcePath) {
		const content = fs.readFileSync(registeredTheme.sourcePath, "utf-8");
		return parseThemeJsonContent(registeredTheme.sourcePath, content);
	}
	if (registeredTheme) {
		throw new Error(`Theme "${name}" does not have a source path for export`);
	}
	const builtinTheme = getBuiltinTheme(name);
	if (builtinTheme) {
		return builtinTheme;
	}
	const customThemePath = path.join(getCustomThemesDir(), `${name}.json`);
	if (!fs.existsSync(customThemePath)) {
		throw new Error(`Theme not found: ${name}`);
	}
	return parseThemeJsonContent(name, fs.readFileSync(customThemePath, "utf-8"));
}

function splitThemeColors(colors: ThemeColorValues<string | number>): {
	fgColors: Pick<ThemeColorValues<string | number>, ThemeColor>;
	bgColors: Pick<ThemeColorValues<string | number>, ThemeBg>;
} {
	const fgColors = {} as Record<ThemeColor, string | number>;
	const bgColors = {} as Record<ThemeBg, string | number>;
	for (const [key, value] of Object.entries(colors)) {
		if (THEME_TOKENS[key as ThemeToken].slot === "background") {
			bgColors[key as ThemeBg] = value;
		} else {
			fgColors[key as ThemeColor] = value;
		}
	}
	return { fgColors, bgColors };
}

function createTheme(themeJson: ThemeJson, mode?: TerminalColorMode, sourcePath?: string): Theme {
	const colorMode = mode ?? getTerminalColorMode();
	const resolvedColors = resolveThemeColors(themeJson.colors, themeJson.vars);
	const { fgColors, bgColors } = splitThemeColors(resolvedColors);
	return new Theme(fgColors, bgColors, colorMode, {
		name: themeJson.name,
		sourcePath,
		appearance: themeJson.appearance,
	});
}

/** Generate the system theme from the terminal's reported colors (grayscale while they are pending). */
function createSystemTheme(mode?: TerminalColorMode): Theme {
	const generated = generateSystemThemeColors({
		...terminalColors,
		saturation: terminalColorsPending ? 0 : 1,
		appearanceHint: getTerminalTheme(),
	});
	const { fgColors, bgColors } = splitThemeColors(generated.colors);
	return new Theme(fgColors, bgColors, mode ?? getTerminalColorMode(), {
		name: SYSTEM_THEME_NAME,
		appearance: generated.appearance,
		dim: generated.dim,
	});
}

export function loadThemeFromPath(themePath: string, mode?: TerminalColorMode): Theme {
	const content = fs.readFileSync(themePath, "utf-8");
	const themeJson = parseThemeJsonContent(themePath, content);
	return createTheme(themeJson, mode, themePath);
}

function loadTheme(name: string, mode?: TerminalColorMode): Theme {
	// The system theme name is reserved: it takes precedence over custom themes of the same name.
	if (name === SYSTEM_THEME_NAME) return createSystemTheme(mode);
	const registeredTheme = registeredThemes.get(name);
	if (registeredTheme) {
		return registeredTheme;
	}
	const themeJson = loadThemeJson(name);
	return createTheme(themeJson, mode);
}

export function getThemeByName(name: string): Theme | undefined {
	try {
		return loadTheme(name);
	} catch {
		return undefined;
	}
}

export type TerminalTheme = "dark" | "light";

export function parseAutoThemeSetting(
	themeSetting: string | undefined,
): { lightTheme: string; darkTheme: string } | undefined {
	if (!themeSetting) return undefined;
	const slashIndex = themeSetting.indexOf("/");
	if (slashIndex === -1 || themeSetting.indexOf("/", slashIndex + 1) !== -1) {
		return undefined;
	}

	const lightTheme = themeSetting.slice(0, slashIndex).trim();
	const darkTheme = themeSetting.slice(slashIndex + 1).trim();
	if (!lightTheme || !darkTheme) {
		return undefined;
	}
	return { lightTheme, darkTheme };
}

export function resolveThemeSetting(
	themeSetting: string | undefined,
	terminalTheme: TerminalTheme,
): string | undefined {
	const autoTheme = parseAutoThemeSetting(themeSetting);
	if (autoTheme) {
		return terminalTheme === "light" ? autoTheme.lightTheme : autoTheme.darkTheme;
	}
	if (themeSetting?.includes("/")) return undefined;
	if (typeof themeSetting === "string") return themeSetting;
	return undefined;
}

/**
 * Dark or light from the `COLORFGBG` environment variable some terminals set, or undefined without a
 * usable background index. The value is `fg;bg` or `fg;xpm;bg` (rxvt), where a field is an ANSI color
 * index or `default` when the color is not in the palette. The index refers to the terminal's own palette,
 * whose colors are unknown here, so it is classified by index like Vim does: 0-6 and 8 (bright black, e.g.
 * Solarized Dark's background) are dark, 7 and 9-15 are light.
 */
export function detectColorFgBgTheme(env: NodeJS.ProcessEnv = process.env): TerminalTheme | undefined {
	const bg = env.COLORFGBG?.split(";").at(-1)?.trim();
	if (!bg || !/^\d{1,2}$/.test(bg)) return undefined;
	const index = Number(bg);
	if (index > 15) return undefined;
	return index <= 6 || index === 8 ? "dark" : "light";
}

/**
 * Whether the terminal is dark or light. The background it renders decides, classified the same way the
 * system theme does. Without a reported background: the terminal's light/dark report, then COLORFGBG,
 * then dark.
 */
export function detectTerminalTheme(
	colors: TerminalColors = {},
	reportedScheme?: TerminalTheme,
	env: NodeJS.ProcessEnv = process.env,
): TerminalTheme {
	const { background, foreground } = colors;
	if (background) return terminalAppearance(background, foreground);
	return reportedScheme ?? detectColorFgBgTheme(env) ?? "dark";
}

/** Whether the terminal is dark or light, from everything it reported so far. See `detectTerminalTheme()`. */
export function getTerminalTheme(): TerminalTheme {
	return detectTerminalTheme(terminalColors, terminalColorScheme);
}

// ============================================================================
// Global Theme Instance
// ============================================================================

// Use globalThis to share theme across module loaders (node + jiti in dev mode)
const THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");
const THEME_KEY_OLD = Symbol.for("@mariozechner/pi-coding-agent:theme");

// The theme initThemeOnFirstUse() named, until something reads the theme (on globalThis, as the theme is, so that another
// instance of this module loads it too).
const THEME_ON_FIRST_USE_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme-on-first-use");

/** The theme in use, after loading the one initThemeOnFirstUse() named if that is still to do; undefined before either. */
function themeInUse(): Theme | undefined {
	const globals = globalThis as Record<symbol, Theme | string | undefined>;
	const t = globals[THEME_KEY] as Theme | undefined;
	const pending = globals[THEME_ON_FIRST_USE_KEY] as string | undefined;
	if (t || pending === undefined) return t;
	initTheme(pending);
	return globals[THEME_KEY] as Theme | undefined;
}

// A theme that reads from globalThis
// This ensures all module instances (node, jiti) see the same theme
export const liveTheme: Theme = new Proxy({} as Theme, {
	get(_target, prop) {
		const t = themeInUse();
		if (!t) throw new Error("Theme not initialized. Call initTheme() first.");
		return (t as unknown as Record<string | symbol, unknown>)[prop];
	},
});

// The theme in use. In the module instance that sets it, this binding is the theme itself: theme.fg() and the like run on
// every line of every frame, and through the proxy each was a trap and a lookup on globalThis. Another instance of this module
// (one an extension loaded) never sets it, and keeps the proxy. It is for code that reads it each time it draws: what is handed
// to code that may keep it (an extension's widget, footer, header or view) is liveTheme, which follows a change of theme.
export let theme: Theme = liveTheme;

/** The theme instance in use: another object after a change of theme. */
export function getThemeInstance(): Theme | undefined {
	return themeInUse();
}

function setGlobalTheme(t: Theme): void {
	(globalThis as Record<symbol, Theme>)[THEME_KEY] = t;
	(globalThis as Record<symbol, Theme>)[THEME_KEY_OLD] = t;
	delete (globalThis as Record<symbol, string>)[THEME_ON_FIRST_USE_KEY];
	theme = t;
}

let currentThemeName: string | undefined;
let themeWatcher: fs.FSWatcher | undefined;
let themeReloadTimer: NodeJS.Timeout | undefined;
let onThemeChangeCallback: (() => void) | undefined;
const registeredThemes = new Map<string, Theme>();

export function setRegisteredThemes(themes: Theme[]): void {
	registeredThemes.clear();
	for (const theme of themes) {
		if (theme.name) {
			assertThemeNameIsValid(theme.name);
			registeredThemes.set(theme.name, theme);
		}
	}
}

/**
 * Names the theme to use without loading it: it is loaded, as initTheme() loads it, when something first reads the theme.
 * For the modes that print no themed output of their own (print, JSON, RPC), whose starts then skip reading and resolving
 * the theme file.
 */
export function initThemeOnFirstUse(themeName?: string): void {
	const name = themeName ?? SYSTEM_THEME_NAME;
	currentThemeName = name;
	delete (globalThis as Record<symbol, Theme>)[THEME_KEY];
	delete (globalThis as Record<symbol, Theme>)[THEME_KEY_OLD];
	theme = liveTheme;
	(globalThis as Record<symbol, string>)[THEME_ON_FIRST_USE_KEY] = name;
}

export function initTheme(themeName?: string, enableWatcher: boolean = false): void {
	const name = themeName ?? SYSTEM_THEME_NAME;
	currentThemeName = name;
	try {
		setGlobalTheme(loadTheme(name));
		if (enableWatcher) {
			startThemeWatcher();
		}
	} catch (_error) {
		// Theme is invalid - fall back to the system theme silently
		currentThemeName = SYSTEM_THEME_NAME;
		setGlobalTheme(loadTheme(SYSTEM_THEME_NAME));
		// Don't start watcher for fallback theme
	}
}

export function setTheme(name: string, enableWatcher: boolean = false): { success: boolean; error?: string } {
	currentThemeName = name;
	try {
		setGlobalTheme(loadTheme(name));
		if (enableWatcher) {
			startThemeWatcher();
		}
		if (onThemeChangeCallback) {
			onThemeChangeCallback();
		}
		return { success: true };
	} catch (error) {
		// Theme is invalid - fall back to the system theme
		currentThemeName = SYSTEM_THEME_NAME;
		setGlobalTheme(loadTheme(SYSTEM_THEME_NAME));
		// Don't start watcher for fallback theme
		return {
			success: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

export function setThemeInstance(themeInstance: Theme): void {
	setGlobalTheme(themeInstance);
	currentThemeName = "<in-memory>";
	stopThemeWatcher(); // Can't watch a direct instance
	if (onThemeChangeCallback) {
		onThemeChangeCallback();
	}
}

export function onThemeChange(callback: () => void): void {
	onThemeChangeCallback = callback;
}

/** Whether the theme file declares this name; a file that cannot be read or parsed now is taken as the theme (it may be fixed). */
function fileDeclaresName(themeFile: string, name: string): boolean {
	try {
		return (JSON.parse(stripBom(fs.readFileSync(themeFile, "utf-8"))) as { name?: unknown }).name === name;
	} catch {
		return true;
	}
}

function startThemeWatcher(): void {
	stopThemeWatcher();

	// Only watch a custom theme's file (the system theme has none)
	if (!currentThemeName || currentThemeName === SYSTEM_THEME_NAME) {
		return;
	}

	const customThemesDir = getCustomThemesDir();
	const watchedThemeName = currentThemeName;
	const watchedFileName = `${watchedThemeName}.json`;
	const themeFile = path.join(customThemesDir, watchedFileName);

	// Only watch if the file exists, and is the theme in use (loadThemeJson()): a theme of this name registered from
	// another file (a trusted project's) wins over it, and a built-in theme is replaced only by a registered file.
	const registeredSource = registeredThemes.get(watchedThemeName)?.sourcePath;
	const replacesBuiltin = getBuiltinThemeNames().includes(watchedThemeName);
	const inUse =
		registeredSource === undefined ? !replacesBuiltin : path.resolve(registeredSource) === path.resolve(themeFile);
	if (!inUse) return;
	const initial = fs.statSync(themeFile, { throwIfNoEntry: false });
	if (!initial) return;

	const scheduleReload = (beforeWatch?: fs.Stats) => {
		if (themeReloadTimer) {
			clearTimeout(themeReloadTimer);
		}
		themeReloadTimer = setTimeout(() => {
			themeReloadTimer = undefined;

			// Ignore stale timers after switching themes or stopping the watcher
			if (currentThemeName !== watchedThemeName) {
				return;
			}

			try {
				// A directory watch can miss the first edit while it starts. Recheck once without
				// invalidating the UI when the file stayed the same. Later notifications always reload.
				const file = fs.statSync(themeFile, { throwIfNoEntry: false });
				if (!file) return;
				if (
					beforeWatch &&
					file.ino === beforeWatch.ino &&
					file.mtimeMs === beforeWatch.mtimeMs &&
					file.size === beforeWatch.size
				)
					return;

				// Reload the theme from disk and refresh the registry cache. A file edited to name another theme no
				// longer replaces the built-in of its file name: that comes back (and the file is watched still).
				const builtinTheme =
					replacesBuiltin && !fileDeclaresName(themeFile, watchedThemeName)
						? getBuiltinTheme(watchedThemeName)
						: undefined;
				const reloadedTheme = builtinTheme ? createTheme(builtinTheme) : loadThemeFromPath(themeFile);
				// A file renamed in place can change its declared name more than once.
				for (const [name, registered] of registeredThemes) {
					if (name !== watchedThemeName && registered.sourcePath === themeFile) registeredThemes.delete(name);
				}
				if (reloadedTheme.sourcePath) {
					registeredThemes.set(watchedThemeName, reloadedTheme);
				} else {
					registeredThemes.delete(watchedThemeName);
					// (The file is listed by the name it now declares, so it loads by that name too.)
					try {
						const renamedTheme = loadThemeFromPath(themeFile);
						if (renamedTheme.name && !renamedTheme.name.includes("/")) {
							registeredThemes.set(renamedTheme.name, renamedTheme);
						}
					} catch {
						// Not a valid theme (yet): it is not listed either.
					}
				}
				setGlobalTheme(reloadedTheme);
				// Notify callback (to invalidate UI)
				if (onThemeChangeCallback) {
					onThemeChangeCallback();
				}
			} catch (_error) {
				// Ignore errors (file might be in invalid state while being edited)
			}
		}, 100);
	};

	themeWatcher =
		watchWithErrorHandler(
			customThemesDir,
			(_eventType, filename) => {
				if (currentThemeName !== watchedThemeName) {
					return;
				}
				if (!filename) {
					scheduleReload();
					return;
				}
				if (filename !== watchedFileName) {
					return;
				}
				scheduleReload();
			},
			() => {
				closeWatcher(themeWatcher);
				themeWatcher = undefined;
			},
		) ?? undefined;
	if (themeWatcher) scheduleReload(initial);
}

export function stopThemeWatcher(): void {
	if (themeReloadTimer) {
		clearTimeout(themeReloadTimer);
		themeReloadTimer = undefined;
	}
	closeWatcher(themeWatcher);
	themeWatcher = undefined;
}

// ============================================================================
// HTML Export Helpers
// ============================================================================

/**
 * Get resolved theme colors as CSS-compatible hex strings.
 * Used by HTML export to generate CSS custom properties.
 */
export function getResolvedThemeColors(themeName?: string): Record<string, string> {
	const colors = loadTheme(themeName ?? currentThemeName ?? SYSTEM_THEME_NAME).colors;
	return Object.fromEntries(Object.entries(colors).map(([token, color]) => [token, colorToHex(color)]));
}

/**
 * Check if a theme is a "light" theme (for CSS that needs light/dark variants).
 */
export function isLightTheme(themeName?: string): boolean {
	return loadTheme(themeName ?? currentThemeName ?? SYSTEM_THEME_NAME).appearance === "light";
}

/**
 * Get explicit export colors from theme JSON, if specified.
 * Returns undefined for each color that isn't explicitly set.
 */
export function getThemeExportColors(themeName?: string): {
	pageBg?: string;
	cardBg?: string;
	infoBg?: string;
} {
	const name = themeName ?? currentThemeName ?? SYSTEM_THEME_NAME;
	if (name === SYSTEM_THEME_NAME) return {};
	try {
		const themeJson = loadThemeJson(name);
		const exportSection = themeJson.export;
		if (!exportSection) return {};

		const vars = themeJson.vars ?? {};
		// Export colors end up in CSS, which understands hex and oklch() values directly but not okhsl().
		const resolve = (value: ColorValue | undefined): string | undefined => {
			if (value === undefined) return undefined;
			const resolved = resolveVarRefs(value, vars);
			if (typeof resolved === "number") return colorToHex(indexedColor(resolved));
			if (resolved === "") return undefined;
			if (/^okhsl\(/i.test(resolved)) return colorToHex(parseColor(resolved));
			return resolved;
		};

		return {
			pageBg: resolve(exportSection.pageBg),
			cardBg: resolve(exportSection.cardBg),
			infoBg: resolve(exportSection.infoBg),
		};
	} catch {
		return {};
	}
}

// ============================================================================
// TUI Helpers
// ============================================================================

type CliHighlightTheme = Record<string, (s: string) => string>;

let cachedHighlightThemeFor: Theme | undefined;
let cachedCliHighlightTheme: CliHighlightTheme | undefined;

function buildCliHighlightTheme(t: Theme): CliHighlightTheme {
	return {
		default: (s: string) => t.fg("text", s),
		keyword: (s: string) => t.fg("syntaxKeyword", s),
		built_in: (s: string) => t.fg("syntaxType", s),
		literal: (s: string) => t.fg("syntaxNumber", s),
		number: (s: string) => t.fg("syntaxNumber", s),
		regexp: (s: string) => t.fg("syntaxString", s),
		string: (s: string) => t.fg("syntaxString", s),
		subst: (s: string) => t.fg("text", s),
		comment: (s: string) => t.fg("syntaxComment", s),
		doctag: (s: string) => t.fg("syntaxComment", s),
		meta: (s: string) => t.fg("muted", s),
		function: (s: string) => t.fg("syntaxFunction", s),
		title: (s: string) => t.fg("syntaxFunction", s),
		class: (s: string) => t.fg("syntaxType", s),
		type: (s: string) => t.fg("syntaxType", s),
		tag: (s: string) => t.fg("syntaxPunctuation", s),
		name: (s: string) => t.fg("syntaxKeyword", s),
		attr: (s: string) => t.fg("syntaxVariable", s),
		variable: (s: string) => t.fg("syntaxVariable", s),
		params: (s: string) => t.fg("syntaxVariable", s),
		operator: (s: string) => t.fg("syntaxOperator", s),
		punctuation: (s: string) => t.fg("syntaxPunctuation", s),
		emphasis: (s: string) => t.italic(s),
		strong: (s: string) => t.bold(s),
		link: (s: string) => t.underline(s),
		addition: (s: string) => t.fg("toolDiffAdded", s),
		deletion: (s: string) => t.fg("toolDiffRemoved", s),
	};
}

function getCliHighlightTheme(t: Theme): CliHighlightTheme {
	if (cachedHighlightThemeFor !== t || !cachedCliHighlightTheme) {
		cachedHighlightThemeFor = t;
		cachedCliHighlightTheme = buildCliHighlightTheme(t);
	}
	return cachedCliHighlightTheme;
}

// Code highlighted lately, by language and text, for the theme it was highlighted with (most recent last). A message that is
// streaming in is rendered again each time it grows, with every code block in it; all but the one being written are here.
const HIGHLIGHTED_CODE_KEPT = 64;
const HIGHLIGHTED_CODE_MAX_LENGTH = 512 * 1024;
const highlightedCode = new Map<string, string[]>();
let highlightedCodeLength = 0;
let highlightedCodeTheme: Theme | undefined;
let highlightedCodeLanguageCount = 0;
let lastHighlightedKey: string | undefined;

function rememberHighlightedCode(key: string, lines: string[]): void {
	if (key.length > HIGHLIGHTED_CODE_MAX_LENGTH / 4) {
		return;
	}
	// The block being written: its shorter self of a moment ago is not coming back.
	if (
		lastHighlightedKey !== undefined &&
		key.length > lastHighlightedKey.length &&
		key.startsWith(lastHighlightedKey)
	) {
		highlightedCode.delete(lastHighlightedKey);
		highlightedCodeLength -= lastHighlightedKey.length;
	}
	highlightedCode.set(key, lines);
	highlightedCodeLength += key.length;
	lastHighlightedKey = key;
	for (const oldest of highlightedCode.keys()) {
		if (highlightedCode.size <= HIGHLIGHTED_CODE_KEPT && highlightedCodeLength <= HIGHLIGHTED_CODE_MAX_LENGTH) {
			break;
		}
		highlightedCode.delete(oldest);
		highlightedCodeLength -= oldest.length;
	}
}

// The code block being written (a reply streaming in has it grow at its end each time it is drawn), highlighted from what
// was highlighted of it before: only its last lines are highlighted again (GrowingHighlighter). It is followed from the
// second time code that extends the code highlighted before is asked for.
let growingCode: { lang: string; code: string; lines: string[]; highlighter: GrowingHighlighter } | undefined;
let lastHighlightedCode: { lang: string; code: string } | undefined;

/**
 * The lines of `code` highlighted as `lang`, a language that is supported, from what is kept or highlighted now and kept.
 * Throws what highlight() throws.
 */
function highlightedLines(code: string, lang: string): string[] {
	// (The theme in use, whichever instance of this module set it.)
	const themeInUse = (globalThis as Record<symbol, Theme>)[THEME_KEY];
	// (Grammars loaded since can highlight code embedded in another language differently.)
	const languageCount = getHighlightLanguageCount();
	if (highlightedCodeTheme !== themeInUse || highlightedCodeLanguageCount !== languageCount) {
		highlightedCodeTheme = themeInUse;
		highlightedCodeLanguageCount = languageCount;
		highlightedCode.clear();
		highlightedCodeLength = 0;
		lastHighlightedKey = undefined;
		growingCode = undefined;
		lastHighlightedCode = undefined;
	}
	const growing = growingCode;
	const extendsGrowing = growing !== undefined && growing.lang === lang && extendsCode(code, growing.code);
	if (extendsGrowing && code.length === growing.code.length) return growing.lines.slice();
	// A growing block with final lines already costs less to extend directly than keying and looking up the whole text.
	if (extendsGrowing && growing.highlighter.finalLength > 0) {
		growing.lines = growing.highlighter.lines(code);
		growing.code = code;
		return growing.lines.slice();
	}
	const key = `${lang}\n${code}`;
	const known = highlightedCode.get(key);
	if (known) {
		// (Most recent last.)
		highlightedCode.delete(key);
		highlightedCode.set(key, known);
		return known.slice();
	}
	if (extendsGrowing) {
		growing.lines = growing.highlighter.lines(code);
		growing.code = code;
		return growing.lines.slice();
	}
	const last = lastHighlightedCode;
	if (last !== undefined && last.lang === lang && code.length > last.code.length && extendsCode(code, last.code)) {
		// The code highlighted before, grown: from now on only what changes is highlighted again. The block followed
		// before is kept with the rest.
		if (growing !== undefined) rememberHighlightedCode(`${growing.lang}\n${growing.code}`, growing.lines);
		const highlighter = new GrowingHighlighter(lang, getCliHighlightTheme(theme));
		const lines = highlighter.lines(code);
		growingCode = { lang, code, lines, highlighter };
		lastHighlightedCode = undefined;
		return lines.slice();
	}
	const lines = highlight(code, { language: lang, ignoreIllegals: true, theme: getCliHighlightTheme(theme) }).split(
		"\n",
	);
	rememberHighlightedCode(key, lines);
	lastHighlightedCode = { lang, code };
	return lines.slice();
}

/** Whether `code` is `before` with text added at its end, or `before` itself. */
function extendsCode(code: string, before: string): boolean {
	return code.length >= before.length && code.slice(0, before.length) === before;
}

/**
 * Highlight code with syntax coloring based on file extension or language.
 * Returns array of highlighted lines.
 */
export function highlightCode(code: string, lang?: string): string[] {
	// Validate language before highlighting to avoid stderr spam from cli-highlight
	const validLang = lang && supportsLanguage(lang) ? lang : undefined;
	// Skip highlighting when no valid language is specified. cli-highlight's
	// auto-detection is unreliable and can misidentify prose as AppleScript,
	// LiveCodeServer, etc., coloring random English words as keywords.
	if (!validLang) {
		return code.split("\n").map((line) => theme.fg("mdCodeBlock", line));
	}
	try {
		return highlightedLines(code, validLang);
	} catch {
		return code.split("\n").map((line) => theme.fg("mdCodeBlock", line));
	}
}

/**
 * Highlights code for one owner, such as a tool row, and reuses the last result while the code, the language, the
 * theme and the registered grammars stay the same. Each owner keeps its own highlighter, so cached results live as long
 * as the code they show instead of in a process-wide cache.
 */
export class CodeHighlighter {
	private last?: {
		code: string;
		lang: string | undefined;
		theme: Theme | undefined;
		languageCount: number;
		lines: readonly string[];
	};

	/** Like {@link highlightCode}. The result is shared with later calls, so callers must not modify it. */
	highlight(code: string, lang: string | undefined): readonly string[] {
		// Renderers cannot tell a theme change from any other redraw, so the highlighter checks what its result depends on.
		const currentTheme = getThemeInstance();
		const languageCount = getHighlightLanguageCount();
		const last = this.last;
		if (
			last?.code === code &&
			last.lang === lang &&
			last.theme === currentTheme &&
			last.languageCount === languageCount
		) {
			return last.lines;
		}
		const lines = highlightCode(code, lang);
		// (The count after highlighting: highlighting can load the grammar it needs.)
		this.last = { code, lang, theme: currentTheme, languageCount: getHighlightLanguageCount(), lines };
		return lines;
	}
}

const EXT_TO_LANG: Record<string, string> = {
	ts: "typescript",
	tsx: "typescript",
	js: "javascript",
	jsx: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	py: "python",
	rb: "ruby",
	rs: "rust",
	go: "go",
	java: "java",
	kt: "kotlin",
	swift: "swift",
	dart: "dart",
	groovy: "groovy",
	gradle: "groovy",
	nix: "nix",
	c: "c",
	h: "c",
	cpp: "cpp",
	cc: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	cs: "csharp",
	php: "php",
	sh: "bash",
	bash: "bash",
	zsh: "bash",
	fish: "fish",
	ps1: "powershell",
	sql: "sql",
	html: "html",
	htm: "html",
	css: "css",
	scss: "scss",
	sass: "sass",
	less: "less",
	json: "json",
	yaml: "yaml",
	yml: "yaml",
	toml: "toml",
	xml: "xml",
	md: "markdown",
	markdown: "markdown",
	dockerfile: "dockerfile",
	makefile: "makefile",
	cmake: "cmake",
	lua: "lua",
	perl: "perl",
	r: "r",
	scala: "scala",
	clj: "clojure",
	ex: "elixir",
	exs: "elixir",
	erl: "erlang",
	hs: "haskell",
	ml: "ocaml",
	vim: "vim",
	graphql: "graphql",
	proto: "protobuf",
	tf: "hcl",
	hcl: "hcl",
};

/**
 * Get language identifier from file path extension.
 */
export function getLanguageFromPath(filePath: string): string | undefined {
	const dot = filePath.lastIndexOf(".");
	const ext = (dot === -1 ? filePath : filePath.slice(dot + 1)).toLowerCase();
	if (!ext) return undefined;
	return EXT_TO_LANG[ext];
}

// Shared across module loaders as the theme is: an extension's instance of this module (jiti) draws code blocks the same way.
const SHADED_CODE_BLOCKS_KEY = Symbol.for("@earendil-works/pi-coding-agent:shadedCodeBlocks");

/** Render code blocks on a background, without fence lines, instead of between literal ``` lines. */
export function setShadedCodeBlocks(enabled: boolean): void {
	(globalThis as Record<symbol, boolean>)[SHADED_CODE_BLOCKS_KEY] = enabled;
}

const shadeCodeBlock = (text: string) => theme.bg("mdCodeBlockBg", text);

export function getMarkdownTheme(): MarkdownTheme {
	return {
		heading: (text: string) => theme.fg("mdHeading", text),
		link: (text: string) => theme.fg("mdLink", text),
		linkUrl: (text: string) => theme.fg("mdLinkUrl", text),
		code: (text: string) => theme.fg("mdCode", text),
		codeBlock: (text: string) => theme.fg("mdCodeBlock", text),
		codeBlockBorder: (text: string) => theme.fg("mdCodeBlockBorder", text),
		// (Read when a block is drawn: a change of the setting applies to every Markdown already shown once it is redrawn,
		// a streaming answer's too.)
		get codeBlockBg() {
			return (globalThis as Record<symbol, boolean | undefined>)[SHADED_CODE_BLOCKS_KEY]
				? shadeCodeBlock
				: undefined;
		},
		quote: (text: string) => theme.fg("mdQuote", text),
		quoteBorder: (text: string) => theme.fg("mdQuoteBorder", text),
		hr: (text: string) => theme.fg("mdHr", text),
		listBullet: (text: string) => theme.fg("mdListBullet", text),
		bold: (text: string) => theme.bold(text),
		italic: (text: string) => theme.italic(text),
		underline: (text: string) => theme.underline(text),
		strikethrough: (text: string) => theme.strikethrough(text),
		highlightCode,
	};
}

export function getSelectListTheme(): SelectListTheme {
	return {
		selectedPrefix: (text: string) => theme.fg("accent", text),
		selectedText: (text: string) => theme.fg("accent", text),
		description: (text: string) => theme.fg("muted", text),
		scrollInfo: (text: string) => theme.fg("muted", text),
		noMatch: (text: string) => theme.fg("muted", text),
	};
}

export function getEditorTheme(): EditorTheme {
	return {
		borderColor: (text: string) => theme.fg("borderMuted", text),
		selectList: getSelectListTheme(),
	};
}

export function getSettingsListTheme(): SettingsListTheme {
	return {
		label: (text: string, selected: boolean) => (selected ? theme.fg("accent", text) : text),
		value: (text: string, selected: boolean) => (selected ? theme.fg("accent", text) : theme.fg("muted", text)),
		description: (text: string) => theme.fg("dim", text),
		cursor: theme.fg("accent", "→ "),
		hint: (text: string) => theme.fg("dim", text),
	};
}
