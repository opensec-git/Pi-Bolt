import { describe, expect, it } from "vitest";
import { stream as streamMistral } from "../src/api/mistral-conversations.ts";
import { stream as streamCodex } from "../src/api/openai-codex-responses.ts";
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

const mistralChunk = (content: string, finish: string | null = null) => ({
	id: "1",
	model: "test-model",
	choices: [{ index: 0, delta: { content }, finish_reason: finish }],
});

const requests: [string, unknown[], (options: StreamOptions) => Promise<AssistantMessage>][] = [
	[
		"mistral-conversations",
		[mistralChunk("A"), mistralChunk("B"), mistralChunk("", "stop")],
		(options) => streamMistral(model("mistral-conversations"), context(), { ...options, apiKey: "key" }).result(),
	],
	[
		"openai-codex-responses",
		[
			{ type: "response.created", response: { id: "resp_1" } },
			{
				type: "response.output_item.added",
				item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] },
			},
			{ type: "response.output_text.delta", delta: "AB" },
		],
		(options) =>
			streamCodex(model("openai-codex-responses"), context(), {
				...options,
				apiKey: codexToken,
				transport: "sse",
			}).result(),
	],
];

describe("a request cancelled in the middle of events that arrived together", () => {
	it.each(requests)("%s: delivers none of the later events", async (_api, events, request) => {
		const caller = new AbortController();
		const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
		let delivered = 0;
		const message = await request({
			signal: caller.signal,
			fetch: async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
			onProviderStreamEvent: () => {
				delivered++;
				caller.abort();
			},
		});
		expect(message.stopReason).toBe("aborted");
		expect(delivered).toBe(1);
	});
});
