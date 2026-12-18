import type { RgbColor, TerminalColors, TUI } from "@earendil-works/pi-tui";
import type { SettingsManager } from "../../../core/settings-manager.ts";
import {
	getTerminalTheme,
	getThemeInstance,
	markTerminalColorsPending,
	parseAutoThemeSetting,
	resolveThemeSetting,
	SYSTEM_THEME_NAME,
	setTerminalColorScheme,
	setTerminalColors,
	setTheme,
	setThemeInstance,
	type TerminalTheme,
	type Theme,
} from "./theme.ts";

type ThemeResult = { success: boolean; error?: string };

/**
 * How long the system theme stays grayscale before falling back to palette indices. Terminals answer
 * the trailing DA1 request right after the color replies, so this only matters for terminals that
 * answer neither. Replies arriving later still apply.
 */
const TERMINAL_QUERY_TIMEOUT_MS = 100;

/**
 * Query the terminal's colors and pass them to `apply` when the query completes or times out, and again
 * if the terminal answers after the timeout. A failed query applies no colors. Settles after the first apply.
 */
export function requestTerminalColors(ui: TUI, apply: (colors: TerminalColors) => void): Promise<void> {
	let query: Promise<TerminalColors>;
	try {
		query = ui.queryTerminalColors({ timeoutMs: TERMINAL_QUERY_TIMEOUT_MS, onLateReply: apply });
	} catch {
		// Treat a failed query like a terminal that does not report colors.
		query = Promise.resolve({});
	}
	return query.then(apply, () => apply({}));
}

function sameRgb(a: RgbColor | undefined, b: RgbColor | undefined): boolean {
	return a === b || (a !== undefined && b !== undefined && a.r === b.r && a.g === b.g && a.b === b.b);
}

function sameTerminalColors(a: TerminalColors, b: TerminalColors): boolean {
	if (!sameRgb(a.foreground, b.foreground) || !sameRgb(a.background, b.background)) return false;
	if (a.palette === b.palette) return true;
	if (!a.palette || !b.palette || a.palette.length !== b.palette.length) return false;
	return a.palette.every((color, index) => sameRgb(color, b.palette?.[index]));
}

/**
 * Applies the theme setting and keeps it in sync with the terminal. The theme applies immediately, and the
 * terminal's colors update it when they arrive; the system theme renders in grayscale until then. Callers
 * that should not show content in colors that are about to change can check `dependsOnTerminalColors()`
 * and wait for the colors with `waitForTerminalColors()`.
 */
export class InteractiveThemeController {
	private readonly ui: TUI;
	private readonly getSettingsManager: () => SettingsManager;
	private readonly showError: (message: string) => void;
	private readonly onChanged: () => void;
	private currentThemeSetting: string | undefined;
	// Last reported colors; a query that times out keeps them instead of erasing them.
	private terminalColors: TerminalColors | undefined;
	private activeThemeName: string | undefined;
	private initialThemeResult: ThemeResult | undefined;
	private initialThemeAttemptedName: string | undefined;
	private autoSyncEnabled = false;
	private terminalColorSchemeUnsubscribe: (() => void) | undefined;
	// Settles when the latest color query completed or timed out, and its colors applied.
	private terminalColorQuery: Promise<void> = Promise.resolve();

	constructor(
		ui: TUI,
		options: {
			getSettingsManager: () => SettingsManager;
			showError: (message: string) => void;
			onChanged: () => void;
			initialThemeSetting?: string;
		},
	) {
		this.ui = ui;
		this.getSettingsManager = options.getSettingsManager;
		this.showError = options.showError;
		this.onChanged = options.onChanged;
		this.currentThemeSetting = options.initialThemeSetting;
		const initialThemeName = this.resolveThemeName();
		this.activeThemeName = initialThemeName;
		// The system theme starts in grayscale; color follows once the terminal reports its colors.
		markTerminalColorsPending();
		const initialResult = setTheme(initialThemeName, true);
		this.initialThemeResult = initialResult;
		this.initialThemeAttemptedName = initialThemeName;
		if (!initialResult.success) {
			this.activeThemeName = SYSTEM_THEME_NAME;
		}
		this.bindTerminalColorSchemeListener();
	}

	rebindTui(): void {
		this.terminalColorSchemeUnsubscribe?.();
		this.bindTerminalColorSchemeListener();
		this.ui.setTerminalColorSchemeNotifications(this.autoSyncEnabled);
	}

	/**
	 * Apply the theme setting now and query the terminal's colors, which update the theme when they arrive.
	 * Theme pairs and the system theme follow terminal appearance changes.
	 */
	applyFromSettings(): void {
		const themeSetting = this.getThemeSetting();
		const themeName = this.resolveThemeName();
		this.setAutoSync(parseAutoThemeSetting(themeSetting) !== undefined || themeName === SYSTEM_THEME_NAME);
		const initialResult = this.initialThemeResult;
		const initialAttempted = this.initialThemeAttemptedName;
		this.initialThemeResult = undefined;
		this.initialThemeAttemptedName = undefined;
		if (initialResult !== undefined && themeName === initialAttempted) {
			// Already loaded in constructor: avoid re-reading theme JSON and restarting fs.watch before first frame.
			this.notifyChanged();
			if (!initialResult.success && themeSetting !== undefined) {
				this.showError(
					`Failed to load theme "${themeName}": ${initialResult.error}\nFell back to the system theme.`,
				);
			}
		} else {
			this.applyThemeName(themeName, themeSetting !== undefined);
		}
		this.queryTerminalColors();
	}

	/**
	 * Wait until the latest color query completed or timed out. Content that should not change color when
	 * the colors arrive, such as the startup header, is built after this when `dependsOnTerminalColors()`.
	 * Terminals answer the DA1 request right after the color replies, so this only takes the full timeout
	 * when a terminal answers nothing.
	 */
	waitForTerminalColors(): Promise<void> {
		return this.terminalColorQuery;
	}

	/**
	 * Whether the terminal's colors can change what the current theme draws. They can for the system theme,
	 * which renders in grayscale until they arrive and is then generated from them, and for theme pairs
	 * ("light/dark"), where the reported background picks the theme. Any other theme's escape sequences are
	 * fixed when it loads (tokens set to "" are drawn with the terminal's default color, SGR 39/49), and a
	 * reply leaves the theme in place; the colors only feed `Theme.colors` and `Theme.appearance`, which the
	 * startup screen does not read. Content built with such a theme is the same before and after the reply.
	 */
	dependsOnTerminalColors(): boolean {
		return this.activeThemeName === SYSTEM_THEME_NAME || parseAutoThemeSetting(this.getThemeSetting()) !== undefined;
	}

	getThemeSelection(): string | undefined {
		return this.currentThemeSetting ?? this.getSettingsManager().getThemeSetting() ?? this.activeThemeName;
	}

	setThemeName(themeName: string, showError = false): ThemeResult {
		this.setAutoSync(themeName === SYSTEM_THEME_NAME);
		const result = this.applyThemeName(themeName, showError);
		if (result.success) {
			this.currentThemeSetting = themeName;
		}
		return result;
	}

	setThemeSetting(themeSetting: string): void {
		this.currentThemeSetting = themeSetting;
		this.applyFromSettings();
	}

	setThemeInstance(themeInstance: Theme): ThemeResult {
		this.setAutoSync(false);
		setThemeInstance(themeInstance);
		this.activeThemeName = "<in-memory>";
		this.notifyChanged();
		return { success: true };
	}

	preview(themeSettingOrName: string): void {
		const themeName = resolveThemeSetting(themeSettingOrName, getTerminalTheme()) ?? this.activeThemeName;
		if (!themeName) return;
		// (A theme that fails to load falls back to the system theme, which has to be drawn as well.)
		setTheme(themeName, false);
		this.ui.invalidate();
		this.ui.requestRender();
	}

	/**
	 * The theme in use: the member of a light/dark pair the terminal's appearance picked, or the system theme when the
	 * setting failed to load. For a theme an extension set (setThemeInstance()), which has no name, the theme the setting
	 * names (of a pair, the member for the terminal's appearance).
	 */
	getActiveThemeName(): string {
		return this.activeThemeName === undefined || this.activeThemeName === "<in-memory>"
			? this.resolveThemeName()
			: this.activeThemeName;
	}

	/**
	 * Whether this theme is the member of a light/dark pair setting that is in use: the one for the terminal's appearance
	 * now, and it loaded. Choosing it keeps the pair.
	 */
	isPairMemberInUse(themeName: string): boolean {
		return (
			parseAutoThemeSetting(this.getThemeSetting()) !== undefined &&
			this.resolveThemeName() === themeName &&
			this.getActiveThemeName() === themeName
		);
	}

	/**
	 * What gives back the theme in use now after previews (a theme selector closed without a choice): the theme an extension
	 * set, or else the theme that is in use.
	 */
	previewRestorer(): () => void {
		const instance = this.activeThemeName === "<in-memory>" ? getThemeInstance() : undefined;
		if (instance) {
			return () => {
				setThemeInstance(instance);
				this.ui.invalidate();
				this.ui.requestRender();
			};
		}
		// (The theme in use when the selector closes: the terminal's appearance may have picked the other member of a pair
		// meanwhile.)
		return () => this.preview(this.getActiveThemeName());
	}

	disableAutoSync(): void {
		this.setAutoSync(false);
	}

	dispose(): void {
		this.setAutoSync(false);
		this.terminalColorSchemeUnsubscribe?.();
		this.terminalColorSchemeUnsubscribe = undefined;
	}

	getTerminalTheme(): TerminalTheme {
		return getTerminalTheme();
	}

	private getThemeSetting(): string | undefined {
		return this.currentThemeSetting ?? this.getSettingsManager().getThemeSetting();
	}

	/** The theme for the current setting and terminal appearance. Without a setting, pi uses the system theme. */
	private resolveThemeName(): string {
		return resolveThemeSetting(this.getThemeSetting(), getTerminalTheme()) ?? SYSTEM_THEME_NAME;
	}

	private applyThemeName(themeName: string, showError = false): ThemeResult {
		const result = setTheme(themeName, true);
		this.activeThemeName = result.success ? themeName : SYSTEM_THEME_NAME;
		this.notifyChanged();
		if (!result.success && showError) {
			this.showError(`Failed to load theme "${themeName}": ${result.error}\nFell back to the system theme.`);
		}
		return result;
	}

	/** Query the terminal's colors without waiting for them; `waitForTerminalColors()` waits for this query. */
	private queryTerminalColors(): void {
		this.terminalColorQuery = requestTerminalColors(this.ui, (colors) => this.applyTerminalColors(colors));
	}

	/**
	 * Record reported colors: themes use the default colors for tokens set to "", the system theme is
	 * generated from all of them, and light/dark detection uses them. Re-renders only when they changed.
	 */
	private applyTerminalColors(reported: TerminalColors): void {
		const previous = this.terminalColors;
		const next: TerminalColors = {
			foreground: reported.foreground ?? previous?.foreground,
			background: reported.background ?? previous?.background,
			palette: reported.palette ?? previous?.palette,
		};
		// Re-rendering rebuilds every component, so skip it when nothing changed (including timeouts).
		if (previous && sameTerminalColors(previous, next)) return;
		this.terminalColors = next;
		setTerminalColors(next);
		this.reapplyForTerminal();
		this.ui.invalidate();
		this.ui.requestRender();
	}

	/**
	 * Re-apply the setting after the terminal's colors or appearance changed: regenerate the system theme,
	 * or switch the theme of a pair. Themes set through extensions or previews are left alone.
	 */
	private reapplyForTerminal(): void {
		if (this.activeThemeName === "<in-memory>") return;
		const themeName = this.resolveThemeName();
		if (themeName === SYSTEM_THEME_NAME || themeName !== this.activeThemeName) {
			this.applyThemeName(themeName);
		}
	}

	private setAutoSync(enabled: boolean): void {
		if (this.autoSyncEnabled === enabled) return;
		this.autoSyncEnabled = enabled;
		this.ui.setTerminalColorSchemeNotifications(enabled);
	}

	private bindTerminalColorSchemeListener(): void {
		this.terminalColorSchemeUnsubscribe = this.ui.onTerminalColorSchemeChange((terminalTheme) =>
			this.applyTerminalColorSchemeChange(terminalTheme),
		);
	}

	/**
	 * The terminal reported a light/dark switch. Its colors changed too, so query them again: they decide
	 * the appearance. The reported scheme only matters for terminals that do not report their background.
	 */
	private applyTerminalColorSchemeChange(terminalTheme: TerminalTheme): void {
		if (!this.autoSyncEnabled) return;
		const previous = getTerminalTheme();
		setTerminalColorScheme(terminalTheme);
		if (getTerminalTheme() !== previous) this.reapplyForTerminal();
		this.queryTerminalColors();
	}

	private notifyChanged(): void {
		this.ui.invalidate();
		this.onChanged();
	}
}
