/**
 * Custom message types and transformers for the coding agent.
 *
 * Extends the base AgentMessage type with coding-agent specific message types,
 * and provides a transformer to convert them to LLM-compatible messages.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, Message, TextContent } from "@earendil-works/pi-ai";

export const COMPACTION_SUMMARY_PREFIX = `The conversation history before this point was compacted into the following summary:

<summary>
`;

export const COMPACTION_SUMMARY_SUFFIX = `
</summary>`;

export const BRANCH_SUMMARY_PREFIX = `The following is a summary of a branch that this conversation came back from:

<summary>
`;

export const BRANCH_SUMMARY_SUFFIX = `</summary>`;

/**
 * Message type for bash executions via the ! command.
 */
export interface BashExecutionMessage {
	role: "bashExecution";
	command: string;
	output: string;
	exitCode: number | undefined;
	cancelled: boolean;
	truncated: boolean;
	fullOutputPath?: string;
	/** Why the full output could not be saved, when it was truncated. */
	fullOutputError?: string;
	timestamp: number;
	/** If true, this message is excluded from LLM context (!! prefix) */
	excludeFromContext?: boolean;
}

/**
 * Message type for extension-injected messages via sendMessage().
 * These are custom messages that extensions can inject into the conversation.
 */
export interface CustomMessage<T = unknown> {
	role: "custom";
	customType: string;
	content: string | (TextContent | ImageContent)[];
	display: boolean;
	details?: T;
	timestamp: number;
}

export interface BranchSummaryMessage {
	role: "branchSummary";
	summary: string;
	fromId: string | null;
	timestamp: number;
}

export interface CompactionSummaryMessage {
	role: "compactionSummary";
	summary: string;
	tokensBefore: number;
	timestamp: number;
}

// Extend CustomAgentMessages via declaration merging
declare module "@earendil-works/pi-agent-core" {
	interface CustomAgentMessages {
		bashExecution: BashExecutionMessage;
		custom: CustomMessage;
		branchSummary: BranchSummaryMessage;
		compactionSummary: CompactionSummaryMessage;
	}
}

/**
 * Convert a BashExecutionMessage to user message text for LLM context.
 */
export function bashExecutionToText(msg: BashExecutionMessage): string {
	let text = `Ran \`${msg.command}\`\n`;
	if (msg.output) {
		text += `\`\`\`\n${msg.output}\n\`\`\``;
	} else {
		text += "(no output)";
	}
	if (msg.cancelled) {
		text += "\n\n(command cancelled)";
	} else if (msg.exitCode !== null && msg.exitCode !== undefined && msg.exitCode !== 0) {
		text += `\n\nCommand exited with code ${msg.exitCode}`;
	}
	if (msg.truncated) {
		text += `\n\n[${bashTruncationNote(msg)}]`;
	}
	return text;
}

/** What a truncated bash execution says about its full output: where it is, or why it could not be saved. */
export function bashTruncationNote(msg: Pick<BashExecutionMessage, "fullOutputPath" | "fullOutputError">): string {
	if (msg.fullOutputPath) return `Output truncated. Full output: ${msg.fullOutputPath}`;
	if (msg.fullOutputError) return `Output truncated. Could not save the full output: ${msg.fullOutputError}`;
	return "Output truncated";
}

export function createBranchSummaryMessage(summary: string, fromId: string, timestamp: string): BranchSummaryMessage {
	return {
		role: "branchSummary",
		summary,
		fromId,
		timestamp: new Date(timestamp).getTime(),
	};
}

export function createCompactionSummaryMessage(
	summary: string,
	tokensBefore: number,
	timestamp: string,
): CompactionSummaryMessage {
	return {
		role: "compactionSummary",
		summary: summary,
		tokensBefore,
		timestamp: new Date(timestamp).getTime(),
	};
}

/** Convert CustomMessageEntry to AgentMessage format */
export function createCustomMessage(
	customType: string,
	content: string | (TextContent | ImageContent)[],
	display: boolean,
	details: unknown | undefined,
	timestamp: string,
): CustomMessage {
	return {
		role: "custom",
		customType,
		content,
		display,
		details,
		timestamp: new Date(timestamp).getTime(),
	};
}

type ConvertedMemo =
	| {
			role: "bashExecution";
			command: string;
			output: string;
			exitCode: number | undefined;
			cancelled: boolean;
			truncated: boolean;
			fullOutputPath: string | undefined;
			timestamp: number;
			message: Message;
	  }
	| { role: "custom"; content: string | (TextContent | ImageContent)[]; timestamp: number; message: Message }
	| { role: "branchSummary" | "compactionSummary"; summary: string; timestamp: number; message: Message };

const convertedMessageCache = new WeakMap<AgentMessage, ConvertedMemo>();

/**
 * Transform AgentMessages (including custom types) to LLM-compatible Messages.
 *
 * This is used by:
 * - Agent's transormToLlm option (for prompt calls and queued messages)
 * - Compaction's generateSummary (for summarization)
 * - Custom extensions and tools
 */
const allLlmRolesCache = new WeakMap<
	readonly AgentMessage[],
	{ len: number; first: AgentMessage | undefined; last: AgentMessage | undefined; allLlm: boolean }
>();

export function convertToLlm(messages: AgentMessage[]): Message[] {
	// Fast path: standard LLM roles need no conversion or array copying.
	const len = messages.length;
	const cached = allLlmRolesCache.get(messages);
	let start = 0;
	let needsConversion = false;
	if (
		cached !== undefined &&
		len >= cached.len &&
		(cached.len === 0 || (messages[0] === cached.first && messages[cached.len - 1] === cached.last))
	) {
		if (!cached.allLlm) {
			needsConversion = true;
			start = len;
		} else {
			start = cached.len;
		}
	}
	for (let i = start; i < len; i++) {
		const role = messages[i]!.role;
		if (role !== "system" && role !== "user" && role !== "assistant" && role !== "toolResult") {
			needsConversion = true;
			break;
		}
	}
	if (cached !== undefined && start > 0) {
		cached.len = len;
		cached.first = len > 0 ? messages[0] : undefined;
		cached.last = len > 0 ? messages[len - 1] : undefined;
		cached.allLlm = !needsConversion;
	} else {
		allLlmRolesCache.set(messages, {
			len,
			first: len > 0 ? messages[0] : undefined,
			last: len > 0 ? messages[len - 1] : undefined,
			allLlm: !needsConversion,
		});
	}
	if (!needsConversion) return messages as Message[];

	const result: Message[] = [];
	for (let i = 0; i < messages.length; i++) {
		const m = messages[i]!;
		switch (m.role) {
			case "bashExecution": {
				// Skip messages excluded from context (!! prefix)
				if (m.excludeFromContext) continue;
				const cached = convertedMessageCache.get(m);
				if (
					cached?.role === "bashExecution" &&
					cached.command === m.command &&
					cached.output === m.output &&
					cached.exitCode === m.exitCode &&
					cached.cancelled === m.cancelled &&
					cached.truncated === m.truncated &&
					cached.fullOutputPath === m.fullOutputPath &&
					cached.timestamp === m.timestamp
				) {
					result.push(cached.message);
					continue;
				}
				const message: Message = {
					role: "user",
					content: [{ type: "text", text: bashExecutionToText(m) }],
					timestamp: m.timestamp,
				};
				convertedMessageCache.set(m, {
					role: "bashExecution",
					command: m.command,
					output: m.output,
					exitCode: m.exitCode,
					cancelled: m.cancelled,
					truncated: m.truncated,
					fullOutputPath: m.fullOutputPath,
					timestamp: m.timestamp,
					message,
				});
				result.push(message);
				break;
			}
			case "custom": {
				const cached = convertedMessageCache.get(m);
				if (cached?.role === "custom" && cached.content === m.content && cached.timestamp === m.timestamp) {
					result.push(cached.message);
					continue;
				}
				const content = typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : m.content;
				const message: Message = {
					role: "user",
					content,
					timestamp: m.timestamp,
				};
				convertedMessageCache.set(m, {
					role: "custom",
					content: m.content,
					timestamp: m.timestamp,
					message,
				});
				result.push(message);
				break;
			}
			case "branchSummary": {
				const cached = convertedMessageCache.get(m);
				if (cached?.role === "branchSummary" && cached.summary === m.summary && cached.timestamp === m.timestamp) {
					result.push(cached.message);
					continue;
				}
				const message: Message = {
					role: "user",
					content: [{ type: "text", text: BRANCH_SUMMARY_PREFIX + m.summary + BRANCH_SUMMARY_SUFFIX }],
					timestamp: m.timestamp,
				};
				convertedMessageCache.set(m, {
					role: "branchSummary",
					summary: m.summary,
					timestamp: m.timestamp,
					message,
				});
				result.push(message);
				break;
			}
			case "compactionSummary": {
				const cached = convertedMessageCache.get(m);
				if (
					cached?.role === "compactionSummary" &&
					cached.summary === m.summary &&
					cached.timestamp === m.timestamp
				) {
					result.push(cached.message);
					continue;
				}
				const message: Message = {
					role: "user",
					content: [{ type: "text", text: COMPACTION_SUMMARY_PREFIX + m.summary + COMPACTION_SUMMARY_SUFFIX }],
					timestamp: m.timestamp,
				};
				convertedMessageCache.set(m, {
					role: "compactionSummary",
					summary: m.summary,
					timestamp: m.timestamp,
					message,
				});
				result.push(message);
				break;
			}
			case "system":
			case "user":
			case "assistant":
			case "toolResult":
				result.push(m);
				break;
			default: {
				const _exhaustiveCheck: never = m;
				void _exhaustiveCheck;
				break;
			}
		}
	}
	return result;
}
