import { type EditorComponent, setKeybindings, type TUI, TuiMainScreen } from "@earendil-works/pi-tui";
import { beforeEach, expect, test, vi } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { CustomEditor } from "../src/modes/interactive/components/custom-editor.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { getEditorTheme, initTheme } from "../src/modes/interactive/theme/theme.ts";

// What finishes late (a clipboard read, a copy, a shell command) leaves the prompt typed meanwhile alone.

const clipboard = vi.hoisted(() => ({
	files: vi.fn<() => Promise<string[] | null>>(),
	image: vi.fn<() => Promise<{ bytes: Uint8Array; mimeType: string } | null>>(),
	text: vi.fn<() => Promise<string | null>>(),
	copy: vi.fn<(text: string) => Promise<void>>(),
}));
vi.mock("../src/utils/clipboard.ts", () => ({
	copyToClipboard: clipboard.copy,
	readClipboardFilePaths: clipboard.files,
	readClipboardText: clipboard.text,
}));
vi.mock("../src/utils/clipboard-image.ts", () => ({
	extensionForImageMimeType: () => "png",
	readClipboardImage: clipboard.image,
	writePastedImage: () => "/tmp/pasted.png",
}));

const method = (name: string) => Reflect.get(InteractiveMode.prototype, name);

function createHost() {
	const ui: TUI = new TuiMainScreen(new VirtualTerminal());
	const keybindings = new KeybindingsManager();
	setKeybindings(keybindings);
	const defaultEditor = new CustomEditor(ui, getEditorTheme(), keybindings);
	const editor: EditorComponent = defaultEditor;
	const host = {
		ui,
		defaultEditor,
		editor,
		isBashMode: false,
		promptsSent: 0,
		pendingUserInputs: [] as string[],
		session: { getLastAssistantText: () => "answer", isBashRunning: false },
		renderer: { getFocusedComponent: () => editor },
		showStatus: vi.fn(),
		showError: vi.fn(),
		updateEditorBorderColor: vi.fn(),
		flushPendingBashComponents: vi.fn(),
		handleBashCommand: vi.fn<() => Promise<void>>(),
		handleCopyCommand: method("handleCopyCommand"),
		handleClipboardPaste: method("handleClipboardPaste") as () => Promise<void>,
		handleRightClickPaste: method("handleRightClickPaste") as () => Promise<void>,
		onEditorText: method("onEditorText"),
	};
	defaultEditor.onTextChange = () => host.onEditorText(defaultEditor.getFirstNonWhitespaceChar());
	method("setupEditorSubmitHandler").call(host);
	return host;
}

beforeEach(() => {
	initTheme("dark");
	clipboard.files.mockResolvedValue(null);
	clipboard.image.mockResolvedValue(null);
	clipboard.text.mockResolvedValue(null);
});

test("a shell command that ends does not turn shell mode off in the next prompt", async () => {
	const host = createHost();
	const command = Promise.withResolvers<void>();
	host.handleBashCommand.mockReturnValue(command.promise);
	host.editor.setText("!first");
	host.editor.handleInput("\r");
	for (const key of "!next ") host.editor.handleInput(key);
	command.resolve();
	await vi.waitFor(() => expect(host.updateEditorBorderColor.mock.calls.length).toBeGreaterThanOrEqual(4));
	expect(host.isBashMode).toBe(true);
	expect(host.editor.getText()).toBe("!next ");
});

test("/copy that ends does not clear the next prompt", async () => {
	const host = createHost();
	const copied = Promise.withResolvers<void>();
	clipboard.copy.mockReturnValue(copied.promise);
	const submitted = host.defaultEditor.onSubmit!("/copy") as unknown as Promise<void>;
	host.editor.setText("next");
	copied.resolve();
	await submitted;
	expect(host.showStatus).toHaveBeenCalled();
	expect(host.editor.getText()).toBe("next");
});
