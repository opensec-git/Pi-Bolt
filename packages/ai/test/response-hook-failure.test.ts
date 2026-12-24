import { describe, expect, it } from "vitest";
import { stream as streamAnthropic } from "../src/api/anthropic-messages.ts";
import { stream as streamMistral } from "../src/api/mistral-conversations.ts";
import { stream as streamCodex } from "../src/api/openai-codex-responses.ts";
import { stream as streamCompletions } from "../src/api/openai-completions.ts";
import { stream as streamResponses } from "../src/api/openai-responses.ts";
import type { Api, AssistantMessage, Model, StreamOptions } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

const codexToken = `aaa.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acc" } })).toString("base64")}.bbb`;

function model<TApi extends Api>(api: TApi): Model<TApi> {
	return {
		id: "test-model",
		name: "Test model",
		api,
		provider: "test",
		baseUrl: "https://provider.example/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 100000,
		maxTokens: 1000,
	} as Model<TApi>;
}

const context = () => normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 1 }] });

const requests: [string, (options: StreamOptions) => Promise<AssistantMessage>][] = [
	[
		"anthropic-messages",
		(options) => streamAnthropic(model("anthropic-messages"), context(), { ...options, apiKey: "key" }).result(),
	],
	[
		"mistral-conversations",
		(options) => streamMistral(model("mistral-conversations"), context(), { ...options, apiKey: "key" }).result(),
	],
	[
		"openai-completions",
		(options) => streamCompletions(model("openai-completions"), context(), { ...options, apiKey: "key" }).result(),
	],
	[
		"openai-responses",
		(options) => streamResponses(model("openai-responses"), context(), { ...options, apiKey: "key" }).result(),
	],
	[
		"openai-codex-responses",
		(options) =>
			streamCodex(model("openai-codex-responses"), context(), {
				...options,
				apiKey: codexToken,
				transport: "sse",
				maxRetries: 1,
			}).result(),
	],
];

describe("a response hook that fails", () => {
	it.each(requests)("%s: ends the request, cancels its body and does not send it again", async (_api, request) => {
		let sent = 0;
		let cancelled = 0;
		const message = await request({
			fetch: async () => {
				sent++;
				return new Response(
					new ReadableStream<Uint8Array>({
						cancel() {
							cancelled++;
						},
					}),
					{ status: 200, headers: { "content-type": "text/event-stream" } },
				);
			},
			onResponse: () => {
				throw new Error("hook failed");
			},
		});
		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("hook failed");
		expect(sent).toBe(1);
		expect(cancelled).toBe(1);
	});
});
