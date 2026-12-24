import type { AgentTool } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarness, getMessageText, getToolResult, type Harness } from "./harness.ts";

const normalizeToolResultImages = vi.hoisted(() => vi.fn(async (content: unknown[]) => content));
vi.mock("../../src/utils/tool-result-images.ts", () => ({ normalizeToolResultImages }));

const TINY_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

const screenshotTool: AgentTool = {
	name: "screenshot",
	label: "Screenshot",
	description: "Return a screenshot",
	parameters: Type.Object({}),
	execute: async () => ({
		content: [
			{ type: "text", text: "captured" },
			{ type: "image", data: TINY_PNG_BASE64, mimeType: "image/png" },
		],
		details: {},
	}),
};

describe("AgentSession tool result images", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		normalizeToolResultImages.mockClear();
		while (harnesses.length > 0) {
			harnesses.pop()?.cleanup();
		}
	});

	it("passes image settings and the current model profile to tool result normalization", async () => {
		const resizeOptions = { maxWidth: 1200, maxHeight: 1000, maxBytes: 500000, jpegQuality: 70 };
		const harness = await createHarness({
			tools: [screenshotTool],
			settings: { images: { autoResize: false } },
		});
		harnesses.push(harness);
		if (!harness.session.model) throw new Error("Expected a model");
		harness.session.model.inputLimits = { images: { resize: resizeOptions } };
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("screenshot", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("take a screenshot");

		expect(normalizeToolResultImages).toHaveBeenCalledWith(expect.any(Array), {
			autoResizeImages: false,
			resizeOptions,
		});
	});

	// Extension tools are not type checked. Stored as they are, such results made every later request of the session fail.
	it.each([
		["a list with a null block", [null]],
		["a string", "text"],
		["a single block", { type: "text", text: "text" }],
	])("records an error result for a tool whose content is %s", async (_name, content) => {
		const malformedTool: AgentTool = {
			...screenshotTool,
			name: "malformed",
			execute: async () => ({ content, details: {} }) as unknown as Awaited<ReturnType<AgentTool["execute"]>>,
		};
		const harness = await createHarness({ tools: [malformedTool] });
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("malformed", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
			fauxAssistantMessage("still works"),
		]);

		await harness.session.prompt("run it");
		await harness.session.prompt("go on");

		const result = getToolResult(harness, "malformed");
		expect(result.isError).toBe(true);
		expect(result.content).toEqual([{ type: "text", text: expect.any(String) }]);
		expect(getMessageText(harness.session.messages.at(-1))).toBe("still works");
	});
});
