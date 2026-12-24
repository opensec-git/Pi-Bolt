import type { Api, Context, Message, Model, SystemMessage, Tool, ToolReference, TranscriptContext } from "../types.ts";
import { contentText, getSystemMessageText } from "./text.ts";

export type { TranscriptContext } from "../types.ts";

/**
 * Build the leading system message for a prompt and tool set. Returns undefined when
 * both are empty, so an empty transcript stays empty.
 */
export function createInitialSystemMessage(
	systemPrompt: string | undefined,
	tools: Tool[] | undefined,
): SystemMessage | undefined {
	const hasSystemPrompt = systemPrompt !== undefined && systemPrompt.length > 0;
	const hasTools = tools !== undefined && tools.length > 0;
	if (!hasSystemPrompt && !hasTools) return undefined;
	return {
		role: "system",
		content: systemPrompt ?? "",
		...(hasTools ? { toolsAdded: tools } : {}),
		timestamp: 0,
	};
}

/**
 * Fold `Context.systemPrompt` and `Context.tools` into a leading system message.
 * This is the only entry point that produces a {@link TranscriptContext}; every
 * provider-facing function expects the result.
 */
export function normalizeContext(context: Context): TranscriptContext {
	const initialMessage = createInitialSystemMessage(context.systemPrompt, context.tools);
	const messages = initialMessage ? [initialMessage, ...context.messages] : context.messages;
	return { messages } as TranscriptContext;
}

/**
 * Any message list. The replay helpers only read entries whose role is `"system"`, so
 * agent transcripts that carry custom message roles can be passed without filtering.
 */
export type TranscriptMessages = readonly { role: string }[];

function isSystemMessage(message: { role: string }): message is SystemMessage {
	return message.role === "system";
}

/** Return the leading system message, if the transcript starts with one. */
export function getInitialSystemMessage(messages: TranscriptMessages): SystemMessage | undefined {
	const first = messages[0];
	return first && isSystemMessage(first) ? first : undefined;
}

/** Drop the leading system message for APIs that carry the prompt outside the message list. */
export function withoutInitialSystemMessage(messages: Message[]): Message[] {
	return getInitialSystemMessage(messages) ? messages.slice(1) : messages;
}

export interface TranscriptMeta {
	readonly length: number;
	readonly allStandardLlmRoles: boolean;
	readonly systemIndices: readonly number[];
	readonly hasDiagnostics: boolean;
	/**
	 * The list the metadata was computed from, which its owner only appends to. Copies of it can be edited by whoever
	 * holds them, so the metadata is used for a copy only while its messages are still the same objects in the same
	 * order. Without it, the caller promises that the array itself does not change.
	 */
	readonly source?: readonly unknown[];
}

const transcriptMetaMap = new WeakMap<readonly unknown[], TranscriptMeta>();

/** Attach exact precomputed transcript metadata to a message array. A copy that can be edited needs `meta.source`. */
export function setTranscriptMeta(messages: readonly unknown[], meta: TranscriptMeta): void {
	transcriptMetaMap.set(messages, meta);
}

/** Return exact metadata when `messages` still holds the recorded messages; undefined otherwise. */
export function getTranscriptMeta(messages: readonly unknown[]): TranscriptMeta | undefined {
	const meta = transcriptMetaMap.get(messages);
	if (meta === undefined || meta.length !== messages.length) return undefined;
	const source = meta.source;
	if (source !== undefined && source !== messages) {
		for (let i = 0; i < messages.length; i++) {
			if (messages[i] !== source[i]) return undefined;
		}
	}
	return meta;
}

/** Resolve the tools available after applying every transcript delta in order. */
export function getCurrentTools(messages: TranscriptMessages): Tool[] {
	const tools = new Map<string, Tool>();
	const meta = getTranscriptMeta(messages);
	if (meta !== undefined) {
		const idxs = meta.systemIndices;
		for (let k = 0; k < idxs.length; k++) {
			const message = messages[idxs[k]!] as SystemMessage;
			for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
			for (const tool of message.toolsAdded ?? []) tools.set(tool.name, tool);
		}
		return [...tools.values()];
	}
	for (const message of messages) {
		if (!isSystemMessage(message)) continue;
		for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
		for (const tool of message.toolsAdded ?? []) tools.set(tool.name, tool);
	}
	return [...tools.values()];
}

/** Replay system message section patches without scanning tools or content. */
export function getCurrentSystemSections(messages: TranscriptMessages): Record<string, string> {
	let sections: Record<string, string> | undefined;
	const meta = getTranscriptMeta(messages);
	if (meta !== undefined) {
		const idxs = meta.systemIndices;
		for (let k = 0; k < idxs.length; k++) {
			const message = messages[idxs[k]!] as SystemMessage;
			if (!message.sections) continue;
			const patch = message.sections;
			for (const name in patch) {
				if (!Object.hasOwn(patch, name)) continue;
				const value = patch[name];
				if (value === null) {
					if (sections) delete sections[name];
				} else if (value !== undefined) {
					if (!sections) sections = {};
					sections[name] = value;
				}
			}
		}
		return sections ?? {};
	}
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i];
		if (!isSystemMessage(message) || !message.sections) continue;
		const patch = message.sections;
		for (const name in patch) {
			if (!Object.hasOwn(patch, name)) continue;
			const value = patch[name];
			if (value === null) {
				if (sections) delete sections[name];
			} else if (value !== undefined) {
				if (!sections) sections = {};
				sections[name] = value;
			}
		}
	}
	return sections ?? {};
}

/**
 * Replay every system message into one leading system message holding the current
 * prompt and tools. Later `content` is appended to the base prompt, `sections` are
 * patched by name, and tools are resolved with {@link getCurrentTools}.
 */
export function getCurrentSystemMessage(messages: TranscriptMessages): SystemMessage | undefined {
	const content: string[] = [];
	const sections = new Map<string, string>();
	let timestamp: number | undefined;
	for (const message of messages) {
		if (!isSystemMessage(message)) continue;
		timestamp ??= message.timestamp;
		const text = contentText(message.content);
		if (text.length > 0) content.push(text);
		for (const [name, value] of Object.entries(message.sections ?? {})) {
			if (value === null) sections.delete(name);
			else sections.set(name, value);
		}
	}
	const tools = getCurrentTools(messages);
	if (timestamp === undefined && tools.length === 0) return undefined;
	return {
		role: "system",
		content: content.join("\n\n"),
		...(sections.size > 0 ? { sections: Object.fromEntries(sections) } : {}),
		...(tools.length > 0 ? { toolsAdded: tools } : {}),
		timestamp: timestamp ?? 0,
	};
}

/** Render the current system prompt text after replaying every system message. */
export function getCurrentSystemPrompt(messages: TranscriptMessages): string {
	const message = getCurrentSystemMessage(messages);
	return message ? getSystemMessageText(message) : "";
}

/** The message a sole system message was last replayed into: given again while it is the same, for caches keyed by it. */
const collapsedSingleSystem = new WeakMap<SystemMessage, SystemMessage>();

/** Whether two replayed messages (getCurrentSystemMessage()) say the same, with the same tool objects. */
function isSameReplay(a: SystemMessage, b: SystemMessage): boolean {
	if (a.content !== b.content || a.timestamp !== b.timestamp) return false;
	const toolsA = a.toolsAdded ?? [];
	const toolsB = b.toolsAdded ?? [];
	if (toolsA.length !== toolsB.length || toolsA.some((tool, index) => tool !== toolsB[index])) return false;
	const sectionsA = Object.entries(a.sections ?? {});
	const sectionsB = Object.entries(b.sections ?? {});
	return (
		sectionsA.length === sectionsB.length &&
		sectionsA.every(([name, value], index) => name === sectionsB[index]![0] && value === sectionsB[index]![1])
	);
}

function hasCleanSections(sections: Record<string, string | null> | undefined): boolean {
	if (sections === undefined) return true;
	let count = 0;
	for (const key in sections) {
		if (!Object.hasOwn(sections, key)) continue;
		const value = sections[key];
		if (value === null || value === undefined) return false;
		count++;
	}
	return count > 0;
}

function hasUniqueTools(tools: readonly Tool[] | undefined): boolean {
	if (!tools) return true;
	if (tools.length === 0) return false;
	for (let i = 0; i < tools.length; i++) {
		const name = tools[i]!.name;
		for (let j = 0; j < i; j++) {
			if (tools[j]!.name === name) return false;
		}
	}
	return true;
}

/**
 * Rebuild the transcript for APIs without mid-conversation system messages: the replayed
 * system message leads, and every later system message is dropped.
 */
export function collapseSystemMessages(context: TranscriptContext): TranscriptContext {
	const input = context.messages;
	const meta = getTranscriptMeta(input);
	let systemCount = 0;
	let firstSystemIndex = -1;
	if (meta !== undefined) {
		systemCount = meta.systemIndices.length;
		if (systemCount > 0) firstSystemIndex = meta.systemIndices[0]!;
	} else {
		for (let i = 0; i < input.length; i++) {
			if (input[i]!.role === "system") {
				if (firstSystemIndex === -1) firstSystemIndex = i;
				systemCount++;
			}
		}
	}
	if (systemCount === 0) return context;
	if (systemCount === 1 && firstSystemIndex === 0) {
		const sole = input[0] as SystemMessage;
		if (
			typeof sole.content === "string" &&
			sole.timestamp !== undefined &&
			!sole.toolsRemoved &&
			hasCleanSections(sole.sections) &&
			hasUniqueTools(sole.toolsAdded)
		) {
			return context;
		}
	}
	const system: SystemMessage[] = [];
	const nonSystemCount = input.length - systemCount;
	let head: SystemMessage | undefined;
	if (systemCount === 1) {
		const sole = input[firstSystemIndex] as SystemMessage;
		head = getCurrentSystemMessage([sole]);
		if (head) {
			// (Replayed every time: a caller may have changed the message in place.)
			const known = collapsedSingleSystem.get(sole);
			if (known !== undefined && isSameReplay(known, head)) head = known;
			else collapsedSingleSystem.set(sole, head);
		}
	} else {
		for (let i = firstSystemIndex; i < input.length; i++) {
			const message = input[i]!;
			if (message.role === "system") system.push(message as SystemMessage);
		}
		head = getCurrentSystemMessage(system);
	}
	const messages: TranscriptMessages[number][] = new Array(nonSystemCount + (head ? 1 : 0));
	let out = 0;
	if (head) messages[out++] = head;
	for (let i = 0; i < input.length; i++) {
		const message = input[i]!;
		if (message.role !== "system") messages[out++] = message;
	}
	return { messages } as TranscriptContext;
}

/** Keep later system messages in place when the model accepts them; otherwise collapse them. */
export function resolveTranscript(
	context: TranscriptContext,
	supportsMidConvoSystemMessages: boolean | undefined,
): TranscriptContext {
	return supportsMidConvoSystemMessages ? context : collapseSystemMessages(context);
}

/** Whether later system messages stay in place in requests to `model`; if not, only their net result is sent. */
export function keepsLaterSystemMessages(model: Model<Api>): boolean {
	// (The compat type of some APIs does not have the field: they never keep them.)
	const compat = model.compat as { supportsMidConvoSystemMessages?: boolean } | undefined;
	return compat?.supportsMidConvoSystemMessages === true;
}

/**
 * Characters of the sections and tool declarations that the system messages from `start` on replace or remove, in
 * earlier messages and in each other. {@link collapseSystemMessages} leaves this text out, so an estimate that adds the
 * messages from `start` on to a measured prefix subtracts it.
 */
export function countReplacedSystemChars(messages: TranscriptMessages, start: number): number {
	const sections = new Set<string>();
	const tools = new Set<string>();
	let chars = 0;
	// Newest first: what a message sets is replaced by any later message that sets the same name.
	for (let i = messages.length - 1; i >= start; i--) {
		const message = messages[i]!;
		if (!isSystemMessage(message)) continue;
		for (const [name, value] of Object.entries(message.sections ?? {})) {
			if (sections.has(name)) chars += value?.length ?? 0;
			sections.add(name);
		}
		for (const tool of message.toolsAdded ?? []) {
			if (tools.has(tool.name)) chars += JSON.stringify(tool).length;
			tools.add(tool.name);
		}
		for (const tool of message.toolsRemoved ?? []) tools.add(tool.name);
	}
	// Of the messages before `start`, only the newest declaration of each name was still in use.
	for (let i = start - 1; i >= 0 && sections.size + tools.size > 0; i--) {
		const message = messages[i]!;
		if (!isSystemMessage(message)) continue;
		for (const [name, value] of Object.entries(message.sections ?? {})) {
			if (sections.delete(name)) chars += value?.length ?? 0;
		}
		for (const tool of message.toolsAdded ?? []) {
			if (tools.delete(tool.name)) chars += JSON.stringify(tool).length;
		}
		for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
	}
	return chars;
}

/** Strip executable and display-only fields from a tool before transcript comparison or persistence. */
export function toToolDeclaration(tool: Tool): Tool {
	return {
		name: tool.name,
		description: tool.description,
		parameters: JSON.parse(JSON.stringify(tool.parameters)) as Tool["parameters"],
		...(tool.constrainedSampling === undefined ? {} : { constrainedSampling: tool.constrainedSampling }),
	};
}

/**
 * Whether two tools declare the same interface to the model.
 *
 * Both sides go through {@link toToolDeclaration} first: its JSON round-trip drops the
 * schema metadata keys (TypeBox's non-enumerable kind marks) and `undefined` fields that a structural comparison would see, and
 * builds both objects with the same key order, so comparing the serialized declarations
 * is exact. This avoids a deep-equal dependency in a browser-safe package.
 */
export function declarationsEqual(left: Tool, right: Tool): boolean {
	return JSON.stringify(toToolDeclaration(left)) === JSON.stringify(toToolDeclaration(right));
}

export interface ToolStateChanges {
	toolsAdded: Tool[];
	toolsRemoved: ToolReference[];
}

/** Compare two complete tool states. A changed definition is a removal followed by an addition. */
export function getToolStateChanges(previous: readonly Tool[], current: readonly Tool[]): ToolStateChanges {
	const previousTools = new Map(previous.map((tool) => [tool.name, tool]));
	const currentTools = new Map(current.map((tool) => [tool.name, tool]));
	return {
		toolsAdded: current
			.filter((tool) => {
				const previousTool = previousTools.get(tool.name);
				return previousTool === undefined || !declarationsEqual(previousTool, tool);
			})
			.map(toToolDeclaration),
		toolsRemoved: previous
			.filter((tool) => {
				const currentTool = currentTools.get(tool.name);
				return currentTool === undefined || !declarationsEqual(tool, currentTool);
			})
			.map((tool) => ({ name: tool.name })),
	};
}

/** Every definition referenced by transcript tool state, in first-declaration order. */
export function getDeclaredTools(messages: TranscriptMessages): Tool[] {
	const definitions = new Map<string, Tool>();
	for (const message of messages) {
		if (!isSystemMessage(message)) continue;
		for (const tool of message.toolsAdded ?? []) definitions.set(tool.name, tool);
	}
	return [...definitions.values()];
}

/**
 * Whether a tool name was declared twice with different definitions. A transport that can
 * only reference previously declared tools by name cannot replay such a history.
 *
 * @deprecated No built-in transport needs this anymore: Anthropic expresses redefinitions with
 * inline `tool_definition` blocks. Kept for API compatibility and will be removed in a future release.
 */
export function hasToolRedefinitions(messages: TranscriptMessages): boolean {
	const declared = new Map<string, Tool>();
	for (const message of messages) {
		if (!isSystemMessage(message)) continue;
		for (const tool of message.toolsAdded ?? []) {
			const previous = declared.get(tool.name);
			if (previous !== undefined && !declarationsEqual(previous, tool)) return true;
			declared.set(tool.name, tool);
		}
	}
	return false;
}

/** Whether tool history contains a removal or same-name redeclaration that an addition-only transport cannot replay. */
export function hasNonAdditiveToolChanges(messages: TranscriptMessages): boolean {
	return findLastNonAdditiveToolChange(messages.filter(isSystemMessage)) >= 0;
}

/** Index of the last system message with a removal or same-name redeclaration, or -1. */
function findLastNonAdditiveToolChange(systemMessages: readonly SystemMessage[]): number {
	// A name declared before counts as a redeclaration even after its removal: Kimi K3 ignores a
	// removed tool that a later tool message declares again (verified October 2026).
	const declared = new Set<string>();
	let last = -1;
	for (let index = 0; index < systemMessages.length; index++) {
		const message = systemMessages[index];
		if ((message.toolsRemoved?.length ?? 0) > 0) last = index;
		for (const tool of message.toolsAdded ?? []) {
			if (declared.has(tool.name)) last = index;
			declared.add(tool.name);
		}
	}
	return last;
}

/**
 * How a transport can express tool changes after the first request.
 *
 * - `"none"`: only the top-level tool list exists; it always holds the current tools.
 * - `"additions"`: tools can be added at a later message, but not removed or redefined.
 * - `"changes"`: every tool, including the initial ones, is declared in place, and a later
 *   declaration under the same name replaces the earlier one. Removals are not expressible on
 *   the wire, so the transport announces them as text and the removed tools stay declared.
 */
export type TranscriptToolSupport = "none" | "additions" | "changes";

export interface TranscriptTools {
	/** Tools sent in the top-level request field. */
	requestTools: Tool[];
	/**
	 * Number of leading system messages whose tool changes `requestTools` already holds. Every
	 * later system message carries its own tool changes in place.
	 */
	foldedSystemMessages: number;
}

/**
 * Split tool declarations between the top-level request field and in-place changes.
 *
 * With `"changes"`, the top-level list stays empty and every system message, including the
 * leading one, declares its tools in place: an in-place declaration can replace an earlier
 * in-place one, but not a top-level one. With `"additions"`, a removal or redefinition cannot be
 * expressed in place, so the top-level list becomes the tool state after the last such change;
 * later additions stay anchored, and the cached prefix is invalidated once per removal instead
 * of on every later addition. With `"none"`, the top-level list is the current tool set.
 */
export function resolveTranscriptTools(messages: TranscriptMessages, support: TranscriptToolSupport): TranscriptTools {
	const systemMessages = messages.filter(isSystemMessage);
	if (support === "none") {
		return { requestTools: getCurrentTools(systemMessages), foldedSystemMessages: systemMessages.length };
	}
	if (support === "changes") return { requestTools: [], foldedSystemMessages: 0 };
	const folded = Math.max(
		getInitialSystemMessage(messages) ? 1 : 0,
		findLastNonAdditiveToolChange(systemMessages) + 1,
	);
	return { requestTools: getCurrentTools(systemMessages.slice(0, folded)), foldedSystemMessages: folded };
}
