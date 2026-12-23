import assert from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Loader } from "../src/components/loader.ts";
import { type Component, setRenderClockForTest } from "../src/tui.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

// A spinner's step on a screen where nothing else is drawn writes its own cells (TUI.replaceDrawnText()) instead of a frame.
// What the terminal shows must be what a frame would have drawn, and the frames after it must draw what changed since.

const FRAMES = ["⠋", "⠙", "⠹"];
const COLUMNS = 40;
const ROWS = 6;
let now = 0;

class RecordingTerminal extends VirtualTerminal {
	writes: string[] = [];
	override write(data: string): void {
		this.writes.push(data);
		super.write(data);
	}
}

class Screen implements Component {
	loader: Loader | undefined;
	second: Loader | undefined;
	above = "first";
	below = "last";
	copies = 1;
	/** Whether the loader is drawn. */
	shown = true;
	frames = 0;
	render(width: number): string[] {
		this.frames++;
		const status = ((this.shown ? this.loader : undefined)?.render(width)[1] ?? "").trimEnd();
		const border = `\x1b[48;5;236m\x1b[38;5;240m── \x1b[39m${status}\x1b[38;5;240m ─────\x1b[39m\x1b[49m`;
		const second = this.second ? [this.second.render(width)[1] ?? ""] : [];
		return [this.above, ...new Array<string>(this.copies).fill(border), ...second, this.below];
	}
	invalidate(): void {}
}

/** Every cell of the screen: its text and style. */
async function cells(terminal: VirtualTerminal): Promise<string[][]> {
	await terminal.flush();
	return terminal.getStyledViewport();
}

describe("a spinner's step on a still screen", () => {
	let terminal: RecordingTerminal;
	let tui: TuiAltScreen;
	let screen: Screen;
	let step: () => void;
	const realSetInterval = globalThis.setInterval;

	beforeEach(() => {
		now = 1000;
		setRenderClockForTest(() => now);
		// The loader's interval is run by hand.
		globalThis.setInterval = ((callback: () => void) => {
			step = callback;
			return realSetInterval(() => {}, 1 << 30).unref();
		}) as unknown as typeof setInterval;
		terminal = new RecordingTerminal(COLUMNS, ROWS);
		tui = new TuiAltScreen(terminal);
		screen = new Screen();
		tui.addChild(screen);
		tui.start();
		screen.loader = makeLoader();
		tui.renderNow();
		terminal.writes.length = 0;
		screen.frames = 0;
	});

	afterEach(() => {
		screen.loader?.stop();
		globalThis.setInterval = realSetInterval;
		tui.stop();
		setRenderClockForTest(undefined);
	});

	const makeLoader = () =>
		new Loader(
			tui,
			(text) => `\x1b[33m${text}\x1b[39m`,
			(text) => `\x1b[35m${text}\x1b[39m`,
			"Working",
			{ frames: FRAMES.map((frame) => `\x1b[33m${frame}\x1b[39m`), intervalMs: 80 },
		);

	const tick = () => {
		now += 80;
		step();
	};
	/** The cells now, and those of the same state drawn from nothing. */
	const compareWithFullRedraw = async () => {
		const shown = await cells(terminal);
		tui.renderNow(true);
		assert.deepStrictEqual(shown, await cells(terminal));
	};

	it("writes the spinner's cells only, in its colors", async () => {
		tick();
		// (Rendered once after a frame, to tell that the row is the spinner's.)
		assert.strictEqual(screen.frames, 1);
		assert.strictEqual(terminal.writes.length, 1);
		assert.ok(terminal.writes[0]!.length < 100, JSON.stringify(terminal.writes[0]));
		assert.ok(terminal.writes[0]!.includes("⠙"));
		await compareWithFullRedraw();
	});

	it("renders nothing for the steps after the first one", async () => {
		for (let i = 0; i < 5; i++) tick();
		assert.strictEqual(screen.frames, 1);
		assert.strictEqual(terminal.writes.length, 5);
		await compareWithFullRedraw();
	});

	it("leaves the same text alone where another component drew it", async () => {
		screen.shown = false;
		screen.above = `log: ${screen.loader!.render(COLUMNS)[1]!.trim()}`;
		tui.renderNow();
		const shown = await cells(terminal);
		terminal.writes.length = 0;
		tick();
		assert.strictEqual(terminal.writes.length, 0);
		assert.deepStrictEqual(await cells(terminal), shown);
	});

	it("leaves the same text alone when the spinner is scrolled off the screen", async () => {
		const text = screen.loader!.render(COLUMNS)[1]!.trim();
		screen.below = ["one", "two", "three", "four", `log: ${text}`, "six"].join("\n");
		const rows = { render: () => screen.below.split("\n"), invalidate() {} };
		tui.clear();
		tui.addChild(screen.loader!);
		tui.addChild(rows);
		tui.renderNow(true);
		assert.ok(tui.getScreenLines()[4]!.includes("Working"));
		const shown = await cells(terminal);
		terminal.writes.length = 0;
		tick();
		assert.strictEqual(terminal.writes.length, 0);
		assert.deepStrictEqual(await cells(terminal), shown);
	});

	it("leaves the step to a frame when the indicator changes the message's color", async () => {
		screen.loader!.stop();
		screen.loader = new Loader(
			tui,
			(text) => text,
			(text) => text,
			"Working",
			{
				frames: ["\x1b[31ma", "\x1b[32mb"],
				intervalMs: 80,
			},
		);
		tui.renderNow();
		terminal.writes.length = 0;
		tick();
		assert.strictEqual(terminal.writes.length, 0);
	});

	it("shows what a frame shows after any number of steps, and the frames after it draw only what changed", async () => {
		for (const steps of [1, 2, 3, 4, 7]) {
			for (let i = 0; i < steps; i++) tick();
			screen.below = `after ${steps}`;
			now += 80;
			terminal.writes.length = 0;
			tui.renderNow();
			assert.ok(!terminal.writes.join("").includes("Working"), JSON.stringify(terminal.writes));
			const shown = await cells(terminal);
			tui.renderNow(true);
			assert.deepStrictEqual(shown, await cells(terminal));
		}
	});

	it("draws a spinner that starts again, whose row is what the last frame was made of", async () => {
		tick();
		screen.loader!.stop();
		screen.loader = makeLoader();
		now += 80;
		tui.renderNow();
		assert.ok(tui.getScreenLines().some((line) => line.includes(FRAMES[0]!)));
		await compareWithFullRedraw();
	});

	it("draws a frame when the row changed otherwise since", async () => {
		tick();
		tick();
		screen.loader!.setMessage("Waiting");
		now += 80;
		tui.renderNow();
		tick();
		await compareWithFullRedraw();
		assert.ok(tui.getScreenLines().some((line) => line.includes("Waiting") && line.includes(FRAMES[0]!)));
	});

	it("writes over the right one of two spinners with the same message", async () => {
		const first = screen.loader!;
		const stepFirst = step;
		screen.second = makeLoader();
		const stepSecond = step;
		tui.renderNow();
		// Out of step with each other, then showing the same.
		now += 80;
		stepSecond();
		now += 80;
		stepSecond();
		now += 80;
		stepFirst();
		await new Promise((resolve) => setTimeout(resolve, 1));
		now += 80;
		stepFirst();
		await new Promise((resolve) => setTimeout(resolve, 1));
		now += 80;
		stepSecond();
		await new Promise((resolve) => setTimeout(resolve, 1));
		screen.second.stop();
		first.stop();
		await compareWithFullRedraw();
	});

	it("leaves the step to a frame when the text is on the screen twice, is due anyway, or a frame was just drawn", () => {
		screen.copies = 2;
		tui.renderNow();
		terminal.writes.length = 0;
		tick();
		assert.strictEqual(terminal.writes.length, 0);
		screen.copies = 1;
		tui.renderNow();
		terminal.writes.length = 0;
		now += 10;
		step();
		assert.strictEqual(terminal.writes.length, 0);
		now += 100;
		tui.requestRender();
		step();
		assert.strictEqual(terminal.writes.length, 0);
	});
});
