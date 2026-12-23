import { Marked, resetCapabilitiesCache, setCapabilities } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarkdownTransformContext } from "../src/core/extensions/types.ts";
import type { MermaidRenderingMode } from "../src/core/settings-manager.ts";
import { createMermaidMarkdownTransformer } from "../src/modes/interactive/components/mermaid.ts";
import type { Theme } from "../src/modes/interactive/theme/theme.ts";

afterEach(() => {
	resetCapabilitiesCache();
	vi.restoreAllMocks();
});

interface TransformOptions {
	maxWidth?: number;
	isStreaming?: boolean;
	messageType?: MarkdownTransformContext["messageType"];
	mode?: MermaidRenderingMode;
	theme?: Pick<Theme, "fg" | "getFgAnsi">;
}

function transformMermaid(markdown: string, options: TransformOptions = {}): string {
	const transformer = createMermaidMarkdownTransformer({
		getMode: () => options.mode ?? "streaming",
		theme: options.theme,
	});
	return transformer(markdown, {
		availableWidth: options.maxWidth ?? 100,
		isStreaming: options.isStreaming ?? false,
		messageType: options.messageType ?? "assistant",
	});
}

describe("Mermaid rendering", () => {
	it("reuses streamed diagrams across trailing text while honoring source, width and final warnings", () => {
		const transform = createMermaidMarkdownTransformer({ getMode: () => "streaming" });
		const first = "```mermaid\nflowchart LR\n  A --> B\n```\n\n";
		const warning = first.replace("A --> B", "A --> C\n  broken !");
		for (const [markdown, width, streaming] of [
			[first, 100, true],
			[`${first}one`, 1, true],
			[`${first}one two`, 100, true],
			[warning, 100, true],
			[warning, 100, false],
		] as const) {
			expect(transform(markdown, { availableWidth: width, isStreaming: streaming, messageType: "assistant" })).toBe(
				transformMermaid(markdown, { maxWidth: width, isStreaming: streaming }),
			);
		}
	});

	it("finds the word in a streaming text whatever chunk it is split across", () => {
		// The transformer searches only what was added to the text it last found without the word (and the characters
		// before it a match can start in): every prefix must be transformed as a transformer that never saw the others does.
		const document =
			"Some text first.\n\n```MerMaid\nflowchart LR\n  A[Start] --> B[Done]\n```\nThen more text, and a second mention: mermaid.";
		for (const step of [1, 2, 3, 5, 7, 11]) {
			const streaming = createMermaidMarkdownTransformer({ getMode: () => "streaming" });
			for (let length = 1; length <= document.length; length += step) {
				const markdown = document.slice(0, length);
				const context = { availableWidth: 100, isStreaming: true, messageType: "assistant" as const };
				expect(streaming(markdown, context), `${step}: ${length}`).toBe(
					transformMermaid(markdown, { isStreaming: true }),
				);
			}
			// Another text, not this one with text added.
			const other = "mermaid alone";
			expect(streaming(other, { availableWidth: 100, isStreaming: true, messageType: "assistant" })).toBe(
				transformMermaid(other, { isStreaming: true }),
			);
		}
	});

	it("draws a streaming text as lexing all of it does, whatever its blocks are", () => {
		const fence = "```mermaid\nflowchart LR\n  A --> B\n```";
		const documents = [
			`- item\n${fence}\ntext\n    code\n  \n- a\n- b\n\n${fence}\n\n1. one\n2. two\n\nEnd.`,
			`- item\n  ${fence.replaceAll("\n", "\n  ")}\n- a\n\n~~~ mermaid title\nflowchart LR\n  C --> D\n~~~\n> quote\n${fence}`,
			`\`\`\`ts\n${fence}\n\n<!-- hidden\n\n${fence}\n-->\n\n${fence}\nText\n2. Install\n\n${fence.replace("mermaid", "mermaids")}\nmore`,
			`<div>\n${fence}\n</div>\n\n${fence}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nHeading\n===\n\n${fence}\n\n${fence.replace("B", "C")}`,
		];
		for (const document of documents) {
			for (const step of [1, 3, 8, 29]) {
				const streaming = createMermaidMarkdownTransformer({ getMode: () => "streaming" });
				for (let length = 1; length <= document.length + step; length += step) {
					// (As the transcript gives it: trimmed.)
					const markdown = document.slice(0, length).trimEnd();
					const isStreaming = length < document.length;
					const context = { availableWidth: 100, isStreaming, messageType: "assistant" as const };
					expect(streaming(markdown, context), `${step}: ${length}`).toBe(
						transformMermaid(markdown, { isStreaming }),
					);
				}
			}
		}
	});

	it("lexes a streaming text only from its last blocks, and one without a Mermaid fence not at all", () => {
		const { prototype } = new Marked().Lexer;
		const blockTokens = vi.spyOn(prototype, "blockTokens");
		const lexed = (start: string): number => {
			const transform = createMermaidMarkdownTransformer({ getMode: () => "streaming" });
			blockTokens.mockClear();
			let markdown = start;
			for (let i = 0; i < 200; i++) {
				markdown += `Paragraph ${i} of the answer, with some words in it.\n\n`;
				transform(markdown, { availableWidth: 100, isStreaming: true, messageType: "assistant" });
			}
			return blockTokens.mock.calls.reduce((sum, [text]) => sum + text.length, 0);
		};
		try {
			expect(lexed("A word on mermaid.\n\n")).toBe(0);
			// (All of the text for every chunk is a hundred times its length.)
			expect(lexed("```mermaid\nflowchart LR\n  A --> B\n```\n\n")).toBeLessThan(5 * 200 * 60);
		} finally {
			blockTokens.mockRestore();
		}
	});

	it("does not lex text that cannot contain a Mermaid block", () => {
		const lexer = vi.spyOn(Marked.prototype, "lexer");
		const markdown = "Some answer\n\n```ts\nconst a = 1;\n```\n";

		expect(transformMermaid(markdown, { isStreaming: true })).toBe(markdown);
		expect(lexer).not.toHaveBeenCalled();

		// The fence language is matched case-insensitively, so is the check.
		const upper = "```MERMAID\nflowchart LR\n  A[Start] --> B[Done]\n```";
		expect(transformMermaid(upper)).toContain("│ Start ├───▶│ Done │");
	});

	it("replaces Mermaid code blocks with Unicode diagrams", () => {
		const markdown = "Before\n\n```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```\nAfter";
		const rendered = transformMermaid(markdown);

		expect(rendered).toContain("Before");
		expect(rendered).toContain("┌───────┐");
		expect(rendered).toContain("│ Start ├───▶│ Done │");
		expect(rendered).toContain("└───────┘    └──────┘`\nAfter");
		expect(rendered).not.toContain("```mermaid");
		expect(rendered).toContain("After");
	});

	it("leaves unsupported diagrams unchanged and explains oversized ones", () => {
		const unsupported = "```mermaid\ngantt\n  title Plan\n```";
		const oversized = "```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```";

		expect(transformMermaid(unsupported)).toBe(unsupported);
		expect(transformMermaid(oversized, { maxWidth: 10, isStreaming: true })).toBe(oversized);
		const narrow = transformMermaid(oversized, { maxWidth: 10 });
		expect(narrow).toContain(oversized);
		expect(narrow).toContain("```\n`Mermaid diagram not rendered: needs 21 columns, 10 available`");
	});

	it("reports warnings instead of width when an oversized diagram also has warnings", () => {
		const invalid = "```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n  C-->\n```";

		const narrow = transformMermaid(invalid, { maxWidth: 10 });
		expect(narrow).toContain(invalid);
		expect(narrow).toContain("Mermaid diagram not rendered: dropped, link has no target");
		expect(narrow).not.toContain("columns");
		expect(transformMermaid(invalid, { maxWidth: 10, isStreaming: true })).toBe(invalid);
	});

	it("renders diagram types added by lovely-mermaid", () => {
		const rendered = transformMermaid('```mermaid\npie\n  title Pets\n  "Dogs" : 4\n```');

		expect(rendered).toContain("Pets");
		expect(rendered).toContain("Dogs");
		expect(rendered).toContain("████████████████████");
		expect(rendered).not.toContain("```mermaid");
	});

	it("maps semantic spans through the Pi theme", () => {
		const theme = {
			fg: (_color: string, text: string) => text,
			getFgAnsi: (color: string) => {
				const colors: Record<string, number> = {
					accent: 45,
					borderMuted: 240,
					muted: 245,
					text: 255,
				};
				return `\x1b[38;5;${colors[color]}m`;
			},
		};
		const rendered = transformMermaid("```mermaid\nflowchart LR\n  A --> B\n```", { theme });

		expect(rendered).toContain("\x1b[38;5;240m");
		expect(rendered).toContain("\x1b[38;5;45m");
	});

	it("applies author class styles over the Pi theme", () => {
		const theme = {
			fg: (_color: string, text: string) => text,
			getFgAnsi: () => "\x1b[39m",
		};
		const rendered = transformMermaid(
			"```mermaid\nflowchart LR\n  A[Hot]:::highlight --> B[Plain]\n  classDef highlight fill:#f96,stroke:#333,color:#000,font-weight:bold\n```",
			{ theme },
		);

		expect(rendered).toContain("\x1b[1;38;2;51;51;51;48;2;255;153;102m");
		expect(rendered).toContain("\x1b[1;38;2;0;0;0;48;2;255;153;102m");
		expect(rendered).not.toContain("```mermaid");
	});

	it("links only Mermaid labels and only when the terminal supports hyperlinks", () => {
		const theme = {
			fg: (_color: string, text: string) => text,
			getFgAnsi: () => "\x1b[39m",
		};
		const markdown = '```mermaid\nflowchart TD\n  A[Docs] --> B[Done]\n  click A "https://example.com/docs"\n```';

		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const linked = transformMermaid(markdown, { theme });
		const linkOpen = "\x1b]8;;https://example.com/docs\x1b\\";
		expect(linked.split(linkOpen)).toHaveLength(2);
		expect(linked).not.toContain("```mermaid");

		setCapabilities({ images: null, trueColor: true, hyperlinks: false });
		const unlinked = transformMermaid(markdown, { theme });
		expect(unlinked).not.toContain("\x1b]8;;");
		expect(unlinked).not.toContain("https://example.com/docs");
		expect(unlinked).not.toContain("```mermaid");
	});

	it("renders incomplete Mermaid blocks during streaming", () => {
		const partialMarkdown = "```mermaid\nflowchart LR\n  A --> B";

		expect(transformMermaid(partialMarkdown, { isStreaming: true })).toContain("───▶");
	});

	it("renders diagrams with class assignments", () => {
		const markdown = "```mermaid\nflowchart LR\n  A[Foo]:::highlight --> B[Bar]\n```";
		const rendered = transformMermaid(markdown);

		expect(rendered).not.toContain("```mermaid");
		expect(rendered).not.toContain("Mermaid diagram not rendered");
		expect(rendered).toContain("│ Foo ├───▶│ Bar │");
	});

	it("falls back to the code block with a warning after streaming", () => {
		const markdown = "```mermaid\nflowchart LR\n  A --> B\n  broken !\n```";
		const final = transformMermaid(markdown);
		const followedByText = transformMermaid(`${markdown}\nFollowing text`);
		const streaming = transformMermaid(markdown, { isStreaming: true });

		expect(final).toContain(markdown);
		expect(final).toContain("```\n`Mermaid diagram not rendered");
		expect(final).toContain('dropped, expected a link: "!"');
		expect(final).not.toContain("more)");
		expect(followedByText).toContain("  \nFollowing text");
		expect(streaming).not.toContain("Mermaid diagram not rendered");
		expect(streaming).not.toContain("```mermaid");
		expect(streaming).toContain("│ broken │");
	});

	it("summarizes additional partial-render warnings", () => {
		const markdown = "```mermaid\nflowchart LR\n  A --> B\n  broken !\n  other ?\n```";
		const rendered = transformMermaid(markdown);

		expect(rendered).toContain(markdown);
		expect(rendered).toContain('dropped, expected a link: "!"');
		expect(rendered).toContain("(+1 more)");
		expect(rendered).not.toContain('dropped, expected a link: "?"');
	});

	it("respects rendering modes and skips thinking blocks and non-transcript surfaces", () => {
		const markdown = "```mermaid\nflowchart LR\n  A --> B\n```";

		expect(transformMermaid(markdown, { mode: "off" })).toBe(markdown);
		expect(transformMermaid(markdown, { mode: "final", isStreaming: true })).toBe(markdown);
		expect(transformMermaid(markdown, { mode: "final" })).not.toContain("```mermaid");
		expect(transformMermaid(markdown, { messageType: "assistant-thinking" })).toBe(markdown);
		expect(transformMermaid(markdown, { messageType: "user" })).not.toContain("```mermaid");
		expect(transformMermaid(markdown, { messageType: "summary" })).not.toContain("```mermaid");
		expect(transformMermaid(markdown, { messageType: "custom" })).toBe(markdown);
		expect(transformMermaid(markdown, { messageType: "changelog" })).toBe(markdown);
	});
});
