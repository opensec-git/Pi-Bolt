import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { stream as streamOpenAICompletions } from "../src/api/openai-completions.ts";
import type { Model } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

// SGLang and other OpenAI-compatible servers send every field of a delta in every chunk, null where there is nothing.
const nothing = { role: "assistant", content: null, reasoning_content: null, tool_calls: null };

function chunk(delta: unknown, finishReason: string | null = null) {
	return {
		id: "chatcmpl-1",
		object: "chat.completion.chunk",
		created: 1,
		model: "test-model",
		choices: [{ index: 0, delta, logprobs: null, finish_reason: finishReason, matched_stop: null }],
		usage: null,
	};
}

function toolCall(fields: unknown) {
	return chunk({ ...nothing, tool_calls: [{ index: 0, type: "function", ...(fields as object) }] });
}

describe("OpenAI completions with null fields", () => {
	let server: Server | undefined;

	afterEach(() => {
		server?.closeAllConnections();
		server?.close();
		server = undefined;
	});

	async function run(chunks: unknown[]) {
		const listening = createServer((request, response) => {
			request.resume();
			request.on("end", () => {
				response.writeHead(200, { "content-type": "text/event-stream" });
				for (const data of chunks) response.write(`data: ${JSON.stringify(data)}\n\n`);
				response.end("data: [DONE]\n\n");
			});
		});
		server = listening;
		await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
		const model: Model<"openai-completions"> = {
			id: "test-model",
			name: "Test Model",
			api: "openai-completions",
			provider: "sglang",
			baseUrl: `http://127.0.0.1:${(listening.address() as AddressInfo).port}/v1`,
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128_000,
			maxTokens: 4096,
		};
		const context = normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: Date.now() }] });
		return streamOpenAICompletions(model, context, { apiKey: "test", maxRetries: 0 }).result();
	}

	it("reads an answer whose chunks have tool_calls: null", async () => {
		const message = await run([
			chunk({ ...nothing, content: "" }),
			chunk({ ...nothing, reasoning_content: "Hm" }),
			chunk({ ...nothing, reasoning_content: "m." }),
			chunk({ ...nothing, content: "Hel" }),
			chunk({ ...nothing, content: "lo" }),
			chunk({ ...nothing, content: "!" }),
			chunk(nothing, "stop"),
		]);

		expect(message.errorMessage).toBeUndefined();
		expect(message.stopReason).toBe("stop");
		expect(message.content).toEqual([
			{ type: "thinking", thinking: "Hmm.", thinkingSignature: "reasoning_content" },
			{ type: "text", text: "Hello!" },
		]);
	});

	it("reads a tool call whose later parts have a null id and name", async () => {
		const message = await run([
			toolCall({ id: "call_1", function: { name: "bash", arguments: null } }),
			toolCall({ id: null, function: { name: null, arguments: '{"comm' } }),
			toolCall({ id: null, function: { name: null, arguments: 'and":"l' } }),
			toolCall({ id: null, function: { name: null, arguments: 's"}' } }),
			chunk(nothing, "tool_calls"),
		]);

		expect(message.errorMessage).toBeUndefined();
		expect(message.stopReason).toBe("toolUse");
		expect(message.content).toEqual([{ type: "toolCall", id: "call_1", name: "bash", arguments: { command: "ls" } }]);
	});

	it("shows a refusal, which comes in place of content", async () => {
		const message = await run([
			chunk({ role: "assistant", content: null, refusal: "" }),
			chunk({ refusal: "Unable " }),
			chunk({ refusal: "to respond." }),
			chunk({}, "stop"),
		]);

		expect(message.errorMessage).toBeUndefined();
		expect(message.stopReason).toBe("stop");
		expect(message.content).toEqual([{ type: "text", text: "Unable to respond." }]);
	});

	it("reports a legacy function_call instead of ending the turn without a call", async () => {
		const message = await run([
			chunk({ function_call: { name: "bash", arguments: "" } }),
			chunk({ function_call: { arguments: '{"command":"ls"}' } }),
			chunk({}, "function_call"),
		]);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("legacy function_call");
	});

	it("takes tool calls whose finish reason is function_call", async () => {
		const message = await run([
			toolCall({ id: "call_1", function: { name: "bash", arguments: '{"command":"ls"}' } }),
			chunk(nothing, "function_call"),
		]);

		expect(message.errorMessage).toBeUndefined();
		expect(message.stopReason).toBe("toolUse");
		expect(message.content).toEqual([{ type: "toolCall", id: "call_1", name: "bash", arguments: { command: "ls" } }]);
	});
});
