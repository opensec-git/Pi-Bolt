import assert from "node:assert";
import { describe, it } from "node:test";
import { Editor } from "../src/components/editor.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { defaultEditorTheme } from "./test-themes.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

const alpha = "alpha\n".repeat(11).trimEnd();
const beta = "beta\n".repeat(11).trimEnd();

function paste(editor: Editor, text: string): void {
	editor.handleInput(`\x1b[200~${text}\x1b[201~`);
}

describe("Paste numbers in ordinary text", () => {
	it("keeps combining text on either side of a paste separate from its marker", () => {
		const editor = new Editor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme);
		const before = "\u0600"; // Arabic number sign joins the following character.
		editor.setText(before);
		paste(editor, alpha);
		const marker = editor.getText().slice(before.length);
		editor.handleInput("\u0301"); // Combining acute accent joins the preceding character.
		editor.handleInput("\x7f");
		assert.strictEqual(editor.getText(), before + marker);
		assert.strictEqual(editor.getExpandedText(), before + alpha);
		editor.handleInput("\x7f");
		assert.strictEqual(editor.getText(), before);
		editor.handleInput("\x1f"); // Restore the paste.
		editor.handleInput("\x1bb"); // Word left across the whole marker.
		assert.strictEqual(editor.getCursor().col, before.length);
		editor.handleInput("\x01");
		editor.handleInput("\x1bf"); // Word right must stop before the atomic marker.
		assert.strictEqual(editor.getCursor().col, before.length);
	});

	it("keeps literal markers in the draft when creating a paste", () => {
		const editor = new Editor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme);
		const draft = "Example [paste #1]\n[paste #2 +11 lines] [paste #03 1001 chars] ";
		editor.setText(draft);
		paste(editor, alpha);
		assert.strictEqual(editor.getExpandedText(), draft + alpha);
		editor.handleInput("\x7f");
		assert.strictEqual(editor.getExpandedText(), draft);
	});

	it("skips literal marker numbers when renumbering after Backspace", () => {
		const editor = new Editor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme);
		const draft = "Example [paste #2] ";
		editor.setText(draft);
		paste(editor, alpha);
		paste(editor, beta);
		editor.handleInput("\x1b[D"); // Move over beta.
		editor.handleInput("\x7f"); // Remove alpha.
		assert.strictEqual(editor.getExpandedText(), draft + beta);
		editor.handleInput("\x1f"); // Undo.
		assert.strictEqual(editor.getExpandedText(), draft + alpha + beta);
	});

	it("keeps a killed literal marker literal when yanked next to a paste", () => {
		const editor = new Editor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme);
		editor.setText("[paste #1]");
		editor.handleInput("\x15"); // Kill.
		paste(editor, alpha);
		editor.handleInput("\x19"); // Yank.
		assert.strictEqual(editor.getExpandedText(), `${alpha}[paste #1]`);
	});

	it("keeps a killed paste separate from a literal marker in replacement text", () => {
		const editor = new Editor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme);
		paste(editor, alpha);
		editor.handleInput("\x15"); // Kill.
		editor.setText("[paste #1]");
		editor.handleInput("\x19"); // Yank.
		assert.strictEqual(editor.getExpandedText(), `[paste #1]${alpha}`);
	});

	it("does not expand a history entry with the draft's pastes", () => {
		const editor = new Editor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme);
		editor.addToHistory("Example [paste #1]");
		paste(editor, alpha);
		editor.handleInput("\x01");
		editor.handleInput("\x1b[A");
		assert.strictEqual(editor.getExpandedText(), "Example [paste #1]");
		editor.handleInput("\x1b[B");
		assert.strictEqual(editor.getExpandedText(), alpha);
	});

	it("keeps a killed example literal when undo restores a paste with its number", () => {
		const editor = new Editor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme);
		paste(editor, alpha);
		const example = Array.from({ length: 9 }, (_, i) => `[paste #${i + 1}]`).join("");
		editor.setText(example);
		editor.handleInput("\x15"); // Kill the example.
		editor.handleInput("\x1f");
		editor.handleInput("\x1f"); // Undo back to the paste.
		editor.handleInput("\x19"); // Yank after the restored paste.
		assert.strictEqual(editor.getExpandedText(), alpha + example);
	});

	it("can undo replacing a paste with its displayed marker as plain text", () => {
		const editor = new Editor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme);
		paste(editor, alpha);
		const marker = editor.getText();
		editor.setText(marker);
		assert.strictEqual(editor.getExpandedText(), marker);
		editor.handleInput("\x1f");
		assert.strictEqual(editor.getExpandedText(), alpha);
	});
});
