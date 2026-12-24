import type {
	Api,
	AssistantMessage,
	ImageContent,
	Message,
	Model,
	TextContent,
	ToolCall,
	ToolResultMessage,
	UserMessage,
} from "../types.ts";
import { shortHash } from "../utils/hash.ts";
import { isBoundaryMessage, type RequestCacheRun } from "../utils/request-cache.ts";

const NON_VISION_USER_IMAGE_PLACEHOLDER = "(image omitted: model does not support images)";
const NON_VISION_TOOL_IMAGE_PLACEHOLDER = "(tool image omitted: model does not support images)";
const ERROR_TOOL_IMAGE_PLACEHOLDER = "(image attached after the tool results)";

/** An error tool result split into a text-only result and the images to send after the tool results. */
export interface SplitToolResult {
	/** The result content with each run of images replaced by a note. */
	content: TextContent[];
	/** Text naming the tool call, to send before `images`. */
	caption: string;
	images: ImageContent[];
}

/**
 * Split the images out of an error tool result, for APIs that reject images in error results
 * (Anthropic, and Claude on Bedrock). Send the returned content as the tool result and the caption and
 * images after all tool results of the turn, in the same user message. Returns undefined for results
 * that need no split (#10794).
 */
export function splitErrorToolResultImages(msg: ToolResultMessage): SplitToolResult | undefined {
	return msg.isError ? splitToolResultImages(msg) : undefined;
}

/** Split the images out of any tool result, for models that take images only outside of tool results. */
export function splitToolResultImages(msg: ToolResultMessage): SplitToolResult | undefined {
	const images = msg.content.filter((block): block is ImageContent => block.type === "image");
	if (images.length === 0) return undefined;
	return {
		content: replaceImagesWithPlaceholder(msg.content, ERROR_TOOL_IMAGE_PLACEHOLDER),
		caption: `Images from the ${msg.isError ? "error result" : "result"} of tool call ${msg.toolCallId} (${msg.toolName}):`,
		images,
	};
}

function replaceImagesWithPlaceholder(content: (TextContent | ImageContent)[], placeholder: string): TextContent[] {
	const result: TextContent[] = [];
	let previousWasPlaceholder = false;

	for (const block of content) {
		if (block.type === "image") {
			if (!previousWasPlaceholder) {
				result.push({ type: "text", text: placeholder });
			}
			previousWasPlaceholder = true;
			continue;
		}

		result.push(block);
		previousWasPlaceholder = block.text === placeholder;
	}

	return result;
}

/**
 * `allowed` (the tool call id `id` with the characters an API accepts), cut to `maxLength` characters. A cut id ends in
 * a hash of the whole `id`: ids that differ only after the cut stay different, and an id is cut the same in every request.
 */
export function limitToolCallId(id: string, allowed: string, maxLength: number): string {
	if (allowed.length <= maxLength) return allowed;
	const hash = shortHash(id);
	return `${allowed.slice(0, maxLength - hash.length - 1)}_${hash}`;
}

/** The tool call ids of a run of tool results, as one value to compare (a unit's extra in request-cache.ts). */
export function toolCallIds(results: readonly ToolResultMessage[]): string {
	return results.length === 1 ? results[0].toolCallId : results.map((result) => result.toolCallId).join("\u0000");
}

/** A user message for a model without image input: each run of images becomes a note. */
function withoutUserImages(msg: UserMessage, content: (TextContent | ImageContent)[]): UserMessage {
	return { ...msg, content: replaceImagesWithPlaceholder(content, NON_VISION_USER_IMAGE_PLACEHOLDER) };
}

/** A tool result without images for a model without image input, and with the call id it was renamed to (if any). */
function transformToolResult(
	msg: ToolResultMessage,
	vision: boolean,
	renamedTo: string | undefined,
): ToolResultMessage {
	const imageAware = vision
		? msg
		: { ...msg, content: replaceImagesWithPlaceholder(msg.content, NON_VISION_TOOL_IMAGE_PLACEHOLDER) };
	return renamedTo === undefined ? imageAware : { ...imageAware, toolCallId: renamedTo };
}

/** What transformMessages makes of an assistant message: the copy, the tool call ids it renamed, its tool calls. */
interface TransformedAssistant {
	message: AssistantMessage;
	renamedIds: [string, string][] | undefined;
	toolCalls: ToolCall[] | undefined;
}

function transformAssistant<TApi extends Api>(
	assistantMsg: AssistantMessage,
	model: Model<TApi>,
	normalizeToolCallId: ((id: string, model: Model<TApi>, source: AssistantMessage) => string) | undefined,
): TransformedAssistant {
	let renamedIds: [string, string][] | undefined;
	let toolCalls: ToolCall[] | undefined;
	const isSameModel =
		assistantMsg.provider === model.provider && assistantMsg.api === model.api && assistantMsg.model === model.id;

	const transformedContent: AssistantMessage["content"] = [];
	assistantMsg.content.forEach((block) => {
		if (block.type === "thinking") {
			// Thinking from another model is dropped. Signatures and encrypted reasoning are
			// only valid for the model that produced them, and sending readable thinking as
			// plain text makes the new model treat it as part of the visible reply.
			if (!isSameModel) return;
			// Keep redacted and signed blocks even if the thinking text is empty
			// (OpenAI encrypted reasoning); they are needed for replay.
			if (!block.redacted && !block.thinkingSignature && (!block.thinking || block.thinking.trim() === "")) return;
			transformedContent.push(block);
		} else if (block.type === "text") {
			transformedContent.push(isSameModel ? block : { type: "text", text: block.text });
		} else if (block.type === "toolCall") {
			const toolCall = block;
			let normalizedToolCall: ToolCall = toolCall;

			if (!isSameModel && toolCall.thoughtSignature) {
				normalizedToolCall = {
					type: toolCall.type,
					id: toolCall.id,
					name: toolCall.name,
					arguments: toolCall.arguments,
					...(toolCall.namespace !== undefined ? { namespace: toolCall.namespace } : undefined),
					...(toolCall.argumentsError !== undefined ? { argumentsError: toolCall.argumentsError } : undefined),
					...(toolCall.rawArguments !== undefined ? { rawArguments: toolCall.rawArguments } : undefined),
				};
			}

			if (!isSameModel && normalizeToolCallId) {
				const normalizedId = normalizeToolCallId(toolCall.id, model, assistantMsg);
				if (normalizedId !== toolCall.id) {
					renamedIds ??= [];
					renamedIds.push([toolCall.id, normalizedId]);
					normalizedToolCall = { ...normalizedToolCall, id: normalizedId };
				}
			}

			transformedContent.push(normalizedToolCall);
			toolCalls ??= [];
			toolCalls.push(normalizedToolCall);
		} else {
			transformedContent.push(block);
		}
	});

	const message: AssistantMessage = {
		...assistantMsg,
		content: transformedContent,
	};
	return {
		message,
		renamedIds,
		toolCalls,
	};
}

function containsOnlyText(blocks: AssistantMessage["content"]): boolean {
	for (const block of blocks) {
		// forEach in transformAssistant skips holes in imported message content.
		if (block?.type !== "text") return false;
	}
	return true;
}

/**
 * Normalize tool call ID for cross-provider compatibility.
 * OpenAI Responses API generates IDs that are 450+ chars with special characters like `|`.
 * Anthropic APIs require IDs matching ^[a-zA-Z0-9_-]+$ (max 64 chars).
 *
 * With `cache` (a request's run of request-cache.ts, whose context holds the model and everything the normalizer
 * reads), the copies made of a message are reused while the message is unchanged. `sources` is filled with the
 * message of `messages` each returned message was made from, at the same index; undefined for a synthetic tool result.
 *
 * With `sources` too, the run's checkpoint is used and made (request-cache.ts, Checkpoint): when the run continues
 * from one, only the messages from its boundary on are transformed, and the result (and `sources`) starts there; and
 * the last user or assistant message that every message before it allows is marked as this run's boundary.
 */
export function transformMessages<TApi extends Api>(
	messages: Message[],
	model: Model<TApi>,
	normalizeToolCallId?: (id: string, model: Model<TApi>, source: AssistantMessage) => string,
	cache?: RequestCacheRun,
	sources?: (Message | undefined)[],
	/** A read-only converter that handles cross-model text signatures itself can read text-only replies directly. */
	options?: { preserveTextOnlyReplies?: boolean },
): Message[] {
	const resumed = sources ? cache?.resumed : undefined;
	// Every tool call before the checkpoint's boundary has its results before it too, so only the renames are carried.
	const start = resumed ? resumed.before.length : 0;
	const earlierRenames = resumed?.renames;
	// Build a map of original tool call IDs to normalized IDs (made from `start` on; `earlierRenames` before)
	const toolCallIdMap = new Map<string, string>();
	const vision = model.input.includes("image");
	/** The tool calls of each transformed assistant message, by index (from `start`). */
	const toolCallsAt: ToolCall[][] = [];
	let boundary = cache && sources ? findBoundary(messages, start) : -1;
	let boundaryDerived = 0;
	let boundaryRenames: ReadonlyMap<string, string> | undefined;

	// First pass: transform messages (unsupported image downgrade, thinking blocks, tool call ID normalization)
	// A loop, not map() with a callback: this runs for every message of every request.
	const transformed: Message[] = [];
	for (let index = start; index < messages.length; index++) {
		const source = messages[index];
		if (index === boundary && cache) {
			boundaryDerived = cache.derivedPosition();
			boundaryRenames = mergedRenames(earlierRenames, toolCallIdMap);
		} else if (index < boundary && (source as { stopReason?: unknown }).stopReason === "pending") {
			// A reply still streaming before the boundary changes in place: no checkpoint covers it.
			boundary = -1;
		}
		// Normalize null/undefined content from untyped callers (custom tools, hand-built
		// histories, old session files) so downstream code can rely on the type contract.
		const msg = source.content == null ? ({ ...source, content: [] } as Message) : source;

		// The conversions are module functions given their inputs as arguments: with the cache, an unchanged message is
		// found without making a closure (and an environment for the variables it reads) for every message of every request.
		if (msg.role === "user") {
			transformed.push(
				vision || !Array.isArray(msg.content)
					? msg
					: cache
						? cache.deriveWith(source, "", withoutUserImages, msg, msg.content, undefined)
						: withoutUserImages(msg, msg.content),
			);
		} else if (msg.role === "toolResult") {
			// Handle toolResult messages - normalize toolCallId if we have a mapping
			const normalizedId =
				(toolCallIdMap.size === 0 ? undefined : toolCallIdMap.get(msg.toolCallId)) ??
				earlierRenames?.get(msg.toolCallId);
			const renamedTo = normalizedId && normalizedId !== msg.toolCallId ? normalizedId : undefined;
			transformed.push(
				vision && renamedTo === undefined
					? msg
					: cache
						? cache.deriveWith(source, renamedTo ?? "", transformToolResult, msg, vision, renamedTo)
						: transformToolResult(msg, vision, renamedTo),
			);
		} else if (msg.role === "assistant") {
			if (options?.preserveTextOnlyReplies && containsOnlyText(msg.content)) {
				transformed.push(msg);
				continue;
			}
			const result = cache
				? cache.deriveWith(source, "", transformAssistant, msg, model, normalizeToolCallId)
				: transformAssistant(msg, model, normalizeToolCallId);
			if (result.toolCalls) {
				toolCallsAt[index - start] = result.toolCalls;
				// A call that keeps an id which an earlier call was renamed from: the results after it are its own.
				if (toolCallIdMap.size > 0 || earlierRenames) {
					for (const { id } of result.toolCalls) {
						if (toolCallIdMap.has(id) || earlierRenames?.has(id)) toolCallIdMap.set(id, id);
					}
				}
			}
			if (result.renamedIds) for (const [id, normalizedId] of result.renamedIds) toolCallIdMap.set(id, normalizedId);
			transformed.push(result.message);
		} else {
			// System messages pass through unchanged
			transformed.push(msg);
		}
	}

	// Most histories already have replay order. Allocate a second array only when a turn needs
	// repair. Keep the original source alongside each copied message for the provider cache.
	let repaired: Message[] | undefined;
	let unchangedFrom = 0;
	// The boundary is a user or assistant message that is kept (not a failed reply), so a range copied here holds it.
	const localBoundary = boundary - start;
	let boundaryIndex = -1;
	const copyThrough = (end: number) => {
		if (localBoundary >= unchangedFrom && localBoundary < end) {
			boundaryIndex = (repaired ? repaired.length : unchangedFrom) + localBoundary - unchangedFrom;
		}
		if (repaired) for (let i = unchangedFrom; i < end; i++) repaired.push(transformed[i]);
		if (sources) for (let i = unchangedFrom; i < end; i++) sources.push(messages[start + i]);
		unchangedFrom = end;
	};

	for (let i = 0; i < transformed.length; i++) {
		const msg = transformed[i];
		if (msg.role !== "assistant") continue;
		if (msg.stopReason === "error" || msg.stopReason === "aborted") {
			repaired ??= [];
			copyThrough(i);
			unchangedFrom = i + 1;
			continue;
		}
		const calls = toolCallsAt[i];
		if (!calls) continue;
		let end = i + 1;
		for (const call of calls) {
			const reply = transformed[end];
			if (reply?.role !== "toolResult" || reply.toolCallId !== call.id) break;
			end++;
		}
		const next = transformed[end];
		if (end === i + 1 + calls.length && (!next || next.role === "assistant" || next.role === "user")) {
			i = end - 1;
			continue;
		}

		// The next user or assistant closes this group. Preserve result order, synthesize
		// missing results, then emit any system messages that arrived during the group.
		repaired ??= [];
		copyThrough(i + 1);
		const answered = new Set<string>();
		end = i + 1;
		for (; end < transformed.length; end++) {
			const reply = transformed[end];
			if (reply.role === "assistant" || reply.role === "user") break;
			if (reply.role === "system") continue;
			if (reply.role === "toolResult") answered.add(reply.toolCallId);
			repaired.push(reply);
			sources?.push(messages[start + end]);
		}
		for (const call of calls) {
			if (answered.has(call.id)) continue;
			repaired.push({
				role: "toolResult",
				toolCallId: call.id,
				toolName: call.name,
				content: [{ type: "text", text: "No result provided" }],
				isError: true,
				timestamp: Date.now(),
			});
			sources?.push(undefined);
		}
		for (let j = i + 1; j < end; j++) {
			if (transformed[j].role === "system") {
				repaired.push(transformed[j]);
				sources?.push(messages[start + j]);
			}
		}
		unchangedFrom = end;
		i = end - 1;
	}
	copyThrough(transformed.length);
	if (cache && boundaryIndex >= 0) {
		cache.markBoundary({
			before: messages.slice(0, boundary),
			renames: boundaryRenames,
			derived: boundaryDerived,
			index: boundaryIndex,
		});
	}
	return repaired ?? transformed;
}

/**
 * The index of the last message from which a checkpoint can be made (request-cache.ts): a user message or a reply that
 * is kept (not failed, not streaming), after `start` (a boundary at `start` would cover nothing new); -1 when none.
 */
function findBoundary(messages: readonly Message[], start: number): number {
	for (let index = messages.length - 1; index > start; index--) {
		if (isBoundaryMessage(messages[index])) return index;
	}
	return -1;
}

/** The renames made before a boundary: those carried from an earlier checkpoint, then this run's (which win). */
function mergedRenames(
	earlier: ReadonlyMap<string, string> | undefined,
	made: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> | undefined {
	if (made.size === 0) return earlier;
	const renames = new Map(earlier);
	for (const [id, normalizedId] of made) renames.set(id, normalizedId);
	return renames;
}
