import type { Part } from "@google/genai";
import { describe, expect, it } from "vitest";
import { stream as streamGoogle } from "../src/api/google-generative-ai.ts";
import { convertMessages } from "../src/api/google-shared.ts";
import { stream as streamVertex } from "../src/api/google-vertex.ts";
import { normalizeContext } from "../src/compat.ts";
import type { AssistantMessage, Message, Model, ToolResultMessage } from "../src/types.ts";

function makeModel<T extends "google-generative-ai" | "google-vertex">(api: T, id = "gemini-2.5-flash"): Model<T> {
	return {
		id,
		name: id,
		api,
		provider: api === "google-vertex" ? "google-vertex" : "google",
		baseUrl: "https://google.test/v1beta",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 8192,
	} as Model<T>;
}

const user: Message = { role: "user", content: "Read a and b", timestamp: 1 };

/** Each array of parts is one chunk in the reply. */
const adapters = {
	"google-generative-ai": (chunks: Part[][]) =>
		streamGoogle(makeModel("google-generative-ai"), normalizeContext({ messages: [user] }), {
			apiKey: "test",
			fetch: async () => sse(chunks),
		}).result(),
	"google-vertex": (chunks: Part[][]) =>
		streamVertex(makeModel("google-vertex"), normalizeContext({ messages: [user] }), {
			apiKey: "test",
			fetch: async () => sse(chunks),
		}).result(),
};

function sse(partGroups: Part[][]): Response {
	const chunks = partGroups.map((parts, index) => ({
		candidates: [
			{
				content: { role: "model", parts },
				...(index === partGroups.length - 1 && { finishReason: "STOP" }),
			},
		],
	}));
	return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

describe.each(Object.entries(adapters))("%s streamed parts", (api, send) => {
	async function replay(chunks: Part[][]) {
		const reply = await send(chunks);
		expect(reply.errorMessage).toBeUndefined();
		const contents = convertMessages(
			makeModel(api as keyof typeof adapters),
			normalizeContext({ messages: [user, reply] }),
		);
		return contents[1]?.parts;
	}

	it("keeps separately signed text and thinking parts apart and replays each signature", async () => {
		const parts: Part[] = [
			{ thought: true, text: "Plan ", thoughtSignature: "dGgx" },
			{ thought: true, text: "more", thoughtSignature: "dGgy" },
			{ text: "First", thoughtSignature: "c2lnMQ==" },
			{ text: "Second", thoughtSignature: "c2lnMg==" },
		];
		expect(await replay(parts.map((part) => [part]))).toEqual(parts);
	});

	it("keeps a signature on its own part when a chunk also contains unsigned text", async () => {
		const parts: Part[] = [
			{ thought: true, text: "Plan", thoughtSignature: "dGgx" },
			{ thought: true, text: " more" },
			{ text: "First" },
			{ text: " second", thoughtSignature: "c2lnMg==" },
		];
		expect(await replay([parts])).toEqual(parts);
	});

	it("joins the deltas of one part, signed or not", async () => {
		const reply = await send([
			[{ text: "a" }],
			[{ text: "b", thoughtSignature: "c2lnMQ==" }],
			[{ text: "c", thoughtSignature: "c2lnMQ==" }],
			[{ text: "d" }],
		]);

		expect(reply.content).toEqual([{ type: "text", text: "abcd", textSignature: "c2lnMQ==" }]);
	});

	it("preserves whitespace between adjacent unsigned fragments in the same chunk", async () => {
		const parts = await replay([[{ text: "first" }, { text: " " }, { text: "second" }]]);
		expect(parts).toEqual([{ text: "first second" }]);
	});

	it("fails a reply that streams function call arguments in pieces", async () => {
		const reply = await send([
			[
				{
					functionCall: {
						id: "call-1",
						name: "read",
						partialArgs: [{ jsonPath: "$.path", stringValue: "al", willContinue: true }],
						willContinue: true,
					},
				},
			],
			[{ functionCall: { partialArgs: [{ jsonPath: "$.path", stringValue: "pha" }] } }],
		]);

		expect(reply.stopReason).toBe("error");
		expect(reply.errorMessage).toContain('Streamed function call arguments are not supported (tool call "read")');
		expect(reply.content).toEqual([]);
	});
});

describe("Google tool result order", () => {
	const reply = (model: Model<"google-generative-ai">): AssistantMessage => ({
		role: "assistant",
		content: ["a", "b", "c"].map((id) => ({ type: "toolCall", id, name: "read", arguments: { path: id } })),
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse",
		timestamp: 2,
	});
	const result = (id: string): ToolResultMessage => ({
		role: "toolResult",
		toolCallId: id,
		toolName: "read",
		content: [{ type: "text", text: id }],
		isError: false,
		timestamp: 3,
	});
	const responses = (model: Model<"google-generative-ai">, ids: string[]) =>
		convertMessages(model, normalizeContext({ messages: [user, reply(model), ...ids.map(result)] }))[2]?.parts?.map(
			(part) => part.functionResponse?.response,
		);

	it("follows the calls when the request has no call ids", () => {
		const model = makeModel("google-generative-ai");
		const ordered = [{ output: "a" }, { output: "b" }, { output: "c" }];
		expect(responses(model, ["a", "b", "c"])).toEqual(ordered);
		expect(responses(model, ["c", "a", "b"])).toEqual(ordered);
		expect(responses(model, ["c", "b"])).toEqual([{ error: "No result provided" }, { output: "b" }, { output: "c" }]);
	});

	it("keeps the results' own order when each carries its call id", () => {
		const model = makeModel("google-generative-ai", "gemini-3-pro");
		expect(responses(model, ["c", "a", "b"])).toEqual([{ output: "c" }, { output: "a" }, { output: "b" }]);
	});
});
