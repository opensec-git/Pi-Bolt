import assert from "node:assert";
import { describe, it } from "node:test";
import {
	lexMarkdownForTest,
	Markdown,
	setMarkdownCachingForTest,
	setMarkdownFastPathsForTest,
} from "../src/components/markdown.ts";
import { defaultMarkdownTheme } from "./test-themes.ts";

// A message that streams in is lexed again each time it grows, from the last block on. The tokens must be what lexing all of
// it gives, at every length it passes through.

const DOCUMENTS: Record<string, string> = {
	everything: `# Title

Intro paragraph with **bold**, *italic*, \`code\`, ~~gone~~ and a [link](https://example.com).
A second line of the same paragraph.

Setext heading
==============

Another one
-----------

- item one
- item two
  continued lazily
  - nested item
    1. deeper, numbered

- loose item after a blank line

1. first
2. second
   \`\`\`js
   const inList = 1;
   \`\`\`
3. third

- [ ] task open
- [x] task done

> quote line one
lazy continuation
> > nested quote
> - list in quote

\`\`\`ts
export function f(a: number): number {
	return a + 1; // \`not a fence\`
}
\`\`\`

~~~python
def g():
    return "~~~ inside"
~~~

    indented code
    second line

Paragraph right before a table
| a | b |
|---|:-:|
| 1 | 2 |
| 3 | 4 |

text | that | looks like a table
but is not

<div align="center">
html block
</div>

***

Line with trailing spaces  
hard break, and a backslash\\
break. An autolink https://example.org/x?y=1 and <mailto:a@b.c>.

$$
E = mc^2
$$

Inline math $a^2 + b^2$ and \\(x_1\\), then \\[ y = 2x \\] at the end.

![image](https://example.com/i.png "title")

Final paragraph.
`,
	crlf: "one\r\ntwo\r\n\r\n- a\r\n- b\r\n\r\n```\r\ncode\r\n```\r\nend",
	lonecr: "one\rtwo\r\rthree",
	tabs: "a\tb\t\n\n-\tx\ty\n\n```\n\tcode\twith\ttabs\n\t\n```\n\n\ttab-indented\n\n|\ta\t|\tb\t|\n|---|---|\n|\t1\t|\t2\t|\n\nend\t",
	references: `A [ref][one] before its definition, and [another].

Some text in between.

[one]: https://example.com/one
[another]: https://example.com/two "Two"

After the definitions: [ref][one] again.
`,
	definitionsFirst: `[one]: https://example.com/one
[constructor]: <https://example.com/two> 'Two'

A [ref][one], a list and a table after them:

- [one] in an item
- [constructor], and [three] before its definition

  [three]: https://example.com/three

- [three] again

| [one] | b |
|---|---|
| [three] | 2 |
| 3 | [ref][one] |

\`\`\`ts
const [one] = [1];
\`\`\`

[one]: https://example.com/again
A second definition of [one] is not one.

> [four]: https://example.com/four
> quoted, with [four]

Last: [one], [three], [four] and [none].
`,
	definitionTitles: `See [a], [b] and [c].

[a]: https://example.com/a
"A title on the next line"

[b]: https://example.com/b
"A title that goes on

past a blank line" and [b] after it.

[c]: https://example.com/c
(not a title

[c] and [a] at the end.
`,
	fences: "start\n\n```\nunclosed code\nwith `` two ticks\n``",
	fenceInList: "- item\n  ```sh\n  ls\n  ``",
	blanks: "a\n\n\n\nb\n\n   \n\nc\n \n",
	onlyList: "- a\n- b\n\n- c\n\n  para in c\n- d",
	listThenBlank: "- a\n- b\n\n\n- c\n\nnot a list\n\n1. x\n\n2. y",
	headingsOnly: "# a\n## b\n### c\n\n#### d\ntext\n# e",
	unicode: "naïve café — 日本語 😀\n\n- 🇮🇳 flag\n- zero\u200bwidth\n\n| 列 | 值 |\n|---|---|\n| 一 | 二 |\n",
	pendingMath: "Compute:\n\n\\[\nx = \\frac{1}{2}\n",
	hrAndSetext: "para\n---\n\npara\n\n---\n\n* * *\ntext\n===",
	htmlInline: "a <b>bold</b> <!-- comment --> b\n\n<details>\n<summary>s</summary>\n\nbody\n\n</details>\n\nafter",
};

it("grows literal fence bodies and re-lexes closures and split line endings", () => {
	for (const marker of ["```", "~~~~"]) {
		for (const indent of ["", "  "]) {
			let text = "";
			const chunks = [
				`${indent + marker}ts`,
				"\n",
				"let x",
				" = '😀';",
				` // internal ${marker} stays in code`,
				"\nconst value = `inline`;",
				"\n\n",
				"  x",
				"\r",
				"\n",
				"last line",
				"\n",
				marker.slice(0, -1),
				"x",
				"\n",
				marker,
				" ",
				"\n",
				"after",
			];
			for (const chunk of chunks) {
				text += chunk;
				const actual = JSON.stringify(lexMarkdownForTest(text));
				setMarkdownCachingForTest(false);
				try {
					assert.strictEqual(actual, JSON.stringify(lexMarkdownForTest(text)), JSON.stringify(text));
				} finally {
					setMarkdownCachingForTest(true);
				}
			}
		}
	}
});

function random(seed: number): () => number {
	let state = seed >>> 0 || 1;
	return () => {
		state = (Math.imul(state ^ (state >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
		return state / 4294967296;
	};
}

function streamAndCompare(name: string, text: string, sizes: () => number, prefix = true): void {
	// A prefix of its own, so that nothing kept from another test is taken up.
	const document = prefix ? `<!-- ${name} ${Math.random()} -->\n\n${text}` : text;
	for (
		let length = Math.min(prefix ? 30 : 1, document.length);
		;
		length = Math.min(document.length, length + sizes())
	) {
		const source = document.slice(0, length);
		const incremental = JSON.stringify(lexMarkdownForTest(source));
		// As a message is rendered while it streams in: a new component each time, at the width of the terminal.
		const rendered = new Markdown(source, 1, 0, defaultMarkdownTheme).render(72);
		setMarkdownCachingForTest(false);
		const fresh = JSON.stringify(lexMarkdownForTest(source));
		const renderedFresh = new Markdown(source, 1, 0, defaultMarkdownTheme).render(72);
		setMarkdownCachingForTest(true);
		if (incremental !== fresh) {
			assert.strictEqual(
				incremental,
				fresh,
				`${name}: tokens differ at length ${length}: ${JSON.stringify(source.slice(-60))}`,
			);
		}
		assert.deepStrictEqual(rendered, renderedFresh, `${name}: rendered lines differ at length ${length}`);
		if (length >= document.length) {
			break;
		}
	}
}

describe("Markdown lexing of a growing source", () => {
	for (const [name, text] of Object.entries(DOCUMENTS)) {
		it(`${name}: one character at a time`, () => {
			streamAndCompare(name, text, () => 1);
		});
		it(`${name}: chunks of random sizes`, () => {
			for (let seed = 1; seed <= 5; seed++) {
				const next = random(seed);
				streamAndCompare(`${name}#${seed}`, text, () => 1 + Math.floor(next() * 40));
			}
		});
	}

	it("one component given each chunk with setText(), rendered after some of them", () => {
		// (With tabs too: a text with tabs is lexed from what replacing them gave the time before.)
		const documents = Object.entries(DOCUMENTS).flatMap(([name, text]) => [
			[name, text],
			[`${name} with tabs`, text.replace(/^ {2}/gm, "\t").replace(/ {4}/g, "\t")],
		]);
		// (No transform, one that gives the text as it is, as the coding agent's when no extension adds one, and one that
		// changes it.)
		const transforms = [undefined, (markdown: string) => markdown, (markdown: string) => markdown.replace(/e/g, "E")];
		for (const [name, text] of documents) {
			for (let seed = 1; seed <= 3; seed++) {
				const next = random(seed);
				const document = `<!-- ${name} set ${Math.random()} -->\n\n${text}`;
				const transform = transforms[seed - 1];
				const options = transform === undefined ? undefined : { transform };
				const component = new Markdown("", 1, 0, defaultMarkdownTheme, undefined, options);
				let length = 0;
				while (length < document.length) {
					length = Math.min(document.length, length + 1 + Math.floor(next() * 40));
					let source = document.slice(0, length);
					// Now and then a text that is not the one before with text added (a message edited, or set again).
					if (next() < 0.05) source = `${source.slice(0, Math.floor(source.length / 2))}\n\nchanged`;
					component.setText(source);
					// (Several chunks can come between two renders.)
					if (next() < 0.4 && length < document.length) continue;
					const rendered = component.render(72);
					setMarkdownCachingForTest(false);
					const fresh = new Markdown(source, 1, 0, defaultMarkdownTheme, undefined, options).render(72);
					setMarkdownCachingForTest(true);
					assert.deepStrictEqual(rendered, fresh, `${name}#${seed}: rendered lines differ at length ${length}`);
				}
			}
		}
	});

	it("a text given with text added to it, white space only at first, with tabs and escape sequences later", () => {
		// setText() finds whether the text has a character that is not white space, and a tab, from the text added only
		// (and sanitises only that): what it renders must be what a component given all of the text renders.
		const pieces = [
			" ",
			"\n",
			"\n\n",
			"\t",
			"\u00a0",
			"\u2028",
			"\ufeff",
			"a",
			"**b** ",
			"x\ty",
			"\x1b[3",
			"1m",
			"\r",
			"\r\n",
		];
		const blocks = ["```ts\nconst a = 1;\n", "```\n", "- item\n", "# h\n", "| a | b |\n|---|---|\n", "> q\n"];
		for (let seed = 1; seed <= 30; seed++) {
			const next = random(seed * 104729);
			const transform = seed % 3 === 0 ? (markdown: string) => markdown : undefined;
			const options = transform === undefined ? undefined : { transform };
			const component = new Markdown("", 1, 0, defaultMarkdownTheme, undefined, options);
			// (A prefix of its own, made of white space: nothing kept from another test is taken up.)
			let text = " ".repeat(seed) + "\n".repeat(seed % 4);
			for (let step = 0; step < 120; step++) {
				const r = next();
				const piece =
					r < 0.25 && step > 10
						? blocks[Math.floor(next() * blocks.length)]
						: pieces[Math.floor(next() * (step < 15 ? 7 : pieces.length))];
				text += piece;
				// Now and then a text that is not the one before with text added.
				if (next() < 0.03) text = text.slice(0, Math.floor(text.length / 2));
				component.setText(text);
				// (Several chunks can come between two renders.)
				if (next() < 0.5) continue;
				const rendered = component.render(48);
				setMarkdownCachingForTest(false);
				const fresh = new Markdown(text, 1, 0, defaultMarkdownTheme, undefined, options).render(48);
				setMarkdownCachingForTest(true);
				assert.deepStrictEqual(rendered, fresh, `seed ${seed} step ${step}: ${JSON.stringify(text.slice(-40))}`);
			}
		}
	});

	it("random documents made of blocks in random order", () => {
		const blocks = Object.values(DOCUMENTS)
			.join("\n\n")
			.split(/\n{2,}/)
			.filter((block) => block.trim());
		for (let seed = 1; seed <= 40; seed++) {
			const next = random(seed * 7919);
			let text = "";
			for (let i = 0; i < 25; i++) {
				text += blocks[Math.floor(next() * blocks.length)] + (next() < 0.8 ? "\n\n" : "\n");
			}
			streamAndCompare(`random#${seed}`, text, seed % 4 === 0 ? () => 1 : () => 1 + Math.floor(next() * 60));
		}
	});

	it("random documents with link definitions among the blocks", () => {
		const labels = ["a", "b", "c d", "constructor"];
		for (let seed = 1; seed <= 60; seed++) {
			const next = random(seed * 6133);
			const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
			let text = "";
			for (let i = 0; i < 14; i++) {
				const label = pick(labels);
				const definition = `[${label}]: https://example.com/${i}${pick(["", "", ' "t"', "\n'on a line of its own'"])}`;
				text += pick([
					definition,
					definition,
					`Text with [${label}] and [text][${label}].`,
					`- item [${label}]\n- more\n  ${pick(["text", definition])}`,
					`> ${pick([definition, `[${label}] quoted`])}`,
					`| [${label}] | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |`,
					'"quoted" at the start',
					"(in brackets)",
					"```\ncode\n```",
				]);
				text += pick(["\n", "\n\n", "\n\n", "\n\n\n"]);
			}
			streamAndCompare(`definitions#${seed}`, text, seed % 3 === 0 ? () => 1 : () => 1 + Math.floor(next() * 30));
		}
	});

	it("a label defined in several items of one list", () => {
		const item = "- [r]\n\n  [r]: https://example.com\n";
		streamAndCompare("items", `${item}- \n\n${item}- [r] and [s]\n${item}- [r]\n`, () => 1);
		streamAndCompare("items", `${item}- \n\n${item}- [r] and [s]\n${item}- [r]\n`, () => 1, false);
	});

	it("random documents that begin with a list or a table", () => {
		for (let seed = 1; seed <= 120; seed++) {
			const next = random(seed * 4051);
			const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
			const table = next() < 0.4;
			const marker = pick(["-", "*", "1.", "2)"]);
			let text = pick(["", "", "\n", "  \n\n"]) + (table ? "| a | b |\n|---|:-:|\n" : "");
			for (let i = 0; i < 10; i++) {
				text += table
					? pick([
							`| ${i} | x |\n`,
							`| \`${i}\` | **b** | more |\n`,
							`| <a href="x"> | ${i} |\n`,
							`${i} | y\n`,
							`|\n`,
							"| [r] |\n",
						])
					: `${marker} ${pick([`item ${i}`, `[ ] task ${i}`, "[x] done\n\n  [ ] second", "a\n  - nested\n  - [ ] two", "<a href=x> open", "```\n  code\n  ```", "# [ ] heading", "", "[r]\n\n  [r]: https://example.com"])}${pick(["\n", "\n", "\n\n", "\n\n\n"])}`;
				if (next() < 0.08)
					text += pick([
						"---\n",
						"===\n",
						"text\n",
						"\n+ other\n",
						"\n$$\nx\n$$\n",
						"\n[r]: https://example.com/2\n\n",
					]);
			}
			for (const prefix of [false, true]) {
				streamAndCompare(
					`opening#${seed}`,
					text,
					seed % 3 === 0 ? () => 1 : () => 1 + Math.floor(next() * 12),
					prefix,
				);
			}
		}
	});

	it("random documents with blocks right after a paragraph", () => {
		for (let seed = 1; seed <= 150; seed++) {
			const next = random(seed * 5227);
			const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
			let text = "";
			for (let i = 0; i < 6; i++) {
				text += pick([`Changes ${i}:`, "a | b", "two lines\nof text", "a <a href=x> open", "text  "]);
				text += pick(["\n", "\n", "\n", "\n\n"]);
				const indent = pick(["", "", "", " ", "   "]);
				const lines = pick([
					[`- item ${i}`, "- more", "  lazy", "- last"],
					["1. one", "2. two", "3. three"],
					["-", "- after an empty one"],
					["```ts", `const v${i} = 1;`, "---", "```"],
					["~~~", "text", "~~~"],
					["| a | b |", "|---|---|", "| 1 | 2 |", "| 3 | 4 |"],
					["a", "-|-", "1 | 2"],
					["- | -", "1 | 2"],
					["> quoted", "lazy"],
				]);
				text += `${lines.map((line) => indent + line).join("\n")}${pick(["\n", "\n", "\n\n", "\n---\n", "\n===\n"])}`;
			}
			for (const prefix of [false, true]) {
				streamAndCompare(
					`after a paragraph#${seed}`,
					text,
					seed % 3 === 0 ? () => 1 : () => 1 + Math.floor(next() * 12),
					prefix,
				);
			}
		}
	});

	it("every kind of block after every kind of block, one character at a time", () => {
		const before = [
			"- a\n- b",
			"1. x\n2. y",
			"1. x",
			"- a\n\n  more of a",
			"> quoted\n> more",
			"a paragraph\nof two lines",
			"```js\ncode\n```",
			"    indented code",
			"| a | b |\n|---|---|\n| 1 | 2 |",
			"## heading",
			"<div>\nhtml\n</div>",
			"---",
			"$$\nx^2\n$$",
			"- [ ] task",
		];
		const between = ["\n", "\n\n", "\n\n\n", "\n \n"];
		const after = [
			"2. y\nz",
			"3. y",
			"- z\n\n- w",
			"* z",
			"+ p",
			"> q\nlazy",
			"    code\n    more",
			"  indented text",
			"===",
			"---",
			"***",
			"| c | d |\n|---|---|\n| 3 | 4 |",
			"| c | d |",
			"```\nfenced\n```\nend",
			"~~~",
			"plain text\n===",
			"1) x",
			"# h",
			"<b>x</b>",
			"\\[ x \\]",
			"$$ y $$",
			"[label]: https://example.com\n\n[label]",
			"- [x] done",
			"10. ten",
			"-",
			"2.",
		];
		for (const first of before) {
			for (const gap of between) {
				for (const second of after) {
					streamAndCompare(
						JSON.stringify([first, gap, second]),
						`start\n\n${first}${gap}${second}\n\nend`,
						() => 1,
					);
				}
			}
		}
	});

	// Lexed in pieces while it streams, these split a block that a full lex keeps whole. A message that has finished
	// streaming is rendered as a full lex gives it.
	it("a complete source is lexed in full, not from the tokens it streamed as", () => {
		const documents = [
			"Intro.\n\nStep one is done.\n2. Install deps\n- run npm i\n\nDone.",
			"Intro.\n\nTotal:\n\n$$\nsum\n\nof all\n\nparts = 3\n$$\n",
		];
		for (const text of documents) {
			const document = `<!-- complete ${Math.random()} -->\n\n${text}`;
			for (let length = 1; length < document.length; length++) {
				lexMarkdownForTest(document.slice(0, length));
			}
			lexMarkdownForTest(document);
			setMarkdownCachingForTest(false);
			const fresh = JSON.stringify(lexMarkdownForTest(document));
			const renderedFresh = new Markdown(document, 1, 0, defaultMarkdownTheme).render(72);
			setMarkdownCachingForTest(true);
			assert.strictEqual(JSON.stringify(lexMarkdownForTest(document, true)), fresh);
			assert.deepStrictEqual(
				new Markdown(document, 1, 0, defaultMarkdownTheme, undefined, { complete: true }).render(72),
				renderedFresh,
			);
		}
	});

	it("reuses closed spans in a growing paragraph and lets marked resolve its unfinished suffix", () => {
		const prefix = "A sentence with `code.value` and **two words**. ".repeat(15);
		const texts = [
			`${prefix}The result is *pending`,
			`${prefix}The result is *pending* and [docs][id]`,
			`${prefix}The result is *pending* and [docs][id]\n\n[id]: /doc`,
			`${prefix.replace("A sentence", "An edit")}An unmatched \` and *tail*`,
			`${prefix}A tail with café, 世界, 😄, a lone \ud800, and \u0000.`,
			`${prefix}A tail with café, 世界, 😄, a lone \ud800, and \u0000. ${"x".repeat(5000)}`,
		];
		const streamed = texts.map((text) => lexMarkdownForTest(text));
		const first = streamed[0]![0]!;
		const next = streamed[1]![0]!;
		assert.ok(first.type === "paragraph" && next.type === "paragraph");
		assert.ok(first.tokens && next.tokens);
		assert.equal(first.tokens[1]!.type, "codespan");
		assert.strictEqual(first.tokens[1], next.tokens[1]);

		setMarkdownCachingForTest(false);
		try {
			for (const [i, text] of texts.entries()) {
				assert.deepStrictEqual(streamed[i], lexMarkdownForTest(text));
			}
		} finally {
			setMarkdownCachingForTest(true);
		}
	});

	it("the blocks before the last two are not lexed again", () => {
		const paragraphs = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} of a long answer.`);
		let source = `<!-- reuse ${Math.random()} -->`;
		let previous = lexMarkdownForTest(source);
		let reused = 0;
		for (const paragraph of paragraphs) {
			source += `\n\n${paragraph}`;
			const tokens = lexMarkdownForTest(source);
			// All but the last two blocks (and the blank lines between them) are the token objects of the time before.
			for (let i = 0; i < previous.length - 4; i++) {
				assert.strictEqual(tokens[i], previous[i]);
				reused++;
			}
			previous = tokens;
		}
		assert.ok(reused > 500, `only ${reused} tokens were reused`);
	});

	it("the settled items of a list, and rows of a table, that the text begins with are not lexed again", () => {
		const label = Math.random();
		for (const [head, part] of [
			["", (i: number) => `- item ${i} of ${label}\n`],
			["\n", (i: number) => `${i + 1}. step ${i} of ${label}\n`],
			[`| a ${label} | b |\n|---|---|\n`, (i: number) => `| ${i} | row |\n`],
		] as const) {
			let source = head;
			let previous: readonly unknown[] = [];
			let reused = 0;
			for (let i = 0; i < 30; i++) {
				source += part(i);
				const block = lexMarkdownForTest(source).find((token) => token.type === "list" || token.type === "table") as
					| { type: string; items?: unknown[]; rows?: unknown[] }
					| undefined;
				const parts: readonly unknown[] = (block?.type === "list" ? block.items : block?.rows) ?? [];
				for (let j = 0; j < previous.length - 2; j++) {
					assert.strictEqual(parts[j], previous[j]);
					reused++;
				}
				previous = parts;
			}
			assert.ok(reused > 300, `only ${reused} parts were reused`);
		}
	});

	it("a paragraph right before a list, a fence or a table is not lexed again once that has begun", () => {
		for (const lines of [
			["- one", "- two"],
			["1. one", "2. two"],
			["```ts", "const a = 1;"],
			["| a | b |", "|---|---|", "| 1 | 2 |"],
		]) {
			const intro = `Changes ${Math.random()}:\n`;
			const paragraph = lexMarkdownForTest(`${intro}${lines.join("\n")}\nx`)[0];
			assert.strictEqual(paragraph?.type, "paragraph");
			assert.strictEqual(lexMarkdownForTest(`${intro}${lines.join("\n")}\nxy`)[0], paragraph);
		}
	});

	it("a block that the last one settles, or that lexes to the same token again, is the token from before", () => {
		for (const fastPaths of [true, false]) {
			setMarkdownFastPathsForTest(fastPaths);
			try {
				// A list, then a paragraph that grows past its first line: the list is not lexed again. A code block, then
				// a paragraph on its first line: the code block is lexed again, to the same token.
				const cases = [
					{ head: "- one\n- two\n\nA paragraph", grow: [" that grows", "\nand a second line", " that grows too"] },
					{ head: "```ts\nconst a = 1;\n```\nA paragraph", grow: [" that", " grows", " on its first line"] },
				];
				for (const { head, grow } of cases) {
					// (A first paragraph that no earlier test lexed. Not an HTML comment: those render no line, #11710.)
					let source = `Settled ${Math.random()}\n\n${head}`;
					let previous = lexMarkdownForTest(source);
					const block = previous[2]!;
					assert.ok(block.type === "list" || block.type === "code");
					const lines = new Markdown(source, 1, 0, defaultMarkdownTheme).render(60);
					for (const text of grow) {
						source += text;
						const tokens = lexMarkdownForTest(source);
						assert.strictEqual(
							tokens[2] === previous[2],
							fastPaths,
							`${JSON.stringify(source)}: ${tokens[2]!.type}`,
						);
						previous = tokens;
					}
					const grown = new Markdown(source, 1, 0, defaultMarkdownTheme).render(60);
					// (The block's lines come first, after the first paragraph's.)
					assert.deepStrictEqual(grown.slice(0, 4), lines.slice(0, 4));
				}
			} finally {
				setMarkdownFastPathsForTest(true);
			}
		}
	});

	it("a source that is not the earlier one with text added is lexed whole", () => {
		const first = lexMarkdownForTest("# replaced\n\nfirst version of the paragraph\n\ntail");
		const source = "# replaced\n\nanother version\n\ntail";
		const second = lexMarkdownForTest(source);
		assert.notStrictEqual(first, second);
		setMarkdownCachingForTest(false);
		const fresh = lexMarkdownForTest(source);
		setMarkdownCachingForTest(true);
		assert.strictEqual(JSON.stringify(second), JSON.stringify(fresh));
		// The same source again: the same tokens.
		assert.strictEqual(lexMarkdownForTest(source), second);
	});

	it("blocks are rendered again for another width, style or theme, and after invalidate()", () => {
		const source = `<!-- styles ${Math.random()} -->\n\n# Heading\n\nSome *text* that is long enough to be wrapped when the width is small.\n\n- a\n- b\n\nlast`;
		const cold = (render: () => string[]) => {
			setMarkdownCachingForTest(false);
			const lines = render();
			setMarkdownCachingForTest(true);
			return lines;
		};
		const upper = { ...defaultMarkdownTheme, heading: (text: string) => `<<${text.toUpperCase()}>>` };
		const renders: Array<() => string[]> = [
			() => new Markdown(source, 1, 0, defaultMarkdownTheme).render(72),
			() => new Markdown(source, 1, 0, defaultMarkdownTheme).render(30),
			() => new Markdown(source, 3, 1, defaultMarkdownTheme).render(72),
			() => new Markdown(source, 1, 0, upper).render(72),
			() =>
				new Markdown(source, 1, 0, defaultMarkdownTheme, { italic: true, color: (text) => `{${text}}` }).render(72),
			() => new Markdown(source, 1, 0, defaultMarkdownTheme, { bgColor: (text) => `[${text}]` }).render(72),
			() =>
				new Markdown(source, 1, 0, defaultMarkdownTheme, undefined, { preserveOrderedListMarkers: true }).render(
					72,
				),
		];
		// Each after each of the others, so that what one left behind is there for the next to take wrongly.
		for (const first of renders) {
			for (const second of renders) {
				first();
				assert.deepStrictEqual(second(), cold(second));
			}
		}

		// A theme whose functions change what they give: invalidate() is how a component is told.
		let mark = "a";
		const changing = { ...defaultMarkdownTheme, heading: (text: string) => `${mark}:${text}` };
		const component = new Markdown(source, 1, 0, changing);
		const before = component.render(72).join("\n");
		mark = "b";
		component.invalidate();
		const after = new Markdown(source, 1, 0, changing).render(72).join("\n");
		assert.ok(before.includes("a:") && !before.includes("b:"));
		assert.ok(after.includes("b:") && !after.includes("a:"));
	});
});
