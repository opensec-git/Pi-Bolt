// Microbenchmark: the CPU a key costs in an editor holding N lines (typing in the middle, moving up and down).
// Run: node test/editor-keys-bench.ts [lines...]
import { Editor } from "../src/components/editor.ts";
import type { TUI } from "../src/tui.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { defaultEditorTheme } from "./test-themes.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

const LINE = "const value = compute(alpha, beta, gamma); // a line of code typed into the editor";
const sizes = process.argv.slice(2).map(Number);
for (const lines of sizes.length ? sizes : [0, 200, 1000, 3000]) {
	const tui: TUI = new TuiMainScreen(new VirtualTerminal(120, 40));
	const editor = new Editor(tui, defaultEditorTheme);
	editor.setText(Array.from({ length: Math.max(1, lines) }, (_, i) => `${LINE} ${i}`).join("\n"));
	editor.render(118);
	for (let i = 0; i < lines / 2; i++) editor.handleInput("\x1b[A");
	editor.render(118);
	const rounds = 200;
	let t = performance.now();
	for (let i = 0; i < rounds; i++) {
		editor.handleInput("abcdefghij"[i % 10]!);
		editor.render(118);
	}
	const type = (performance.now() - t) / rounds;
	t = performance.now();
	for (let i = 0; i < rounds; i++) {
		editor.handleInput(i % 2 ? "\x1b[A" : "\x1b[B");
		editor.render(118);
	}
	const arrow = (performance.now() - t) / rounds;
	console.log(`${lines} lines: type ${(type * 1000).toFixed(1)} us/key, arrow ${(arrow * 1000).toFixed(1)} us/key`);
}
