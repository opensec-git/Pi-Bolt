import type OpenAI from "openai";
import type {
	Tool as OpenAITool,
	Response,
	ResponseConfigurationUpdateItemParam,
	ResponseCreateParamsStreaming,
	ResponseInput,
	ResponseInputContent,
	ResponseInputImage,
	ResponseInputItem,
	ResponseInputText,
	ResponseOutputItem,
	ResponseOutputMessage,
	ResponseReasoningItem,
	ResponseStreamEvent,
	ResponseToolSearchOutputItemParam,
} from "openai/resources/responses/responses.js";
import { calculateCost } from "../models.ts";
import type {
	Api,
	AssistantMessage,
	ImageContent,
	Message,
	Model,
	StopReason,
	StreamOptions,
	SystemMessage,
	TextContent,
	TextSignatureV1,
	ThinkingContent,
	Tool,
	ToolCall,
	TranscriptContext,
	Usage,
} from "../types.ts";
import { appendAssistantMessageDiagnostic } from "../utils/diagnostics.ts";
import type { AssistantMessageEventStream } from "../utils/event-stream.ts";
import { shortHash } from "../utils/hash.ts";
import { parseToolCallArguments } from "../utils/json-parse.ts";
import type { RequestCacheRun } from "../utils/request-cache.ts";
import { sanitizeSurrogates } from "../utils/sanitize-unicode.ts";
import { ToolCallArgumentsStream } from "../utils/streaming-json.ts";
import { getSystemMessageText, renderSystemMessageUpdate } from "../utils/text.ts";
import { resolveTranscript, resolveTranscriptTools, type TranscriptToolSupport } from "../utils/transcript.ts";
import {
	appendGrammarToolInputJsonDelta,
	closeGrammarToolInputJson,
	type GrammarToolInputJsonBuffer,
	getGrammarToolInput,
	getJsonSchemaToolParameters,
	resolveGrammarConstrainedSampling,
	resolveJsonSchemaStrictSampling,
} from "./constrained-sampling.ts";
import { collectReasoningDrops, droppedBlocksOf, isDroppedBlock, type ReasoningDropFormat } from "./reasoning-drops.ts";
import { limitToolCallId, transformMessages } from "./transform-messages.ts";

// =============================================================================
// Utilities
// =============================================================================

function encodeTextSignatureV1(id: string, phase?: TextSignatureV1["phase"]): string {
	const payload: TextSignatureV1 = { v: 1, id };
	if (phase) payload.phase = phase;
	return JSON.stringify(payload);
}

function parseTextSignature(
	signature: string | undefined,
): { id: string; phase?: TextSignatureV1["phase"] } | undefined {
	if (!signature) return undefined;
	if (signature.startsWith("{")) {
		try {
			const parsed = JSON.parse(signature) as Partial<TextSignatureV1>;
			if (parsed.v === 1 && typeof parsed.id === "string") {
				if (parsed.phase === "commentary" || parsed.phase === "final_answer") {
					return { id: parsed.id, phase: parsed.phase };
				}
				return { id: parsed.id };
			}
		} catch {
			// Fall through to legacy plain-string handling.
		}
	}
	return { id: signature };
}

type ToolResultOutputContent = Array<ResponseInputText | ResponseInputImage>;

function convertToolResultOutput<TApi extends Api>(
	model: Model<TApi>,
	content: readonly (TextContent | ImageContent)[],
): string | ToolResultOutputContent {
	const textResult = content
		.filter((c): c is TextContent => c.type === "text")
		.map((c) => c.text)
		.join("\n");
	const images = content.filter((c): c is ImageContent => c.type === "image");
	const hasText = textResult.trim().length > 0;

	if (images.length === 0 || !model.input.includes("image")) {
		return sanitizeSurrogates(hasText ? textResult : images.length > 0 ? "(see attached image)" : "(no tool output)");
	}

	const output: ToolResultOutputContent = [];
	if (hasText) {
		output.push({ type: "input_text", text: sanitizeSurrogates(textResult) });
	}
	for (const image of images) {
		output.push({
			type: "input_image",
			detail: "auto",
			image_url: `data:${image.mimeType};base64,${image.data}`,
		});
	}
	return output;
}

/** How long to wait for the end of the response after its terminal event: some servers keep the connection open. */
const RESPONSES_END_TIMEOUT_MS = 1_000;

export interface OpenAIResponsesStreamOptions {
	onProviderStreamEvent?: StreamOptions["onProviderStreamEvent"];
	serviceTier?: ResponseCreateParamsStreaming["service_tier"];
	grammarToolInputProperties?: ReadonlyMap<string, string>;
	resolveServiceTier?: (
		responseServiceTier: ResponseCreateParamsStreaming["service_tier"] | undefined,
		requestServiceTier: ResponseCreateParamsStreaming["service_tier"] | undefined,
	) => ResponseCreateParamsStreaming["service_tier"] | undefined;
	applyServiceTierPricing?: (
		usage: Usage,
		serviceTier: ResponseCreateParamsStreaming["service_tier"] | undefined,
	) => void;
	/** Ends the stream; called when the server has not ended it a second after the terminal event. */
	close?: () => void;
}

export interface ConvertResponsesMessagesOptions {
	grammarToolInputProperties?: ReadonlyMap<string, string>;
	/** From `getRedefinedGrammarToolInputs`. Not part of what `cache` covers: convert without a cache when it is set. */
	redefinedGrammarToolInputs?: ReadonlyMap<ToolCall, string | undefined>;
	/** Whether later system messages are sent in place; otherwise they are folded into the leading prompt. */
	supportsMidConvoSystemMessages?: boolean;
	supportsAdditionalTools?: boolean;
	supportsToolSearch?: boolean;
	toolOptions?: ConvertResponsesToolsOptions;
	/**
	 * Effort for the reply being generated. When set, the thinking level is sent as
	 * configuration_update items instead of a changing reasoning.effort, which would invalidate the
	 * prompt cache. Each item sets the effort from that point on: one goes before every earlier
	 * reply with the level recorded on it (`providerThinkingLevel`), and one with this effort goes
	 * at the end. Earlier input therefore never changes. OpenAI documents the item before user
	 * messages only. After tool results it was verified on gpt-6-luna (October 2026) to be accepted
	 * and to apply to the next reply.
	 */
	configurationUpdateEffort?: string;
	/**
	 * Reuse what unchanged messages converted to in the conversation's previous requests (request-cache.ts). Its
	 * context must hold the model, the tool call providers and every option above except `configurationUpdateEffort`,
	 * of which only whether it is set.
	 */
	cache?: RequestCacheRun;
}

export interface ConvertResponsesToolsOptions {
	strict?: boolean | null;
	supportsStrictMode?: boolean;
	supportsOpenAIGrammarTools?: boolean;
	toolSearchResult?: boolean;
}

// =============================================================================
// Message conversion
// =============================================================================

/**
 * How a Responses transport expresses tool changes.
 *
 * `additional_tools` items accumulate: a later item adds tools and replaces same-name
 * definitions from earlier items, but it cannot replace a top-level tool and cannot remove any
 * tool (verified with strict schemas on the OpenAI, Codex, and Copilot backends, October 2026).
 * Like Codex, every tool is therefore declared in `additional_tools` items, starting with one
 * at the head of the input, and removals are announced as text. Synthetic tool search can
 * only add tools. Without mid-conversation system messages there is nothing to anchor.
 */
export function getResponsesToolSupport(options: {
	supportsMidConvoSystemMessages?: boolean;
	supportsAdditionalTools?: boolean;
	supportsToolSearch?: boolean;
}): TranscriptToolSupport {
	if (options.supportsMidConvoSystemMessages && options.supportsAdditionalTools) return "changes";
	return options.supportsToolSearch ? "additions" : "none";
}

/**
 * Precedes every additional_tools item after the first. Without it, models read the latest item as
 * the complete tool set once a removal was announced; Codex precedes its incremental tool batches
 * with the same guidance. Restating the tools that are still unavailable keeps smaller models
 * (gpt-5.6-luna, gpt-6-luna) from calling them again after later loads (verified October 2026).
 */
function renderIncrementalToolsNotice(unavailable: ReadonlySet<string>): string {
	const notice =
		"This is an incremental tools update. Previously declared tools remain available unless explicitly marked unavailable. A tool declared again here is available again, and its latest definition replaces the earlier one.";
	return unavailable.size > 0 ? `${notice}\nStill unavailable: ${[...unavailable].join(", ")}.` : notice;
}

function renderToolRemovalNotice(names: readonly string[]): string {
	return `The following tools are no longer available. Do not call them:\n${names.map((name) => `- ${name}`).join("\n")}`;
}

/**
 * The calls to a grammar tool (`properties`: its input property by name) that were made while the transcript declared
 * the tool with another input: the property they were made with, or undefined when the tool took JSON arguments then.
 * Such a call has no string under the current property, so it is replayed the way it was made. Undefined when there are
 * none. `messages` is the transcript before its system messages are collapsed.
 */
export function getRedefinedGrammarToolInputs(
	messages: readonly Message[],
	properties: ReadonlyMap<string, string>,
): ReadonlyMap<ToolCall, string | undefined> | undefined {
	if (properties.size === 0) return undefined;
	/** The tools whose latest declaration so far has another input than the current one. */
	const redefined = new Map<string, string | undefined>();
	let inputs: Map<ToolCall, string | undefined> | undefined;
	for (const message of messages) {
		if (message.role === "system") {
			for (const tool of message.toolsAdded ?? []) {
				const current = properties.get(tool.name);
				if (current === undefined) continue;
				const property = resolveGrammarConstrainedSampling(tool, true)?.inputProperty;
				if (property === current) redefined.delete(tool.name);
				else redefined.set(tool.name, property);
			}
		} else if (message.role === "assistant" && redefined.size > 0) {
			// (Untyped callers may leave the content out, as transformMessages allows.)
			for (const block of message.content ?? []) {
				if (block.type !== "toolCall" || !redefined.has(block.name)) continue;
				inputs ??= new Map();
				inputs.set(block, redefined.get(block.name));
			}
		}
	}
	return inputs;
}

/** What the conversion loop carries from one message to the next (kept in a request-cache.ts checkpoint). */
interface ResponsesState {
	msgIndex: number;
	systemIndex: number;
	declaredAdditionalTools: boolean;
	unavailableTools: readonly string[];
	requestEffortBaseline: string | undefined;
	previousEffort: string | undefined;
}

/**
 * Render input items for replay, as used by Codex WebSocket continuation. Use `convertResolvedResponsesInput` to build a
 * request.
 */
export function convertResponsesMessages<TApi extends Api>(
	model: Model<TApi>,
	context: TranscriptContext,
	allowedToolCallProviders: ReadonlySet<string>,
	options?: ConvertResponsesMessagesOptions,
): ResponseInput {
	return convertResolvedResponsesInput(
		model,
		resolveTranscript(context, options?.supportsMidConvoSystemMessages),
		allowedToolCallProviders,
		options,
	).input;
}

/**
 * Convert the provider's already resolved transcript and derive the top-level tools from that same history.
 * With `effortBaseline: "initial"`, the first reasoning effort of the transcript is returned as `requestEffortBaseline`
 * for the request's own `reasoning` field instead of being sent as a configuration_update item, and repeated efforts
 * are not sent again.
 */
export function convertResolvedResponsesInput<TApi extends Api>(
	model: Model<TApi>,
	normalizedContext: TranscriptContext,
	allowedToolCallProviders: ReadonlySet<string>,
	options?: ConvertResponsesMessagesOptions & { effortBaseline?: "initial" },
): { input: ResponseInput; requestTools: Tool[]; requestEffortBaseline: string | undefined } {
	const messages: ResponseInput = [];

	const normalizeIdPart = (part: string): string => {
		const sanitized = part.replace(/[^a-zA-Z0-9_-]/g, "_");
		// Codex rejects trailing underscores. Remove them before hashing to keep ids distinct. Long ids already end in a hash.
		const allowed = sanitized.length <= 64 ? sanitized.replace(/_+$/, "") : sanitized;
		return limitToolCallId(part, allowed, 64);
	};

	const buildForeignResponsesItemId = (itemId: string): string => {
		const normalized = `fc_${shortHash(itemId)}`;
		return normalized.length > 64 ? normalized.slice(0, 64) : normalized;
	};

	const normalizeToolCallId = (id: string, _targetModel: Model<TApi>, source: AssistantMessage): string => {
		if (!allowedToolCallProviders.has(model.provider)) return normalizeIdPart(id);
		if (!id.includes("|")) return normalizeIdPart(id);
		const [callId, itemId] = id.split("|");
		const normalizedCallId = normalizeIdPart(callId);
		const isForeignToolCall = source.provider !== model.provider || source.api !== model.api;
		let normalizedItemId = isForeignToolCall ? buildForeignResponsesItemId(itemId) : normalizeIdPart(itemId);
		// OpenAI Responses API requires item id to start with "fc"
		if (!normalizedItemId.startsWith("fc_")) {
			normalizedItemId = normalizeIdPart(`fc_${normalizedItemId}`);
		}
		return `${normalizedCallId}|${normalizedItemId}`;
	};

	const cache = options?.cache;
	const input = normalizedContext.messages;
	const drops = collectReasoningDrops(input, OPENAI_REASONING_DROPS, model);
	const toolSupport = getResponsesToolSupport(options ?? {});
	const transcriptTools = resolveTranscriptTools(input, toolSupport);
	// What converting the messages before a checkpoint's boundary reads besides them and the cache context
	// (request-cache.ts). A leading system message converts again for every request; its tool changes are anchored
	// only with "changes", which carries them to the messages after it: then it must be the same message.
	const extras = [
		transcriptTools.foldedSystemMessages,
		drops,
		toolSupport === "changes" && input[0]?.role === "system" ? input[0] : undefined,
	];
	const resumed = cache?.resume<ResponsesState>(input, extras);
	const sources: (Message | undefined)[] = [];
	const redefinedInputs = options?.redefinedGrammarToolInputs;
	const transformedMessages = transformMessages(
		input,
		model,
		normalizeToolCallId,
		cache,
		cache || redefinedInputs ? sources : undefined,
		{ preserveTextOnlyReplies: true },
	);
	/** `redefinedInputs` by the (possibly renamed) id of the call, which its result has too. */
	const redefinedInputsById = new Map<string, string | undefined>();
	if (redefinedInputs) {
		for (const [index, message] of transformedMessages.entries()) {
			const source = sources[index];
			if (message.role !== "assistant" || source?.role !== "assistant") continue;
			// transformMessages keeps every tool call of a reply, in order.
			const calls = message.content.filter((block) => block.type === "toolCall");
			const sourceCalls = (source.content ?? []).filter((block) => block.type === "toolCall");
			for (const [at, call] of sourceCalls.entries()) {
				if (redefinedInputs.has(call)) redefinedInputsById.set(calls[at]!.id, redefinedInputs.get(call));
			}
		}
	}
	/** The input property of a grammar tool call; undefined for a call with JSON arguments. */
	const grammarInputProperty = (callId: string, toolName: string): string | undefined =>
		redefinedInputsById.has(callId)
			? redefinedInputsById.get(callId)
			: options?.grammarToolInputProperties?.get(toolName);
	/**
	 * Converts one message with `convert`, which pushes what it converts to and returns what the loop needs besides;
	 * with the cache, the values of an unchanged message are reused. `extra` is what the conversion reads besides the
	 * message and the cache context.
	 */
	const unit = <M>(source: Message | undefined, extra: unknown, convert: (out: ResponseInput) => M): M => {
		if (!cache || source === undefined) return convert(messages);
		return cache.unit([source], extra, messages, convert as (out: unknown[]) => M);
	};
	let declaredAdditionalTools = false;
	/** Tools announced as removed and not declared again since. */
	let unavailableTools = new Set<string>();
	const appendSystemToolAdditions = (message: SystemMessage, seed: string): void => {
		const tools = message.toolsAdded ?? [];
		for (const tool of tools) unavailableTools.delete(tool.name);
		if (tools.length === 0) return;
		if (toolSupport === "changes") {
			if (declaredAdditionalTools) {
				messages.push({ role: instructionRole, content: renderIncrementalToolsNotice(unavailableTools) });
			}
			declaredAdditionalTools = true;
			messages.push({
				type: "additional_tools",
				role: "developer",
				tools: convertResponsesTools(tools, options?.toolOptions),
			} satisfies ResponseInputItem);
			return;
		}
		if (toolSupport !== "additions") return;
		const names = tools.map((tool) => tool.name);
		const callId = `pi_tool_load_${shortHash(`${seed}:${names.join(",")}`)}`;
		messages.push({
			type: "tool_search_call",
			call_id: callId,
			execution: "client",
			status: "completed",
			arguments: { query: names.join(" "), limit: names.length },
		} satisfies ResponseInputItem);
		messages.push({
			type: "tool_search_output",
			call_id: callId,
			execution: "client",
			status: "completed",
			tools: convertResponsesTools(tools, { ...options?.toolOptions, toolSearchResult: true }),
		} satisfies ResponseToolSearchOutputItemParam);
	};
	let requestEffortBaseline: string | undefined;
	let previousEffort: string | undefined;
	/** Adds a configuration_update item at `at` (default: the end). */
	const pushConfigurationUpdate = (effort: string, at = messages.length): void => {
		if (options?.effortBaseline === "initial") {
			if (previousEffort === effort) return;
			previousEffort = effort;
			if (requestEffortBaseline === undefined) {
				requestEffortBaseline = effort;
				return;
			}
		}
		messages.splice(at, 0, {
			type: "configuration_update",
			reasoning: { effort: effort as NonNullable<ResponseConfigurationUpdateItemParam.Reasoning["effort"]> },
		} satisfies ResponseConfigurationUpdateItemParam);
	};
	const compat = model.compat as { supportsDeveloperRole?: boolean } | undefined;
	const instructionRole = model.reasoning && compat?.supportsDeveloperRole !== false ? "developer" : "system";

	let msgIndex = 0;
	let systemIndex = 0;
	/** How many values the leading system message converted to: they are not part of a checkpoint. */
	let leadingValues = 0;
	const convertSystemMessage = (msg: SystemMessage, leading: boolean): void => {
		// transformMessages keeps system messages in order, so their position matches the transcript.
		const anchorsToolChanges = systemIndex++ >= transcriptTools.foldedSystemMessages;
		if (anchorsToolChanges) appendSystemToolAdditions(msg, `system:${msgIndex}`);
		const parts = [leading ? getSystemMessageText(msg) : renderSystemMessageUpdate(msg)];
		if (anchorsToolChanges) {
			// A redefinition is a removal plus an addition of the same name; only true removals are announced.
			const added = new Set((msg.toolsAdded ?? []).map((tool) => tool.name));
			const removed = (msg.toolsRemoved ?? []).map((tool) => tool.name).filter((name) => !added.has(name));
			if (removed.length > 0) parts.push(renderToolRemovalNotice(removed));
			// Recorded after this message's additions, whose notice precedes this removal notice.
			for (const name of removed) unavailableTools.add(name);
		}
		const text = parts.filter((part) => part.length > 0).join("\n\n");
		if (text.length > 0) {
			messages.push({ role: instructionRole, content: sanitizeSurrogates(text) });
		}
	};
	if (resumed) {
		// The leading system message (rebuilt for every request) converts again; the checkpoint holds the rest. Its
		// tool changes are only anchored when it is the checkpoint's own (`extras`), and the state at the boundary
		// already holds them.
		const leading = input[0];
		if (leading?.role === "system") convertSystemMessage(leading, true);
		leadingValues = messages.length;
		cache?.pushResumed(messages);
		const state = resumed.state;
		msgIndex = state.msgIndex;
		systemIndex = state.systemIndex;
		declaredAdditionalTools = state.declaredAdditionalTools;
		unavailableTools = new Set(state.unavailableTools);
		requestEffortBaseline = state.requestEffortBaseline;
		previousEffort = state.previousEffort;
	}
	const boundary = cache?.boundaryIndex();
	for (let index = 0; index < transformedMessages.length; index++) {
		const msg = transformedMessages[index];
		if (index === boundary) {
			cache?.capture(extras, messages.slice(leadingValues), {
				msgIndex,
				systemIndex,
				declaredAdditionalTools,
				unavailableTools: [...unavailableTools],
				requestEffortBaseline,
				previousEffort,
			} satisfies ResponsesState);
		}
		const isLeadingSystemMessage = index === 0 && !resumed && msg.role === "system";
		if (msg.role === "system") {
			convertSystemMessage(msg, isLeadingSystemMessage);
			if (isLeadingSystemMessage) leadingValues = messages.length;
		} else if (msg.role === "user") {
			const converted = unit(sources[index], undefined, (out) => {
				if (typeof msg.content === "string") {
					out.push({
						role: "user",
						content: [{ type: "input_text", text: sanitizeSurrogates(msg.content) }],
					});
					return true;
				}
				const content: ResponseInputContent[] = msg.content.map((item): ResponseInputContent => {
					if (item.type === "text") {
						return {
							type: "input_text",
							text: sanitizeSurrogates(item.text),
						} satisfies ResponseInputText;
					}
					return {
						type: "input_image",
						detail: "auto",
						image_url: `data:${item.mimeType};base64,${item.data}`,
					} satisfies ResponseInputImage;
				});
				if (content.length === 0) return false;
				out.push({
					role: "user",
					content,
				});
				return true;
			});
			if (!converted) continue;
		} else if (msg.role === "assistant") {
			// Text items without an id of their own are named after the message's index. The conversion gives the
			// effort to switch to before the message; the switch depends on the efforts before it, so it is added here.
			// Reasoning items the API removed for good are left out (#346); only the messages that have one convert again.
			const start = messages.length;
			const dropped = droppedBlocksOf(msg as AssistantMessage, drops, OPENAI_REASONING_DROPS);
			const extra = dropped === undefined ? msgIndex : `${msgIndex}\u0000${dropped}`;
			const converted = unit(sources[index], extra, (out): { effort: string | undefined } | undefined => {
				const firstItem = out.length;
				const assistantMsg = msg as AssistantMessage;
				const isSameProviderAndApi = assistantMsg.provider === model.provider && assistantMsg.api === model.api;
				const isSameModel = isSameProviderAndApi && assistantMsg.model === model.id;
				const isDifferentModel = isSameProviderAndApi && assistantMsg.model !== model.id;
				let textBlockIndex = 0;

				for (const block of msg.content) {
					if (block.type === "thinking") {
						if (block.thinkingSignature && !(dropped && isDroppedBlock(block, drops, OPENAI_REASONING_DROPS))) {
							const reasoningItem = JSON.parse(block.thinkingSignature) as ResponseReasoningItem;
							out.push(reasoningItem);
						}
					} else if (block.type === "text") {
						const textBlock = block as TextContent;
						const parsedSignature = isSameModel ? parseTextSignature(textBlock.textSignature) : undefined;
						const fallbackMessageId =
							textBlockIndex === 0 ? `msg_pi_${msgIndex}` : `msg_pi_${msgIndex}_${textBlockIndex}`;
						textBlockIndex++;
						// OpenAI requires id to be max 64 characters
						let msgId = parsedSignature?.id;
						if (!msgId) {
							msgId = fallbackMessageId;
						} else if (msgId.length > 64) {
							msgId = `msg_${shortHash(msgId)}`;
						}
						out.push({
							type: "message",
							role: "assistant",
							content: [{ type: "output_text", text: sanitizeSurrogates(textBlock.text), annotations: [] }],
							status: "completed",
							id: msgId,
							phase: parsedSignature?.phase,
						} satisfies ResponseOutputMessage);
					} else if (block.type === "toolCall") {
						const toolCall = block as ToolCall;
						const [callId, itemIdRaw] = toolCall.id.split("|");
						const customInputProperty = grammarInputProperty(toolCall.id, toolCall.name);
						let itemId: string | undefined = itemIdRaw;

						// For different-model messages, set id to undefined to avoid pairing validation.
						// OpenAI tracks which item IDs were paired with rs_xxx reasoning items.
						// By omitting the id, we avoid triggering that validation (like cross-provider does).
						// Also drop ids that do not match the replayed item type: function_call ids must be fc_*
						// and custom_tool_call ids must be ctc_*. Foreign tool call ids are normalized to fc_*, and
						// a call can switch between the two types when grammar tool support differs.
						const itemIdPrefix = customInputProperty === undefined ? "fc_" : "ctc_";
						if (isDifferentModel || !itemId?.startsWith(itemIdPrefix)) {
							itemId = undefined;
						}

						// OpenAI returns tool calls with status "completed", so replay them the same way. Over the Codex
						// WebSocket, OpenAI keeps the previous response's items itself, and later reasoning is generated after
						// calls that have the status. After 5 idle minutes the connection closes and pi sends the whole history
						// again. If a call lacks the status there, the history no longer matches, and from GPT-6.2 on OpenAI
						// drops the reasoning that follows it (`prefix_mismatch`, #12367).
						// Always "completed": a stream that ends with an unfinished tool call fails, and failed messages are not
						// replayed. `status` is spread in because the SDK declares it only on returned custom tool calls; the
						// API accepts it on input too.
						const replayedCall = {
							id: itemId,
							call_id: callId,
							name: toolCall.name,
							status: "completed" as const,
							...(isSameModel && toolCall.namespace !== undefined ? { namespace: toolCall.namespace } : {}),
						};
						if (customInputProperty !== undefined) {
							out.push({
								type: "custom_tool_call",
								...replayedCall,
								input: sanitizeSurrogates(getGrammarToolInput(toolCall, customInputProperty)),
							});
						} else {
							out.push({
								type: "function_call",
								...replayedCall,
								// The text the model sent, when serializing the parsed arguments would differ from it (#12444).
								arguments: toolCall.rawArguments ?? JSON.stringify(toolCall.arguments),
							});
						}
					}
				}
				if (out.length === firstItem) return undefined;
				return { effort: isSameModel ? msg.providerThinkingLevel : undefined };
			});
			if (!converted) continue;
			if (options?.configurationUpdateEffort !== undefined && converted.effort !== undefined) {
				pushConfigurationUpdate(converted.effort, start);
			}
		} else if (msg.role === "toolResult") {
			// The conversion also reads the (possibly renamed) tool call id.
			unit(sources[index], msg.toolCallId, (out) => {
				const [callId] = msg.toolCallId.split("|");
				const output = convertToolResultOutput(model, msg.content);

				if (grammarInputProperty(msg.toolCallId, msg.toolName) !== undefined) {
					out.push({
						type: "custom_tool_call_output",
						call_id: callId,
						output,
					});
				} else {
					out.push({
						type: "function_call_output",
						call_id: callId,
						output,
					});
				}
			});
		}
		if (!isLeadingSystemMessage) msgIndex++;
	}
	if (options?.configurationUpdateEffort !== undefined) pushConfigurationUpdate(options.configurationUpdateEffort);

	return { input: messages, requestTools: transcriptTools.requestTools, requestEffortBaseline };
}

// =============================================================================
// Tool conversion
// =============================================================================

export function convertResponsesTools(tools: readonly Tool[], options?: ConvertResponsesToolsOptions): OpenAITool[] {
	const defaultStrict = options?.strict === undefined ? false : options.strict;
	const supportsStrictMode = options?.supportsStrictMode ?? true;
	const supportsOpenAIGrammarTools = options?.supportsOpenAIGrammarTools ?? false;

	return tools.map((tool) => {
		const grammar = resolveGrammarConstrainedSampling(tool, supportsOpenAIGrammarTools);
		if (grammar) {
			return {
				type: "custom",
				name: tool.name,
				description: tool.description,
				format: {
					type: "grammar",
					syntax: grammar.format,
					definition: grammar.definition,
				},
				...(options?.toolSearchResult ? { defer_loading: true } : {}),
			} satisfies OpenAITool;
		}

		const constrainedStrict = resolveJsonSchemaStrictSampling(tool, supportsStrictMode);
		const strict = constrainedStrict ?? defaultStrict;
		const functionTool: Omit<Extract<OpenAITool, { type: "function" }>, "strict"> & {
			strict?: Extract<OpenAITool, { type: "function" }>["strict"];
		} = {
			type: "function",
			name: tool.name,
			description: tool.description,
			parameters: getJsonSchemaToolParameters(tool, strict === true) as Record<string, unknown>,
			...(options?.toolSearchResult ? { defer_loading: true } : {}),
		};
		if (supportsStrictMode) {
			functionTool.strict = strict;
		}
		return functionTool as OpenAITool;
	});
}

// =============================================================================
// Stream processing
// =============================================================================

/**
 * Stream state of a tool call, kept in its output slot and never on the content block, so it never reaches partials:
 * the JSON arguments of a function call, or the input of a custom (grammar) tool call.
 */
type ToolCallInput =
	| { readonly kind: "json"; readonly arguments: ToolCallArgumentsStream }
	| {
			readonly kind: "custom";
			readonly property: string;
			readonly buffer: GrammarToolInputJsonBuffer;
			/** JSON text of the item's initial input, sent with the first delta. */
			unsent: string;
	  };

type ResponsesOutputSlot =
	| { type: "thinking"; block: ThinkingContent; contentIndex: number }
	| { type: "text"; block: TextContent; contentIndex: number }
	| { type: "toolCall"; block: ToolCall; contentIndex: number; input: ToolCallInput };

type ToolCallOutputSlot = Extract<ResponsesOutputSlot, { type: "toolCall" }>;

export interface ResponsesStreamProcessor {
	processEvent: (event: ResponseStreamEvent) => void | Promise<void>;
	/** Whether the terminal event has arrived: the reply is complete, whatever becomes of the connection. */
	ended: () => boolean;
	finish: () => void;
}

export function createResponsesStreamProcessor<TApi extends Api>(
	output: AssistantMessage,
	stream: AssistantMessageEventStream,
	model: Model<TApi>,
	options?: OpenAIResponsesStreamOptions,
): ResponsesStreamProcessor {
	let sawTerminalResponseEvent = false;
	let endTimer: ReturnType<typeof setTimeout> | undefined;
	const outputSlots = new Map<number, ResponsesOutputSlot>();
	// Tool calls whose output_item.done has not arrived yet.
	const unfinishedToolCalls = new Set<ToolCall>();
	const reasoningBlocksById = new Map<string, ThinkingContent>();
	type TextSlot = Extract<ResponsesOutputSlot, { type: "text" }>;
	let emptyMessages: Map<number, { id: string; slot: TextSlot }> | undefined;
	const endText = (slot: TextSlot): void => {
		stream.push({ type: "text_end", contentIndex: slot.contentIndex, content: slot.block.text, partial: output });
	};
	const applyMessagePhaseStopReason = (item: ResponseOutputItem): void => {
		// The terminal event's status stands, whatever comes after it.
		if (sawTerminalResponseEvent) return;
		if (item.type === "message" && item.phase === "final_answer") {
			output.stopReason = "stop";
		}
	};
	const getSlot = <TType extends ResponsesOutputSlot["type"]>(
		outputIndex: number,
		type: TType,
	): Extract<ResponsesOutputSlot, { type: TType }> | undefined => {
		const slot = outputSlots.get(outputIndex);
		return slot?.type === type ? (slot as Extract<ResponsesOutputSlot, { type: TType }>) : undefined;
	};
	const pushToolCallDelta = (slot: ToolCallOutputSlot, delta: string | undefined): void => {
		if (delta === undefined) return;
		stream.push({
			type: "toolcall_delta",
			contentIndex: slot.contentIndex,
			delta,
			partial: output,
		});
	};
	const createSlot = (outputIndex: number, item: ResponseOutputItem): ResponsesOutputSlot | undefined => {
		if (item.type === "reasoning") {
			const block: ThinkingContent = { type: "thinking", thinking: "" };
			output.content.push(block);
			const slot = {
				type: "thinking",
				block,
				contentIndex: output.content.length - 1,
			} satisfies ResponsesOutputSlot;
			outputSlots.set(outputIndex, slot);
			stream.push({ type: "thinking_start", contentIndex: slot.contentIndex, partial: output });
			return slot;
		}
		if (item.type === "message") {
			applyMessagePhaseStopReason(item);
			const block: TextContent = { type: "text", text: "" };
			output.content.push(block);
			const slot = { type: "text", block, contentIndex: output.content.length - 1 } satisfies ResponsesOutputSlot;
			outputSlots.set(outputIndex, slot);
			stream.push({ type: "text_start", contentIndex: slot.contentIndex, partial: output });
			return slot;
		}
		if (item.type === "function_call") {
			const args = new ToolCallArgumentsStream(stream);
			const block: ToolCall = {
				type: "toolCall",
				id: `${item.call_id}|${item.id}`,
				name: item.name,
				arguments: {},
				...(item.namespace !== undefined ? { namespace: item.namespace } : {}),
			};
			if (item.arguments) args.appendTo(block, item.arguments);
			output.content.push(block);
			unfinishedToolCalls.add(block);
			const slot = {
				type: "toolCall",
				block,
				contentIndex: output.content.length - 1,
				input: { kind: "json", arguments: args },
			} satisfies ResponsesOutputSlot;
			outputSlots.set(outputIndex, slot);
			stream.push({ type: "toolcall_start", contentIndex: slot.contentIndex, partial: output });
			return slot;
		}
		if (item.type === "custom_tool_call") {
			const inputProperty = options?.grammarToolInputProperties?.get(item.name) ?? "input";
			const input = item.input || "";
			const block: ToolCall = {
				type: "toolCall",
				id: `${item.call_id}|${item.id}`,
				name: item.name,
				arguments: { [inputProperty]: input },
				...(item.namespace !== undefined ? { namespace: item.namespace } : {}),
			};
			output.content.push(block);
			unfinishedToolCalls.add(block);
			const slot = {
				type: "toolCall",
				block,
				contentIndex: output.content.length - 1,
				input: customInput(inputProperty, input),
			} satisfies ResponsesOutputSlot;
			outputSlots.set(outputIndex, slot);
			stream.push({ type: "toolcall_start", contentIndex: slot.contentIndex, partial: output });
			return slot;
		}
		return undefined;
	};
	/** Whether `item` repeats a tool call that already ended: the same call, item, name and input. */
	const isRepeatedToolCall = (item: ResponseOutputItem): boolean => {
		if ((item.type !== "function_call" && item.type !== "custom_tool_call") || !item.call_id) return false;
		const id = `${item.call_id}|${item.id}`;
		return output.content.some((block) => {
			if (block.type !== "toolCall" || block.id !== id || block.name !== item.name) return false;
			if (unfinishedToolCalls.has(block)) return false;
			const input =
				item.type === "function_call"
					? parseToolCallArguments(item.arguments || "").arguments
					: { [options?.grammarToolInputProperties?.get(item.name) ?? "input"]: item.input || "" };
			return JSON.stringify(input) === JSON.stringify(block.arguments);
		});
	};
	const getOrCreateSlot = (outputIndex: number, item: ResponseOutputItem): ResponsesOutputSlot | undefined => {
		return outputSlots.get(outputIndex) ?? createSlot(outputIndex, item);
	};
	// Azure OpenAI can omit reasoning.encrypted_content from response.output_item.done
	// and provide it only in response.completed.response.output. Backfill the
	// persisted reasoning signature from the terminal response to keep store:false
	// multi-turn replay stateless. See https://github.com/earendil-works/pi/issues/6409.
	const backfillReasoningSignatures = (responseOutput: ResponseOutputItem[]): void => {
		for (const item of responseOutput) {
			if (item.type !== "reasoning" || !item.encrypted_content) continue;
			const block = reasoningBlocksById.get(item.id);
			if (!block?.thinkingSignature) continue;

			const storedItem = JSON.parse(block.thinkingSignature) as ResponseReasoningItem;
			if (storedItem.encrypted_content) continue;
			block.thinkingSignature = JSON.stringify({
				...storedItem,
				encrypted_content: item.encrypted_content,
			});
		}
	};
	const finalizeResponse = (
		response: Extract<ResponseStreamEvent, { type: "response.completed" | "response.incomplete" }>["response"],
	): void => {
		sawTerminalResponseEvent = true;
		if (options?.close) endTimer ??= setTimeout(options.close, RESPONSES_END_TIMEOUT_MS);
		backfillReasoningSignatures(response.output ?? []);
		if (emptyMessages) {
			for (const [index, { id, slot }] of emptyMessages) {
				const item = response.output?.[index];
				if (item?.type === "message" && item.id === id) {
					slot.block.text =
						item.content?.map((c) => (c.type === "output_text" ? c.text : c.refusal)).join("") ?? "";
				}
				endText(slot);
			}
			emptyMessages = undefined;
		}
		appendReasoningRemovals(output, response.input_transformations);
		if (response?.id) {
			output.responseId = response.id;
		}
		if (response?.usage) {
			const inputDetails = response.usage.input_tokens_details as
				| { cached_tokens?: number; cache_write_tokens?: number }
				| undefined;
			const cachedTokens = inputDetails?.cached_tokens || 0;
			const cacheWriteTokens = inputDetails?.cache_write_tokens || 0;
			output.usage = {
				// OpenAI includes cached and cache-write tokens in input_tokens, so subtract both.
				input: Math.max(0, (response.usage.input_tokens || 0) - cachedTokens - cacheWriteTokens),
				output: response.usage.output_tokens || 0,
				cacheRead: cachedTokens,
				cacheWrite: cacheWriteTokens,
				reasoning: response.usage.output_tokens_details?.reasoning_tokens || 0,
				totalTokens: response.usage.total_tokens || 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			};
		}
		calculateCost(model, output.usage);
		if (options?.applyServiceTierPricing) {
			const serviceTier = options.resolveServiceTier
				? options.resolveServiceTier(response?.service_tier, options.serviceTier)
				: (response?.service_tier ?? options.serviceTier);
			options.applyServiceTierPricing(output.usage, serviceTier);
		}
		// Map status to stop reason. For incomplete responses, retain the provider's
		// specific reason so max-output truncation and content filtering stay distinct.
		const status = response?.status;
		const incompleteDetails = response?.incomplete_details as { reason?: unknown } | null | undefined;
		const incompleteReason = typeof incompleteDetails?.reason === "string" ? incompleteDetails.reason : undefined;
		output.rawStopReason = incompleteReason ? `${status}.${incompleteReason}` : status;
		const mappedStop = mapStopReason(status, incompleteReason);
		output.stopReason = mappedStop.stopReason;
		if (mappedStop.errorMessage === undefined) delete output.errorMessage;
		else output.errorMessage = mappedStop.errorMessage;
		if (output.content.some((b) => b.type === "toolCall") && output.stopReason === "stop") {
			output.stopReason = "toolUse";
		}
	};

	const onProviderStreamEvent = options?.onProviderStreamEvent;
	const handleEvent = (event: ResponseStreamEvent): void => {
		if (event.type === "response.created") {
			output.responseId = event.response.id;
		} else if (event.type === "response.output_item.added") {
			createSlot(event.output_index, event.item);
		} else if (event.type === "response.reasoning_summary_text.delta") {
			const slot = getSlot(event.output_index, "thinking");
			if (!slot) return;
			slot.block.thinking += event.delta;
			stream.push({
				type: "thinking_delta",
				contentIndex: slot.contentIndex,
				delta: event.delta,
				partial: output,
			});
		} else if (event.type === "response.reasoning_summary_part.done") {
			const slot = getSlot(event.output_index, "thinking");
			if (!slot) return;
			slot.block.thinking += "\n\n";
			stream.push({
				type: "thinking_delta",
				contentIndex: slot.contentIndex,
				delta: "\n\n",
				partial: output,
			});
		} else if (event.type === "response.reasoning_text.delta") {
			const slot = getSlot(event.output_index, "thinking");
			if (!slot) return;
			slot.block.thinking += event.delta;
			stream.push({
				type: "thinking_delta",
				contentIndex: slot.contentIndex,
				delta: event.delta,
				partial: output,
			});
		} else if (event.type === "response.output_text.delta") {
			const slot = getSlot(event.output_index, "text");
			if (!slot) return;
			slot.block.text += event.delta;
			stream.push({
				type: "text_delta",
				contentIndex: slot.contentIndex,
				delta: event.delta,
				partial: output,
			});
		} else if (event.type === "response.refusal.delta") {
			const slot = getSlot(event.output_index, "text");
			if (!slot) return;
			slot.block.text += event.delta;
			stream.push({
				type: "text_delta",
				contentIndex: slot.contentIndex,
				delta: event.delta,
				partial: output,
			});
		} else if (event.type === "response.function_call_arguments.delta") {
			const slot = getSlot(event.output_index, "toolCall");
			if (slot?.input.kind !== "json") return;
			slot.input.arguments.appendTo(slot.block, event.delta);
			pushToolCallDelta(slot, event.delta);
		} else if (event.type === "response.function_call_arguments.done") {
			const slot = getSlot(event.output_index, "toolCall");
			if (slot?.input.kind !== "json") return;
			const delta = slot.input.arguments.replaceFor(slot.block, event.arguments);
			if (delta) pushToolCallDelta(slot, delta);
		} else if (event.type === "response.custom_tool_call_input.delta") {
			const slot = getSlot(event.output_index, "toolCall");
			if (slot?.input.kind !== "custom") return;
			pushToolCallDelta(slot, appendCustomInput(slot.block, slot.input, event.delta));
		} else if (event.type === "response.custom_tool_call_input.done") {
			const slot = getSlot(event.output_index, "toolCall");
			if (slot?.input.kind !== "custom") return;
			pushToolCallDelta(slot, closeCustomInput(slot.block, slot.input, event.input));
		} else if (event.type === "response.output_item.done") {
			const item = event.item;
			if (!outputSlots.has(event.output_index) && isRepeatedToolCall(item)) return;
			applyMessagePhaseStopReason(item);
			const slot = getOrCreateSlot(event.output_index, item);

			if (item.type === "reasoning" && slot?.type === "thinking") {
				const summaryText = item.summary?.map((s) => s.text).join("\n\n") || "";
				const contentText = item.content?.map((c) => c.text).join("\n\n") || "";
				slot.block.thinking = summaryText || contentText || slot.block.thinking;
				slot.block.thinkingSignature = JSON.stringify(item);
				reasoningBlocksById.set(item.id, slot.block);
				stream.push({
					type: "thinking_end",
					contentIndex: slot.contentIndex,
					content: slot.block.thinking,
					partial: output,
				});
				outputSlots.delete(event.output_index);
			} else if (item.type === "message" && slot?.type === "text") {
				const hadText = slot.block.text.length > 0;
				slot.block.text = item.content?.map((c) => (c.type === "output_text" ? c.text : c.refusal)).join("") || "";
				slot.block.textSignature = encodeTextSignatureV1(item.id, item.phase ?? undefined);
				// Some proxies close streamed text with a blank item. Wait for the matching
				// terminal message instead of persisting potentially redacted deltas.
				if (hadText && !slot.block.text && item.id && !sawTerminalResponseEvent) {
					emptyMessages ??= new Map();
					emptyMessages.set(event.output_index, { id: item.id, slot });
				} else {
					endText(slot);
				}
				outputSlots.delete(event.output_index);
			} else if (item.type === "function_call" && slot?.type === "toolCall" && slot.input.kind === "json") {
				if (item.arguments) slot.input.arguments.replaceFor(slot.block, item.arguments);
				const finished = slot.input.arguments.finish();
				slot.block.arguments = finished.arguments;
				if (finished.argumentsError !== undefined) slot.block.argumentsError = finished.argumentsError;
				// Keep the exact text for replay when it does not serialize back the same (#12444). Malformed or empty
				// text keeps the old replay of the parsed (empty) arguments.
				const text = slot.input.arguments.text;
				if (finished.argumentsError === undefined && text.trim() && text !== JSON.stringify(finished.arguments)) {
					slot.block.rawArguments = text;
				}
				if (item.namespace !== undefined) slot.block.namespace = item.namespace;
				unfinishedToolCalls.delete(slot.block);
				stream.push({
					type: "toolcall_end",
					contentIndex: slot.contentIndex,
					toolCall: slot.block,
					partial: output,
				});
				outputSlots.delete(event.output_index);
			} else if (item.type === "custom_tool_call" && slot?.type === "toolCall" && slot.input.kind === "custom") {
				pushToolCallDelta(slot, closeCustomInput(slot.block, slot.input, item.input));
				if (item.namespace !== undefined) slot.block.namespace = item.namespace;
				unfinishedToolCalls.delete(slot.block);
				stream.push({
					type: "toolcall_end",
					contentIndex: slot.contentIndex,
					toolCall: slot.block,
					partial: output,
				});
				outputSlots.delete(event.output_index);
			}
		} else if (event.type === "response.completed" || event.type === "response.incomplete") {
			finalizeResponse(event.response);
		} else if (event.type === "error") {
			throw new Error(`Error Code ${event.code}: ${event.message}` || "Unknown error");
		} else if (event.type === "response.failed") {
			sawTerminalResponseEvent = true;
			output.rawStopReason = event.response?.status;
			const error = event.response?.error;
			const details = event.response?.incomplete_details;
			const msg = error
				? `${error.code || "unknown"}: ${error.message || "no message"}`
				: details?.reason
					? `incomplete: ${details.reason}`
					: "Unknown error (no error details in response)";
			throw new Error(msg);
		}
	};

	const processEvent = (event: ResponseStreamEvent): void | Promise<void> => {
		if (onProviderStreamEvent) {
			const pending = onProviderStreamEvent(event, model);
			if (pending) return pending.then(() => handleEvent(event));
		}
		handleEvent(event);
	};

	const finish = (): void => {
		clearTimeout(endTimer);
		if (!sawTerminalResponseEvent) {
			throw new Error("OpenAI Responses stream ended before a terminal response event");
		}
		// The agent runs every tool call in the final message. Refuse to hand over calls whose
		// output_item.done never arrived: their arguments may be cut off or mixed up, e.g. when a
		// non-compliant server omits output_index.
		// ("stop" with a tool call: it was opened after the terminal event.)
		if (output.stopReason === "toolUse" || output.stopReason === "stop") {
			for (const toolCall of unfinishedToolCalls) {
				throw new Error(
					`OpenAI Responses stream completed with an unfinished tool call: ${toolCall.name} (${toolCall.id})`,
				);
			}
		}
	};

	return { processEvent, ended: () => sawTerminalResponseEvent, finish };
}

export async function processResponsesStream<TApi extends Api>(
	openaiStream: AsyncIterable<ResponseStreamEvent>,
	output: AssistantMessage,
	stream: AssistantMessageEventStream,
	model: Model<TApi>,
	options?: OpenAIResponsesStreamOptions,
): Promise<void> {
	const processor = createResponsesStreamProcessor(output, stream, model, options);
	for await (const event of openaiStream) {
		const pending = processor.processEvent(event);
		if (pending !== undefined) await pending;
	}
	processor.finish();
}

/**
 * Record the replayed reasoning items the API withheld from the model, with the reason for each.
 * From GPT-6.2 on, OpenAI removes reasoning that follows an edit of earlier input (`prefix_mismatch`)
 * and reasoning created under another organization, end user, or model. A removal is reported again
 * on every later request that replays the item, so the converter stops replaying the items removed for
 * good (OPENAI_REASONING_DROPS).
 *
 * `turn_boundary` removals are left out: models that use only current-turn reasoning (all models
 * before GPT-5.6) report every earlier turn's reasoning item on every request. That is their normal
 * behavior, and storing it would grow the session quadratically with the conversation.
 */
function appendReasoningRemovals(output: AssistantMessage, transformations: Response["input_transformations"]): void {
	// Wire input: older servers and proxies omit the field, and Codex tolerates malformed entries too.
	if (!Array.isArray(transformations)) return;
	const removals = transformations.filter(
		(transformation) =>
			transformation?.type === "reasoning" &&
			transformation.action === "removed" &&
			transformation.reason !== "turn_boundary",
	);
	if (removals.length === 0) return;
	appendAssistantMessageDiagnostic(output, {
		type: "openai_input_transformations",
		timestamp: Date.now(),
		details: {
			transformations: removals.map(({ type, id, action, reason }) => ({ type, id, action, reason })),
		},
	});
}

/** OpenAI names a removed reasoning item by its id, which the replayed item carries in its signature. */
const OPENAI_REASONING_DROPS: ReasoningDropFormat = {
	diagnostic: "openai_input_transformations",
	droppedType: "reasoning",
	keyField: "id",
	prefixReason: "prefix_mismatch",
	modelReason: "model_mismatch",
	blockKey(block) {
		if (!block.thinkingSignature) return undefined;
		// Session data: the signature is the reasoning item's JSON as the API returned it.
		try {
			const id = (JSON.parse(block.thinkingSignature) as { id?: unknown }).id;
			return typeof id === "string" ? id : undefined;
		} catch {
			return undefined;
		}
	},
};

type CustomInput = Extract<ToolCallInput, { kind: "custom" }>;

/** Stream state of a custom tool call that starts with `initialInput`. */
function customInput(property: string, initialInput: string): CustomInput {
	const buffer = { input: "", started: false, closed: false };
	return {
		kind: "custom",
		property,
		buffer,
		unsent: appendGrammarToolInputJsonDelta(buffer, property, initialInput) ?? "",
	};
}

/** Append to a streaming custom tool input; returns the matching piece of its JSON arguments text. */
function appendCustomInput(block: ToolCall, input: CustomInput, delta: string): string | undefined {
	return sendCustomInput(block, input, appendGrammarToolInputJsonDelta(input.buffer, input.property, delta));
}

/** Close a custom tool input with the provider's complete input, if it sent one. */
function closeCustomInput(block: ToolCall, input: CustomInput, finalInput: string | undefined): string | undefined {
	return sendCustomInput(block, input, closeGrammarToolInputJson(input.buffer, input.property, finalInput));
}

function sendCustomInput(block: ToolCall, input: CustomInput, jsonDelta: string | undefined): string | undefined {
	block.arguments = { [input.property]: input.buffer.input };
	if (input.unsent === "") return jsonDelta;
	const sent = input.unsent + (jsonDelta ?? "");
	input.unsent = "";
	return sent;
}

function mapStopReason(
	status: OpenAI.Responses.ResponseStatus | undefined,
	incompleteReason?: string,
): { stopReason: StopReason; errorMessage?: string } {
	if (!status) return { stopReason: "stop" };
	switch (status) {
		case "completed":
			return { stopReason: "stop" };
		case "incomplete":
			if (incompleteReason === "max_output_tokens") {
				return { stopReason: "length" };
			}
			return {
				stopReason: "error",
				errorMessage: incompleteReason
					? `Response incomplete: ${incompleteReason}`
					: "Response incomplete without a provider reason",
			};
		case "failed":
		case "cancelled":
			return { stopReason: "error" };
		// These two are wonky ...
		case "in_progress":
		case "queued":
			return { stopReason: "stop" };
		default: {
			const _exhaustive: never = status;
			throw new Error(`Unhandled stop reason: ${_exhaustive}`);
		}
	}
}
