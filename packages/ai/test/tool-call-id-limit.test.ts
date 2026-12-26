import { describe, expect, it } from "vitest";
import { convertMessages as convertGoogleMessages } from "../src/api/google-shared.ts";
import { convertResponsesMessages } from "../src/api/openai-responses-shared.ts";
import { limitToolCallId } from "../src/api/transform-messages.ts";
import { normalizeContext } from "../src/compat.ts";
import type { AssistantMessage, Message, Model } from "../src/types.ts";

const TOOL = "mcp_project_management_api_search_ticket_attachments_by_project";

function history(ids: string[], answered: number): Message[] {
	const reply: AssistantMessage = {
		role: "assistant",
		content: ids.map((id) => ({ type: "toolCall", id, name: TOOL, arguments: { id } })),
		api: "google-generative-ai",
		provider: "google",
		model: "gemini-2.5-flash",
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
	};
	return [
		{ role: "user", content: "Search", timestamp: 1 },
		reply,
		...ids.slice(0, answered).map(
			(id): Message => ({
				role: "toolResult",
				toolCallId: id,
				toolName: TOOL,
				content: [{ type: "text", text: `result of ${id}` }],
				isError: false,
				timestamp: 3,
			}),
		),
	];
}

function responsesIds(ids: string[], answered = ids.length) {
	const model = {
		id: "gpt-test",
		api: "openai-responses",
		provider: "openai",
		input: ["text"],
	} as Model<"openai-responses">;
	const items = convertResponsesMessages(
		model,
		normalizeContext({ messages: history(ids, answered) }),
		new Set(["openai"]),
	);
	return {
		calls: items.flatMap((item) => (item.type === "function_call" ? [item.call_id] : [])),
		results: items.flatMap((item) =>
			item.type === "function_call_output" ? [{ id: item.call_id, output: item.output }] : [],
		),
	};
}

describe("tool call ids normalized for another API", () => {
	const long = [`${TOOL}_1798100970183_1`, `${TOOL}_1798100970183_2`];

	it("keeps ids within the limit as they are", () => {
		const id = "a".repeat(64);
		expect(limitToolCallId(id, id, 64)).toBe(id);
		expect(responsesIds(["read_1798100970183_1", id]).calls).toEqual(["read_1798100970183_1", id]);
	});

	// Codex rejects trailing underscores (#1022).
	it.each([
		["read_1", "read:1", "read/1"],
		["read", "read_", "read__"],
	])("keeps %s distinct from %s and %s after normalization", (first, second, third) => {
		const ids = [first, second, third];
		const { calls, results } = responsesIds(ids, 2);
		expect(calls[0]).toBe(first);
		expect(new Set(calls).size).toBe(ids.length);
		for (const id of calls) expect(id).toMatch(/^[a-zA-Z0-9_-]{0,63}[a-zA-Z0-9-]$/);
		expect(responsesIds([second]).calls).toEqual([calls[1]]);
		expect(results).toEqual([
			{ id: calls[0], output: `result of ${first}` },
			{ id: calls[1], output: `result of ${second}` },
			{ id: calls[2], output: "No result provided" },
		]);
	});

	it("replays reordered results against the right Gemini calls after replacing punctuation", () => {
		const ids = ["read_1", "read:1", "read/1"];
		const [user, reply, first, second] = history(ids, 2);
		const google = convertGoogleMessages(
			{
				id: "gemini-3-pro",
				api: "google-vertex",
				provider: "google-vertex",
				input: ["text"],
			} as Model<"google-vertex">,
			normalizeContext({ messages: [user, reply, second, first] }),
		);
		const calls = google[1].parts?.map((part) => part.functionCall?.id) ?? [];
		expect(calls[0]).toBe(ids[0]);
		expect(new Set(calls).size).toBe(ids.length);
		expect(google[2].parts?.map((part) => part.functionResponse?.id)).toEqual([calls[1], calls[0], calls[2]]);
		expect(google[2].parts?.[2]?.functionResponse?.response).toEqual({ error: "No result provided" });
	});

	it("keeps cut ids different, within the limit and the same in every request", () => {
		const { calls, results } = responsesIds(long);
		expect(new Set(calls).size).toBe(2);
		for (const id of calls) expect(id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
		expect(results.map((result) => result.id)).toEqual(calls);
		// A later request, whose history differs, cuts the id the same way.
		expect(responsesIds([long[1]!]).calls).toEqual([calls[1]]);
	});

	it("fills in the missing result of a cut id", () => {
		const { calls, results } = responsesIds(long, 1);
		expect(results).toEqual([
			{ id: calls[0], output: `result of ${long[0]}` },
			{ id: calls[1], output: "No result provided" },
		]);
	});

	it("keeps cut ids different for the other converters", () => {
		const context = normalizeContext({ messages: history(long, 2) });
		const google = convertGoogleMessages(
			{
				id: "gemini-3-pro",
				api: "google-generative-ai",
				provider: "google",
				input: ["text"],
			} as Model<"google-generative-ai">,
			context,
		);
		const googleIds = google[1]?.parts?.map((part) => part.functionCall?.id);
		expect(new Set(googleIds).size).toBe(2);
		expect(google[2]?.parts?.map((part) => part.functionResponse?.id)).toEqual(googleIds);
	});
});
