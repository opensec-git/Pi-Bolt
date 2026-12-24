import assert from "node:assert";
import { afterEach, describe, it } from "node:test";
import { Editor } from "../src/components/editor.ts";
import { KeybindingsManager, setKeybindings, TUI_KEYBINDINGS } from "../src/keybindings.ts";
import { type KeyId, setKittyProtocolActive } from "../src/keys.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { defaultEditorTheme } from "./test-themes.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

afterEach(() => {
	setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS));
});

describe("Editor prompt history keybindings", () => {
	it("browses history directly without first moving the cursor", () => {
		setKeybindings(
			new KeybindingsManager(TUI_KEYBINDINGS, {
				"tui.editor.historyPrevious": "ctrl+p",
				"tui.editor.historyNext": "ctrl+n",
			}),
		);
		const editor = new Editor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme);
		editor.addToHistory("older prompt");
		editor.addToHistory("newer\nmultiline prompt");
		editor.setText("draft");
		editor.handleInput("\x1b[D");
		editor.handleInput("\x1b[D");

		editor.handleInput("\x10"); // Ctrl+P
		assert.strictEqual(editor.getText(), "newer\nmultiline prompt");
		assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 0 });

		editor.handleInput("\x10"); // Ctrl+P
		assert.strictEqual(editor.getText(), "older prompt");

		editor.handleInput("\x0e"); // Ctrl+N
		assert.strictEqual(editor.getText(), "newer\nmultiline prompt");
		assert.deepStrictEqual(editor.getCursor(), { line: 1, col: 16 });

		editor.handleInput("\x0e"); // Ctrl+N
		assert.strictEqual(editor.getText(), "draft");
		assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 3 });
	});
});

describe("Editor submit keybindings", () => {
	/** What Enter-like input does to the prompt "text" with submit on `submit` and a new line on `newLine`. */
	function press(data: string, submit: KeyId[], newLine: KeyId[]): string {
		setKeybindings(
			new KeybindingsManager(TUI_KEYBINDINGS, { "tui.input.submit": submit, "tui.input.newLine": newLine }),
		);
		const editor = new Editor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme);
		const submitted: string[] = [];
		editor.onSubmit = (text) => submitted.push(text);
		editor.setText("text");
		editor.handleInput(data);
		return submitted.length > 0 ? "submit" : editor.getText() === "text\n" ? "new line" : "nothing";
	}

	it("submits with Ctrl+J, Alt+Enter or Shift+Enter once submit is bound to it", () => {
		assert.strictEqual(press("\n", ["ctrl+j"], []), "submit");
		assert.strictEqual(press("\x1b\r", ["alt+enter"], []), "submit");
		setKittyProtocolActive(true);
		try {
			assert.strictEqual(press("\x1b\r", ["shift+enter"], ["enter"]), "submit");
			assert.strictEqual(press("\n", ["shift+enter"], ["enter"]), "submit");
		} finally {
			setKittyProtocolActive(false);
		}
	});

	it("keeps the new line of the bytes terminals send for Shift+Enter while submit is on Enter", () => {
		assert.strictEqual(press("\n", ["enter"], []), "new line");
		assert.strictEqual(press("\x1b\r", ["enter"], ["shift+enter"]), "new line");
		assert.strictEqual(press("\x1b[13;2~", ["enter"], []), "new line");
		assert.strictEqual(press("\n", ["enter", "ctrl+j"], ["ctrl+j"]), "new line");
		assert.strictEqual(press("\r", ["enter"], []), "submit");
	});
});
