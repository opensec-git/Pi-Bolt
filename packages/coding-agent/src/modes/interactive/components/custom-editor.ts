import { Editor, type EditorOptions, type EditorTheme, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import type { AppKeybinding, KeybindingsManager } from "../../../core/keybindings.ts";
import type { StatusIndicator } from "./status-indicator.ts";

export type CustomEditorOptions = EditorOptions & {
	/** Render working, compaction, summarization, and retry status in the editor's top border. */
	embedWorkingStatus?: boolean;
};

/**
 * Custom editor that handles app-level keybindings for coding-agent.
 */
export class CustomEditor extends Editor {
	private keybindings: KeybindingsManager;
	private workingStatusIndicator: StatusIndicator | undefined;
	/** The status last drawn in the border and its width: the same text on every frame between spinner ticks. */
	private borderStatus = { text: "", width: 0 };
	/** The unstyled suffix after the status when the editor has room for the regular border. */
	private statusBorderSuffix = { width: 0, text: "" };
	public readonly embedWorkingStatus: boolean;
	public actionHandlers: Map<AppKeybinding, () => void> = new Map();

	// Special handlers that can be dynamically replaced
	public onEscape?: () => void;
	public onCtrlD?: () => void;
	public onPasteImage?: () => void;
	/** Handler for extension-registered shortcuts. Returns true if handled. */
	public onExtensionShortcut?: (data: string) => boolean;

	constructor(tui: TUI, theme: EditorTheme, keybindings: KeybindingsManager, options?: CustomEditorOptions) {
		super(tui, theme, options);
		this.keybindings = keybindings;
		this.embedWorkingStatus = options?.embedWorkingStatus ?? false;
	}

	setWorkingStatusIndicator(indicator: StatusIndicator | undefined): void {
		this.workingStatusIndicator = indicator;
	}

	private cachedTopBorder?: {
		width: number;
		hiddenLineCount: number;
		status: string;
		borderColor: (str: string) => string;
		line: string;
	};

	protected override renderTopBorder(width: number, hiddenLineCount: number): string {
		if (!this.embedWorkingStatus || !this.workingStatusIndicator || width <= 0) {
			this.cachedTopBorder = undefined;
			return super.renderTopBorder(width, hiddenLineCount);
		}

		let status = this.workingStatusIndicator.renderInBorder(Math.max(1, width - 5));
		if (status !== this.borderStatus.text) this.borderStatus = { text: status, width: visibleWidth(status) };
		let statusWidth = this.borderStatus.width;
		if (statusWidth === 0) {
			this.cachedTopBorder = undefined;
			return super.renderTopBorder(width, hiddenLineCount);
		}

		const cached = this.cachedTopBorder;
		if (
			cached !== undefined &&
			cached.width === width &&
			cached.hiddenLineCount === hiddenLineCount &&
			cached.status === status &&
			cached.borderColor === this.borderColor
		) {
			return cached.line;
		}
		const initialStatus = status;

		if (hiddenLineCount > 0) {
			const overflowLabel = ` ↑ ${hiddenLineCount} more `;
			const overflowLabelWidth = visibleWidth(overflowLabel);
			const overflowStart = Math.floor((width - overflowLabelWidth) / 2);
			let gap = overflowStart - statusWidth - 4;

			if (overflowLabelWidth + 2 > width || gap < 1) {
				status = this.workingStatusIndicator.renderSpinnerInBorder(width);
				statusWidth = visibleWidth(status);
				gap = overflowStart - statusWidth - 4;
			}
			if (overflowLabelWidth + 2 <= width && gap >= 1) {
				const line =
					this.borderColor("── ") +
					status +
					this.borderColor(
						` ${"─".repeat(gap)}${overflowLabel}${"─".repeat(width - overflowStart - overflowLabelWidth)}`,
					);
				this.cachedTopBorder = {
					width,
					hiddenLineCount,
					status: initialStatus,
					borderColor: this.borderColor,
					line,
				};
				return line;
			}
		}

		if (width >= statusWidth + 5) {
			const suffixWidth = width - statusWidth - 4;
			if (this.statusBorderSuffix.width !== suffixWidth) {
				this.statusBorderSuffix = { width: suffixWidth, text: ` ${"─".repeat(suffixWidth)}` };
			}
			const line = this.borderColor("── ") + status + this.borderColor(this.statusBorderSuffix.text);
			this.cachedTopBorder = { width, hiddenLineCount, status: initialStatus, borderColor: this.borderColor, line };
			return line;
		}

		status = this.workingStatusIndicator.renderSpinnerInBorder(width);
		statusWidth = visibleWidth(status);
		const prefixWidth = Math.min(3, Math.max(0, width - statusWidth));
		const line =
			this.borderColor("─".repeat(prefixWidth)) +
			status +
			this.borderColor("─".repeat(Math.max(0, width - prefixWidth - statusWidth)));
		this.cachedTopBorder = { width, hiddenLineCount, status: initialStatus, borderColor: this.borderColor, line };
		return line;
	}

	/**
	 * Register a handler for an app action.
	 */
	onAction(action: AppKeybinding, handler: () => void): void {
		this.actionHandlers.set(action, handler);
	}

	handleInput(data: string): void {
		// Check extension-registered shortcuts first
		if (this.onExtensionShortcut?.(data)) {
			return;
		}

		// Selection page keys move an open autocomplete menu before app actions run.
		// This lets users bind Ctrl+V even though it pastes images by default.
		if (
			this.isShowingAutocomplete() &&
			(this.keybindings.matches(data, "tui.select.pageUp") || this.keybindings.matches(data, "tui.select.pageDown"))
		) {
			super.handleInput(data);
			return;
		}

		// Check for clipboard paste keybinding
		if (this.keybindings.matches(data, "app.clipboard.pasteImage")) {
			this.onPasteImage?.();
			return;
		}

		// Check app keybindings first

		// Escape/interrupt - only if autocomplete is NOT active
		if (this.keybindings.matches(data, "app.interrupt")) {
			if (!this.isShowingAutocomplete()) {
				// Use dynamic onEscape if set, otherwise registered handler
				const handler = this.onEscape ?? this.actionHandlers.get("app.interrupt");
				if (handler) {
					handler();
					return;
				}
			}
			// Let parent handle escape for autocomplete cancellation
			super.handleInput(data);
			return;
		}

		// Exit (Ctrl+D) - only when editor is empty
		if (this.keybindings.matches(data, "app.exit")) {
			if (this.getText().length === 0) {
				const handler = this.onCtrlD ?? this.actionHandlers.get("app.exit");
				if (handler) handler();
				return;
			}
			// Fall through to editor handling for delete-char-forward when not empty
		}

		// Explicit history bindings take precedence over app actions while the editor is focused.
		// This lets users bind Ctrl+P even though it cycles models by default.
		if (
			this.keybindings.matches(data, "tui.editor.historyPrevious") ||
			this.keybindings.matches(data, "tui.editor.historyNext")
		) {
			super.handleInput(data);
			return;
		}

		// Follow-up submit (Alt+Enter) - apply the selected autocomplete suggestion just like Enter does
		const followUpHandler = this.actionHandlers.get("app.message.followUp");
		if (followUpHandler && this.keybindings.matches(data, "app.message.followUp")) {
			if (this.confirmAutocomplete() === "applied") {
				return;
			}
			followUpHandler();
			return;
		}

		// Check all other app actions
		for (const [action, handler] of this.actionHandlers) {
			if (
				action !== "app.interrupt" &&
				action !== "app.exit" &&
				action !== "app.message.followUp" &&
				this.keybindings.matches(data, action)
			) {
				handler();
				return;
			}
		}

		// Pass to parent for editor handling
		super.handleInput(data);
	}
}
