import type { Usage } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "../core/agent-session.ts";

type WithoutPartial<T> = T extends { partial: unknown } ? Omit<T, "partial"> : T;

type ToJsonAssistantMessageEvent<T> = T extends { type: "toolcall_start"; partial: unknown }
	? WithoutPartial<T> & { id: string; toolName: string }
	: WithoutPartial<T>;

type MessageUpdateEvent = Extract<AgentSessionEvent, { type: "message_update" }>;
type JsonMessageUpdateEvent = {
	type: "message_update";
	usage: Usage;
	assistantMessageEvent: ToJsonAssistantMessageEvent<MessageUpdateEvent["assistantMessageEvent"]>;
};

/** Session event shape emitted by the JSON and RPC stdout protocols. */
export type JsonAgentSessionEvent = Exclude<AgentSessionEvent, { type: "message_update" }> | JsonMessageUpdateEvent;

function toJsonAssistantMessageEvent(
	event: MessageUpdateEvent["assistantMessageEvent"],
): JsonMessageUpdateEvent["assistantMessageEvent"] {
	switch (event.type) {
		case "text_delta":
			return { type: "text_delta", contentIndex: event.contentIndex, delta: event.delta };
		case "thinking_delta":
			return { type: "thinking_delta", contentIndex: event.contentIndex, delta: event.delta };
		case "toolcall_delta":
			return { type: "toolcall_delta", contentIndex: event.contentIndex, delta: event.delta };
		case "text_start":
			return { type: "text_start", contentIndex: event.contentIndex };
		case "text_end":
			return { type: "text_end", contentIndex: event.contentIndex, content: event.content };
		case "thinking_start":
			return { type: "thinking_start", contentIndex: event.contentIndex };
		case "thinking_end":
			return { type: "thinking_end", contentIndex: event.contentIndex, content: event.content };
		case "toolcall_start": {
			const toolCall = event.partial.content[event.contentIndex];
			if (toolCall?.type !== "toolCall") {
				throw new Error(`toolcall_start content at index ${event.contentIndex} is not a tool call`);
			}
			return { type: "toolcall_start", contentIndex: event.contentIndex, id: toolCall.id, toolName: toolCall.name };
		}
		case "toolcall_end":
			return { type: "toolcall_end", contentIndex: event.contentIndex, toolCall: event.toolCall };
		case "start":
			return { type: "start" };
		default: {
			if (!("partial" in event)) {
				return event;
			}
			const { partial: _partial, ...deltaEvent } = event;
			return deltaEvent;
		}
	}
}

/**
 * Remove cumulative assistant snapshots from streaming wire events.
 * `message_start` provides the initial message, deltas build it, and
 * `message_end` provides the final authoritative message. Cumulative usage,
 * tool-call ids, and tool names remain available because their size is constant.
 */
export function toJsonEvent(event: MessageUpdateEvent): JsonMessageUpdateEvent;
export function toJsonEvent(event: AgentSessionEvent): JsonAgentSessionEvent;
export function toJsonEvent(event: AgentSessionEvent): JsonAgentSessionEvent {
	if (event.type !== "message_update") {
		if (
			(event.type === "tool_execution_end" || event.type === "tool_execution_update") &&
			"result" in event &&
			event.result &&
			typeof event.result === "object" &&
			"structuredContent" in event.result
		) {
			const { structuredContent: _structuredContent, ...result } = event.result as Record<string, unknown>;
			return { ...event, result } as JsonAgentSessionEvent;
		}
		if (
			event.type === "tool_execution_update" &&
			event.partialResult &&
			typeof event.partialResult === "object" &&
			"structuredContent" in event.partialResult
		) {
			const { structuredContent: _structuredContent, ...partialResult } = event.partialResult as Record<
				string,
				unknown
			>;
			return { ...event, partialResult } as JsonAgentSessionEvent;
		}
		return event;
	}
	if (event.message.role !== "assistant") {
		throw new Error("message_update message is not an assistant message");
	}

	return {
		type: "message_update",
		usage: event.message.usage,
		assistantMessageEvent: toJsonAssistantMessageEvent(event.assistantMessageEvent),
	};
}

/**
 * Creates a reusable JSONL event serializer that caches stringified assistant `usage` across consecutive
 * `text_delta`, `thinking_delta`, and `toolcall_delta` events to avoid repeated wrapper allocations and
 * 11-field `usage` serialization on every streamed token.
 */
export function createJsonEventLineSerializer(): (event: AgentSessionEvent) => string {
	let lastUsageObj: Usage | undefined;
	let lastUsageInput = -1;
	let lastUsageOutput = -1;
	let lastUsageCacheRead = -1;
	let lastUsageCacheWrite = -1;
	let lastUsageTotalTokens = -1;
	let lastUsageCostTotal = -1;
	let lastUsageJson = "";

	return (event: AgentSessionEvent): string => {
		if (event.type === "message_update") {
			const ame = event.assistantMessageEvent;
			const type = ame.type;
			if (
				(type === "text_delta" || type === "thinking_delta" || type === "toolcall_delta") &&
				event.message.role === "assistant"
			) {
				const usage = event.message.usage;
				if (
					usage !== lastUsageObj ||
					usage.input !== lastUsageInput ||
					usage.output !== lastUsageOutput ||
					usage.cacheRead !== lastUsageCacheRead ||
					usage.cacheWrite !== lastUsageCacheWrite ||
					usage.totalTokens !== lastUsageTotalTokens ||
					usage.cost.total !== lastUsageCostTotal
				) {
					lastUsageObj = usage;
					lastUsageInput = usage.input;
					lastUsageOutput = usage.output;
					lastUsageCacheRead = usage.cacheRead;
					lastUsageCacheWrite = usage.cacheWrite;
					lastUsageTotalTokens = usage.totalTokens;
					lastUsageCostTotal = usage.cost.total;
					lastUsageJson = JSON.stringify(usage);
				}
				return `{"type":"message_update","usage":${lastUsageJson},"assistantMessageEvent":{"type":"${type}","contentIndex":${ame.contentIndex},"delta":${JSON.stringify(ame.delta)}}}\n`;
			}
		}
		return `${JSON.stringify(toJsonEvent(event))}\n`;
	};
}
