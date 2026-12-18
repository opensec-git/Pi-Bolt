import type { AssistantMessage } from "@earendil-works/pi-ai";
import { beforeAll, describe, expect, it } from "vitest";
import { AssistantMessageComponent } from "../src/modes/interactive/components/assistant-message.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

function makeThinkingMessage(
	blocks: Array<{ type: "thinking"; thinking: string } | { type: "text"; text: string }>,
): AssistantMessage {
	return {
		role: "assistant",
		content: blocks,
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-opus-4-6",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 1,
	};
}

describe("AssistantMessageComponent thinking_delta fast path", () => {
	beforeAll(() => {
		initTheme();
	});

	it("keeps updating a user-expanded thinking run even when preceded by an empty thinking block", () => {
		// Content has an empty thinking block (skipped by planContent, so NOT a run),
		// then text, then a non-empty thinking block (runIndex 0 in planContent!).
		const msg = makeThinkingMessage([
			{ type: "thinking", thinking: "   " },
			{ type: "text", text: "Intro" },
			{ type: "thinking", thinking: "Step 1" },
		]);
		const comp = new AssistantMessageComponent(msg, true);
		// User expands runIndex 0 (the first visible thinking run).
		comp.thinkingVisibilityOverrides.set(0, false);
		comp.updateContent(msg, true);
		const before = comp.render(80).join("\n");
		expect(before).toContain("Step 1");

		// Stream a thinking_delta into the expanded run.
		(msg.content[2] as { type: "thinking"; thinking: string }).thinking = "Step 1 -> Step 2";
		const changed = comp.updateContent(msg, true, "thinking_delta");
		expect(changed).toBe(true);
		const after = comp.render(80).join("\n");
		expect(after).toContain("Step 2");
	});

	it("skips rebuilding when the active non-empty thinking run is hidden", () => {
		const msg = makeThinkingMessage([{ type: "thinking", thinking: "Hidden step 1" }]);
		const comp = new AssistantMessageComponent(msg, true);
		comp.updateContent(msg, true);
		comp.render(80);

		(msg.content[0] as { type: "thinking"; thinking: string }).thinking = "Hidden step 1 and 2";
		const changed = comp.updateContent(msg, true, "thinking_delta");
		expect(changed).toBe(false);
	});

	it("renders a newly non-empty hidden thinking run when it receives its first text", () => {
		const msg = makeThinkingMessage([
			{ type: "thinking", thinking: "Run A text" },
			{ type: "text", text: "Intro" },
			{ type: "thinking", thinking: "" },
		]);
		const comp = new AssistantMessageComponent(msg, true);
		comp.updateContent(msg, true);
		comp.render(80);

		(msg.content[2] as { type: "thinking"; thinking: string }).thinking = "Run B first text";
		const changed = comp.updateContent(msg, true, "thinking_delta");
		expect(changed).toBe(true);

		const fresh = new AssistantMessageComponent(msg, true);
		fresh.updateContent(msg, true);
		expect(comp.render(80)).toEqual(fresh.render(80));
	});
});
