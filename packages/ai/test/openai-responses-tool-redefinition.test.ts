import { describe, expect, it } from "vitest";
import { stream } from "../src/api/openai-responses.ts";
import type { AssistantMessage, Message, Model, Tool, TranscriptContext } from "../src/types.ts";

function makeModel(supportsMidConvoSystemMessages: boolean): Model<"openai-responses"> {
	return {
		id: "gpt-test",
		name: "gpt-test",
		api: "openai-responses",
		provider: "openai",
		baseUrl: "https://openai.test/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 8192,
		compat: {
			supportsOpenAIGrammarTools: true,
			supportsAdditionalTools: supportsMidConvoSystemMessages,
			supportsMidConvoSystemMessages,
		},
	};
}

function lookupTool(property: string, grammar: boolean): Tool {
	return {
		name: "lookup",
		description: "Look up",
		parameters: { type: "object", properties: { [property]: { type: "string" } }, required: [property] },
		...(grammar && { constrainedSampling: { type: "grammar", variants: { openai_regex: ".*" } } }),
	} as Tool;
}

function exchange(id: string, args: Record<string, string>, provider = "openai"): Message[] {
	const reply: AssistantMessage = {
		role: "assistant",
		content: [{ type: "toolCall", id, name: "lookup", arguments: args }],
		api: "openai-responses",
		provider,
		model: "gpt-test",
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
		{ role: "user", content: "Look up", timestamp: 1 },
		reply,
		{
			role: "toolResult",
			toolCallId: id,
			toolName: "lookup",
			content: [{ type: "text", text: "found" }],
			isError: false,
			timestamp: 3,
		},
	];
}

/** The tool items of the request built for `messages`. */
async function toolItems(model: Model<"openai-responses">, messages: Message[]) {
	let input: Array<Record<string, unknown>> | undefined;
	const reply = await stream(model, { messages } as TranscriptContext, {
		apiKey: "test",
		onPayload: (payload) => {
			input = (payload as { input: Array<Record<string, unknown>> }).input;
			throw new Error("payload built");
		},
	}).result();
	expect(reply.errorMessage).toContain("payload built");
	return input
		?.filter((item) => typeof item.call_id === "string")
		.map(({ type, call_id, arguments: args, input: text }) => ({ type, call_id, sent: args ?? text }));
}

describe.each([true, false])("Responses replay of a redefined tool (system messages in place: %s)", (inPlace) => {
	const model = makeModel(inPlace);
	const declare = (tool: Tool, timestamp: number): Message => ({
		role: "system",
		content: "",
		timestamp,
		toolsAdded: [tool],
		...(timestamp > 0 && { toolsRemoved: [{ name: tool.name }] }),
	});

	it("sends a call made before the tool took grammar input with its JSON arguments", async () => {
		const items = await toolItems(model, [
			declare(lookupTool("path", false), 0),
			...exchange("call_a|fc_a", { path: "foo" }),
			// A call from another provider, whose id is renamed for the request.
			...exchange("call_b|item.b", { path: "bar" }, "github-copilot"),
			declare(lookupTool("query", true), 4),
			...exchange("call_c|ctc_c", { query: "baz" }),
		]);

		expect(items).toEqual([
			{ type: "function_call", call_id: "call_a", sent: '{"path":"foo"}' },
			{ type: "function_call_output", call_id: "call_a", sent: undefined },
			{ type: "function_call", call_id: "call_b", sent: '{"path":"bar"}' },
			{ type: "function_call_output", call_id: "call_b", sent: undefined },
			{ type: "custom_tool_call", call_id: "call_c", sent: "baz" },
			{ type: "custom_tool_call_output", call_id: "call_c", sent: undefined },
		]);
	});

	it("sends a call made with another grammar input under that input", async () => {
		const items = await toolItems(model, [
			declare(lookupTool("path", true), 0),
			...exchange("call_a|ctc_a", { path: "foo" }),
			declare(lookupTool("query", true), 4),
			{ role: "user", content: "Again", timestamp: 5 },
		]);

		expect(items).toEqual([
			{ type: "custom_tool_call", call_id: "call_a", sent: "foo" },
			{ type: "custom_tool_call_output", call_id: "call_a", sent: undefined },
		]);
	});
});
