import type { AssistantMessage, ImageContent, Message, TextContent, TranscriptContext, Usage } from "../types.ts";
import { getSystemMessageText } from "./text.ts";

export interface ContextUsageEstimate {
	/** Estimated total context tokens. */
	tokens: number;
	/** Tokens reported by the most recent applicable assistant usage block. */
	usageTokens: number;
	/** Estimated tokens after the most recent applicable assistant usage block. */
	trailingTokens: number;
	/** Index of the applicable message that provided usage, or null when none exists. */
	lastUsageIndex: number | null;
}

export const CHARS_PER_TOKEN = 3.5;
const ESTIMATED_IMAGE_CHARS = 4800;

export function calculateContextTokens(usage: Usage): number {
	return usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

function safeJsonStringify(value: unknown): string {
	try {
		return JSON.stringify(value) ?? "undefined";
	} catch {
		return "[unserializable]";
	}
}

function estimateTextAndImageContentChars(content: string | Array<TextContent | ImageContent>): number {
	if (typeof content === "string") return content.length;

	let chars = 0;
	for (const block of content) chars += block.type === "text" ? block.text.length : ESTIMATED_IMAGE_CHARS;
	return chars;
}

export function estimateTextTokens(text: string): number {
	return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function estimateTextAndImageContentTokens(content: string | Array<TextContent | ImageContent>): number {
	return Math.ceil(estimateTextAndImageContentChars(content) / CHARS_PER_TOKEN);
}

export function estimateMessageTokens(message: Message): number {
	let chars = 0;

	if (message.role === "system") {
		return (
			estimateTextTokens(getSystemMessageText(message)) +
			estimateToolsTokens(message.toolsAdded) +
			estimateToolsTokens(message.toolsRemoved)
		);
	}
	if (message.role === "user") return estimateTextAndImageContentTokens(message.content);
	if (message.role === "toolResult") return estimateTextAndImageContentTokens(message.content);

	for (const block of message.content) {
		if (block.type === "text") {
			chars += block.text.length;
		} else if (block.type === "thinking") {
			chars += block.thinking.length;
		} else {
			chars += block.name.length + safeJsonStringify(block.arguments).length;
		}
	}
	return Math.ceil(chars / CHARS_PER_TOKEN);
}

/**
 * Where an estimate stands after some messages: the newest timestamp among them, the latest assistant usage that
 * applies to its prefix, and the estimated tokens of the messages after that usage (of all of them without one).
 */
interface UsageScan {
	latest: number;
	usage: { usage: Usage; index: number } | undefined;
	trailing: number;
}

/** A session's scan of the messages of its previous estimate, a copy of them, for the next one to continue. */
interface SessionScan extends UsageScan {
	messages: readonly Message[];
}

/** Sessions whose last scan is kept, least recently used first. */
const MAX_SCANS = 128;
const scans = new Map<string, SessionScan>();

/**
 * Drops the kept scan of one session, or of every session without an id. simple-options.ts, the module that estimates
 * with a session, registers it as a session cleanup (this module stays out of session-resources.ts: it is in small
 * entry points).
 */
export function forgetContextEstimates(sessionId?: string): void {
	if (sessionId === undefined) scans.clear();
	else scans.delete(sessionId);
}

/** Continues `scan` over `messages` from `start` to `end` (in place). */
function scanMessages(scan: UsageScan, messages: readonly Message[], start: number, end: number): void {
	const usageBefore = scan.usage;
	for (let i = start; i < end; i++) {
		const message = messages[i];
		if (message.role === "assistant") {
			const assistant = message as AssistantMessage;
			// A newer prefix message was inserted after this response (for example, a
			// compaction summary), so its usage cannot describe the current prefix.
			const usageAppliesToPrefix = assistant.timestamp >= scan.latest;
			if (
				usageAppliesToPrefix &&
				assistant.stopReason !== "aborted" &&
				assistant.stopReason !== "error" &&
				calculateContextTokens(assistant.usage) > 0
			) {
				scan.usage = { usage: assistant.usage, index: i };
			}
		}
		// A message without a timestamp (for example one an extension built) must not turn the anchor into NaN, which
		// discards every usage after it (upstream #12626). (Compared in place, without Number.isFinite and Math.max:
		// this runs for every message of every request.)
		const timestamp: unknown = message.timestamp;
		if (typeof timestamp === "number" && timestamp > scan.latest && timestamp !== Number.POSITIVE_INFINITY) {
			scan.latest = timestamp;
		}
	}
	// Only the messages after the usage are estimated.
	let from = start;
	if (scan.usage !== usageBefore && scan.usage) {
		scan.trailing = 0;
		from = scan.usage.index + 1;
	}
	for (let i = from; i < end; i++) scan.trailing += estimateMessageTokens(messages[i]);
}

/**
 * Estimates the context's tokens: the latest assistant usage that applies to the messages before it, plus an estimate
 * of the messages after it (of all of them without one).
 *
 * With `session`, the caller says its messages are never changed in place (as for request-cache.ts): the estimate
 * continues the session's previous one over the messages that follow the same objects it covered, so a request of a
 * long session costs what its new messages cost. A reply still streaming (stop reason "pending") changes in place:
 * the kept scan ends before it.
 */
export function estimateContextTokens(
	context: TranscriptContext | readonly Message[],
	session?: string,
): ContextUsageEstimate {
	const messages = "messages" in context ? context.messages : context;
	const scan: UsageScan = { latest: Number.NEGATIVE_INFINITY, usage: undefined, trailing: 0 };
	let start = 0;
	const previous = session === undefined ? undefined : scans.get(session);
	if (previous && previous.messages.length <= messages.length) {
		const covered = previous.messages;
		let same = 0;
		while (same < covered.length && covered[same] === messages[same]) same++;
		if (same === covered.length) {
			start = same;
			scan.latest = previous.latest;
			scan.usage = previous.usage;
			scan.trailing = previous.trailing;
		}
	}
	if (session !== undefined) {
		let settled = start;
		while (settled < messages.length && (messages[settled] as { stopReason?: unknown }).stopReason !== "pending")
			settled++;
		scanMessages(scan, messages, start, settled);
		let storedMessages: Message[];
		if (previous && start === previous.messages.length) {
			storedMessages = previous.messages as Message[];
			for (let i = start; i < settled; i++) storedMessages.push(messages[i]!);
		} else {
			storedMessages = messages.slice(0, settled);
		}
		scans.delete(session);
		if (scans.size >= MAX_SCANS) scans.delete(scans.keys().next().value!);
		scans.set(session, { ...scan, messages: storedMessages });
		start = settled;
	}
	scanMessages(scan, messages, start, messages.length);
	if (scan.usage) {
		const usageTokens = calculateContextTokens(scan.usage.usage);
		return {
			tokens: usageTokens + scan.trailing,
			usageTokens,
			trailingTokens: scan.trailing,
			lastUsageIndex: scan.usage.index,
		};
	}
	return { tokens: scan.trailing, usageTokens: 0, trailingTokens: scan.trailing, lastUsageIndex: null };
}

function estimateToolsTokens(tools: readonly unknown[] | undefined): number {
	if (!tools || tools.length === 0) return 0;
	return estimateTextTokens(safeJsonStringify(tools));
}
