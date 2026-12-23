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
});
