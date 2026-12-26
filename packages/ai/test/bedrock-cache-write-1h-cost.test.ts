import type { TokenUsage } from "@aws-sdk/client-bedrock-runtime";
import { describe, expect, it, vi } from "vitest";

const bedrockMock = vi.hoisted(() => ({ usage: undefined as TokenUsage | undefined }));

vi.mock("@aws-sdk/client-bedrock-runtime", () => {
	class BedrockRuntimeServiceException extends Error {}

	class BedrockRuntimeClient {
		middlewareStack = { add: () => undefined };

		async send(): Promise<unknown> {
			return {
				$metadata: { httpStatusCode: 200 },
				stream: (async function* () {
					yield { messageStart: { role: "assistant" } };
					yield { metadata: { usage: bedrockMock.usage } };
					yield { messageStop: { stopReason: "end_turn" } };
				})(),
			};
		}
	}

	class ConverseStreamCommand {
		readonly input: unknown;
		constructor(input: unknown) {
			this.input = input;
		}
	}

	return {
		BedrockRuntimeClient,
		BedrockRuntimeServiceException,
		ConverseStreamCommand,
		StopReason: {
			END_TURN: "end_turn",
			STOP_SEQUENCE: "stop_sequence",
			MAX_TOKENS: "max_tokens",
			MODEL_CONTEXT_WINDOW_EXCEEDED: "model_context_window_exceeded",
			TOOL_USE: "tool_use",
		},
		CachePointType: { DEFAULT: "default" },
		CacheTTL: { FIVE_MINUTES: "5m", ONE_HOUR: "1h" },
		ConversationRole: { ASSISTANT: "assistant", USER: "user" },
		ImageFormat: { JPEG: "jpeg", PNG: "png", GIF: "gif", WEBP: "webp" },
		ToolResultStatus: { ERROR: "error", SUCCESS: "success" },
	};
});

import { stream as streamBedrock } from "../src/api/bedrock-converse-stream.ts";
import { getModel, normalizeContext } from "../src/compat.ts";

const model = getModel("amazon-bedrock", "us.anthropic.claude-opus-4-8");
const context = normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: Date.now() }] });

const cacheDetails = [
	{ ttl: "1h", inputTokens: 150_000 },
	{ ttl: "5m", inputTokens: 600_000 },
	{ ttl: "1h", inputTokens: 250_000 },
] satisfies TokenUsage["cacheDetails"];

describe("Bedrock cache usage", () => {
	it.each([1_000_000, undefined])(
		"prices the 1h cache details at 2x with cacheWriteInputTokens %s",
		async (cacheWriteInputTokens) => {
			// Regression test for https://github.com/earendil-works/pi/issues/9457
			bedrockMock.usage = {
				inputTokens: 100,
				outputTokens: 5,
				totalTokens: 1_000_105,
				cacheWriteInputTokens,
				cacheDetails,
			};
			const result = await streamBedrock(model, context, { cacheRetention: "none" }).result();

			expect(result.usage.cacheWrite).toBe(1_000_000);
			expect(result.usage.cacheWrite1h).toBe(400_000);
			const expectedCacheWriteCost = (600_000 * model.cost.cacheWrite + 400_000 * model.cost.input * 2) / 1_000_000;
			expect(result.usage.cost.cacheWrite).toBeCloseTo(expectedCacheWriteCost, 10);
		},
	);

	it("counts cache reads and writes when Bedrock omits the token total", async () => {
		bedrockMock.usage = {
			inputTokens: 100,
			outputTokens: 5,
			totalTokens: undefined,
			cacheReadInputTokens: 200,
			cacheWriteInputTokens: 500,
		};
		const { usage } = await streamBedrock(model, context).result();
		expect(usage.totalTokens).toBe(805);
	});
});
