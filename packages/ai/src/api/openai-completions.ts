import OpenAI from "openai";
import type {
	ChatCompletionAssistantMessageParam,
	ChatCompletionChunk,
	ChatCompletionContentPart,
	ChatCompletionContentPartImage,
	ChatCompletionContentPartText,
	ChatCompletionDeveloperMessageParam,
	ChatCompletionMessageParam,
	ChatCompletionMessageToolCall,
	ChatCompletionSystemMessageParam,
	ChatCompletionToolMessageParam,
} from "openai/resources/chat/completions.js";
import { calculateCost, clampThinkingLevel } from "../models.ts";
import type {
	AssistantMessage,
	CacheRetention,
	ChatTemplateKwargValue,
	ImageContent,
	JsonValue,
	Message,
	Model,
	OpenAICompletionsCompat,
	ProviderEnv,
	ProviderHeaders,
	SimpleStreamOptions,
	StopReason,
	StreamFunction,
	StreamOptions,
	SystemMessage,
	TextContent,
	ThinkingBudgets,
	ThinkingContent,
	ThinkingTokenBudgetField,
	Tool,
	ToolCall,
	ToolResultMessage,
	UserMessage,
} from "../types.ts";
import { formatProviderError, normalizeProviderError } from "../utils/error-body.ts";
import { AssistantMessageEventStream } from "../utils/event-stream.ts";
import { shortHash } from "../utils/hash.ts";
import { reportResponse } from "../utils/headers.ts";
import { hostMatches, hostOf } from "../utils/host.ts";
import { type ClientIdentity, getIdentityHeaders } from "../utils/identity.ts";
import {
	applyOpenRouterReportedCost,
	isOpenRouterModel,
	type OpenRouterUsageAccounting,
} from "../utils/openrouter-cost.ts";
import {
	applyOpenRouterNativeFinishReason,
	flagOpenRouterEmptyStop,
	readOpenRouterNativeFinishReason,
} from "../utils/openrouter-finish-reason.ts";
import { getProviderEnvValue } from "../utils/provider-env.ts";
import { getServerRetryDelayMs, retryProviderRequest } from "../utils/provider-retry.ts";
import { cacheRequestBody } from "../utils/request-body.ts";
import { beginRequestCache, type RequestCacheRun } from "../utils/request-cache.ts";
import { sanitizeSurrogates } from "../utils/sanitize-unicode.ts";
import { reusableClient } from "../utils/sdk-client.ts";
import { ToolCallArgumentsStream } from "../utils/streaming-json.ts";
import { getSystemMessageText, ownedSlice, renderSystemMessageUpdate } from "../utils/text.ts";
import {
	getDeclaredTools,
	getInitialSystemMessage,
	resolveTranscript,
	resolveTranscriptTools,
	type TranscriptContext,
} from "../utils/transcript.ts";
import {
	appendGrammarToolInputJsonDelta,
	closeGrammarToolInputJson,
	createGrammarToolInputProperties,
	type GrammarToolInputJsonBuffer,
	getGrammarToolInput,
	getJsonSchemaToolParameters,
	resolveGrammarConstrainedSampling,
	resolveJsonSchemaStrictSampling,
} from "./constrained-sampling.ts";
import { buildCopilotDynamicHeaders, hasCopilotVisionInput } from "./github-copilot-headers.ts";
import {
	appendOpenAIReasoningDetail,
	type CompletionsThinkingSignature,
	decodeLegacyToolCallReasoningDetail,
	decodeThinkingSignature,
	encodeThinkingSignature,
	type OpenAICompletionsReasoningField,
	type OpenAIReasoningDetail,
	parseOpenAIReasoningDetail,
} from "./openai-completions-reasoning.ts";
import { clampOpenAIPromptCacheKey } from "./openai-prompt-cache.ts";
import { consumeOpenAIStream, iterateOpenAIStream } from "./openai-sse.ts";
import {
	buildBaseOptions,
	clampThinkingBudgetToAnswerRoom,
	resolveSamplingParams,
	thinkingBudgetForLevel,
} from "./simple-options.ts";
import { limitToolCallId, toolCallIds, transformMessages } from "./transform-messages.ts";

/**
 * Check if conversation messages contain tool calls or tool results.
 * This is needed because Anthropic (via proxy) requires the tools param
 * to be present when messages include tool_calls or tool role messages.
 */
function hasHeader(headers: ProviderHeaders | undefined, name: string): boolean {
	if (!headers) return false;
	const expected = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === expected && value !== null && value.trim().length > 0) return true;
	}
	return false;
}

function getClientApiKey(provider: string, apiKey: string | undefined, headers: ProviderHeaders | undefined): string {
	if (apiKey) return apiKey;
	if (hasHeader(headers, "authorization") || hasHeader(headers, "cf-aig-authorization")) return "unused";
	throw new Error(`No API key for provider: ${provider}`);
}

function hasToolHistory(messages: Message[]): boolean {
	for (const msg of messages) {
		if (msg.role === "toolResult") {
			return true;
		}
		if (msg.role === "assistant") {
			if (msg.content.some((block) => block.type === "toolCall")) {
				return true;
			}
		}
	}
	return false;
}

function isImageContentBlock(block: { type: string }): block is ImageContent {
	return block.type === "image";
}

export interface OpenAICompletionsOptions extends StreamOptions {
	toolChoice?: OpenAI.Chat.Completions.ChatCompletionToolChoiceOption;
	reasoningEffort?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
	/** Token budgets per thinking level. Used when `compat.thinkingTokenBudgetField` or `compat.supportsThinkingTokenBudget` is set, or by `{ "$var": "thinking.budget" }`. */
	thinkingBudgets?: ThinkingBudgets;
}

export interface ConvertCompletionsMessagesOptions {
	grammarToolInputProperties?: ReadonlyMap<string, string>;
	/** Reuse what unchanged messages converted to in the conversation's previous requests (request-cache.ts). */
	cache?: RequestCacheRun;
}

interface OpenAICompatCacheControl {
	type: "ephemeral";
	ttl?: string;
}

type ResolvedOpenAICompletionsCompat = Omit<
	Required<OpenAICompletionsCompat>,
	| "cacheControlFormat"
	| "supportsThinkingTokenBudget"
	| "promptCacheKeyMode"
	| "thinkingTokenBudgetField"
	| "supportsMidConvoSystemMessages"
	| "supportsMidConvoToolAdditions"
	| "vllmPriority"
> & {
	cacheControlFormat?: OpenAICompletionsCompat["cacheControlFormat"];
	promptCacheKeyMode?: OpenAICompletionsCompat["promptCacheKeyMode"];
	supportsThinkingTokenBudget?: OpenAICompletionsCompat["supportsThinkingTokenBudget"];
	thinkingTokenBudgetField?: OpenAICompletionsCompat["thinkingTokenBudgetField"];
	supportsMidConvoSystemMessages?: OpenAICompletionsCompat["supportsMidConvoSystemMessages"];
	supportsMidConvoToolAdditions?: OpenAICompletionsCompat["supportsMidConvoToolAdditions"];
	vllmPriority?: OpenAICompletionsCompat["vllmPriority"];
	requiresTypedEnums?: boolean;
};

type ResolvedChatTemplateKwargValue = string | number | boolean | null;

type ChatCompletionInstructionMessageParam = ChatCompletionDeveloperMessageParam | ChatCompletionSystemMessageParam;

type KimiToolSystemMessageParam = {
	role: "system";
	tools: OpenAI.Chat.Completions.ChatCompletionTool[];
};

type ChatCompletionAssistantMessageParamWithReasoning = ChatCompletionAssistantMessageParam &
	Partial<Record<OpenAICompletionsReasoningField, string>> & {
		reasoning_details?: JsonValue[];
		reasoning_opaque?: string;
	};

/** Gemini's thought signature on a tool call, in Google's OpenAI-compatible format (#12613, #10157). */
type GoogleToolCallExtraContent = { google: { thought_signature: string } };

type ChatCompletionMessageToolCallWithExtraContent = ChatCompletionMessageToolCall & {
	extra_content?: GoogleToolCallExtraContent;
};

type ChatCompletionTextPartWithCacheControl = ChatCompletionContentPartText & {
	cache_control?: OpenAICompatCacheControl;
};

type ChatCompletionToolWithCacheControl = OpenAI.Chat.Completions.ChatCompletionTool & {
	cache_control?: OpenAICompatCacheControl;
};

function resolveCacheRetention(cacheRetention?: CacheRetention, env?: ProviderEnv): CacheRetention {
	if (cacheRetention) {
		return cacheRetention;
	}
	if (getProviderEnvValue("PI_CACHE_RETENTION", env) === "long") {
		return "long";
	}
	return "short";
}

/**
 * Decode the interior `[start, end)` of a JSON string literal without allocating wrapper objects.
 * Returns `null` if the range contains an unescaped `"`, a raw control character (`< 0x20`), or an
 * escape sequence outside the fast set (`\"`, `\\`, `\/`, `\n`, `\r`, `\t`, `\b`, `\f`) so the caller
 * falls back to full `JSON.parse`.
 */
function decodeFastJsonStringSlice(raw: string, start: number, end: number): string | null {
	let out = "";
	let segStart = start;
	for (let i = start; i < end; i++) {
		const ch = raw.charCodeAt(i);
		if (ch === 0x22 /* " */ || ch < 0x20) return null;
		if (ch === 0x5c /* \ */) {
			if (i + 1 >= end) return null;
			if (i > segStart) out += raw.slice(segStart, i);
			const esc = raw.charCodeAt(i + 1);
			if (esc === 110 /* n */) out += "\n";
			else if (esc === 34 /* " */) out += '"';
			else if (esc === 92 /* \ */) out += "\\";
			else if (esc === 116 /* t */) out += "\t";
			else if (esc === 114 /* r */) out += "\r";
			else if (esc === 47 /* / */) out += "/";
			else if (esc === 98 /* b */) out += "\b";
			else if (esc === 102 /* f */) out += "\f";
			else return null;
			i++;
			segStart = i + 1;
		}
	}
	if (segStart === start) {
		const len = end - start;
		if (raw.length >= 4096 && len > 0 && len * 4 < raw.length) return ownedSlice(raw, start, end);
		return raw.slice(start, end);
	}
	return segStart < end ? out + raw.slice(segStart, end) : out;
}

/** Whether `idx` in `raw` is the value position immediately following `"<key>":` (with optional JSON whitespace). */
function isJsonFieldValueAt(raw: string, idx: number, key: string): boolean {
	let p = idx - 1;
	while (p >= 0) {
		const c = raw.charCodeAt(p);
		if (c === 32 || c === 9 || c === 10 || c === 13) p--;
		else break;
	}
	if (p < 0 || raw.charCodeAt(p) !== 58 /* : */) return false;
	p--;
	while (p >= 0) {
		const c = raw.charCodeAt(p);
		if (c === 32 || c === 9 || c === 10 || c === 13) p--;
		else break;
	}
	const keyToken = `"${key}"`;
	const start = p - keyToken.length + 1;
	return start >= 0 && raw.startsWith(keyToken, start);
}

const STREAM_DELTA_KEYS = new Set(["content", "role"]);
const TOOL_DELTA_KEYS = new Set(["tool_calls"]);
const TOOL_ITEM_KEYS = new Set(["index", "function"]);
const TOOL_FN_KEYS = new Set(["arguments"]);

function hasOnlyKeys(obj: object, allowed: Set<string>): boolean {
	for (const k in obj) {
		if (!allowed.has(k)) return false;
	}
	return true;
}

export const stream: StreamFunction<"openai-completions", OpenAICompletionsOptions> = (
	model: Model<"openai-completions">,
	context: TranscriptContext,
	options?: OpenAICompletionsOptions,
): AssistantMessageEventStream => {
	const stream = new AssistantMessageEventStream(options);
	const compat = getCompat(model);
	const normalizedContext = resolveTranscript(context, compat.supportsMidConvoSystemMessages);

	(async () => {
		const output: AssistantMessage = {
			role: "assistant",
			content: [],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "pending",
			timestamp: Date.now(),
		};

		// `reasoning_details` and `reasoning_opaque` are replay metadata, not user-visible stream deltas.
		// Keep them in memory during streaming and serialize once when the block is finalized.
		let streamedReasoningDetails: OpenAIReasoningDetail[] | undefined;
		let streamedReasoningField: OpenAICompletionsReasoningField | undefined;
		// Copilot sends one opaque value per reasoning segment; like its VS Code client, the latest one is
		// replayed with the concatenated reasoning text.
		let streamedReasoningOpaque: string | undefined;
		// Without either, the block keeps the reasoning field name it was created with.
		const applyStreamedReplayData = (block: ThinkingContent): void => {
			if (streamedReasoningDetails !== undefined) {
				block.thinkingSignature = encodeThinkingSignature({ kind: "details", details: streamedReasoningDetails });
			} else if (streamedReasoningOpaque !== undefined) {
				block.thinkingSignature = encodeThinkingSignature({
					kind: "opaque",
					field: streamedReasoningField,
					opaque: streamedReasoningOpaque,
				});
			}
		};

		let cache: RequestCacheRun | undefined;
		try {
			const apiKey = getClientApiKey(model.provider, options?.apiKey, options?.headers);
			const grammarToolInputProperties = createGrammarToolInputProperties(
				compat.supportsOpenAIGrammarTools ? getDeclaredTools(normalizedContext.messages) : undefined,
				compat.supportsOpenAIGrammarTools,
			);
			const cacheRetention = resolveCacheRetention(options?.cacheRetention, options?.env);
			const cacheSessionId = cacheRetention === "none" ? undefined : options?.sessionId;
			const client = createClient(
				model,
				normalizedContext,
				apiKey,
				options?.headers,
				options?.identity,
				options?.fetch,
			);
			const sessionHeaders = buildSessionAffinityHeaders(cacheSessionId, compat, options?.headers);
			cache = beginRequestCache("openai-completions", options, [
				model.id,
				model.provider,
				model.api,
				model.reasoning,
				model.input,
				compat,
				grammarToolInputProperties,
			]);
			let params = buildParams(
				model,
				normalizedContext,
				options,
				compat,
				cacheRetention,
				grammarToolInputProperties,
				cache,
			);
			const nextParams = await options?.onPayload?.(params, model);
			if (nextParams !== undefined) {
				params = nextParams as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming;
			}
			cacheRequestBody(client, params.messages, "messages", options?.sessionId, cache);
			const requestOptions = {
				...(options?.signal ? { signal: options.signal } : {}),
				...(options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
				...(sessionHeaders ? { headers: sessionHeaders } : {}),
				maxRetries: 0,
			};
			const { data: openaiStream, response } = await retryProviderRequest(
				() => client.chat.completions.create(params, requestOptions).withResponse(),
				{
					maxRetries: options?.maxRetries,
					maxRetryDelayMs: options?.maxRetryDelayMs,
					signal: options?.signal,
					onErrorResponse: (errorResponse) => options?.onResponse?.(errorResponse, model),
				},
			);
			cache?.end();
			if (options?.onResponse) await reportResponse(options.onResponse, response, model);
			stream.push({ type: "start", partial: output });

			// Stream state of a tool call, kept off the content block so it never reaches partials: JSON arguments, or
			// the input of a grammar (custom) tool.
			type ToolCallInput =
				| { readonly kind: "json"; readonly arguments: ToolCallArgumentsStream }
				| { readonly kind: "custom"; readonly property: string; readonly buffer: GrammarToolInputJsonBuffer };
			type ToolCallState = {
				streamIndex: number | undefined;
				block: ToolCall;
				contentIndex: number;
				input: ToolCallInput;
			};
			type StreamingBlock = TextContent | ThinkingContent | ToolCall;
			type StreamingToolCallDelta = {
				index?: number;
				id?: string;
				type?: string;
				function?: { name?: string; arguments?: string };
				custom?: { name?: string; input?: string };
				extra_content?: { google?: { thought_signature?: unknown } };
			};

			let textBlock: TextContent | null = null;
			let textBlockIndex = -1;
			let thinkingBlock: ThinkingContent | null = null;
			let thinkingBlockIndex = -1;
			let hasFinishReason = false;
			const isOpenRouter = isOpenRouterModel(model);
			// OpenRouter's native_finish_reason, only ever set for OpenRouter models, so the checks on it below
			// are OpenRouter-only. Kept across chunks so a trailing chunk that repeats finish_reason without it
			// does not drop it.
			let nativeFinishReason: string | undefined;
			const toolCallStatesByIndex = new Map<number, ToolCallState>();
			const toolCallStatesById = new Map<string, ToolCallState>();
			const toolCallStatesList: ToolCallState[] = [];
			const blocks = output.content as StreamingBlock[];
			const customInput = (property: string): ToolCallInput => ({
				kind: "custom",
				property,
				buffer: { input: "", started: false, closed: false },
			});
			const finishBlock = (block: StreamingBlock, contentIndex: number) => {
				if (block.type === "text") {
					stream.push({
						type: "text_end",
						contentIndex,
						content: block.text,
						partial: output,
					});
				} else if (block.type === "thinking") {
					applyStreamedReplayData(block);
					stream.push({
						type: "thinking_end",
						contentIndex,
						content: block.thinking,
						partial: output,
					});
				} else if (block.type === "toolCall") {
					let tcState: ToolCallState | undefined;
					for (let k = 0; k < toolCallStatesList.length; k++) {
						if (toolCallStatesList[k]!.block === block) {
							tcState = toolCallStatesList[k]!;
							break;
						}
					}
					if (!tcState) return;
					const input = tcState.input;
					if (input.kind === "custom") {
						const delta = closeGrammarToolInputJson(input.buffer, input.property, undefined);
						if (delta !== undefined) {
							stream.push({
								type: "toolcall_delta",
								contentIndex,
								delta,
								partial: output,
							});
						}
					} else {
						const finished = input.arguments.finish();
						block.arguments = finished.arguments;
						if (finished.argumentsError !== undefined) block.argumentsError = finished.argumentsError;
					}
					stream.push({
						type: "toolcall_end",
						contentIndex,
						toolCall: block,
						partial: output,
					});
				}
			};
			const ensureTextBlock = (): TextContent => {
				if (textBlock === null) {
					textBlock = { type: "text", text: "" };
					textBlockIndex = blocks.length;
					blocks.push(textBlock);
					stream.push({ type: "text_start", contentIndex: textBlockIndex, partial: output });
				}
				return textBlock;
			};
			const ensureThinkingBlock = (thinkingSignature: string): ThinkingContent => {
				if (thinkingBlock === null) {
					thinkingBlock = {
						type: "thinking",
						thinking: "",
						thinkingSignature,
					};
					thinkingBlockIndex = blocks.length;
					blocks.push(thinkingBlock);
					stream.push({ type: "thinking_start", contentIndex: thinkingBlockIndex, partial: output });
				}
				return thinkingBlock;
			};
			const ensureToolCallState = (toolCall: StreamingToolCallDelta): ToolCallState => {
				const streamIndex = typeof toolCall.index === "number" ? toolCall.index : undefined;
				let state = streamIndex !== undefined ? toolCallStatesByIndex.get(streamIndex) : undefined;
				if (state === undefined && toolCall.id) {
					state = toolCallStatesById.get(toolCall.id);
				}
				const name = toolCall.function?.name ?? toolCall.custom?.name ?? "";
				// Some hosts send every parallel call with index 0: a name with another id starts the next call.
				if (state?.block.id && toolCall.id && name && toolCall.id !== state.block.id) {
					state = toolCallStatesById.get(toolCall.id);
					if (state && streamIndex !== undefined) toolCallStatesByIndex.set(streamIndex, state);
					// The learned chunk names the call by its index.
					fastTemplateKind = null;
				}
				if (state === undefined) {
					// Note: the "input" fallback here should/must not be taken.  in case the LLM makes up
					// a tool we don't knwo about, we at least have a place to stash our stuff.
					const customInputProperty =
						toolCall.custom && !toolCall.function ? (grammarToolInputProperties.get(name) ?? "input") : undefined;
					const block: ToolCall = {
						type: "toolCall",
						id: toolCall.id || "",
						name,
						arguments: customInputProperty !== undefined ? { [customInputProperty]: "" } : {},
					};
					const contentIndex = blocks.length;
					blocks.push(block);
					state = {
						streamIndex,
						block,
						contentIndex,
						input:
							customInputProperty !== undefined
								? customInput(customInputProperty)
								: { kind: "json", arguments: new ToolCallArgumentsStream(stream) },
					};
					toolCallStatesList.push(state);
					if (streamIndex !== undefined) {
						toolCallStatesByIndex.set(streamIndex, state);
					}
					if (toolCall.id) {
						toolCallStatesById.set(toolCall.id, state);
					}
					stream.push({
						type: "toolcall_start",
						contentIndex,
						partial: output,
					});
					return state;
				}
				const block = state.block;
				if (streamIndex !== undefined && state.streamIndex === undefined) {
					state.streamIndex = streamIndex;
					toolCallStatesByIndex.set(streamIndex, state);
				}
				if (toolCall.id) {
					toolCallStatesById.set(toolCall.id, state);
				}
				if (!block.name && name) {
					block.name = name;
				}
				if (toolCall.custom && !toolCall.function && state.input.kind !== "custom") {
					const customInputProperty = grammarToolInputProperties.get(block.name) ?? "input";
					state.input.arguments.endPreview();
					block.arguments = { [customInputProperty]: "" };
					state.input = customInput(customInputProperty);
				}
				return state;
			};

			const onProviderStreamEvent = options?.onProviderStreamEvent;
			const providerStreamEventActive = (onProviderStreamEvent as { isActive?: () => boolean } | undefined)
				?.isActive;
			const hasActiveStreamObserver = (): boolean =>
				onProviderStreamEvent !== undefined &&
				(providerStreamEventActive === undefined || providerStreamEventActive());
			// Learned-template fast path for repetitive SSE text / tool-call argument chunks: skips JSON.parse and
			// intermediate wrapper object allocations when no provider_stream_event observer is attached.
			let fastTemplateKind: "text" | "toolcall" | null = null;
			let fastPrefix = "";
			let fastSuffix = "";
			let fastToolState: ToolCallState | undefined;

			const tryLearnFastTemplate = (
				raw: string,
				chunk: OpenAI.Chat.Completions.ChatCompletionChunk,
				choice: OpenAI.Chat.Completions.ChatCompletionChunk.Choice,
				choiceDelta: OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta,
				kind: "text" | "toolcall",
				deltaText: string,
				toolState?: ToolCallState,
			): void => {
				if (
					isOpenRouter ||
					hasActiveStreamObserver() ||
					!output.responseId ||
					(typeof chunk.model === "string" &&
						chunk.model.length > 0 &&
						chunk.model !== model.id &&
						!output.responseModel) ||
					chunk.usage ||
					(choice as any).usage ||
					choice.finish_reason ||
					!Array.isArray(chunk.choices) ||
					chunk.choices.length !== 1 ||
					deltaText.length === 0
				) {
					return;
				}
				if (kind === "text") {
					if (textBlock === null || !hasOnlyKeys(choiceDelta, STREAM_DELTA_KEYS)) return;
				} else {
					const tcArr = choiceDelta.tool_calls as StreamingToolCallDelta[] | undefined;
					if (
						!toolState ||
						toolState.input.kind !== "json" ||
						!hasOnlyKeys(choiceDelta, TOOL_DELTA_KEYS) ||
						!tcArr ||
						tcArr.length !== 1
					) {
						return;
					}
					const tc = tcArr[0]!;
					if (
						typeof tc.index !== "number" ||
						!tc.function ||
						!hasOnlyKeys(tc, TOOL_ITEM_KEYS) ||
						!hasOnlyKeys(tc.function, TOOL_FN_KEYS)
					) {
						return;
					}
				}
				const encoded = JSON.stringify(deltaText);
				const idx = raw.indexOf(encoded);
				if (idx <= 0 || raw.indexOf(encoded, idx + 1) !== -1) return;
				const key = kind === "text" ? "content" : "arguments";
				if (!isJsonFieldValueAt(raw, idx, key)) return;
				// A second field of that name could be the one found, when the delta itself is escaped in another way.
				const keyToken = `"${key}"`;
				if (raw.indexOf(keyToken) !== raw.lastIndexOf(keyToken)) return;
				fastTemplateKind = kind;
				fastPrefix = ownedSlice(raw, 0, idx + 1);
				fastSuffix = ownedSlice(raw, idx + encoded.length - 1, raw.length);
				fastToolState = toolState;
			};

			const tryFastRawData = (rawData: string): boolean => {
				if (fastTemplateKind === null || isOpenRouter || hasActiveStreamObserver()) {
					return false;
				}
				const minLen = fastPrefix.length + fastSuffix.length;
				if (rawData.length < minLen || !rawData.startsWith(fastPrefix) || !rawData.endsWith(fastSuffix)) {
					return false;
				}
				const decoded = decodeFastJsonStringSlice(rawData, fastPrefix.length, rawData.length - fastSuffix.length);
				if (decoded === null || decoded.length === 0) return false;
				if (fastTemplateKind === "text") {
					const block = textBlock;
					if (block === null) return false;
					block.text += decoded;
					if (!stream.skipsTextDeltas) {
						stream.push({
							type: "text_delta",
							contentIndex: textBlockIndex,
							delta: decoded,
							partial: output,
						});
					}
					return true;
				}
				const state = fastToolState;
				if (state === undefined || state.input.kind !== "json") return false;
				state.input.arguments.appendTo(state.block, decoded);
				if (!stream.skipsToolcallDeltas) {
					stream.push({
						type: "toolcall_delta",
						contentIndex: state.contentIndex,
						delta: decoded,
						partial: output,
					});
				}
				return true;
			};

			const processChunk = (chunk: OpenAI.Chat.Completions.ChatCompletionChunk, rawData?: string): void => {
				if (!chunk || typeof chunk !== "object") return;

				// OpenAI documents ChatCompletionChunk.id as the unique chat completion identifier,
				// and each chunk in a streamed completion carries the same id.
				output.responseId ||= chunk.id;
				if (typeof chunk.model === "string" && chunk.model.length > 0 && chunk.model !== model.id) {
					output.responseModel ||= chunk.model;
				}
				if (chunk.usage) {
					output.usage = parseChunkUsage(chunk.usage, model);
				}

				const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
				if (!choice) return;

				// Fallback: some providers (e.g., Moonshot) return usage
				// in choice.usage instead of the standard chunk.usage
				if (!chunk.usage && (choice as any).usage) {
					output.usage = parseChunkUsage((choice as any).usage, model);
				}

				if (isOpenRouter) {
					nativeFinishReason = readOpenRouterNativeFinishReason(choice) ?? nativeFinishReason;
				}

				if (choice.finish_reason) {
					output.rawStopReason = choice.finish_reason;
					const finishReasonResult = mapStopReason(choice.finish_reason);
					output.stopReason = finishReasonResult.stopReason;
					if (finishReasonResult.errorMessage) {
						output.errorMessage = finishReasonResult.errorMessage;
					}
					if (nativeFinishReason) {
						applyOpenRouterNativeFinishReason(output, choice.finish_reason, nativeFinishReason);
					}
					hasFinishReason = true;
				}

				const choiceDelta = choice.delta;
				if (choiceDelta) {
					// Handle reasoning before content: some proxies (e.g. LiteLLM) aggregate reasoning and
					// answer into one delta, and the thinking block must precede the text block.
					// Use the first non-empty reasoning field to avoid duplication.
					const deltaFields = choiceDelta as {
						reasoning_content?: unknown;
						reasoning?: unknown;
						reasoning_text?: unknown;
						reasoning_opaque?: unknown;
						reasoning_details?: unknown;
					};
					let foundReasoningField: OpenAICompletionsReasoningField | null = null;
					let reasoningDelta = "";
					const rc = deltaFields.reasoning_content;
					if (typeof rc === "string" && rc.length > 0) {
						foundReasoningField = "reasoning_content";
						reasoningDelta = rc;
					} else {
						const r = deltaFields.reasoning;
						if (typeof r === "string" && r.length > 0) {
							foundReasoningField = "reasoning";
							reasoningDelta = r;
						} else {
							const rt = deltaFields.reasoning_text;
							if (typeof rt === "string" && rt.length > 0) {
								foundReasoningField = "reasoning_text";
								reasoningDelta = rt;
							}
						}
					}

					if (foundReasoningField !== null) {
						const thinkingSignature =
							model.provider === "opencode-go" && foundReasoningField === "reasoning"
								? "reasoning_content"
								: foundReasoningField;
						streamedReasoningField = thinkingSignature;
						const block = ensureThinkingBlock(thinkingSignature);
						block.thinking += reasoningDelta;
						stream.push({
							type: "thinking_delta",
							contentIndex: thinkingBlockIndex,
							delta: reasoningDelta,
							partial: output,
						});
					}

					const reasoningOpaque = deltaFields.reasoning_opaque;
					if (typeof reasoningOpaque === "string" && reasoningOpaque.length > 0) {
						ensureThinkingBlock("");
						streamedReasoningOpaque = reasoningOpaque;
					}

					const reasoningDetails = deltaFields.reasoning_details;
					if (Array.isArray(reasoningDetails)) {
						for (let d = 0; d < reasoningDetails.length; d++) {
							const detail = parseOpenAIReasoningDetail(reasoningDetails[d]);
							if (!detail) continue;
							ensureThinkingBlock("");
							streamedReasoningDetails ??= [];
							appendOpenAIReasoningDetail(streamedReasoningDetails, detail);
						}
					}

					const contentDelta = choiceDelta.content;
					if (typeof contentDelta === "string" && contentDelta.length > 0) {
						const block = ensureTextBlock();
						block.text += contentDelta;
						stream.push({
							type: "text_delta",
							contentIndex: textBlockIndex,
							delta: contentDelta,
							partial: output,
						});
						if (rawData !== undefined) {
							tryLearnFastTemplate(rawData, chunk, choice, choiceDelta, "text", contentDelta);
						}
					}

					// A refusal comes in place of content and is shown as the answer, as in the Responses API.
					const refusalDelta = choiceDelta.refusal;
					if (typeof refusalDelta === "string" && refusalDelta.length > 0) {
						const block = ensureTextBlock();
						block.text += refusalDelta;
						stream.push({
							type: "text_delta",
							contentIndex: textBlockIndex,
							delta: refusalDelta,
							partial: output,
						});
					}

					// (null in every chunk without a tool call from SGLang and others.)
					const toolCallsDelta = choiceDelta.tool_calls as StreamingToolCallDelta[] | null | undefined;
					if (toolCallsDelta && toolCallsDelta.length > 0) {
						for (let t = 0; t < toolCallsDelta.length; t++) {
							const toolCall = toolCallsDelta[t]!;
							const state = ensureToolCallState(toolCall);
							const block = state.block;
							if (!block.id && toolCall.id) {
								block.id = toolCall.id;
								toolCallStatesById.set(toolCall.id, state);
							}
							// Gemini behind an OpenAI-compatible endpoint signs a tool call here and rejects the next
							// request when the call is replayed without it (#12613, #10157).
							const thoughtSignature = toolCall.extra_content?.google?.thought_signature;
							if (typeof thoughtSignature === "string" && thoughtSignature.length > 0) {
								block.thoughtSignature = thoughtSignature;
							}

							let delta = "";
							const input = state.input;
							if (toolCall.function?.arguments && input.kind === "json") {
								delta = toolCall.function.arguments;
								input.arguments.appendTo(block, delta);
							} else if (toolCall.custom?.input && input.kind === "custom") {
								delta =
									appendGrammarToolInputJsonDelta(input.buffer, input.property, toolCall.custom.input) ?? "";
								block.arguments = { [input.property]: input.buffer.input };
							}
							stream.push({
								type: "toolcall_delta",
								contentIndex: state.contentIndex,
								delta,
								partial: output,
							});
							if (
								toolCallsDelta.length === 1 &&
								delta.length > 0 &&
								input.kind === "json" &&
								rawData !== undefined
							) {
								tryLearnFastTemplate(rawData, chunk, choice, choiceDelta, "toolcall", delta, state);
							}
						}
					}
				}
			};

			if (stream.hasDirectConsumer()) {
				await consumeOpenAIStream(
					openaiStream,
					response,
					(chunk, rawData) => {
						if (onProviderStreamEvent) {
							const pending = onProviderStreamEvent(chunk, model);
							if (pending) return pending.then(() => processChunk(chunk, rawData));
						}
						processChunk(chunk, rawData);
					},
					client,
					tryFastRawData,
				);
				fastToolState = undefined;
				fastPrefix = "";
				fastSuffix = "";
				fastTemplateKind = null;
			} else {
				for await (const chunk of iterateOpenAIStream(openaiStream, response, client)) {
					if (onProviderStreamEvent) {
						const pending = onProviderStreamEvent(chunk, model);
						if (pending) await pending;
					}
					processChunk(chunk);
				}
			}

			for (let i = 0; i < blocks.length; i++) {
				finishBlock(blocks[i]!, i);
			}
			if (options?.signal?.aborted) {
				throw new Error("Request was aborted");
			}

			if (output.stopReason === "aborted") {
				throw new Error("Request was aborted");
			}
			if (!hasFinishReason && !compat.supportsFinishReason) {
				output.stopReason = output.content.some((block) => block.type === "toolCall") ? "toolUse" : "stop";
			}
			if (nativeFinishReason) {
				flagOpenRouterEmptyStop(output, nativeFinishReason);
			}
			// Tools are sent as `tools`; the `function_call` that preceded `tool_calls` has no call id to answer.
			if (output.rawStopReason === "function_call" && !output.content.some((block) => block.type === "toolCall")) {
				throw new Error(
					"Provider answered with a legacy function_call, which is not supported (expected tool_calls)",
				);
			}
			if (output.stopReason === "error") {
				throw new Error(output.errorMessage || "Provider returned an error stop reason");
			}
			if ((compat.supportsFinishReason && !hasFinishReason) || output.stopReason === "pending") {
				throw new Error("Stream ended without finish_reason");
			}

			stream.push({ type: "done", reason: output.stopReason, message: output });
			stream.end();
		} catch (error) {
			cache?.end();
			for (const block of output.content) {
				if (block.type === "thinking") {
					applyStreamedReplayData(block);
				}
			}
			output.stopReason = options?.signal?.aborted ? "aborted" : "error";
			output.errorMessage = formatProviderError(normalizeProviderError(error));
			const retryAfterMs = getServerRetryDelayMs(error);
			if (retryAfterMs !== undefined) output.retryAfterMs = retryAfterMs;
			// Some providers via OpenRouter give additional information in this field.
			// normalizeProviderError already stringifies the parsed body (error.error)
			// into errorMessage, so only append the raw metadata when it is not already
			// present to avoid double-printing it.
			const rawMetadata = (error as any)?.error?.metadata?.raw;
			if (rawMetadata && !output.errorMessage.includes(String(rawMetadata))) {
				output.errorMessage += `\n${rawMetadata}`;
			}
			stream.push({ type: "error", reason: output.stopReason, error: output });
			stream.end();
		}
	})();

	return stream;
};

export const streamSimple: StreamFunction<"openai-completions", SimpleStreamOptions> = (
	model: Model<"openai-completions">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream => {
	getClientApiKey(model.provider, options?.apiKey, options?.headers);

	const base = {
		...buildBaseOptions(model, context, options, options?.apiKey),
		toolChoice: options?.toolChoice,
	} satisfies OpenAICompletionsOptions;
	const clampedReasoning = options?.reasoning ? clampThinkingLevel(model, options.reasoning) : undefined;
	const reasoningEffort = clampedReasoning === "off" ? undefined : clampedReasoning;

	return stream(model, context, {
		...base,
		reasoningEffort,
		thinkingBudgets: options?.thinkingBudgets,
	} satisfies OpenAICompletionsOptions);
};

function hasHeaderKeyCaseInsensitive(headers: ProviderHeaders | undefined, lowerName: string): boolean {
	if (!headers) return false;
	for (const key of Object.keys(headers)) {
		if (key.toLowerCase() === lowerName) return true;
	}
	return false;
}

function buildSessionAffinityHeaders(
	sessionId: string | undefined,
	compat: ResolvedOpenAICompletionsCompat,
	optionsHeaders: ProviderHeaders | undefined,
): Record<string, string> | undefined {
	if (!sessionId || !compat.sendSessionAffinityHeaders) return undefined;
	const out: Record<string, string> = {};
	let count = 0;
	const setIfNotOverridden = (name: string) => {
		if (!hasHeaderKeyCaseInsensitive(optionsHeaders, name)) {
			out[name] = sessionId;
			count++;
		}
	};
	if (compat.sessionAffinityFormat === "openrouter") {
		setIfNotOverridden("x-session-id");
	} else {
		if (compat.sessionAffinityFormat === "openai") {
			setIfNotOverridden("session_id");
		}
		setIfNotOverridden("x-client-request-id");
		setIfNotOverridden("x-session-affinity");
	}
	return count > 0 ? out : undefined;
}

function createClient(
	model: Model<"openai-completions">,
	context: TranscriptContext,
	apiKey: string,
	optionsHeaders?: ProviderHeaders,
	identity?: ClientIdentity,
	fetch?: typeof globalThis.fetch,
) {
	const headers: ProviderHeaders = { ...getIdentityHeaders(model, identity), ...model.headers };
	if (model.provider === "github-copilot") {
		const hasImages = hasCopilotVisionInput(context.messages);
		const copilotHeaders = buildCopilotDynamicHeaders({
			messages: context.messages,
			hasImages,
		});
		Object.assign(headers, copilotHeaders);
	}

	// Merge options headers last so they can override defaults
	if (optionsHeaders) {
		Object.assign(headers, optionsHeaders);
	}

	return reusableClient(
		{ apiKey, baseUrl: model.baseUrl, headers, fetch },
		() =>
			new OpenAI({
				apiKey,
				baseURL: model.baseUrl,
				dangerouslyAllowBrowser: true,
				fetch,
				defaultHeaders: headers,
			}),
	);
}

/** The context has already been resolved for this model. A collapsed transcript stores all tools in its head. */
function getCompletionsTranscriptTools(context: TranscriptContext, compat: ResolvedOpenAICompletionsCompat) {
	if (!compat.supportsMidConvoSystemMessages) {
		const head = getInitialSystemMessage(context.messages);
		return { requestTools: head?.toolsAdded ?? [], foldedSystemMessages: head ? 1 : 0 };
	}
	return resolveTranscriptTools(context.messages, compat.supportsMidConvoToolAdditions ? "additions" : "none");
}

function buildParams(
	model: Model<"openai-completions">,
	context: TranscriptContext,
	options: OpenAICompletionsOptions | undefined,
	compat: ResolvedOpenAICompletionsCompat,
	cacheRetention: CacheRetention,
	grammarToolInputProperties: ReadonlyMap<string, string>,
	cache?: RequestCacheRun,
) {
	const transcriptTools = getCompletionsTranscriptTools(context, compat);
	const messages = convertResolvedMessages(model, context, compat, transcriptTools.foldedSystemMessages, {
		grammarToolInputProperties,
		cache,
	});
	const cacheControl = getCompatCacheControl(compat, cacheRetention);
	const promptCacheKeyMode = compat.promptCacheKeyMode ?? "auto";
	const supportsPromptCacheKey =
		promptCacheKeyMode === "enabled" ||
		(promptCacheKeyMode === "auto" &&
			(hostMatches(hostOf(model.baseUrl), "api.openai.com") ||
				(cacheRetention === "long" && compat.supportsLongCacheRetention)));

	const params: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
		model: model.id,
		messages,
		stream: true,
		prompt_cache_key:
			cacheRetention !== "none" && supportsPromptCacheKey
				? clampOpenAIPromptCacheKey(options?.sessionId)
				: undefined,
		prompt_cache_retention: cacheRetention === "long" && compat.supportsLongCacheRetention ? "24h" : undefined,
	};

	if (compat.supportsUsageInStreaming !== false) {
		params.stream_options = { include_usage: true };
	}

	if (compat.supportsStore) {
		params.store = false;
	}

	if (options?.maxTokens) {
		if (compat.maxTokensField === "max_tokens") {
			// Deprecated by OpenAI, but some OpenAI-compatible providers only accept max_tokens.
			(params as { max_tokens?: number }).max_tokens = options.maxTokens;
		} else {
			params.max_completion_tokens = options.maxTokens;
		}
	}

	if (options?.temperature !== undefined) {
		params.temperature = options.temperature;
	}

	if (transcriptTools.requestTools.length > 0) {
		params.tools = convertTools(transcriptTools.requestTools, compat, cache !== undefined);
		if (compat.zaiToolStream) {
			(params as any).tool_stream = true;
		}
	} else if (compat.requiresToolsWithToolHistory && hasToolHistory(context.messages)) {
		params.tools = [];
	}

	if (cacheControl) {
		applyAnthropicCacheControl(messages, params.tools, cacheControl);
	}

	if (options?.toolChoice) {
		params.tool_choice = options.toolChoice;
	}

	if (compat.vllmPriority !== undefined) {
		(params as any).priority = compat.vllmPriority;
	}

	const thinkingTokenBudgetField = resolveThinkingTokenBudgetField(compat);
	const thinkingBudget = resolveClampedThinkingBudget(model, options, params);

	if (compat.thinkingFormat === "zai" && model.reasoning) {
		const zaiParams = params as Omit<typeof params, "reasoning_effort"> & {
			thinking?: { type: "enabled" | "disabled"; clear_thinking?: boolean };
			reasoning_effort?: string;
		};
		zaiParams.thinking = options?.reasoningEffort ? { type: "enabled", clear_thinking: false } : { type: "disabled" };
		if (options?.reasoningEffort && compat.supportsReasoningEffort) {
			const mappedEffort = model.thinkingLevelMap?.[options.reasoningEffort];
			const effort = mappedEffort === undefined ? options.reasoningEffort : mappedEffort;
			if (typeof effort === "string") {
				zaiParams.reasoning_effort = effort;
			}
		}
	} else if (compat.thinkingFormat === "qwen" && model.reasoning) {
		(params as any).enable_thinking = !!options?.reasoningEffort;
		if (options?.reasoningEffort && compat.supportsReasoningEffort) {
			const effort = model.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort;
			if (typeof effort === "string") {
				(params as any).reasoning_effort = effort;
			}
		}
	} else if (compat.thinkingFormat === "qwen-chat-template" && model.reasoning) {
		(params as any).chat_template_kwargs = {
			enable_thinking: !!options?.reasoningEffort,
			preserve_thinking: true,
		};
	} else if (compat.thinkingFormat === "chat-template" && model.reasoning) {
		const chatTemplateKwargs = buildChatTemplateValues(model, options, compat.chatTemplateKwargs, thinkingBudget);
		if (chatTemplateKwargs) {
			(params as any).chat_template_kwargs = chatTemplateKwargs;
		}
	} else if (compat.thinkingFormat === "baseten" && model.reasoning) {
		const basetenParams = params as Omit<typeof params, "reasoning_effort"> & {
			chat_template_args?: Record<string, ResolvedChatTemplateKwargValue>;
			reasoning_effort?: string;
		};
		const chatTemplateArgs = buildChatTemplateValues(model, options, compat.chatTemplateArgs, thinkingBudget);
		if (chatTemplateArgs) {
			basetenParams.chat_template_args = chatTemplateArgs;
		}
		if (compat.supportsReasoningEffort) {
			const requestedEffort = options?.reasoningEffort;
			const mappedEffort = requestedEffort ? model.thinkingLevelMap?.[requestedEffort] : model.thinkingLevelMap?.off;
			const effort = mappedEffort === undefined ? requestedEffort : mappedEffort;
			if (typeof effort === "string") {
				basetenParams.reasoning_effort = effort;
			}
		}
	} else if (compat.thinkingFormat === "deepseek" && model.reasoning) {
		if (options?.reasoningEffort) {
			(params as any).thinking = { type: "enabled" };
		} else if (model.thinkingLevelMap?.off !== null) {
			(params as any).thinking = { type: "disabled" };
		}
		if (options?.reasoningEffort && compat.supportsReasoningEffort) {
			(params as any).reasoning_effort =
				model.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort;
		}
	} else if (compat.thinkingFormat === "openrouter" && model.reasoning) {
		// OpenRouter normalizes reasoning across providers via a nested reasoning object.
		const openRouterParams = params as typeof params & { reasoning?: { effort?: string } };
		if (options?.reasoningEffort) {
			openRouterParams.reasoning = {
				effort: model.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort,
			};
		} else if (model.thinkingLevelMap?.off !== null) {
			openRouterParams.reasoning = { effort: model.thinkingLevelMap?.off ?? "none" };
		}
	} else if (compat.thinkingFormat === "together" && model.reasoning) {
		const togetherParams = params as Omit<typeof params, "reasoning_effort"> & {
			reasoning?: { enabled: boolean };
			reasoning_effort?: string;
		};
		togetherParams.reasoning = { enabled: !!options?.reasoningEffort };
		if (options?.reasoningEffort && compat.supportsReasoningEffort) {
			togetherParams.reasoning_effort = model.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort;
		}
	} else if (compat.thinkingFormat === "string-thinking" && model.reasoning) {
		const stringThinkingParams = params as typeof params & { thinking?: string };
		if (options?.reasoningEffort) {
			stringThinkingParams.thinking = model.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort;
		} else if (model.thinkingLevelMap?.off !== null) {
			stringThinkingParams.thinking = model.thinkingLevelMap?.off ?? "none";
		}
	} else if (options?.reasoningEffort && model.reasoning && compat.supportsReasoningEffort) {
		// OpenAI-style reasoning_effort
		(params as any).reasoning_effort = model.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort;
	} else if (!options?.reasoningEffort && model.reasoning && compat.supportsReasoningEffort) {
		const offValue = model.thinkingLevelMap?.off;
		if (typeof offValue === "string") {
			(params as any).reasoning_effort = offValue;
		}
	}

	// Cap reasoning with a top-level budget field. Independent of thinkingFormat: the
	// same server can serve zai, qwen or chat-template models. Reasoning and the answer
	// share max_tokens here, so an uncapped reasoning phase can consume the whole
	// response and leave no answer and no tool call.
	if (thinkingTokenBudgetField && thinkingBudget !== undefined) {
		Object.assign(params, { [thinkingTokenBudgetField]: thinkingBudget });
	}

	// OpenRouter provider routing preferences
	if (model.compat?.openRouterRouting) {
		(params as any).provider = model.compat.openRouterRouting;
	}

	// Vercel AI Gateway provider routing preferences
	if (model.compat?.vercelGatewayRouting) {
		const routing = model.compat.vercelGatewayRouting;
		if (routing.only || routing.order) {
			const gatewayOptions: Record<string, string[]> = {};
			if (routing.only) gatewayOptions.only = routing.only;
			if (routing.order) gatewayOptions.order = routing.order;
			(params as any).providerOptions = { gateway: gatewayOptions };
		}
	}

	// Last so model and request sampling parameters override named request fields.
	const samplingParams = resolveSamplingParams(model, options?.reasoningEffort ?? "off", options?.samplingParams);
	if (samplingParams) {
		Object.assign(params, samplingParams);
	}

	return params;
}

function resolveThinkingTokenBudgetField(
	compat: Pick<OpenAICompletionsCompat, "thinkingTokenBudgetField" | "supportsThinkingTokenBudget">,
): ThinkingTokenBudgetField | undefined {
	if (compat.thinkingTokenBudgetField) return compat.thinkingTokenBudgetField;
	if (compat.supportsThinkingTokenBudget) return "thinking_token_budget";
	return undefined;
}

function resolveClampedThinkingBudget(
	model: Model<"openai-completions">,
	options: OpenAICompletionsOptions | undefined,
	params: { max_tokens?: number | null; max_completion_tokens?: number | null },
): number | undefined {
	if (!options?.reasoningEffort || !model.reasoning) return undefined;
	const ceiling = params.max_tokens ?? params.max_completion_tokens ?? model.maxTokens;
	const budget = clampThinkingBudgetToAnswerRoom(
		thinkingBudgetForLevel(options.reasoningEffort, options.thinkingBudgets),
		ceiling,
	);
	return budget > 0 ? budget : undefined;
}

function buildChatTemplateValues(
	model: Model<"openai-completions">,
	options: OpenAICompletionsOptions | undefined,
	values: Record<string, ChatTemplateKwargValue>,
	thinkingBudget?: number,
): Record<string, ResolvedChatTemplateKwargValue> | undefined {
	const resolvedValues: Record<string, ResolvedChatTemplateKwargValue> = {};

	for (const [key, value] of Object.entries(values)) {
		const resolved = resolveChatTemplateKwargValue(model, options, value, thinkingBudget);
		if (resolved !== undefined) {
			resolvedValues[key] = resolved;
		}
	}

	return Object.keys(resolvedValues).length > 0 ? resolvedValues : undefined;
}

function resolveChatTemplateKwargValue(
	model: Model<"openai-completions">,
	options: OpenAICompletionsOptions | undefined,
	value: ChatTemplateKwargValue,
	thinkingBudget?: number,
): ResolvedChatTemplateKwargValue | undefined {
	if (typeof value !== "object" || value === null) {
		return value;
	}

	const reasoningEffort = options?.reasoningEffort;
	if (!reasoningEffort && value.omitWhenOff) {
		return undefined;
	}
	if (value.$var === "thinking.enabled") {
		return !!reasoningEffort;
	}
	if (value.$var === "thinking.budget") {
		return thinkingBudget;
	}

	const mappedValue = reasoningEffort ? model.thinkingLevelMap?.[reasoningEffort] : model.thinkingLevelMap?.off;
	return mappedValue === undefined ? reasoningEffort : typeof mappedValue === "string" ? mappedValue : undefined;
}

function getCompatCacheControl(
	compat: ResolvedOpenAICompletionsCompat,
	cacheRetention: CacheRetention,
): OpenAICompatCacheControl | undefined {
	if (compat.cacheControlFormat !== "anthropic" || cacheRetention === "none") {
		return undefined;
	}

	const ttl = cacheRetention === "long" && compat.supportsLongCacheRetention ? "1h" : undefined;
	return { type: "ephemeral", ...(ttl ? { ttl } : {}) };
}

function applyAnthropicCacheControl(
	messages: ChatCompletionMessageParam[],
	tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined,
	cacheControl: OpenAICompatCacheControl,
): void {
	addCacheControlToSystemPrompt(messages, cacheControl);
	addCacheControlToLastTool(tools, cacheControl);
	addCacheControlToLastConversationMessage(messages, cacheControl);
}

function addCacheControlToSystemPrompt(
	messages: ChatCompletionMessageParam[],
	cacheControl: OpenAICompatCacheControl,
): void {
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i];
		if (message.role === "system" || message.role === "developer") {
			// On a copy: a system message before a request-cache.ts checkpoint's boundary is sent again as it was made.
			const copy = {
				...message,
				...(Array.isArray(message.content) ? { content: message.content.map((part) => ({ ...part })) } : {}),
			} as ChatCompletionInstructionMessageParam;
			addCacheControlToInstructionMessage(copy, cacheControl);
			messages[i] = copy;
			return;
		}
	}
}

function addCacheControlToLastConversationMessage(
	messages: ChatCompletionMessageParam[],
	cacheControl: OpenAICompatCacheControl,
): void {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role === "user" || message.role === "assistant" || message.role === "tool") {
			// On a copy: the message may be reused by the next request (request-cache.ts), where it is not the last.
			const copy = (
				Array.isArray(message.content)
					? { ...message, content: message.content.map((part) => ({ ...part })) }
					: { ...message }
			) as ChatCompletionMessageParam;
			if (addCacheControlToMessage(copy, cacheControl)) {
				messages[i] = copy;
				return;
			}
		}
	}
}

function addCacheControlToLastTool(
	tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined,
	cacheControl: OpenAICompatCacheControl,
): void {
	if (!tools || tools.length === 0) {
		return;
	}

	const lastTool = tools[tools.length - 1] as ChatCompletionToolWithCacheControl;
	// On a copy: convertTools caches tool definitions across turns, where cache_control may not apply.
	tools[tools.length - 1] = { ...lastTool, cache_control: cacheControl } as ChatCompletionToolWithCacheControl;
}

function addCacheControlToInstructionMessage(
	message: ChatCompletionInstructionMessageParam,
	cacheControl: OpenAICompatCacheControl,
): boolean {
	return addCacheControlToTextContent(message, cacheControl);
}

function addCacheControlToMessage(
	message: ChatCompletionMessageParam,
	cacheControl: OpenAICompatCacheControl,
): boolean {
	if (message.role === "user" || message.role === "assistant" || message.role === "tool") {
		return addCacheControlToTextContent(message, cacheControl);
	}
	return false;
}

function addCacheControlToTextContent(
	message:
		| ChatCompletionInstructionMessageParam
		| ChatCompletionAssistantMessageParam
		| ChatCompletionToolMessageParam
		| Extract<ChatCompletionMessageParam, { role: "user" }>,
	cacheControl: OpenAICompatCacheControl,
): boolean {
	const content = message.content;
	if (typeof content === "string") {
		if (content.length === 0) {
			return false;
		}
		message.content = [
			{
				type: "text",
				text: content,
				cache_control: cacheControl,
			},
		] as ChatCompletionTextPartWithCacheControl[];
		return true;
	}

	if (!Array.isArray(content)) {
		return false;
	}

	for (let i = content.length - 1; i >= 0; i--) {
		const part = content[i];
		if (part?.type === "text") {
			const textPart = part as ChatCompletionTextPartWithCacheControl;
			textPart.cache_control = cacheControl;
			return true;
		}
	}

	return false;
}

export function convertMessages(
	model: Model<"openai-completions">,
	context: TranscriptContext,
	compat: ResolvedOpenAICompletionsCompat,
	options?: ConvertCompletionsMessagesOptions,
): ChatCompletionMessageParam[] {
	const normalizedContext = resolveTranscript(context, compat.supportsMidConvoSystemMessages);
	const tools = getCompletionsTranscriptTools(normalizedContext, compat);
	return convertResolvedMessages(model, normalizedContext, compat, tools.foldedSystemMessages, options);
}

function convertResolvedMessages(
	model: Model<"openai-completions">,
	normalizedContext: TranscriptContext,
	compat: ResolvedOpenAICompletionsCompat,
	foldedSystemMessages: number,
	options?: ConvertCompletionsMessagesOptions,
): ChatCompletionMessageParam[] {
	const params: ChatCompletionMessageParam[] = [];

	const normalizeToolCallId = (id: string): string => {
		// Handle pipe-separated IDs from OpenAI Responses API
		// Format: {call_id}|{id} where {id} can be 400+ chars with special chars (+, /, =)
		// These come from providers like github-copilot, openai-codex, opencode
		// Extract just the call_id part and normalize it
		// Multiple tool calls in the same turn can share call_id but differ by item_id.
		// Preserve item-level uniqueness when replaying into Chat Completions, which
		// requires distinct tool call ids.
		if (id.includes("|")) {
			// Sanitize to allowed chars and truncate to 40 chars (OpenAI limit)
			const separatorIndex = id.indexOf("|");
			const callId = id.slice(0, separatorIndex).replace(/[^a-zA-Z0-9_-]/g, "_");
			const itemId = id.slice(separatorIndex + 1).replace(/[^a-zA-Z0-9_-]/g, "_");
			const combinedId = itemId.length > 0 ? `${callId}_${itemId}` : callId;
			if (combinedId.length <= 40) {
				return combinedId;
			}
			const hash = shortHash(id).slice(0, 8);
			const prefix = callId.slice(0, Math.max(1, 40 - hash.length - 1));
			return `${prefix}_${hash}`;
		}

		if (model.provider === "openai") return limitToolCallId(id, id, 40);
		return id;
	};

	const cache = options?.cache;
	const input = normalizedContext.messages;
	// What converting the messages before a checkpoint's boundary reads besides them and the cache context.
	const extras = [foldedSystemMessages];
	const resumed = cache?.resume<CompletionsState>(input, extras);
	const sources: (Message | undefined)[] = [];
	const transformedMessages = transformMessages(
		input,
		model,
		(id) => normalizeToolCallId(id),
		cache,
		cache ? sources : undefined,
	);
	const conversion: CompletionsConversion = { model, compat, options };
	const instructionRole = model.reasoning && compat.supportsDeveloperRole ? "developer" : "system";

	let lastRole: string | null = null;
	let systemIndex = 0;
	/** How many values the leading system message converted to: they are not part of a checkpoint. */
	let leadingValues = 0;

	const convertSystemMessage = (msg: SystemMessage, leading: boolean): void => {
		// transformMessages keeps system messages in order, so their position matches the transcript.
		const addedTools = systemIndex++ >= foldedSystemMessages ? (msg.toolsAdded ?? []) : [];
		if (addedTools.length > 0) {
			const kimiToolMessage: KimiToolSystemMessageParam = {
				role: "system",
				tools: convertTools(addedTools, compat, cache !== undefined),
			};
			params.push(kimiToolMessage as unknown as ChatCompletionMessageParam);
		}
		const text = leading ? getSystemMessageText(msg) : renderSystemMessageUpdate(msg);
		if (text.length > 0) {
			params.push({ role: instructionRole, content: sanitizeSurrogates(text) });
		}
	};

	if (resumed) {
		// The leading system message (rebuilt for every request) converts again; the checkpoint holds the rest.
		const leading = input[0];
		if (leading?.role === "system") convertSystemMessage(leading, true);
		leadingValues = params.length;
		cache?.pushResumed(params);
		lastRole = resumed.state.lastRole;
		systemIndex = resumed.state.systemIndex;
	}
	const boundary = cache?.boundaryIndex();

	for (let i = 0; i < transformedMessages.length; i++) {
		const msg = transformedMessages[i];
		if (i === boundary) cache?.capture(extras, params.slice(leadingValues), { lastRole, systemIndex });
		// Some providers don't allow user messages directly after tool results
		// Insert a synthetic assistant message to bridge the gap
		if (compat.requiresAssistantAfterToolResult && lastRole === "toolResult" && msg.role === "user") {
			params.push({
				role: "assistant",
				content: "I have processed the tool results.",
			});
		}

		if (msg.role === "system") {
			const leading = i === 0 && !resumed;
			convertSystemMessage(msg, leading);
			if (leading) leadingValues = params.length;
		} else if (msg.role === "user") {
			// With the cache, an unchanged message's values are reused (request-cache.ts); the conversions are module
			// functions given their inputs, so a reused message costs no closure.
			const source = sources[i];
			const converted =
				cache && source
					? cache.unitOf(source, undefined, params, convertUserMessage, msg, conversion, undefined)
					: convertUserMessage(params, msg);
			if (!converted) continue;
		} else if (msg.role === "assistant") {
			const source = sources[i];
			const converted =
				cache && source
					? cache.unitOf(source, undefined, params, convertAssistantMessage, msg, conversion, undefined)
					: convertAssistantMessage(params, msg, conversion);
			if (!converted) continue;
		} else if (msg.role === "toolResult") {
			let j = i;
			while (j < transformedMessages.length && transformedMessages[j].role === "toolResult") j++;
			// A tool result's conversion also reads its (possibly renamed) tool call id.
			if (!cache) {
				lastRole = convertToolResults(params, transformedMessages, i, conversion);
			} else if (j === i + 1) {
				const source = sources[i];
				const extra = (msg as ToolResultMessage).toolCallId;
				lastRole = source
					? cache.unitOf(source, extra, params, convertToolResults, transformedMessages, i, conversion)
					: convertToolResults(params, transformedMessages, i, conversion);
			} else {
				const unitSources = sources.slice(i, j);
				const extra = toolCallIds(transformedMessages.slice(i, j) as ToolResultMessage[]);
				lastRole = unitSources.includes(undefined)
					? convertToolResults(params, transformedMessages, i, conversion)
					: cache.unitWith(
							unitSources as Message[],
							extra,
							params,
							convertToolResults,
							transformedMessages,
							i,
							conversion,
						);
			}
			i = j - 1;
			continue;
		}

		lastRole = msg.role;
	}

	return params;
}

/** What the conversion loop carries from one message to the next (kept in a request-cache.ts checkpoint). */
interface CompletionsState {
	lastRole: string | null;
	systemIndex: number;
}

/** What converting a message reads besides the message: the same for every message of a request. */
interface CompletionsConversion {
	model: Model<"openai-completions">;
	compat: ResolvedOpenAICompletionsCompat;
	options: ConvertCompletionsMessagesOptions | undefined;
}

/** A user message onto `out`; false when it has no content to send. */
function convertUserMessage(out: unknown[], msg: UserMessage): boolean {
	if (typeof msg.content === "string") {
		out.push({
			role: "user",
			content: sanitizeSurrogates(msg.content),
		});
		return true;
	}
	const content: ChatCompletionContentPart[] = msg.content
		.filter((item) => item.type !== "text" || item.text.length > 0)
		.map((item): ChatCompletionContentPart => {
			if (item.type === "text") {
				return {
					type: "text",
					text: sanitizeSurrogates(item.text),
				} satisfies ChatCompletionContentPartText;
			} else {
				return {
					type: "image_url",
					image_url: {
						url: `data:${item.mimeType};base64,${item.data}`,
					},
				} satisfies ChatCompletionContentPartImage;
			}
		});
	if (content.length === 0) return false;
	out.push({
		role: "user",
		content,
	});
	return true;
}

/** An assistant message onto `out`; false when it has neither content nor tool calls (it is left out). */
function convertAssistantMessage(out: unknown[], msg: AssistantMessage, conversion: CompletionsConversion): boolean {
	const { model, compat, options } = conversion;
	// Some providers don't accept null content, use empty string instead
	const assistantMsg: ChatCompletionAssistantMessageParamWithReasoning = {
		role: "assistant",
		content: compat.requiresAssistantAfterToolResult || compat.requiresNonNullAssistantContent ? "" : null,
	};

	const assistantTextParts: ChatCompletionContentPartText[] = [];
	let assistantText = "";
	const thinkingBlocks: ThinkingContent[] = [];
	const nonEmptyThinkingBlocks: ThinkingContent[] = [];
	const toolCalls: ToolCall[] = [];
	const msgContent = msg.content;
	for (let i = 0; i < msgContent.length; i++) {
		const block = msgContent[i]!;
		if (block.type === "text") {
			if (block.text.trim().length > 0) {
				const sanitized = sanitizeSurrogates(block.text);
				if (compat.requiresThinkingAsText) {
					assistantTextParts.push({ type: "text", text: sanitized });
				}
				assistantText = assistantText.length === 0 ? sanitized : assistantText + sanitized;
			}
		} else if (block.type === "thinking") {
			thinkingBlocks.push(block);
			if (block.thinking.trim().length > 0) {
				nonEmptyThinkingBlocks.push(block);
			}
		} else if (block.type === "toolCall") {
			toolCalls.push(block);
		}
	}
	const reasoningReplay = resolveReasoningReplay(thinkingBlocks, toolCalls);

	if (nonEmptyThinkingBlocks.length > 0) {
		if (compat.requiresThinkingAsText) {
			// Convert thinking blocks to plain text (no tags to avoid model mimicking them)
			let thinkingText = "";
			for (let i = 0; i < nonEmptyThinkingBlocks.length; i++) {
				const s = sanitizeSurrogates(nonEmptyThinkingBlocks[i]!.thinking);
				thinkingText = i === 0 ? s : `${thinkingText}\n\n${s}`;
			}
			assistantMsg.content = [{ type: "text", text: thinkingText }, ...assistantTextParts];
		} else {
			// Always send assistant content as a plain string (OpenAI Chat Completions
			// API standard format). Sending as an array of {type:"text", text:"..."}
			// objects is non-standard and causes some models (e.g. DeepSeek V3.2 via
			// NVIDIA NIM) to mirror the content-block structure literally in their
			// output, producing recursive nesting like [{'type':'text','text':'[{...}]'}].
			if (assistantText.length > 0) {
				assistantMsg.content = assistantText;
			}

			// reasoning_details is the structured alternative to a raw reasoning field.
			if (reasoningReplay?.kind !== "details") {
				let field = reasoningReplay?.field;
				// Some servers read reasoning and reasoning_content as one field and refuse a message with both, so where
				// the fill below would add reasoning_content, the text goes there.
				if (
					field === "reasoning" &&
					(model.provider === "opencode-go" || compat.requiresReasoningContentOnAssistantMessages)
				) {
					field = "reasoning_content";
				}
				if (field) {
					let joined = "";
					for (let i = 0; i < nonEmptyThinkingBlocks.length; i++) {
						const t = nonEmptyThinkingBlocks[i]!.thinking;
						joined = i === 0 ? t : `${joined}\n${t}`;
					}
					assistantMsg[field] = joined;
				}
			}
		}
	} else if (assistantText.length > 0) {
		// Always send assistant content as a plain string (OpenAI Chat Completions
		// API standard format). Sending as an array of {type:"text", text:"..."}
		// objects is non-standard and causes some models (e.g. DeepSeek V3.2 via
		// NVIDIA NIM) to mirror the content-block structure literally in their
		// output, producing recursive nesting like [{'type':'text','text':'[{...}]'}].
		assistantMsg.content = assistantText;
	}

	if (toolCalls.length > 0) {
		const convertedCalls: ChatCompletionMessageToolCallWithExtraContent[] = [];
		const grammarProps = options?.grammarToolInputProperties;
		for (let i = 0; i < toolCalls.length; i++) {
			const tc = toolCalls[i]!;
			const customInputProperty = grammarProps?.get(tc.name);
			if (customInputProperty !== undefined) {
				convertedCalls.push({
					id: tc.id,
					type: "custom",
					custom: {
						name: tc.name,
						input: sanitizeSurrogates(getGrammarToolInput(tc, customInputProperty)),
					},
				});
				continue;
			}
			const extraContent = googleToolCallExtraContent(tc.thoughtSignature);
			const callObj: ChatCompletionMessageToolCallWithExtraContent = {
				id: tc.id,
				type: "function",
				function: {
					name: tc.name,
					arguments: JSON.stringify(tc.arguments),
				},
			};
			if (extraContent !== undefined) callObj.extra_content = extraContent;
			convertedCalls.push(callObj);
		}
		assistantMsg.tool_calls = convertedCalls;
	}
	if (reasoningReplay?.kind === "details") {
		assistantMsg.reasoning_details = reasoningReplay.details;
	} else if (reasoningReplay?.kind === "opaque") {
		assistantMsg.reasoning_opaque = reasoningReplay.opaque;
	}
	if (
		compat.requiresReasoningContentOnAssistantMessages &&
		model.reasoning &&
		assistantMsg.reasoning_content === undefined
	) {
		assistantMsg.reasoning_content = "";
	}
	// Skip assistant messages that have no content and no tool calls.
	// Some providers require "either content or tool_calls, but not none".
	// Other providers also don't accept empty assistant messages.
	// This handles aborted assistant responses that got no content.
	const content = assistantMsg.content;
	const hasContent =
		content !== null &&
		content !== undefined &&
		(typeof content === "string" ? content.length > 0 : content.length > 0);
	if (!hasContent && !assistantMsg.tool_calls) {
		return false;
	}
	out.push(assistantMsg);
	return true;
}

/** The text of a tool result block. Extension tools are not type checked: anything but a string reads as join() has it. */
function textOf(text: string): string {
	return typeof text === "string" ? text : [text].join();
}

/**
 * The run of tool results that starts at `start` onto `out`, with a user message for their images when the model takes
 * images; the role of the last message pushed.
 */
function convertToolResults(
	out: unknown[],
	messages: readonly Message[],
	start: number,
	conversion: CompletionsConversion,
): "user" | "toolResult" {
	const { model, compat } = conversion;
	let end = start;
	while (end < messages.length && messages[end].role === "toolResult") end++;
	const imageBlocks: Array<{ type: "image_url"; image_url: { url: string } }> = [];
	/** The results with images, and where the images of each start in `imageBlocks`. */
	const imageResults: Array<{ result: ToolResultMessage; firstImage: number }> = [];
	const supportsImages = model.input.includes("image");
	for (let r = start; r < end; r++) {
		const toolMsg = messages[r] as ToolResultMessage;
		const content = toolMsg.content;
		let textResult = "";
		let hasImages = false;
		if (content.length === 1 && content[0]!.type === "text") {
			textResult = textOf(content[0]!.text);
		} else {
			let firstText = true;
			for (let c = 0; c < content.length; c++) {
				const block = content[c]!;
				if (block.type === "text") {
					const text = textOf(block.text);
					textResult = firstText ? text : `${textResult}\n${text}`;
					firstText = false;
				} else if (block.type === "image") {
					hasImages = true;
				}
			}
		}

		// Always send tool result with text (or placeholder if only images)
		const hasText = textResult.trim().length > 0;
		const toolResultText = hasText ? textResult : hasImages ? "(see attached image)" : "(no tool output)";
		// Some providers require the 'name' field in tool results
		const toolResultMsg: ChatCompletionToolMessageParam = {
			role: "tool",
			content: sanitizeSurrogates(toolResultText),
			tool_call_id: toolMsg.toolCallId,
		};
		if (compat.requiresToolResultName && toolMsg.toolName) {
			(toolResultMsg as any).name = toolMsg.toolName;
		}
		out.push(toolResultMsg);

		if (hasImages && supportsImages) {
			imageResults.push({ result: toolMsg, firstImage: imageBlocks.length });
			for (let c = 0; c < content.length; c++) {
				const block = content[c]!;
				if (isImageContentBlock(block)) {
					imageBlocks.push({
						type: "image_url",
						image_url: {
							url: `data:${block.mimeType};base64,${block.data}`,
						},
					});
				}
			}
		}
	}

	if (imageBlocks.length > 0) {
		if (compat.requiresAssistantAfterToolResult) {
			out.push({
				role: "assistant",
				content: "I have processed the tool results.",
			});
		}

		const content: Array<ChatCompletionContentPartText | (typeof imageBlocks)[number]> = [
			{ type: "text", text: "Attached image(s) from tool result:" },
		];
		if (imageResults.length > 1 && imageBlocks.length > imageResults.length) {
			// Several results and more images than results: the order alone does not tell which image is from which call.
			for (let r = 0; r < imageResults.length; r++) {
				const { result, firstImage } = imageResults[r]!;
				content.push(
					{ type: "text", text: `Images from the result of tool call ${result.toolCallId} (${result.toolName}):` },
					...imageBlocks.slice(firstImage, imageResults[r + 1]?.firstImage),
				);
			}
		} else {
			content.push(...imageBlocks);
		}
		out.push({ role: "user", content });
		return "user";
	}
	return "toolResult";
}

const BASE64_SIGNATURE = /^[A-Za-z0-9+/_-]+={0,2}$/;

/**
 * The `extra_content` that replays a tool call's Gemini thought signature (#12613, #10157). Only a base64 value is one:
 * older sessions keep OpenRouter's encrypted reasoning detail (JSON) in the same field, replayed as `reasoning_details`.
 * The signature is only present on a call from the same provider and model (transformMessages drops it otherwise).
 */
function googleToolCallExtraContent(thoughtSignature: string | undefined): GoogleToolCallExtraContent | undefined {
	if (!thoughtSignature || !BASE64_SIGNATURE.test(thoughtSignature)) return undefined;
	return { google: { thought_signature: thoughtSignature } };
}

/**
 * The reasoning replay data of one assistant message: the first `reasoning_details` (or, for older sessions, the
 * encrypted details on its tool calls), else the latest Copilot `reasoning_opaque`, else the reasoning field of
 * the first thinking block with text.
 */
function resolveReasoningReplay(
	thinkingBlocks: ThinkingContent[],
	toolCalls: ToolCall[],
): CompletionsThinkingSignature | undefined {
	if (thinkingBlocks.length === 0 && toolCalls.length === 0) return undefined;
	let lastOpaque: CompletionsThinkingSignature | undefined;
	let firstWithTextField: CompletionsThinkingSignature | undefined;
	let seenFirstWithText = false;
	for (let i = 0; i < thinkingBlocks.length; i++) {
		const block = thinkingBlocks[i]!;
		const sig = decodeThinkingSignature(block.thinkingSignature);
		if (sig !== undefined) {
			if (sig.kind === "details") return sig;
			if (sig.kind === "opaque") lastOpaque = sig;
		}
		if (!seenFirstWithText && block.thinking.trim().length > 0) {
			seenFirstWithText = true;
			if (sig !== undefined && sig.kind === "field") {
				firstWithTextField = sig;
			}
		}
	}
	if (toolCalls.length > 0) {
		let legacyDetails: OpenAIReasoningDetail[] | undefined;
		for (let i = 0; i < toolCalls.length; i++) {
			const detail = decodeLegacyToolCallReasoningDetail(toolCalls[i]!.thoughtSignature);
			if (detail !== undefined) {
				legacyDetails ??= [];
				legacyDetails.push(detail);
			}
		}
		if (legacyDetails !== undefined) return { kind: "details", details: legacyDetails };
	}
	if (lastOpaque !== undefined) return lastOpaque;
	return firstWithTextField;
}

interface CachedConvertedTools {
	grammar: boolean;
	strict: boolean;
	typedEnums?: boolean;
	snapshot: Tool[];
	converted: OpenAI.Chat.Completions.ChatCompletionTool[];
}
const convertedToolsCache = new WeakMap<Tool[], CachedConvertedTools>();

// Moonshot requires explicit enum types. Visit only subschemas so examples, defaults
// and property names that look like schema keywords keep their original meaning.
function typeMoonshotEnums(node: unknown): void {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const item of node) typeMoonshotEnums(item);
		return;
	}
	const schema = node as Record<string, unknown>;
	const values = schema.enum;
	if (schema.type === undefined && Array.isArray(values) && values.length) {
		const type = typeof values[0];
		if (
			(type === "string" || type === "number" || type === "boolean") &&
			values.every((value) => typeof value === type)
		) {
			schema.type = type;
		}
	}
	for (const [key, value] of Object.entries(schema)) {
		switch (key) {
			case "properties":
			case "patternProperties":
			case "definitions":
			case "$defs":
			case "dependentSchemas":
				if (value && typeof value === "object") {
					for (const child of Object.values(value)) typeMoonshotEnums(child);
				}
				break;
			case "items":
			case "prefixItems":
			case "additionalProperties":
			case "contains":
			case "propertyNames":
			case "oneOf":
			case "anyOf":
			case "allOf":
			case "not":
			case "if":
			case "then":
			case "else":
				typeMoonshotEnums(value);
				break;
		}
	}
}

/**
 * `allowCache`: the request has a cache run (request-cache.ts), so the messages and the tools they declare never change in
 * place, and no payload hook can change the converted tools.
 */
function convertTools(
	tools: Tool[],
	compat: ResolvedOpenAICompletionsCompat,
	allowCache: boolean,
): OpenAI.Chat.Completions.ChatCompletionTool[] {
	const grammarEnabled = Boolean(compat.supportsOpenAIGrammarTools);
	const strictEnabled = compat.supportsStrictMode !== false;
	const cached = allowCache ? convertedToolsCache.get(tools) : undefined;
	if (
		cached !== undefined &&
		cached.grammar === grammarEnabled &&
		cached.strict === strictEnabled &&
		cached.typedEnums === compat.requiresTypedEnums &&
		cached.snapshot.length === tools.length
	) {
		let same = true;
		for (let i = 0; i < tools.length; i++) {
			if (cached.snapshot[i] !== tools[i]) {
				same = false;
				break;
			}
		}
		if (same) return cached.converted.slice();
	}
	const converted = tools.map((tool): OpenAI.Chat.Completions.ChatCompletionTool => {
		const grammar = resolveGrammarConstrainedSampling(tool, compat.supportsOpenAIGrammarTools);
		if (grammar) {
			return {
				type: "custom",
				custom: {
					name: tool.name,
					description: tool.description,
					format: {
						type: "grammar",
						grammar: {
							syntax: grammar.format,
							definition: grammar.definition,
						},
					},
				},
			};
		}

		const strict = resolveJsonSchemaStrictSampling(tool, strictEnabled);
		let parameters = getJsonSchemaToolParameters(tool, strict) as Record<string, unknown>;
		if (compat.requiresTypedEnums) {
			parameters = structuredClone(parameters);
			typeMoonshotEnums(parameters);
		}
		return {
			type: "function",
			function: {
				name: tool.name,
				description: tool.description,
				parameters,
				// Only include strict if provider supports it. Some reject unknown fields.
				...(strictEnabled && { strict: strict ?? false }),
			},
		};
	});
	if (!allowCache) return converted;
	convertedToolsCache.set(tools, {
		grammar: grammarEnabled,
		strict: strictEnabled,
		typedEnums: compat.requiresTypedEnums,
		snapshot: tools.slice(),
		converted,
	});
	return converted.slice();
}

function parseChunkUsage(
	// OpenRouter adds billing fields to streamed usage at runtime,
	// although the OpenAI SDK does not type those fields.
	rawUsage: {
		prompt_tokens?: number;
		completion_tokens?: number;
		cached_tokens?: number;
		prompt_cache_hit_tokens?: number;
		prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
		completion_tokens_details?: { reasoning_tokens?: number };
		reasoning_tokens?: number;
	},
	model: Model<"openai-completions">,
): AssistantMessage["usage"] {
	const promptTokens = rawUsage.prompt_tokens || 0;
	const cacheReadTokens =
		rawUsage.prompt_tokens_details?.cached_tokens ?? rawUsage.prompt_cache_hit_tokens ?? rawUsage.cached_tokens ?? 0;
	const cacheWriteTokens = rawUsage.prompt_tokens_details?.cache_write_tokens || 0;

	// Follow documented OpenAI/OpenRouter semantics: cached_tokens is cache-read
	// tokens (hits). Providers disagree on placement: OpenAI/OpenRouter use
	// prompt_tokens_details.cached_tokens, DeepSeek uses prompt_cache_hit_tokens,
	// and Kimi documents top-level usage.cached_tokens on the final usage chunk.
	// OpenAI does not document or emit cache_write_tokens, but
	// OpenRouter-compatible providers can include it as a separate write count.
	// OpenRouter's own provider/tests affirm the separate mapping:
	// https://github.com/OpenRouterTeam/ai-sdk-provider/pull/409
	// Do not subtract writes from cached_tokens, otherwise spec-compliant
	// providers are under-reported. DS4 mirrors this contract too:
	// https://github.com/antirez/ds4/pull/29
	const input = Math.max(0, promptTokens - cacheReadTokens - cacheWriteTokens);
	// OpenAI completion_tokens already includes reasoning_tokens.
	const outputTokens = rawUsage.completion_tokens || 0;
	const usage: AssistantMessage["usage"] = {
		input,
		output: outputTokens,
		cacheRead: cacheReadTokens,
		cacheWrite: cacheWriteTokens,
		reasoning: rawUsage.completion_tokens_details?.reasoning_tokens || rawUsage.reasoning_tokens || 0,
		totalTokens: input + outputTokens + cacheReadTokens + cacheWriteTokens,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	calculateCost(model, usage);
	if (isOpenRouterModel(model)) {
		applyOpenRouterReportedCost(usage, rawUsage as typeof rawUsage & OpenRouterUsageAccounting);
	}
	return usage;
}

function mapStopReason(reason: ChatCompletionChunk.Choice["finish_reason"] | string): {
	stopReason: StopReason;
	errorMessage?: string;
} {
	if (reason === null) return { stopReason: "stop" };
	switch (reason) {
		case "stop":
		case "end":
			return { stopReason: "stop" };
		case "length":
			return { stopReason: "length" };
		case "function_call":
		case "tool_calls":
			return { stopReason: "toolUse" };
		case "content_filter":
			return { stopReason: "error", errorMessage: "Provider finish_reason: content_filter" };
		case "network_error":
			return { stopReason: "error", errorMessage: "Provider finish_reason: network_error" };
		default:
			return {
				stopReason: "error",
				errorMessage: `Provider finish_reason: ${reason}`,
			};
	}
}

/**
 * Auto-detect compatibility settings from provider name and baseUrl.
 * Used as the base when model.compat is not set; explicit model.compat
 * entries override these detected values.
 */
function detectCompat(model: Model<"openai-completions">): ResolvedOpenAICompletionsCompat {
	const provider = model.provider;
	const host = hostOf(model.baseUrl);

	const isZai =
		provider === "zai" ||
		provider === "zai-coding-cn" ||
		hostMatches(host, "api.z.ai") ||
		hostMatches(host, "open.bigmodel.cn");
	const isTogether =
		provider === "together" || hostMatches(host, "api.together.ai") || hostMatches(host, "api.together.xyz");
	const isMoonshot =
		provider === "moonshotai" ||
		provider === "moonshotai-cn" ||
		hostMatches(host, "api.moonshot.ai") ||
		hostMatches(host, "api.moonshot.cn");
	const isOpenRouter = provider === "openrouter" || hostMatches(host, "openrouter.ai");
	const isCloudflareWorkersAI = provider === "cloudflare-workers-ai" || hostMatches(host, "api.cloudflare.com");
	const isCloudflareAiGateway = provider === "cloudflare-ai-gateway" || hostMatches(host, "gateway.ai.cloudflare.com");
	const isNvidia = provider === "nvidia" || hostMatches(host, "integrate.api.nvidia.com");
	const isAntLing = provider === "ant-ling" || hostMatches(host, "api.ant-ling.com");
	const isCerebras = provider === "cerebras" || hostMatches(host, "cerebras.ai");
	const isDeepSeek = provider === "deepseek" || hostMatches(host, "deepseek.com");

	const isNonStandard =
		isNvidia ||
		isCerebras ||
		provider === "xai" ||
		hostMatches(host, "api.x.ai") ||
		isTogether ||
		hostMatches(host, "chutes.ai") ||
		isDeepSeek ||
		isZai ||
		isMoonshot ||
		provider === "opencode" ||
		hostMatches(host, "opencode.ai") ||
		isCloudflareWorkersAI ||
		isCloudflareAiGateway ||
		isAntLing;

	const useMaxTokens =
		hostMatches(host, "chutes.ai") ||
		isDeepSeek ||
		isMoonshot ||
		isCloudflareAiGateway ||
		isTogether ||
		isNvidia ||
		isAntLing ||
		isZai;

	const isGrok = provider === "xai" || hostMatches(host, "api.x.ai");
	// The developer role is OpenAI's. Other hosts' chat templates often reject it (#10741),
	// and every host accepts system, so only OpenAI's own API gets developer by default.
	const isOpenAI = provider === "openai" || hostMatches(host, "api.openai.com");
	const cacheControlFormat = provider === "openrouter" && model.id.startsWith("anthropic/") ? "anthropic" : undefined;

	return {
		supportsStore: !isNonStandard,
		supportsDeveloperRole: isOpenAI,
		supportsReasoningEffort:
			!isGrok && !isZai && !isMoonshot && !isTogether && !isCloudflareAiGateway && !isNvidia && !isAntLing,
		supportsUsageInStreaming: true,
		supportsFinishReason: true,
		maxTokensField: useMaxTokens ? "max_tokens" : "max_completion_tokens",
		requiresToolResultName: false,
		requiresAssistantAfterToolResult: false,
		requiresNonNullAssistantContent: false,
		requiresToolsWithToolHistory: false,
		requiresThinkingAsText: false,
		requiresReasoningContentOnAssistantMessages: isDeepSeek,
		thinkingFormat:
			isDeepSeek || isAntLing
				? "deepseek"
				: isZai
					? "zai"
					: isTogether
						? "together"
						: isOpenRouter
							? "openrouter"
							: "openai",
		openRouterRouting: {},
		vercelGatewayRouting: {},
		chatTemplateKwargs: {},
		chatTemplateArgs: {},
		zaiToolStream: false,
		supportsThinkingTokenBudget: false,
		thinkingTokenBudgetField: undefined,
		// OpenAI compatibility alone does not imply strict JSON-schema tool support.
		supportsStrictMode: false,
		supportsOpenAIGrammarTools: false,
		requiresTypedEnums: isMoonshot || provider === "kimi-coding" || hostMatches(host, "api.kimi.com"),
		supportsMidConvoSystemMessages: false,
		supportsMidConvoToolAdditions: false,
		cacheControlFormat,
		sendSessionAffinityHeaders: isOpenRouter,
		sessionAffinityFormat: isOpenRouter ? "openrouter" : "openai",
		supportsLongCacheRetention: !(
			isTogether ||
			isCloudflareWorkersAI ||
			isCloudflareAiGateway ||
			isNvidia ||
			isAntLing
		),
	};
}

/**
 * Get resolved compatibility settings for a model.
 * Auto-detects from provider/URL then overrides with explicit model.compat.
 */
function getCompat(model: Model<"openai-completions">): ResolvedOpenAICompletionsCompat {
	const detected = detectCompat(model);
	if (!model.compat) return detected;

	return {
		supportsStore: model.compat.supportsStore ?? detected.supportsStore,
		supportsDeveloperRole: model.compat.supportsDeveloperRole ?? detected.supportsDeveloperRole,
		supportsReasoningEffort: model.compat.supportsReasoningEffort ?? detected.supportsReasoningEffort,
		supportsUsageInStreaming: model.compat.supportsUsageInStreaming ?? detected.supportsUsageInStreaming,
		supportsFinishReason: model.compat.supportsFinishReason ?? detected.supportsFinishReason,
		maxTokensField: model.compat.maxTokensField ?? detected.maxTokensField,
		requiresToolResultName: model.compat.requiresToolResultName ?? detected.requiresToolResultName,
		requiresAssistantAfterToolResult:
			model.compat.requiresAssistantAfterToolResult ?? detected.requiresAssistantAfterToolResult,
		requiresNonNullAssistantContent:
			model.compat.requiresNonNullAssistantContent ?? detected.requiresNonNullAssistantContent,
		requiresToolsWithToolHistory: model.compat.requiresToolsWithToolHistory ?? detected.requiresToolsWithToolHistory,
		requiresThinkingAsText: model.compat.requiresThinkingAsText ?? detected.requiresThinkingAsText,
		requiresReasoningContentOnAssistantMessages:
			model.compat.requiresReasoningContentOnAssistantMessages ??
			detected.requiresReasoningContentOnAssistantMessages,
		thinkingFormat:
			model.compat.thinkingFormat === "ant-ling"
				? "deepseek"
				: (model.compat.thinkingFormat ?? detected.thinkingFormat),
		openRouterRouting: model.compat.openRouterRouting ?? {},
		vercelGatewayRouting: model.compat.vercelGatewayRouting ?? detected.vercelGatewayRouting,
		chatTemplateKwargs: model.compat.chatTemplateKwargs ?? detected.chatTemplateKwargs,
		chatTemplateArgs: model.compat.chatTemplateArgs ?? detected.chatTemplateArgs,
		zaiToolStream: model.compat.zaiToolStream ?? detected.zaiToolStream,
		supportsThinkingTokenBudget: model.compat.supportsThinkingTokenBudget ?? detected.supportsThinkingTokenBudget,
		thinkingTokenBudgetField: model.compat.thinkingTokenBudgetField ?? detected.thinkingTokenBudgetField,
		supportsStrictMode: model.compat.supportsStrictMode ?? detected.supportsStrictMode,
		supportsOpenAIGrammarTools: model.compat.supportsOpenAIGrammarTools ?? detected.supportsOpenAIGrammarTools,
		requiresTypedEnums: detected.requiresTypedEnums,
		supportsMidConvoSystemMessages:
			model.compat.supportsMidConvoSystemMessages ?? detected.supportsMidConvoSystemMessages,
		supportsMidConvoToolAdditions:
			model.compat.supportsMidConvoToolAdditions ?? detected.supportsMidConvoToolAdditions,
		cacheControlFormat: model.compat.cacheControlFormat ?? detected.cacheControlFormat,
		sendSessionAffinityHeaders: model.compat.sendSessionAffinityHeaders ?? detected.sendSessionAffinityHeaders,
		sessionAffinityFormat: model.compat.sessionAffinityFormat ?? detected.sessionAffinityFormat,
		supportsLongCacheRetention: model.compat.supportsLongCacheRetention ?? detected.supportsLongCacheRetention,
		promptCacheKeyMode: model.compat.promptCacheKeyMode,
		vllmPriority: model.compat.vllmPriority,
	};
}
