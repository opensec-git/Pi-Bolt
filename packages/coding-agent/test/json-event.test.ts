import { describe, expect, it } from "vitest";
import type { AgentSessionEvent } from "../src/core/agent-session.ts";
import { toJsonEvent } from "../src/modes/json-event.ts";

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
