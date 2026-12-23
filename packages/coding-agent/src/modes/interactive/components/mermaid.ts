import { createRequire } from "node:module";
import { getCapabilities, Marked, startsWithText, type Token } from "@earendil-works/pi-tui";
import type * as LovelyMermaid from "lovely-mermaid";
import type { AnsiTheme, MermaidArt } from "lovely-mermaid";
import { isBunBinary, isBundledNode } from "../../../config.ts";
import type { MarkdownTransformer } from "../../../core/extensions/types.ts";
import type { MermaidRenderingMode } from "../../../core/settings-manager.ts";
import type { Theme, ThemeColor } from "../theme/theme.ts";

let mermaid: typeof LovelyMermaid | undefined;

function loadMermaid(): typeof LovelyMermaid {
	mermaid ??= (
		isBunBinary || isBundledNode ? require("lovely-mermaid") : createRequire(import.meta.url)("lovely-mermaid")
	) as typeof LovelyMermaid;
	return mermaid;
}

// Made for the first text that names Mermaid: most sessions show none.
let markdownParser: Marked | undefined;
/**
 * A line that opens a code fence with the language Mermaid, as marked reads one (up to three spaces, the fence, the
 * language as its first word). It also matches lines that open none, such as one inside another fence: the lexer decides.
 */
const MERMAID_FENCE = /(?:^|[\n\r]) {0,3}(?:`{3,}|~{3,})[^\S\n\r]*mermaid(?=\s|$)/i;
/** The start of a line that MERMAID_FENCE can still match once more text is added to it. */
const MERMAID_FENCE_START = /^ {0,3}(?:`*|~*)[^\S\n\r]*[a-z]{0,7}$/i;
/** How many cells of diagrams are kept from one streamed frame to the next, and in texts of up to how many characters. */
const MAX_KEPT_CELLS = 8192;
const MAX_KEPT_TEXT = 64 * 1024;

/** The text searched last for a line that opens a Mermaid fence. */
interface FenceSearch {
	text: string;
	/** Such a line is in the text, and no text added after it changes that. */
	found: boolean;
	/** What the next search begins with, before the text added: the last line, if it can still become such a line. */
	tail: string;
}

/** A top-level Mermaid code block. */
interface MermaidBlock {
	raw: string;
	source: string;
}

/** A text streaming in, cut into its Mermaid blocks and the text between them. */
interface StreamedBlocks {
	text: string;
	/** The blocks before the last two, which no text added changes. */
	settled: (string | MermaidBlock)[];
	/** The text from the last two blocks on: lexed again with what is added to it. */
	rest: string;
}

type MermaidTheme = Pick<Theme, "fg" | "getFgAnsi">;

interface MermaidTransformerOptions {
	getMode: () => MermaidRenderingMode;
	theme?: MermaidTheme;
}

function isMermaid(token: Token): token is Token & { type: "code"; text: string; lang?: string } {
	return token.type === "code" && token.lang?.trim().split(/\s+/, 1)[0]?.toLowerCase() === "mermaid";
}

/** The top-level blocks of `markdown`, as marked's lexer() cuts it, without lexing the text inside them. */
function lexBlocks(markdown: string): Token[] {
	markdownParser ??= new Marked();
	return new markdownParser.Lexer(markdownParser.defaults).blockTokens(markdown.replace(/\r\n|\r/g, "\n"));
}

/** Adds `token` to `parts`: a Mermaid block as one, anything else to the text before it. */
function addPart(parts: (string | MermaidBlock)[], token: Token): void {
	if (isMermaid(token)) {
		parts.push({ raw: token.raw, source: token.text });
		return;
	}
	const last = parts.length - 1;
	const before = parts[last];
	if (typeof before === "string") parts[last] = before + token.raw;
	else parts.push(token.raw);
}

function codeSpan(line: string): string {
	// Encode each diagram row as inline code (` ... `) so Markdown preserves its spacing and
	// box-drawing characters. Use a non-breaking space for blank rows because an
	// empty code span has no visible height.
	const content = line || "\u00a0";
	// CommonMark code spans use matching backtick delimiters, so choose one
	// longer than any backtick run in the content (``hel`lo`` -> <code>hel`lo</code>).
	// If the content starts or ends with a backtick, separating it from the
	// delimiter with a space keeps that backtick as content; CommonMark removes
	// the padding when rendering (`` `edge` `` -> <code>`edge`</code>).
	// Mermaid labels can preserve backticks, for example:
	//   `┌──────────────┐    ┌──────────────┐`
	// ```│ plain ` tick ├───▶│ two `` ticks │```
	//   `└──────────────┘    └──────────────┘`
	const longestBacktickRun = Math.max(0, ...Array.from(content.matchAll(/`+/g), (match) => match[0].length));
	const fence = "`".repeat(longestBacktickRun + 1);
	const padding = content.startsWith("`") || content.endsWith("`") ? " " : "";
	return `${fence}${padding}${content}${padding}${fence}`;
}

function themedLines(art: MermaidArt, theme: MermaidTheme): string[] {
	const foreground = (color: ThemeColor) => theme.getFgAnsi(color).slice(2, -1);
	const ansiTheme: AnsiTheme = {
		border: foreground("borderMuted"),
		text: foreground("text"),
		edge: foreground("accent"),
		edgeLabel: foreground("text"),
		title: `1;${foreground("accent")}`,
	};
	const linkLabels = getCapabilities().hyperlinks;
	const displayArt: MermaidArt = {
		...art,
		// Only osc 8 the text, not the whole box.
		styled: art.styled.map((row) =>
			row.map((span) => {
				if (span.href === undefined || (linkLabels && span.role === "text")) return span;
				const { href: _href, ...unlinked } = span;
				return unlinked;
			}),
		),
	};
	return loadMermaid().toAnsi(displayArt, ansiTheme);
}

/** Create a transformer that replaces top-level Mermaid code blocks with Unicode terminal diagrams. */
export function createMermaidMarkdownTransformer(options: MermaidTransformerOptions): MarkdownTransformer {
	// A message that streams in is the text before with text added, and is transformed again for every frame. What it was
	// searched for and lexed to before is kept, so that a frame costs what was added, not the length of the message. The
	// text is compared with startsWithText(), and the added text taken from its end: the engine copies such a text into one
	// string when all of it is read (startsWith(), or a slice that crosses where the two meet).
	let searched: FenceSearch | undefined;
	let streamed: StreamedBlocks | undefined;
	// The diagrams drawn last, by source: just their geometry, so a new width, theme, or hyperlink setting still takes
	// effect on every frame.
	let diagrams = new Map<string, MermaidArt>();

	const mayHaveMermaid = (markdown: string): boolean => {
		const known = searched !== undefined && startsWithText(markdown, searched.text) ? searched : undefined;
		if (known?.found) {
			known.text = markdown;
			return true;
		}
		const text = known === undefined ? markdown : known.tail + markdown.slice(known.text.length);
		const match = MERMAID_FENCE.exec(text);
		const lineStart = Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1;
		const line = text.slice(lineStart);
		searched = {
			text: markdown,
			// (At the end of the text, the language may go on: "mermaid" can become "mermaids".)
			found: match !== null && match.index + match[0].length < text.length,
			// ("-": the text added goes on in the middle of a line that opens no Mermaid fence.)
			tail: !MERMAID_FENCE_START.test(line) ? "-" : lineStart > 0 ? `\n${line}` : line,
		};
		return match !== null;
	};

	/** `markdown` cut into its top-level Mermaid blocks and the text between them. */
	const cut = (markdown: string, isStreaming: boolean): (string | MermaidBlock)[] => {
		const known =
			isStreaming && streamed !== undefined && startsWithText(markdown, streamed.text) ? streamed : undefined;
		streamed = undefined;
		const text = known === undefined ? markdown : known.rest + markdown.slice(known.text.length);
		const tokens = lexBlocks(text);
		const settled = known?.settled ?? [];
		if (isStreaming) {
			// Where a block ends depends on the line after it, and the last block may still be on its first line: the blocks
			// before the last two are settled (as the Markdown component has it). The final text is lexed whole.
			let last = tokens.length;
			for (let blocks = 0; blocks < 2; blocks++) {
				last--;
				while (last >= 0 && tokens[last]!.type === "space") last--;
			}
			let length = 0;
			for (const token of tokens) length += token.raw.length;
			// (The lexer rewrites line endings: only when the blocks add up to the text is it known where each begins.)
			if (length === text.length) {
				const from = Math.max(0, last);
				let start = 0;
				for (let i = 0; i < from; i++) {
					addPart(settled, tokens[i]!);
					start += tokens[i]!.raw.length;
				}
				// (From the text, not the blocks: marked gives an unfinished list item "- " the raw text "-\n".)
				streamed = { text: markdown, settled, rest: text.slice(start) };
				const parts = settled.slice();
				for (let i = from; i < tokens.length; i++) addPart(parts, tokens[i]!);
				return parts;
			}
		}
		const parts = settled.slice();
		for (const token of tokens) addPart(parts, token);
		return parts;
	};

	return (markdown, context) => {
		const mode = options.getMode();
		// Diagrams render in user and assistant text and in model-written summaries, not in thinking or other surfaces.
		if (
			mode === "off" ||
			(context.messageType !== "user" && context.messageType !== "assistant" && context.messageType !== "summary") ||
			(context.isStreaming && mode !== "streaming")
		) {
			return markdown;
		}
		// Most texts have no line that opens a Mermaid fence: no need to lex them to find that out.
		if (!mayHaveMermaid(markdown)) {
			return markdown;
		}

		const previous = diagrams;
		diagrams = new Map();
		let keptCells = 0;
		const parts = cut(markdown, context.isStreaming);
		if (!parts.some((part) => typeof part !== "string")) return markdown;
		return parts
			.map((token) => {
				if (typeof token === "string") return token;
				const art = previous.get(token.source) ?? loadMermaid().render(token.source);
				// Bound the backing Markdown string as well as the number of terminal cells retained.
				if (context.isStreaming && markdown.length <= MAX_KEPT_TEXT && art && !diagrams.has(token.source)) {
					const cells = art.width * art.plain.length;
					if (keptCells + cells <= MAX_KEPT_CELLS) {
						keptCells += cells;
						diagrams.set(token.source, art);
					}
				}
				if (!art) return token.raw;
				const withWarning = (warning: string) => {
					const styledWarning = options.theme ? options.theme.fg("warning", warning) : warning;
					return `${token.raw}\n${codeSpan(styledWarning)}  \n`;
				};
				// Warnings come first: a diagram with warnings stays unrendered at any width.
				// While streaming, warnings come from unfinished source, so the partial diagram renders.
				if (!context.isStreaming && art.warnings.length > 0) {
					const suffix = art.warnings.length > 1 ? ` (+${art.warnings.length - 1} more)` : "";
					return withWarning(`Mermaid diagram not rendered: ${art.warnings[0]}${suffix}`);
				}
				if (art.width > context.availableWidth) {
					return context.isStreaming
						? token.raw
						: withWarning(
								`Mermaid diagram not rendered: needs ${art.width} columns, ${context.availableWidth} available`,
							);
				}
				const lines = options.theme ? themedLines(art, options.theme) : art.plain;
				// Markdown hard breaks keep every diagram row on its own line.
				return `${lines.map(codeSpan).join("  \n")}\n`;
			})
			.join("");
	};
}
