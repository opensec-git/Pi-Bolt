import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	type Component,
	Container,
	Image,
	resetCapabilitiesCache,
	Spacer,
	setCapabilities,
	type Terminal,
	Text,
} from "@earendil-works/pi-tui";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { COMMAND_NAME } from "../src/config.ts";
import type { FullscreenExitRows } from "../src/core/settings-manager.ts";
import { AssistantMessageComponent } from "../src/modes/interactive/components/assistant-message.ts";
import { BashExecutionComponent } from "../src/modes/interactive/components/bash-execution.ts";
import { TranscriptContainer } from "../src/modes/interactive/components/transcript-container.ts";
import { UserMessageComponent } from "../src/modes/interactive/components/user-message.ts";
import {
	createInteractiveTui,
	createInteractiveTuiReference,
	InteractiveMode,
} from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

// A fullscreen exit with fullscreenExitOutput "transcript" writes the session to the terminal's scrollback. With
// fullscreenExitRows it writes only the last rows of what it wrote before, byte for byte, below a dim line saying what is not
// shown, and it neither builds nor renders the entries it leaves out.

/** A 4 x 3 PNG: the image row is followed by the rows it covers. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEklEQVR4nGP4z8AARwzEcQCukw/x0F8jngAAAABJRU5ErkJggg==";

function assistant(index: number): AssistantMessage {
	return {
		role: "assistant",
		content: [
			{ type: "thinking", thinking: `thinking about step ${index} `.repeat(5) },
			{
				type: "text",
				text: `## Step ${index}\n\nSome **bold** text, \`code\` and a [link](https://example.com/${index}) for step ${index}, long enough to wrap once or twice at narrow widths.\n\n| a | b |\n|---|---|\n| ${index} | 二 |\n\n\`\`\`ts\nconst step = ${index};\nfunction f(x: number) {\n\treturn x * step;\n}\n\`\`\``,
			},
		],
		api: "openai-completions",
		provider: "fake",
		model: "fake-model",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 0,
	};
}

const ui = { requestRender: () => {} } as never;

/** The transcript's rows as factories, as a resumed session adds them: user messages (CJK), answers, tool rows, images. */
function entryFactories(count: number): (() => Component)[] {
	const list: (() => Component)[] = [];
	for (let i = 0; i < count; i++) {
		if (i % 4 === 0) {
			list.push(() => new Spacer(1));
			list.push(
				() => new UserMessageComponent(`任务 ${i}: 请把这个函数改得更快一些，并保持输出完全相同。`, undefined, 1),
			);
		}
		list.push(() => new AssistantMessageComponent(assistant(i), false, undefined, "Thinking...", 1));
		list.push(() => {
			const bash = new BashExecutionComponent(`ls -la src/${i}`, ui, false, 1);
			bash.appendOutput(`total ${i}\n${"-rw-r--r--  1 user  staff  1234 file.ts\n".repeat(i % 5)}`);
			bash.setComplete(0, false);
			return bash;
		});
		if (i % 6 === 3) {
			list.push(
				() =>
					new Image(
						PNG,
						"image/png",
						{ fallbackColor: (s) => s },
						{ imageId: 1000 + i },
						{ widthPx: 400, heightPx: 300 },
					),
			);
		}
	}
	return list;
}

function wholeTranscript(count: number, width: number): string[] {
	const transcript = new TranscriptContainer();
	for (const create of entryFactories(count)) transcript.addChild(create());
	return [...transcript.render(width)];
}

describe("TranscriptContainer.keepLastRows", () => {
	beforeAll(() => {
		initTheme("dark");
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
	});
	afterAll(() => resetCapabilitiesCache());

	for (const width of [80, 47]) {
		test(`keeps the last rows of the whole transcript, byte for byte, at width ${width}`, () => {
			const whole = wholeTranscript(24, width);
			for (const rows of [1, 9, 60, 333, whole.length - 1, whole.length, whole.length + 40]) {
				const transcript = new TranscriptContainer();
				const factories = entryFactories(24);
				const built = new Set<number>();
				factories.forEach((create, index) => {
					transcript.addDeferredChild(() => {
						built.add(index);
						return create();
					});
				});
				// As in fullscreen: the end is mounted, the rest still deferred.
				transcript.renderEndFirst(() => 30);
				transcript.render(width);
				const mounted = new Set(built);
				transcript.renderWholeDocument();

				const kept = transcript.keepLastRows(rows, width);

				const expected = whole.slice(-Math.min(rows, whole.length));
				expect(transcript.render(width)).toEqual(expected);
				expect(kept.rows).toBe(expected.length);
				expect(kept.cut).toBe(rows < whole.length);
				// The entries left out were never built, other than those the fullscreen frame had mounted.
				const firstKept = factories.length - transcript.childCount;
				for (const index of built) if (!mounted.has(index)) expect(index).toBeGreaterThanOrEqual(firstKept);
				expect(kept.leftOut).toBeLessThanOrEqual(firstKept);
				expect(kept.leftOut > 0).toBe(firstKept > 0);
			}
		});
	}

	test("counts the entries left out whole, without spacers", () => {
		const transcript = new TranscriptContainer();
		transcript.addChild(new Spacer(1));
		transcript.addChild(new Text("one", 0, 0));
		transcript.addChild(new Spacer(1));
		transcript.addChild(new Text("two\nlines", 0, 0));
		transcript.addChild(new Text("three", 0, 0));
		transcript.renderWholeDocument();
		expect(transcript.keepLastRows(2, 20)).toEqual({ rows: 2, leftOut: 1, cut: true });
		expect(transcript.render(20).map((line) => line.trim())).toEqual(["lines", "three"]);
	});
});

class RecordingTerminal extends VirtualTerminal implements Terminal {
	readonly writes: string[] = [];
	override write(data: string): void {
		this.writes.push(data);
		super.write(data);
	}
}

interface ExitContext {
	chatContainer: TranscriptContainer;
}

/** Runs a fullscreen exit with the transcript (stopInteractiveTui()) and returns the rows of the frame it writes. */
async function exitFrame(
	rows: FullscreenExitRows,
	entries: number,
	options: { width?: number; sessionFile?: string } = {},
): Promise<string[]> {
	const terminal = new RecordingTerminal(options.width ?? 80, 24);
	const renderer = createInteractiveTui({
		tuiMode: "fullscreen",
		showHardwareCursor: false,
		logDirectory: "/tmp",
		terminal,
	});
	const chatContainer = new TranscriptContainer();
	const headerContainer = new Container();
	headerContainer.addChild(new Text("header line one\nheader line two", 1, 0));
	const loadedResourcesContainer = new Container();
	loadedResourcesContainer.addChild(new Text("[Skills] one, two", 1, 0));
	const documentContainer = new Container();
	documentContainer.addChild(headerContainer);
	documentContainer.addChild(loadedResourcesContainer);
	documentContainer.addChild(chatContainer);
	const editorContainer = new Container();
	editorContainer.addChild(new Text("editor", 0, 0));
	const footerContainer = new Container();
	footerContainer.addChild(new Text("footer\nmodel", 0, 0));
	const sessionFile = options.sessionFile;
	const settingsManager = {
		getFullscreenCopyOnSelect: () => true,
		getFullscreenWheelScrollLines: () => "auto",
		getFullscreenScrollbar: () => "auto",
		getFullscreenExitRows: () => rows,
	};
	const sessionManager = {
		isPersisted: () => sessionFile !== undefined,
		getSessionFile: () => sessionFile,
		getCustomSessionDir: () => undefined,
		getSessionDir: () => (sessionFile ? join(sessionFile, "..") : ""),
		getSessionId: () => "abc",
		getCwd: () => "/tmp",
	};
	const context = Object.assign(Object.create(InteractiveMode.prototype), {
		runtimeHost: { session: { settingsManager, sessionManager } },
		renderer,
		options: { tuiMode: "fullscreen" },
		themeController: { rebindTui: () => {} },
		extensionTerminalInputSubscriptions: new Set<never>(),
		outputPad: 1,
		chatContainer,
		documentContainer,
		headerContainer,
		loadedResourcesContainer,
		pendingMessagesContainer: new Container(),
		statusContainer: new Container(),
		widgetContainerAbove: new Container(),
		editorContainer,
		widgetContainerBelow: new Container(),
		footerContainer,
	}) as ExitContext & { renderer: typeof renderer; ui: unknown };
	context.ui = createInteractiveTuiReference(() => context.renderer);
	const prototype = InteractiveMode.prototype as unknown as {
		mountInteractiveTui(this: ExitContext, tui: typeof renderer, components: Component[]): void;
		stopInteractiveTui(this: ExitContext, output: "transcript"): void;
	};
	prototype.mountInteractiveTui.call(context, renderer, [
		documentContainer,
		new Container(),
		new Container(),
		new Container(),
		editorContainer,
		new Container(),
		footerContainer,
	]);
	for (const create of entryFactories(entries)) chatContainer.addDeferredChild(create);
	renderer.start();
	await terminal.waitForRender();
	const from = terminal.writes.length;
	prototype.stopInteractiveTui.call(context, "transcript");
	const output = terminal.writes.slice(from).join("");
	const start = output.indexOf("\x1b[?2026h", output.indexOf("\x1b[?1049l"));
	return screenRows(output.slice(start + "\x1b[?2026h".length, output.indexOf("\x1b[?2026l", start)).split("\r\n"));
}

/**
 * The rows of a frame as the terminal holds them: an image is written below the rows it covers, after moving the cursor up
 * to its first row (TuiMainScreen), and its rows are blank. An image whose first row is not in the frame is not drawn.
 */
function screenRows(written: string[]): string[] {
	const rows = written.map((row) => (row === SEGMENT_RESET ? "" : row));
	for (let i = 0; i < rows.length; i++) {
		const image = /^\x1b\[(\d+)A(.*)\x1b\[\d+B$/s.exec(rows[i]!);
		if (!image) continue;
		rows[i] = "";
		rows[i - Number(image[1])] = image[2]!;
	}
	return rows;
}

const SEGMENT_RESET = "\x1b[0m\x1b]8;;\x07";

/** The rows below the transcript in exitFrame(): the editor (1) and the footer (2). */
const BELOW = 3;
/** The rows above it: the header (2) and the loaded resources (1). */
const ABOVE = 3;

describe("fullscreen exit with fullscreenExitRows", () => {
	let sessionDir: string;
	beforeAll(() => {
		initTheme("dark");
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
		sessionDir = mkdtempSync(join(tmpdir(), "pi-exit-rows-"));
	});
	afterAll(() => {
		resetCapabilitiesCache();
		rmSync(sessionDir, { recursive: true, force: true });
	});

	test("writes a dim notice and then the last rows of the whole frame, byte for byte", async () => {
		const whole = await exitFrame("all", 40);
		const transcriptRows = whole.length - ABOVE - BELOW;
		expect(transcriptRows).toBeGreaterThan(400);
		for (const rows of [1, 25, 200, transcriptRows - 1]) {
			const frame = await exitFrame(rows, 40);
			expect(frame.length).toBe(1 + rows + BELOW);
			expect(frame[0]).toMatch(/\d earlier entr(y|ies) not shown/);
			expect(frame[0]).toMatch(/\x1b\[38;[25];/); // dim, in the terminal's colour mode (truecolor or 256 colours)
			expect(frame.slice(1)).toEqual(whole.slice(-(rows + BELOW)));
		}
	});

	test("cuts the header and loaded resources like the transcript once the transcript fits", async () => {
		const whole = await exitFrame("all", 2);
		const transcriptRows = whole.length - ABOVE - BELOW;
		const frame = await exitFrame(transcriptRows + 2, 2);
		expect(frame[0]).toContain("Earlier output not shown");
		expect(frame.slice(1)).toEqual(whole.slice(-(transcriptRows + 2 + BELOW)));
		expect(frame[1]).toContain("header line two");
	});

	test("writes everything without a notice when the session fits, as with all", async () => {
		const whole = await exitFrame("all", 3);
		for (const rows of [whole.length - BELOW, 10_000]) {
			expect(await exitFrame(rows, 3)).toEqual(whole);
		}
	});

	test("says how to see the rest when the session can be resumed", async () => {
		const sessionFile = join(sessionDir, "session.jsonl");
		writeFileSync(sessionFile, "");
		const frame = await exitFrame(50, 20, { sessionFile });
		expect(frame[0]).toContain(`49 earlier entries not shown (to see all: ${COMMAND_NAME} -c, or /export)`);
		const narrow = await exitFrame(50, 20, { sessionFile, width: 30 });
		expect(narrow.length).toBe(1 + 50 + BELOW);
	});
});
