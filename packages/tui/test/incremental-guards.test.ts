import assert from "node:assert";
import { describe, it } from "node:test";
import { Markdown } from "../src/components/markdown.ts";
import { ScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import { VStack } from "../src/components/v-stack.ts";
import { renderLayoutFrame } from "../src/layout.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { type AnsiWrapCheckpoint, wrapStreamingParagraph, wrapTextWithAnsi } from "../src/utils.ts";
import { defaultMarkdownTheme } from "./test-themes.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

describe("incremental TUI fast-path guards", () => {
	it("Markdown markComplete() preserves exact output after streaming renders", () => {
		const md = new Markdown("", 1, 0, defaultMarkdownTheme);
		const chunks = [
			"# Heading\n\nFirst paragraph with **bold** and `code`",
			" that keeps growing across several words and lines.\n\n- bullet one\n- bullet two",
			" with trailing detail\n\n```ts\nconst x = 1;\n```\n\nFinal line.",
		];
		let acc = "";
		for (const chunk of chunks) {
			acc += chunk;
			md.setText(acc);
			md.render(48);
		}
		md.markComplete();
		const completed = md.render(48);
		const fresh = new Markdown(acc, 1, 0, defaultMarkdownTheme).render(48);
		assert.deepStrictEqual(completed, fresh);
	});

	it("Markdown inline textPrefix incremental checkpoint matches full render across token growth", () => {
		const md = new Markdown("", 0, 0, defaultMarkdownTheme);
		const full =
			"A long streaming paragraph that keeps growing word by word with **strong emphasis**, *italics*, `inline_code()`, and trailing punctuation so the inline tokenizer reuses the textPrefix checkpoint across multiple widths and updates.";
		for (let i = 20; i <= full.length; i += 17) {
			const prefix = full.slice(0, i);
			md.setText(prefix);
			const streamed = md.render(42);
			const fresh = new Markdown(prefix, 0, 0, defaultMarkdownTheme).render(42);
			assert.deepStrictEqual(streamed, fresh, `mismatch at length ${i}`);
		}
		md.setText(full);
		assert.deepStrictEqual(md.render(42), new Markdown(full, 0, 0, defaultMarkdownTheme).render(42));
	});

	it("wrapStreamingParagraph plain ASCII checkpoint matches full wrapTextWithAnsi across growth", () => {
		const full =
			"Plain ASCII text wrapping incrementally across many words including supercalifragilisticexpialidocious and trailing spaces   and short words a b c d e f g.";
		let checkpoint: AnsiWrapCheckpoint | undefined;
		let accLines: string[] = [];
		for (let i = 10; i <= full.length; i += 13) {
			const prefix = full.slice(0, i);
			const res = wrapStreamingParagraph(prefix, 24, checkpoint);
			accLines = [...accLines.slice(0, res.shared), ...res.lines];
			checkpoint = res.next;
			const fullWrap = wrapTextWithAnsi(prefix, 24);
			assert.deepStrictEqual(accLines, fullWrap, `wrap mismatch at length ${i}`);
		}
		const finalRes = wrapStreamingParagraph(full, 24, checkpoint);
		accLines = [...accLines.slice(0, finalRes.shared), ...finalRes.lines];
		assert.deepStrictEqual(accLines, wrapTextWithAnsi(full, 24));
	});

	it("TuiAltScreen skips PTY writes on unchanged static frames", async () => {
		const term = new VirtualTerminal(40, 10);
		let writes = 0;
		const origWrite = term.write.bind(term);
		term.write = (data: string) => {
			writes++;
			origWrite(data);
		};
		const tui = new TuiAltScreen(term);
		tui.addChild(new Text("Static line", 0, 0));
		tui.start();
		try {
			await new Promise((r) => setTimeout(r, 20));
			const afterInitialFrame = writes;
			// Requesting another render with identical content and cursor state should emit 0 bytes.
			tui.requestRender();
			await new Promise((r) => setTimeout(r, 20));
			assert.strictEqual(writes, afterInitialFrame);
		} finally {
			tui.stop();
		}
	});

	it("ScrollView scrollbar row cache updates cleanly when scrolling and mutating content", () => {
		const items = Array.from({ length: 20 }, (_, i) => `row-${i}`);
		const text = new Text(items.join("\n"), 0, 0);
		const scroll = new ScrollView(text, { scrollbar: "always" });
		const root = new VStack([{ component: scroll, basis: 0, grow: 1 }]);

		const frameTop = renderLayoutFrame(root, 20, 6, () => {});
		scroll.scrollBy(5);
		const frameMid = renderLayoutFrame(root, 20, 6, () => {});
		assert.notDeepStrictEqual(frameTop.lines, frameMid.lines);

		text.setText(items.map((row) => `${row}-edited`).join("\n"));
		const frameEdited = renderLayoutFrame(root, 20, 6, () => {});
		assert.notDeepStrictEqual(frameMid.lines, frameEdited.lines);
		assert.ok(frameEdited.lines.some((line) => line.includes("edited")));
	});
});
