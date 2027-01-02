// #496: a transcript row that reads the chat children while it is rendered must not restart completeNow().
import { type Component, Container, ScrollView, Text, TuiAltScreen, VStack } from "@earendil-works/pi-tui";
import { expect, test } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { TranscriptContainer } from "../src/modes/interactive/components/transcript-container.ts";

const WIDTH = 100;
const ROWS = 30;
const TOTAL = 8;

class ReadingRow implements Component {
	readonly index: number;
	readonly read: () => void;
	renders = 0;

	constructor(index: number, read: () => void) {
		this.index = index;
		this.read = read;
	}

	render(): string[] {
		this.renders++;
		if (this.index === 1) this.read();
		return [`row ${this.index}`];
	}

	invalidate(): void {}
}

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
	transcript.renderEndFirst(() => ROWS + 1);
	ui.beforeViewportScroll = (rows, height) => transcript.ensureRowsFromEnd(rows, height);
	ui.onViewportFollowEnd = () => transcript.followEnd();
	ui.beforeDocumentRead = () => transcript.completeForRead();
	ui.start();
	return { ui };
}

async function flush(ui: TuiAltScreen): Promise<void> {
	ui.requestRender();
	await new Promise<void>((resolve) => setTimeout(resolve, 30));
}

test("completeNow does not re-enter when a rendered row reads transcript.children", async () => {
	const transcript = new TranscriptContainer();
	const rows: ReadingRow[] = [];
	let created = 0;
	const { ui } = mount(transcript);
	try {
		// A first frame sets the transcript width before the resumed session rows are added.
		await flush(ui);

		for (let index = 0; index < TOTAL; index++) {
			transcript.addDeferredChild(() => {
				created++;
				const row = new ReadingRow(index, () => {
					expect(transcript.children).toHaveLength(TOTAL);
				});
				rows.push(row);
				return row;
			});
		}

		// Fullscreen completion (beforeDocumentRead) builds and renders the deferred rows at that width.
		expect(transcript.completeNow()).toBe(true);

		expect(created).toBe(TOTAL);
		expect(transcript.isHoldingBack).toBe(false);
		expect(transcript.children.map((row) => (row as ReadingRow).index)).toEqual(
			Array.from({ length: TOTAL }, (_, i) => i),
		);
		expect(rows[1]!.renders).toBeGreaterThan(0);
	} finally {
		ui.stop();
	}
});
