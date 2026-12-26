import assert from "node:assert";
import { describe, it } from "node:test";
import { setImmediate } from "node:timers/promises";
import { CombinedAutocompleteProvider } from "../src/autocomplete.ts";
import { Editor } from "../src/components/editor.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { defaultEditorTheme } from "./test-themes.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

async function openMenu(text: string): Promise<Editor> {
	const editor = new Editor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme);
	editor.setAutocompleteProvider(
		new CombinedAutocompleteProvider(
			[{ name: "commit", getArgumentCompletions: () => [{ value: "message", label: "message" }] }],
			process.cwd(),
		),
	);
	for (const char of text) editor.handleInput(char);
	await setImmediate();
	assert.ok(editor.isShowingAutocomplete());
	return editor;
}

describe("An open autocomplete menu follows edits and cursor moves", () => {
	it("closes after clearing or leaving the command", async () => {
		for (const key of ["\x15", "\x17", "\x1f", "\x01", "\x1bb"]) {
			const editor = await openMenu("/");
			editor.handleInput(key);
			await setImmediate();
			assert.ok(!editor.isShowingAutocomplete(), JSON.stringify(key));
		}
	});

	it("refreshes the argument list after jumping into the command name", async () => {
		const editor = await openMenu("/commit m");
		editor.handleInput("\x1b\x1d"); // Jump backward.
		editor.handleInput("c");
		await setImmediate();
		assert.ok(!editor.render(80).some((line) => line.includes("message")));
	});

	it("does not complete a deleted trigger while waiting for the new menu", async () => {
		for (const key of ["\t", "\r"]) {
			const editor = await openMenu("/");
			const submitted: string[] = [];
			editor.onSubmit = (text) => submitted.push(text);
			editor.handleInput("\x7f");
			editor.handleInput(key);
			assert.strictEqual(editor.getText(), "");
			assert.deepStrictEqual(submitted, []);
		}
	});
});

describe("Queued Tab completion", () => {
	it("does not auto-apply a single suggestion at a different cursor position", async () => {
		const editor = new Editor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme);
		const provider = new CombinedAutocompleteProvider([], process.cwd());
		editor.setAutocompleteProvider({
			getSuggestions: async (lines, line, col) => ({
				prefix: lines[line].slice(0, col),
				items: [{ value: "Workspace/", label: "Workspace/" }],
			}),
			applyCompletion: (...args) => provider.applyCompletion(...args),
		});
		editor.setText("Work");
		editor.handleInput("\t");
		editor.handleInput("\x1b[D");
		await setImmediate();
		assert.strictEqual(editor.getText(), "Work");
		assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 3 });
		editor.handleInput("\x05"); // End
		editor.handleInput("\t");
		await setImmediate();
		assert.strictEqual(editor.getText(), "Workspace/");
	});
});
