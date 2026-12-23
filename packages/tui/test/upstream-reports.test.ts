import assert from "node:assert";
import { describe, it } from "node:test";
import { CombinedAutocompleteProvider } from "../src/autocomplete.ts";
import { Box } from "../src/components/box.ts";
import { Markdown } from "../src/components/markdown.ts";
import { MouseRegion } from "../src/components/mouse-region.ts";
import { Text } from "../src/components/text.ts";
import { TruncatedText } from "../src/components/truncated-text.ts";
import type { Component } from "../src/tui.ts";
import { stripTerminalSequences, visibleWidth, wrapTextWithAnsi } from "../src/utils.ts";
import { defaultMarkdownTheme } from "./test-themes.ts";

describe("faults reported to upstream", () => {
	it("a component without invalidate() inside a MouseRegion (earendil-works/pi#13029)", () => {
		const rowsObject = { render: () => ["ok"] } as unknown as Component;
		assert.doesNotThrow(() => new MouseRegion(rowsObject, () => undefined).invalidate());
	});

	it("an autocomplete item without a label (earendil-works/pi#13362)", () => {
		const provider = new CombinedAutocompleteProvider([], "/tmp");
		const item = { value: "on" } as { value: string; label: string };
		assert.deepStrictEqual(provider.applyCompletion(["/cmd o"], 0, 6, item, "o"), {
			lines: ["/cmd on"],
			cursorLine: 0,
			cursorCol: 7,
		});
	});
});
