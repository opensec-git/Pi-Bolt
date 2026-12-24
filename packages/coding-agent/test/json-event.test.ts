import { describe, expect, it } from "vitest";
import type { AgentSessionEvent } from "../src/core/agent-session.ts";
import { createJsonEventLineSerializer, toJsonEvent } from "../src/modes/json-event.ts";

describe("toJsonEvent", () => {
	it("preserves structuredContent on tool_execution_end and tool_execution_update events", () => {
		const structured = { rows: [{ id: 1, name: "alpha" }], total: 1 };
		const endEvent = {
			type: "tool_execution_end",
			toolCallId: "tc-1",
			toolName: "mcp_query",
			result: {
				content: [{ type: "text", text: "truncated preview" }],
				details: {},
				structuredContent: structured,
			},
			isError: false,
		} as unknown as AgentSessionEvent;

		const updateEvent = {
			type: "tool_execution_update",
			toolCallId: "tc-1",
			toolName: "mcp_query",
			args: {},
			partialResult: {
				content: [{ type: "text", text: "partial" }],
				details: {},
				structuredContent: structured,
			},
		} as unknown as AgentSessionEvent;

		const jsonEnd = toJsonEvent(endEvent) as { result?: { structuredContent?: unknown } };
		const jsonUpdate = toJsonEvent(updateEvent) as { partialResult?: { structuredContent?: unknown } };

		expect(jsonEnd.result?.structuredContent).toEqual(structured);
		expect(jsonUpdate.partialResult?.structuredContent).toEqual(structured);
	});
});

describe("createJsonEventLineSerializer", () => {
	const usage = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3 };
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
	// Extensions register providers in JavaScript: a streamed reply may lack its usage, the usage its cost, a delta its index.
	it.each([
		["complete", { ...usage, cost }, { contentIndex: 0, delta: "a" }],
		["no usage", undefined, { contentIndex: 0, delta: "a" }],
		["null usage", null, { contentIndex: 0, delta: "a" }],
		["no cost", usage, { contentIndex: 0, delta: "a" }],
		["no contentIndex", { ...usage, cost }, { delta: "a" }],
		["no delta", { ...usage, cost }, { contentIndex: 0 }],
	])("writes a delta as toJsonEvent gives it: %s", (_name, messageUsage, delta) => {
		const message = { role: "assistant", content: [{ type: "text", text: "a" }], usage: messageUsage };
		for (const type of ["text_delta", "thinking_delta", "toolcall_delta"]) {
			const event = {
				type: "message_update",
				message,
				assistantMessageEvent: { type, ...delta, partial: message },
			} as unknown as AgentSessionEvent;
			const line = createJsonEventLineSerializer()(event);
			expect(line.endsWith("\n")).toBe(true);
			expect(JSON.parse(line)).toEqual(JSON.parse(JSON.stringify(toJsonEvent(event))));
		}
	});
});
