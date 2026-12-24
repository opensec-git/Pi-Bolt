import { describe, expect, it } from "vitest";
import { buildBaseOptions } from "../src/api/simple-options.ts";
import type { AssistantMessage, Message, Model, Usage } from "../src/types.ts";
import { estimateContextTokens } from "../src/utils/estimate.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

function createUsage(totalTokens: number): Usage {
	return {
		input: totalTokens,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function createAssistant(timestamp: number, totalTokens: number): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: "kept" }],
		api: "openai-responses",
		provider: "openai",
		model: "test-model",
		usage: createUsage(totalTokens),
		stopReason: "stop",
		timestamp,
	};
}

const model: Model<"openai-responses"> = {
	id: "test-model",
	name: "Test Model",
	api: "openai-responses",
	provider: "openai",
	baseUrl: "https://api.openai.com/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 20_000,
	maxTokens: 16_000,
};

describe("context token estimation", () => {
	it("anchors usage only on finite timestamps (NaN, infinite, missing and non-number ones are skipped)", () => {
		for (const odd of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined, "300"]) {
			const context = normalizeContext({
				messages: [
					{ role: "user", content: "before", timestamp: odd as number },
					createAssistant(100, 2_000),
					{ role: "user", content: "x".repeat(350), timestamp: 200 },
				],
			});
			expect(estimateContextTokens(context).lastUsageIndex, String(odd)).toBe(1);
		}
		// A later finite timestamp before the reply still makes its usage stale.
		const stale = normalizeContext({
			messages: [{ role: "user", content: "inserted", timestamp: 150 }, createAssistant(100, 2_000)],
		});
		expect(estimateContextTokens(stale).lastUsageIndex).toBeNull();
	});

	// Regression for #10497: large new inputs need more room than chars/4 allows.
	it("reserves 3.5 characters per token for new text when limiting output", () => {
		const context = normalizeContext({
			messages: [createAssistant(100, 2_000), { role: "user", content: "x".repeat(3_500), timestamp: 200 }],
		});

		expect(estimateContextTokens(context)).toEqual({
			tokens: 3_000,
			usageTokens: 2_000,
			trailingTokens: 1_000,
			lastUsageIndex: 0,
		});
		expect(buildBaseOptions(model, context).maxTokens).toBe(12_904);
	});

	it("limits output by the prompt a model without mid-conversation system messages gets", () => {
		const section = (text: string, timestamp: number): Message => ({
			role: "system",
			content: "",
			sections: { project: text.repeat(14_000) },
			timestamp,
		});
		const context = normalizeContext({
			messages: [
				section("a", 1),
				createAssistant(2, 5_000),
				section("b", 3),
				{ role: "user", content: "x".repeat(350), timestamp: 4 },
			],
		});
		const large = { ...model, contextWindow: 200_000, maxTokens: 200_000 };
		const maxTokens = (compat: Model<"openai-responses">["compat"]) =>
			buildBaseOptions({ ...large, compat }, context).maxTokens;

		// The replaced section takes the room of the one it replaces; in place, it is added to the prompt.
		expect(maxTokens({})).toBe(200_000 - 5_100 - 4_096);
		expect(maxTokens({ supportsMidConvoSystemMessages: true })).toBe(200_000 - 9_100 - 4_096);
	});

	it("ignores stale assistant usage after a newer message is inserted before it", () => {
		const context = normalizeContext({
			systemPrompt: "system",
			messages: [
				{ role: "user", content: "summary", timestamp: 200 },
				createAssistant(100, 9_500),
				{ role: "user", content: "x".repeat(4_000), timestamp: 300 },
			],
		});

		expect(estimateContextTokens(context)).toEqual({
			tokens: 1_149,
			usageTokens: 0,
			trailingTokens: 1_149,
			lastUsageIndex: null,
		});
		expect(buildBaseOptions(model, context).maxTokens).toBe(14_755);
	});

	it("uses assistant usage again after a response to the inserted context", () => {
		const context = normalizeContext({
			messages: [
				{ role: "user", content: "summary", timestamp: 200 },
				createAssistant(100, 9_500),
				{ role: "user", content: "new prompt", timestamp: 300 },
				createAssistant(400, 2_000),
				{ role: "user", content: "tail", timestamp: 500 },
			],
		});

		expect(estimateContextTokens(context)).toEqual({
			tokens: 2_002,
			usageTokens: 2_000,
			trailingTokens: 2,
			lastUsageIndex: 3,
		});
	});

	it("continues a session's previous estimate over the same messages, as estimating all of them gives", () => {
		// A random session that mostly grows, with compaction, edits, branches, odd timestamps and a streaming reply.
		let seed = 7;
		const random = () => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed / 2147483648;
		};
		const message = (i: number): Message => {
			const r = random();
			if (r < 0.3)
				return { role: "user", content: `question ${i} ${"x".repeat(Math.floor(random() * 50))}`, timestamp: i };
			if (r < 0.5)
				return {
					role: "toolResult",
					toolCallId: `c${i}`,
					toolName: "read",
					content: [{ type: "text", text: "y".repeat(Math.floor(random() * 300)) }],
					isError: false,
					timestamp: random() < 0.1 ? Number.NaN : i,
				};
			const reply = createAssistant(random() < 0.1 ? 0 : i, random() < 0.3 ? 0 : 100 + i);
			if (random() < 0.15) reply.stopReason = random() < 0.5 ? "aborted" : "pending";
			return reply;
		};
		let messages: Message[] = [];
		for (let request = 0; request < 400; request++) {
			const r = random();
			if (r < 0.03)
				messages = [
					{ role: "user", content: `summary ${request}`, timestamp: request * 10 },
					...messages.slice(-5),
				];
			else if (r < 0.06 && messages.length > 2) messages = messages.slice(0, Math.floor(random() * messages.length));
			else if (r < 0.09 && messages.length > 0) {
				const at = Math.floor(random() * messages.length);
				messages[at] = { ...messages[at], timestamp: request } as Message;
			}
			const pending = messages.find((m) => m.role === "assistant" && m.stopReason === "pending") as
				| AssistantMessage
				| undefined;
			// A streaming reply grows in place.
			if (pending) pending.content.push({ type: "text", text: "z".repeat(40) });
			for (let n = Math.floor(random() * 4); n > 0; n--) messages.push(message(messages.length + request));
			const copy = [...messages];
			expect(estimateContextTokens(copy, "estimate-session"), `request ${request}`).toEqual(
				estimateContextTokens(copy),
			);
		}
	});
});
