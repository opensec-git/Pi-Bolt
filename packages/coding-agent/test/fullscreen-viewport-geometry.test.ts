import { Container, MouseRegion, ScrollView, Text, TuiAltScreen, VStack } from "@earendil-works/pi-tui";
import { expect, test } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import type { SessionEntry } from "../src/core/session-manager.ts";
import { TranscriptContainer } from "../src/modes/interactive/components/transcript-container.ts";
import { stopForExternalEditor } from "../src/modes/interactive/external-editor.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const WIDTH = 100;
const ROWS = 30;

function mount(transcript: TranscriptContainer) {
	const document = new Container();
	document.addChild(transcript);
	const scroll = new ScrollView(document, { follow: "end", primary: true, scrollbar: "hidden" });
	const root = new VStack([
		{ component: scroll, basis: 0, grow: 1, shrink: 1, minSize: 1 },
		{ component: new Text("editor", 0, 0), basis: "auto", grow: 0, shrink: 0, minSize: 1 },
	]);
	const terminal = new VirtualTerminal(WIDTH, ROWS);
	const ui = new TuiAltScreen(terminal);
	ui.setLayoutRoot(root);
	// As interactive mode wires the fullscreen transcript.
	transcript.renderEndFirst(() => ROWS + 1);
	ui.beforeViewportScroll = (rows, height) => transcript.ensureRowsFromEnd(rows, height);
	ui.onViewportFollowEnd = () => transcript.followEnd();
	ui.beforeDocumentRead = () => transcript.completeForRead();
	ui.start();
	return { ui, terminal, scroll };
}

test("wheel events before the next paint are hit-tested against the painted rows", () => {
	const transcript = new TranscriptContainer();
	const box = new Container();
	const before = new Text("one\ntwo", 0, 0);
	const after = new Text("three\nfour\nfive", 0, 0);
	let hits = "";
	const region = (id: string) =>
		new MouseRegion(new Text(`Row ${id}`, 0, 0), (event) => {
			if (event.type !== "wheel") return undefined;
			hits += id;
			return id === "B" ? { handled: true } : undefined;
		});
	for (const child of [new Text("pad\n".repeat(60), 0, 0), before, region("A"), region("B"), after])
		box.addChild(child);
	transcript.addChild(box);
	const { ui, terminal } = mount(transcript);
	try {
		ui.setWheelScrollLines(1);
		ui.renderNow();
		ui.scrollBy(-2);
		ui.renderNow();
		const y = ui.getScreenLines().findIndex((line) => line.includes("Row A")) + 1;
		expect(y).toBeGreaterThan(0);
		const top = ui.viewportTop;
		// One line moves from above A to below B; both wheel events arrive before that change is painted.
		before.setText("one");
		after.setText("two\nthree\nfour\nfive");
		ui.requestRender();
		terminal.sendInput(`\x1b[<64;3;${y}M`);
		terminal.sendInput(`\x1b[<64;3;${y}M`);
		expect(hits).toBe("AA");
		expect(top - ui.viewportTop).toBe(2);
	} finally {
		ui.stop();
	}
});

test("completing history before a reflow does not count a new row below the viewport as prepended", () => {
	const run = (append: boolean): { top: number; screen: string[] } => {
		const transcript = new TranscriptContainer();
		for (let i = 0; i < 250; i++) transcript.addDeferredChild(() => new Text(`message ${i}`, 0, 0));
		const { ui } = mount(transcript);
		try {
			ui.renderNow();
			ui.scrollBy(-120);
			ui.renderNow();
			expect(transcript.isHoldingBack).toBe(true);
			if (append) transcript.addChild(new Text(Array.from({ length: 20 }, (_, i) => `below ${i}`).join("\n"), 0, 0));
			// What a setting that changes historical row heights does first (setToolsExpanded()).
			ui.prepareDocumentReflow();
			ui.renderNow();
			return { top: ui.viewportTop, screen: ui.getScreenLines().slice(0, ROWS - 1) };
		} finally {
			ui.stop();
		}
	};
	const control = run(false);
	const appended = run(true);
	expect(appended.top).toBe(control.top);
	expect(appended.screen).toEqual(control.screen);
});

/** The number of the first message that starts in view. */
function firstMessage(ui: TuiAltScreen): number {
	for (const line of ui.getScreenLines()) {
		const match = /message (\d+)/.exec(line);
		if (match) return Number(match[1]);
	}
	return -1;
}

test("a resize keeps the text at the top in view while older rows are held back, and back again", () => {
	const transcript = new TranscriptContainer();
	const text = "a few words that wrap at the smaller width ".repeat(5);
	for (let i = 0; i < 250; i++) transcript.addDeferredChild(() => new Text(`message ${i} ${text}`, 0, 0));
	const { ui, terminal } = mount(transcript);
	try {
		ui.renderNow();
		ui.scrollBy(-60);
		ui.renderNow();
		expect(transcript.isHoldingBack).toBe(true);
		const first = firstMessage(ui);
		expect(first).toBeGreaterThan(100);
		for (const width of [60, WIDTH, 140, WIDTH]) {
			terminal.resize(width, ROWS);
			ui.renderNow();
			expect(Math.abs(firstMessage(ui) - first), `${width} columns`).toBeLessThanOrEqual(1);
		}
	} finally {
		ui.stop();
	}
});

for (const scrolled of [0, -60]) {
	test(`the external editor leaves the whole transcript in the scrollback (scrolled by ${scrolled})`, async () => {
		const transcript = new TranscriptContainer();
		for (let i = 0; i < 250; i++) transcript.addDeferredChild(() => new Text(`message ${i}.`, 0, 0));
		const { ui, terminal } = mount(transcript);
		// As interactive mode has it: the same transcript is a child of the TUI too.
		ui.addChild(transcript);
		try {
			ui.renderNow();
			if (scrolled !== 0) ui.scrollBy(scrolled);
			ui.renderNow();
			const before = ui.getScreenLines();
			expect(transcript.isHoldingBack).toBe(true);

			stopForExternalEditor(ui);
			await terminal.waitForRender();
			const dump = terminal.getScrollBuffer().join("\n");
			for (let i = 0; i < 250; i++) expect(dump).toContain(`message ${i}.`);

			ui.start();
			ui.requestRender(true);
			ui.renderNow();
			expect(ui.getScreenLines()).toEqual(before);
			if (scrolled === 0) expect(transcript.isHoldingBack).toBe(true);
		} finally {
			ui.stop();
		}
	});
}

test("the notice above the messages a compaction kept builds none of the rows held back", () => {
	initTheme("dark");
	const transcript = new TranscriptContainer();
	transcript.renderEndFirst(() => ROWS + 1);
	let built = 0;
	const renderKept = Reflect.get(InteractiveMode.prototype, "renderKeptEntriesBelowNotice") as (
		this: object,
		entries: SessionEntry[],
		tokensBefore: number,
	) => void;
	renderKept.call(
		{
			chatContainer: transcript,
			outputPad: 1,
			renderSessionEntries: () => {
				for (let i = 0; i < 200; i++) {
					transcript.addDeferredChild(() => {
						built++;
						return new Text(`kept ${i}`, 0, 0);
					});
				}
			},
		},
		[],
		1000,
	);
	expect(built).toBe(0);
	expect(transcript.isHoldingBack).toBe(true);
});
