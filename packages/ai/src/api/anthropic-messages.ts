import type { Hash } from "node:crypto";
import Anthropic, { type ClientOptions } from "@anthropic-ai/sdk";
import type {
	BetaInputTransformation,
	BetaIterationsUsage,
	BetaStopReason,
	BetaTool,
	BetaCacheControlEphemeral as CacheControlEphemeral,
	BetaContentBlockParam as ContentBlockParam,
	MessageCreateParamsStreaming,
	BetaMessageParam as MessageParam,
	BetaRawMessageStreamEvent as RawMessageStreamEvent,
	BetaRefusalStopDetails as RefusalStopDetails,
} from "@anthropic-ai/sdk/resources/beta/messages/messages.js";
import {
	ANTHROPIC_FEDERATION_RULE_ID_ENV,
	ANTHROPIC_IDENTITY_TOKEN_FILE_ENV,
	ANTHROPIC_ORGANIZATION_ID_ENV,
	ANTHROPIC_SERVICE_ACCOUNT_ID_ENV,
	ANTHROPIC_WORKSPACE_ID_ENV,
} from "../env-api-keys.ts";
import { calculateCost } from "../models.ts";
import { registerSessionResourceCleanup } from "../session-resources.ts";
import type {
	Api,
	AssistantMessage,
	CacheRetention,
	ImageContent,
	Message,
	Model,
	ProviderEnv,
	ProviderHeaders,
	ProviderStreams,
	SimpleStreamOptions,
	StopReason,
	StreamFunction,
	StreamOptions,
	TextContent,
	Tool,
	ToolCall,
	ToolResultMessage,
	UserMessage,
} from "../types.ts";
import { combineAbortSignals } from "../utils/abort-signals.ts";
import { appendAssistantMessageDiagnostic } from "../utils/diagnostics.ts";
import { withCauseDetail } from "../utils/error-body.ts";
import { AssistantMessageEventStream } from "../utils/event-stream.ts";
import { ShortHash, shortHash } from "../utils/hash.ts";
import { reportResponse } from "../utils/headers.ts";
import { hostMatches, hostOf } from "../utils/host.ts";
import { type ClientIdentity, getIdentityHeaders } from "../utils/identity.ts";
import { parseJsonWithRepair } from "../utils/json-parse.ts";
import {
	applyOpenRouterReportedCost,
	isOpenRouterModel,
	type OpenRouterUsageAccounting,
} from "../utils/openrouter-cost.ts";
import { getProviderEnvValue } from "../utils/provider-env.ts";
import { getServerRetryDelayMs, retryProviderRequest } from "../utils/provider-retry.ts";
import { cacheRequestBody } from "../utils/request-body.ts";
import { beginRequestCache, type Checkpoint, type RequestCacheRun } from "../utils/request-cache.ts";
import { sanitizeSurrogates } from "../utils/sanitize-unicode.ts";
import { reusableClient } from "../utils/sdk-client.ts";
import { createSseDecoder, forEachSseEventFields, isWholeSseData } from "../utils/sse.ts";
import { ToolCallArgumentsStream } from "../utils/streaming-json.ts";
import { getSystemMessageText, renderSystemMessageUpdate } from "../utils/text.ts";
import {
	getCurrentTools,
	getInitialSystemMessage,
	resolveTranscript,
	type TranscriptContext,
} from "../utils/transcript.ts";

import {
	getJsonSchemaToolParameters,
	prefersJsonSchemaStrictSampling,
	resolveJsonSchemaStrictSampling,
	type UnsupportedStrictSchemaKeywordCheck,
} from "./constrained-sampling.ts";
import { buildCopilotDynamicHeaders, hasCopilotVisionInput } from "./github-copilot-headers.ts";
import { collectReasoningDrops, droppedBlocksOf, isDroppedBlock, type ReasoningDropFormat } from "./reasoning-drops.ts";
import { adjustMaxTokensForThinking, buildBaseOptions, clampMaxTokensToContext } from "./simple-options.ts";
import { limitToolCallId, splitErrorToolResultImages, toolCallIds, transformMessages } from "./transform-messages.ts";

/**
 * Resolve cache retention preference.
 * Defaults to "short" and uses PI_CACHE_RETENTION for backward compatibility.
 */
function resolveCacheRetention(cacheRetention?: CacheRetention, env?: ProviderEnv): CacheRetention {
	if (cacheRetention) {
		return cacheRetention;
	}
	if (getProviderEnvValue("PI_CACHE_RETENTION", env) === "long") {
		return "long";
	}
	return "short";
}

function getCacheControl(
	model: Model<"anthropic-messages">,
	cacheRetention?: CacheRetention,
	env?: ProviderEnv,
): { retention: CacheRetention; cacheControl?: CacheControlEphemeral } {
	const retention = resolveCacheRetention(cacheRetention, env);
	if (retention === "none") {
		return { retention };
	}
	const ttl = retention === "long" && getAnthropicCompat(model).supportsLongCacheRetention ? "1h" : undefined;
	return {
		retention,
		cacheControl: { type: "ephemeral", ...(ttl && { ttl }) },
	};
}

// Stealth mode: Mimic Claude Code's tool naming exactly
const claudeCodeVersion = "2.1.322";

// Claude Code 2.x tool names (canonical casing)
// Source: https://cchistory.mariozechner.at/data/prompts-2.1.11.md
// To update: https://github.com/badlogic/cchistory
const claudeCodeTools = [
	"Read",
	"Write",
	"Edit",
	"Bash",
	"Grep",
	"Glob",
	"AskUserQuestion",
	"EnterPlanMode",
	"ExitPlanMode",
	"KillShell",
	"NotebookEdit",
	"Skill",
	"Task",
	"TaskOutput",
	"TodoWrite",
	"WebFetch",
	"WebSearch",
];

const ccToolLookup = new Map(claudeCodeTools.map((t) => [t.toLowerCase(), t]));

// Convert tool name to CC canonical casing if it matches (case-insensitive)
const toClaudeCodeName = (name: string) => ccToolLookup.get(name.toLowerCase()) ?? name;
const fromClaudeCodeName = (name: string, tools?: Tool[]) => {
	if (tools && tools.length > 0) {
		const lowerName = name.toLowerCase();
		const matchedTool = tools.find((tool) => tool.name.toLowerCase() === lowerName);
		if (matchedTool) return matchedTool.name;
	}
	return name;
};

function convertImageBlock(image: ImageContent) {
	return {
		type: "image" as const,
		source: {
			type: "base64" as const,
			media_type: image.mimeType as "image/jpeg" | "image/png" | "image/gif" | "image/webp",
			data: image.data,
		},
	};
}

/**
 * Convert content blocks to Anthropic API format
 */
function convertContentBlocks(content: (TextContent | ImageContent)[]):
	| string
	| Array<
			| { type: "text"; text: string }
			| {
					type: "image";
					source: {
						type: "base64";
						media_type: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
						data: string;
					};
			  }
	  > {
	// If only text blocks, return as concatenated string for simplicity
	const hasImages = content.some((c) => c.type === "image");
	if (!hasImages) {
		return sanitizeSurrogates(content.map((c) => (c as TextContent).text).join("\n"));
	}

	// If we have images, convert to content block array
	const blocks = content.map((block) => {
		if (block.type === "text") {
			return {
				type: "text" as const,
				text: sanitizeSurrogates(block.text),
			};
		}
		return convertImageBlock(block);
	});

	// If only images (no text), add placeholder text block
	const hasText = blocks.some((b) => b.type === "text");
	if (!hasText) {
		blocks.unshift({
			type: "text" as const,
			text: "(see attached image)",
		});
	}

	return blocks;
}

export type AnthropicEffort = "low" | "medium" | "high" | "xhigh" | "max";

export type AnthropicThinkingDisplay = "summarized" | "omitted";

const FINE_GRAINED_TOOL_STREAMING_BETA = "fine-grained-tool-streaming-2025-05-14";
const INTERLEAVED_THINKING_BETA = "interleaved-thinking-2025-05-14";
const SERVER_SIDE_FALLBACK_BETA = "server-side-fallback-2026-07-01";
const MID_CONVERSATION_OUTPUT_CONFIG_BETA = "mid-conversation-output-config-2026-07-01";
const THINKING_BINDING_CONTROLS_BETA = "thinking-binding-controls-2026-08-01";
const INLINE_TOOLS_BETA = "inline-tools-2026-09-15";
const MESSAGE_THREADS_BETA = "message-threads-2026-08-12";

/**
 * Stable deferred tool declared whenever native tool changes are in use. Anthropic adds
 * hidden prompt scaffolding for mid-conversation tool changes; declaring this placeholder
 * from the first request keeps that scaffolding in the cached prefix, so the first tool
 * change does not invalidate the cache (measured: full miss without it). It is never
 * activated and the model cannot see it.
 */
const DEFERRED_TOOL_PLACEHOLDER: BetaTool = {
	name: "__pi_deferred_placeholder__",
	description: "Reserved placeholder. Never available. Never call this.",
	input_schema: { type: "object", properties: {}, required: [] },
	defer_loading: true,
};

function shouldUseServerSideFallbackBeta(model: Model<"anthropic-messages">): boolean {
	return (model.compat?.allowedFallbackModels?.length ?? 0) > 0;
}

function getAnthropicCompat(model: Model<"anthropic-messages">) {
	const isOpenRouter = model.provider === "openrouter" || model.baseUrl.includes("openrouter.ai");
	return {
		supportsEagerToolInputStreaming: model.compat?.supportsEagerToolInputStreaming ?? true,
		supportsLongCacheRetention: model.compat?.supportsLongCacheRetention ?? true,
		sendSessionAffinityHeaders: model.compat?.sendSessionAffinityHeaders ?? isOpenRouter,
		sessionAffinityFormat: model.compat?.sessionAffinityFormat ?? (isOpenRouter ? "openrouter" : undefined),
		supportsCacheControlOnTools: model.compat?.supportsCacheControlOnTools ?? true,
		supportsTemperature: model.compat?.supportsTemperature ?? true,
		allowEmptySignature: model.compat?.allowEmptySignature ?? false,
		supportsStrictTools: model.compat?.supportsStrictTools ?? false,
		supportsMidConvoSystemMessages: model.compat?.supportsMidConvoSystemMessages ?? false,
		supportsMidConvoToolChanges: model.compat?.supportsMidConvoToolChanges ?? false,
		// Gateways that drop unknown request fields would silently turn a `continue` into a request
		// without the earlier conversation, so the default is limited to Anthropic's own endpoint.
		// Widen or remove this restriction once proxies generally forward the `thread` field.
		supportsMessageThreads:
			model.compat?.supportsMessageThreads ?? hostMatches(hostOf(model.baseUrl), "api.anthropic.com"),
	};
}

/**
 * Message threads: the server keeps the conversation of a thread, so a request can continue
 * from the previous reply and send only the new messages. pi still builds the full request;
 * `prepareThreadRequest()` compares it with the previous request of the session and sends
 * only the new part when nothing earlier changed.
 */
type ThreadParam = { type: "create" } | { type: "continue"; previous_message_id: string };

/** The pinned SDK types do not include the `thread` request field yet. */
type ThreadedParams = MessageCreateParamsStreaming & { thread?: ThreadParam };

interface ThreadEntry {
	/** Number of messages in the last full request as sent plus the converted reply. */
	prefixCount: number;
	/** Fingerprint of the request's settings and those messages. */
	prefixHash: string;
	encoding: ThreadEncoding;
	/** Id of the reply to continue from. */
	replyId: string;
}

/** Per session: where the next request can continue, or "off" after the endpoint rejected threads. */
const threadState = new Map<string, ThreadEntry | "off">();
const MAX_THREAD_STATE_ENTRIES = 10_000;

/** Rejections of a `continue` that a new thread fixes: expired, raced, or a fixed setting changed. */
const NEW_THREAD_ERRORS: ReadonlySet<string> = new Set([
	"thread_not_found",
	"thread_already_continued",
	"thread_continue_in_flight",
	"thread_fingerprint_mismatch",
]);

/**
 * Sets a session's thread state, keeping at most `MAX_THREAD_STATE_ENTRIES` sessions.
 *
 * State is normally freed by `cleanupSessionResources(sessionId)` when a session ends, as pi's
 * coding agent does. The cap bounds memory for library users that never call it, for example a
 * server passing a new `sessionId` per conversation. Dropping the least recently updated session
 * is cheap: its thread has most likely expired on the server already (after a few minutes idle),
 * and otherwise its next request just starts a new thread.
 */
function setThreadState(sessionId: string, value: ThreadEntry | "off"): void {
	// Re-insert so Map order stays oldest-first for the cap.
	threadState.delete(sessionId);
	threadState.set(sessionId, value);
	if (threadState.size > MAX_THREAD_STATE_ENTRIES) {
		const oldest = threadState.keys().next().value;
		if (oldest !== undefined) threadState.delete(oldest);
	}
}

registerSessionResourceCleanup((sessionId) => {
	if (sessionId) threadState.delete(sessionId);
	else threadState.clear();
});

/**
 * Hash of everything a `continue` builds on: the settings that must stay the same within a thread
 * and the messages the server already holds.
 *
 * - Settings, as sent: the endpoint (a thread exists on one endpoint only), and the fixed request
 *   fields. A `continue` omits `system` and `tools` and the server keeps the thread's own, so only
 *   this check can notice a change to them, including their cache markers. The server rejects
 *   changes to the other fields with `thread_fingerprint_mismatch`; checking them here saves that
 *   rejected request. A fixed field missing here costs only that rejection, which also starts a
 *   new thread.
 * - Messages, normalized so messages that mean the same to the API hash the same.
 */
interface ThreadFingerprint {
	readonly encoding: ThreadEncoding;
	readonly count: number;
	append(messages: readonly MessageParam[]): void;
	digest(): string;
	copy(): ThreadFingerprint;
}

// A checkpoint owns only a hash state and weak keys. Keeping one old message alive must not keep
// the rest of a compacted or branched conversation alive through this cache.
const THREAD_CHECKPOINT_INTERVAL = 64;
// Caching individual messages costs less for short conversations, especially over the first few prompts.
const MIN_THREAD_CHECKPOINT_MESSAGES = 4 * THREAD_CHECKPOINT_INTERVAL;
interface MessageCheckpoint {
	count: number;
	headerHash: string;
	positions: WeakMap<MessageParam, number>;
	hash: ShortHash | Hash;
}
// Keep the same encoding throughout a thread, even if a later request installs a payload hook.
// The two policies have separate weak caches so an object can be reused under either encoding.
function makeThreadEncoding(textHashThreshold: number) {
	return {
		textHashThreshold,
		convertedMessageJson: new WeakMap<MessageParam, string>(),
		// A null entry marks the first sighting. Build a checkpoint only when the converter reuses the key.
		messageCheckpoints: new WeakMap<MessageParam, MessageCheckpoint | null>(),
	};
}

type ThreadEncoding = ReturnType<typeof makeThreadEncoding>;
const editableThreadEncoding = makeThreadEncoding(2048);
const compactThreadEncoding = makeThreadEncoding(384);

const converterOwnedMessageCache = new WeakMap<MessageParam, boolean>();

function isPlainJsonValue(value: unknown, budget: { nodes: number }, depth = 0): boolean {
	if (value === null || typeof value === "string" || typeof value === "boolean") return true;
	if (typeof value === "number") return Number.isFinite(value);
	if (typeof value !== "object" || depth >= 16) return false;
	if (--budget.nodes <= 0) return false;
	if (Array.isArray(value)) {
		if ("toJSON" in value) return false;
		for (let i = 0; i < value.length; i++) {
			// A getter can give another value each time. (A hole is sent as null.)
			const desc = Object.getOwnPropertyDescriptor(value, i);
			if (!desc || !("value" in desc)) return false;
			if (!isPlainJsonValue(desc.value, budget, depth + 1)) return false;
		}
		return true;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return false;
	if ("toJSON" in value) return false;
	const obj = value as Record<string, unknown>;
	for (const key in obj) {
		if (!Object.hasOwn(obj, key)) continue;
		const desc = Object.getOwnPropertyDescriptor(obj, key);
		if (!desc || !("value" in desc)) return false;
		if (!isPlainJsonValue(desc.value, budget, depth + 1)) return false;
	}
	return true;
}

function hasConverterOwnedContent(message: MessageParam): boolean {
	const cached = converterOwnedMessageCache.get(message);
	if (cached !== undefined) return cached;
	// The converter builds primitive blocks itself. Tool call inputs are safe to checkpoint when they
	// contain only plain JSON values (no custom toJSON or accessor getters) under immutableMessages.
	let ok: boolean;
	if (typeof message.content === "string") {
		ok = true;
	} else {
		ok = true;
		for (let i = 0; i < message.content.length; i++) {
			const block = message.content[i]!;
			if (
				block.type === "text" ||
				block.type === "tool_result" ||
				block.type === "image" ||
				block.type === "thinking" ||
				block.type === "redacted_thinking"
			) {
				continue;
			}
			if (block.type === "tool_use" && isPlainJsonValue(block.input, { nodes: 256 })) {
				continue;
			}
			ok = false;
			break;
		}
	}
	converterOwnedMessageCache.set(message, ok);
	return ok;
}

function threadFingerprint(
	model: Model<"anthropic-messages">,
	params: MessageCreateParamsStreaming,
	reuseConverted: boolean,
	encoding = reuseConverted ? compactThreadEncoding : editableThreadEncoding,
): ThreadFingerprint {
	const { convertedMessageJson, messageCheckpoints, textHashThreshold } = encoding;
	const { system, tools, thinking, output_config, tool_choice, betas, fallbacks } = params;
	const settings = JSON.stringify([
		model.provider,
		model.baseUrl,
		params.model,
		system,
		tools,
		thinking,
		output_config,
		tool_choice,
		betas,
		fallbacks,
	]);
	const crypto =
		typeof process !== "undefined" && typeof process.getBuiltinModule === "function"
			? (process.getBuiltinModule("node:crypto") as typeof import("node:crypto") | undefined)
			: undefined;
	const normalize = (key: string, value: unknown) => {
		// Tool inputs and schemas are application data. Preserve even keys named content or cache_control.
		if (key === "input" || key === "input_schema") value = JSON.stringify(value);
		// Cache markers don't change what a message means, but they move: pi puts one on the newest
		// message, so the message that had it in the last request has none in this one. Extensions
		// may add markers anywhere too.
		if (key === "cache_control") return undefined;
		// To attach that marker, the newest user message's string content is sent as one text block;
		// the next request sends the same message as a string: "hi" vs [{ type: "text", text: "hi" }].
		if (key === "content" && typeof value === "string") return [{ type: "text", text: value }];
		if (typeof value === "string" && crypto?.hash) {
			// Bound the fingerprint JSON for file contents and images. JSON escaping distinguishes lone
			// surrogates that UTF-8 alone would replace. Escape literal markers as well.
			// Leave room for the surrounding message fields in the 512-character normalization cache.
			if (value.length >= 2048 || (key === "text" && value.length >= textHashThreshold)) {
				if (value.isWellFormed()) {
					return "\0h" + crypto.hash("sha256", value);
				}
				const serialized = JSON.stringify(value);
				return "\0j" + crypto.hash("sha256", typeof serialized === "string" ? serialized : "");
			}
			if (value.startsWith("\0")) return "\0s" + value;
		}
		return value;
	};
	function cursor(hash: ShortHash | Hash, count = 0): ThreadFingerprint {
		return {
			encoding,
			get count() {
				return count;
			},
			append(messages) {
				if (!messages.length) return;
				let start = 0;
				if (reuseConverted && count === 0 && messages.length >= MIN_THREAD_CHECKPOINT_MESSAGES && crypto?.hash) {
					// Compaction can recreate the leading summary on every request. Hash that message on
					// each reuse and let the first ordinary converted message own the checkpoint.
					const key = messages[1];
					const previous = messageCheckpoints.get(key);
					if (previous === undefined) {
						messageCheckpoints.set(key, null);
					} else {
						hash.update(",").update(JSON.stringify(messages[0], normalize));
						start = 1;
						const headerHash = hash instanceof ShortHash ? hash.digest() : hash.copy().digest("hex");
						if (previous && previous.count <= messages.length && previous.headerHash === headerHash) {
							let i = start;
							while (i < previous.count && previous.positions.get(messages[i]) === i) i++;
							if (i === previous.count) {
								hash = previous.hash.copy();
								start = previous.count;
							}
						}
						let end = start;
						while (end < messages.length && hasConverterOwnedContent(messages[end])) end++;
						end -= (end - 1) % THREAD_CHECKPOINT_INTERVAL;
						if (end > start) {
							for (let i = start; i < end; i += THREAD_CHECKPOINT_INTERVAL) {
								const group = messages.slice(i, i + THREAD_CHECKPOINT_INTERVAL);
								hash.update(",").update(JSON.stringify(group, normalize).slice(1, -1));
							}
							const positions = new WeakMap<MessageParam, number>();
							for (let i = 1; i < end; i++) {
								positions.set(messages[i], i);
								if (i >= start) convertedMessageJson.delete(messages[i]);
							}
							messageCheckpoints.set(key, { count: end, headerHash, positions, hash: hash.copy() });
							start = end;
						}
					}
				}
				// Strip array brackets so separate ranges hash like their concatenation.
				if (start < messages.length) hash.update(",");
				if (reuseConverted && messages.length - start > 1) {
					const parts = new Array<string>(messages.length - start);
					for (let i = start; i < messages.length; i++) {
						const message = messages[i];
						let part = convertedMessageJson.get(message);
						if (part === undefined) {
							part = JSON.stringify(message, normalize);
							if (part.length <= 4096 && hasConverterOwnedContent(message))
								convertedMessageJson.set(message, part);
						}
						parts[i - start] = part;
					}
					hash.update(parts.join(","));
				} else if (start < messages.length) {
					const tail = start ? messages.slice(start) : messages;
					hash.update(JSON.stringify(tail, normalize).slice(1, -1));
				}
				count += messages.length;
			},
			digest() {
				return hash instanceof ShortHash ? hash.digest() : hash.copy().digest("hex");
			},
			copy() {
				return cursor(hash.copy(), count);
			},
		};
	}
	return cursor((crypto?.createHash("sha256") ?? new ShortHash()).update(settings));
}

interface PreparedThreadRequest {
	sessionId: string;
	body: ThreadedParams;
	/** The exact history already on the server for a continue. */
	prefix?: ThreadFingerprint;
}

interface ThreadResponse {
	response: Response;
	thread?: { sessionId: string; fingerprint: ThreadFingerprint };
}

function createThreadRequest(sessionId: string, params: MessageCreateParamsStreaming): PreparedThreadRequest {
	return { sessionId, body: { ...params, thread: { type: "create" } } };
}

function prepareThreadRequest(
	model: Model<"anthropic-messages">,
	sessionId: string,
	params: MessageCreateParamsStreaming,
	reuseConverted: boolean,
): PreparedThreadRequest | undefined {
	const state = threadState.get(sessionId);
	if (state === "off") return undefined;
	if (state && params.messages.length > state.prefixCount) {
		const prefix = threadFingerprint(model, params, reuseConverted, state.encoding);
		prefix.append(params.messages.slice(0, state.prefixCount));
		if (prefix.digest() === state.prefixHash) {
			threadState.delete(sessionId);
			const { system: _system, tools: _tools, ...rest } = params;
			return {
				sessionId,
				prefix,
				body: {
					...rest,
					messages: params.messages.slice(state.prefixCount),
					thread: { type: "continue", previous_message_id: state.replyId },
				},
			};
		}
	}
	return createThreadRequest(sessionId, params);
}

/** The `error_code` Anthropic puts in `error.details` of thread rejections. */
function getThreadErrorCode(error: InstanceType<typeof Anthropic.APIError>): string | undefined {
	const body = error.error as { error?: { details?: { error_code?: unknown } } } | undefined;
	const code = body?.error?.details?.error_code;
	return typeof code === "string" ? code : undefined;
}

/**
 * Sends a thread request. A rejection about the thread (never a started stream) is resent once in
 * full: as a new thread when the old one can't be continued, or without `thread` when the endpoint
 * can't use threads, which also turns threads off for the session. Other errors are passed on.
 * Returns the response and the thread request that produced it, if any.
 */
async function sendThreadRequest(
	thread: PreparedThreadRequest,
	params: MessageCreateParamsStreaming,
	send: (body: ThreadedParams, thread?: PreparedThreadRequest) => Promise<ThreadResponse>,
	output: AssistantMessage,
	signal: AbortSignal | undefined,
): Promise<ThreadResponse> {
	try {
		return await send(thread.body, thread);
	} catch (error) {
		if (signal?.aborted || !(error instanceof Anthropic.APIError)) throw error;
		const errorCode = getThreadErrorCode(error);
		const startNewThread = errorCode !== undefined && NEW_THREAD_ERRORS.has(errorCode);
		// The endpoint can't use threads: it can't thread this request, or it doesn't know the
		// `thread` field and rejects it without a code ("thread: Extra inputs are not permitted"),
		// e.g. with an `anthropic-beta` header that lacks the threads beta.
		const threadsUnsupported =
			errorCode === "thread_unsupported_request" ||
			(errorCode === undefined && error.status === 400 && error.message.includes("thread"));
		// Any other error (prompt too long, unknown model, strict tool limits, ...) is not about the
		// thread, and resending would only fail again.
		if (!startNewThread && !threadsUnsupported) throw error;
		// Recorded before the resend, so a failed resend keeps it.
		appendAssistantMessageDiagnostic(output, {
			type: "anthropic_thread_fallback",
			timestamp: Date.now(),
			error: { message: error.message },
			details: { reason: errorCode ?? String(error.status) },
		});
		if (startNewThread) {
			const created = createThreadRequest(thread.sessionId, params);
			return await send(created.body, created);
		}
		// With the threads beta, a request without `thread` is a normal request.
		const response = await send(params);
		setThreadState(thread.sessionId, "off");
		return response;
	}
}

/**
 * Records where the session's next request can continue: after `output`, the clean reply to the
 * thread request `thread`, whose fingerprint was captured before sending.
 */
function recordThreadReply(
	model: Model<"anthropic-messages">,
	thread: NonNullable<ThreadResponse["thread"]>,
	output: AssistantMessage,
	claudeCodeToolNames: boolean,
	allowEmptySignature: boolean,
): void {
	// `responseModel` is set only when a fallback model answered; the server does not store those
	// replies, so they cannot be continued.
	if (output.responseId === undefined || output.responseModel !== undefined) return;
	// Convert the reply like the next request will, keeping only the assistant message
	// (transformMessages adds placeholder results for trailing tool calls).
	const reply = convertMessages(
		transformMessages([output], model, normalizeToolCallId),
		claudeCodeToolNames,
		undefined,
		allowEmptySignature,
	).filter((message) => message.role === "assistant");
	thread.fingerprint.append(reply);
	setThreadState(thread.sessionId, {
		prefixCount: thread.fingerprint.count,
		prefixHash: thread.fingerprint.digest(),
		encoding: thread.fingerprint.encoding,
		replyId: output.responseId,
	});
}

export interface AnthropicOptions extends StreamOptions {
	/**
	 * Enable extended thinking.
	 * For adaptive thinking models: the model decides when/how much to think.
	 * For older models: uses budget-based thinking with thinkingBudgetTokens.
	 * Default: undefined (thinking is omitted unless `streamSimple()` maps
	 * a simple reasoning level to this option, or callers set it explicitly).
	 */
	thinkingEnabled?: boolean;
	/**
	 * Token budget for extended thinking (older models only).
	 * Ignored for adaptive thinking models.
	 * Default: 1024 when `thinkingEnabled` is true and no budget is provided.
	 */
	thinkingBudgetTokens?: number;
	/**
	 * Effort level for adaptive thinking models.
	 * Controls how much thinking Claude allocates:
	 * - "max": Always thinks with no constraints (Opus 4.6 only)
	 * - "xhigh": Highest reasoning level (Opus 4.7+, Fable 5)
	 * - "high": Always thinks, deep reasoning
	 * - "medium": Moderate thinking, may skip for simple queries
	 * - "low": Minimal thinking, skips for simple tasks
	 * Ignored for older models.
	 * Default: omitted unless `streamSimple()` maps a simple reasoning
	 * level to this option.
	 */
	effort?: AnthropicEffort;
	/**
	 * Controls how thinking content is returned in API responses.
	 * - "summarized": Thinking blocks contain summarized thinking text.
	 * - "omitted": Thinking blocks return an empty thinking field; the encrypted
	 *   signature still travels back for multi-turn continuity. Use for faster
	 *   time-to-first-text-token when your UI does not surface thinking.
	 *
	 * Note: Anthropic's API default for Claude Opus 4.7 and Claude Mythos Preview
	 * is "omitted". We default to "summarized" here to keep behavior consistent
	 * with older Claude 4 models. Set this explicitly to "omitted" to opt in.
	 * Default: "summarized" when thinking is enabled.
	 */
	thinkingDisplay?: AnthropicThinkingDisplay;
	/**
	 * Whether to request the interleaved thinking beta header for non-adaptive
	 * thinking models. Adaptive thinking models have interleaved thinking built in,
	 * so the header is skipped for them regardless of this setting.
	 * Default: true.
	 */
	interleavedThinking?: boolean;
	/**
	 * Anthropic tool choice behavior. String values map to Anthropic's built-in
	 * choices; `{ type: "tool", name }` forces a specific tool.
	 * Default: omitted (Anthropic default behavior, currently equivalent to auto).
	 */
	toolChoice?: "auto" | "any" | "none" | { type: "tool"; name: string };
	/**
	 * Pre-built Anthropic client instance. When provided, skips internal client
	 * construction entirely. Use this to inject alternative SDK clients such as
	 * `AnthropicVertex` that shares the same messaging API.
	 */
	client?: Anthropic;
	/**
	 * With an OAuth token (Claude Pro/Max), send tools under Claude Code's names (`bash` as `Bash`, `read` as
	 * `Read`, ...), so the model sees those names. Tool calls in the reply are mapped back to the request's tool names.
	 * Default: true.
	 */
	claudeCodeToolNames?: boolean;
}

/** Settings applied to every request of `anthropicMessagesStreams()`; a request's own options win. */
export type AnthropicMessagesSettings = Pick<AnthropicOptions, "claudeCodeToolNames">;

function mergeHeaders(...headerSources: (ProviderHeaders | undefined)[]): ProviderHeaders {
	const merged: ProviderHeaders = {};
	for (const headers of headerSources) {
		if (headers) {
			Object.assign(merged, headers);
		}
	}
	return merged;
}

function hasHeader(headers: ProviderHeaders | undefined, name: string): boolean {
	if (!headers) return false;
	const expected = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === expected && value !== null && value.trim().length > 0) return true;
	}
	return false;
}

function hasRequestAuth(apiKey: string | undefined, headers: ProviderHeaders | undefined): boolean {
	return (
		!!apiKey ||
		hasHeader(headers, "authorization") ||
		hasHeader(headers, "x-api-key") ||
		hasHeader(headers, "cf-aig-authorization")
	);
}

function assertRequestAuth(provider: string, apiKey: string | undefined, headers: ProviderHeaders | undefined): void {
	if (!hasRequestAuth(apiKey, headers)) throw new Error(`No API key for provider: ${provider}`);
}

/**
 * Anthropic SDK client that never runs the SDK's own credential chain
 * (ANTHROPIC_PROFILE config files, federation env vars). Without this, every
 * client built with `apiKey: null, authToken: null` for header-owned auth would
 * also resolve and exchange SDK credentials behind pi's auth resolver.
 */
class PiAnthropic extends Anthropic {
	protected override _shouldResolveDefaultCredentials(): boolean {
		return false;
	}
}

type AnthropicFederationConfig = NonNullable<ClientOptions["config"]>;

/**
 * Workload identity federation config from the ANTHROPIC_* variables the
 * Anthropic SDK documents; the SDK performs the token exchange and refresh.
 * Only for the anthropic provider, since the exchange is an Anthropic API
 * endpoint, and only when no key or auth header was resolved.
 */
function getAnthropicFederation(
	model: Model<"anthropic-messages">,
	apiKey: string | undefined,
	headers: ProviderHeaders | undefined,
	env: ProviderEnv | undefined,
): AnthropicFederationConfig | undefined {
	if (model.provider !== "anthropic" || hasRequestAuth(apiKey, headers)) return undefined;
	const federationRuleId = getProviderEnvValue(ANTHROPIC_FEDERATION_RULE_ID_ENV, env);
	const organizationId = getProviderEnvValue(ANTHROPIC_ORGANIZATION_ID_ENV, env);
	const identityTokenFile = getProviderEnvValue(ANTHROPIC_IDENTITY_TOKEN_FILE_ENV, env);
	if (!federationRuleId || !organizationId || !identityTokenFile) return undefined;
	return {
		organization_id: organizationId,
		workspace_id: getProviderEnvValue(ANTHROPIC_WORKSPACE_ID_ENV, env),
		authentication: {
			type: "oidc_federation",
			federation_rule_id: federationRuleId,
			service_account_id: getProviderEnvValue(ANTHROPIC_SERVICE_ACCOUNT_ID_ENV, env),
			identity_token: { source: "file", path: identityTokenFile },
		},
	};
}

/**
 * The SDK caches the federated access token per client, but pi creates a client
 * per request. Keep one client for the current federation config and fetch, and
 * clone it per request with `withOptions()`, which shares the token cache.
 */
let federationClient: { key: string; fetch: typeof globalThis.fetch | undefined; client: Anthropic } | undefined;

const ANTHROPIC_MESSAGE_EVENTS: ReadonlySet<string> = new Set([
	"message_start",
	"message_delta",
	"message_stop",
	"content_block_start",
	"content_block_delta",
	"content_block_stop",
]);

// api.anthropic.com finishes the prompt before it sends the response headers, so message_start follows them at once.
const ANTHROPIC_FIRST_EVENT_TIMEOUT_MS = 60_000;

/** How long to wait for the end of the response after message_stop: some proxies keep the connection open. */
const ANTHROPIC_END_TIMEOUT_MS = 1_000;

/**
 * Fails a request whose response sends no message event within a deadline after its headers. Subscription requests
 * can get a 200 followed only by `ping` events, for minutes (#10019). Pings are bytes, so the HTTP idle timeout never
 * fires, and the turn hangs without a retry. The deadline is the request timeout (the HTTP idle timeout by default),
 * at most 60 s on api.anthropic.com. Only the time before the first message event counts: later gaps, such as
 * thinking that is not streamed, stay with the HTTP idle timeout.
 */
function firstEventWatchdog(model: Model<"anthropic-messages">, timeoutMs: number | undefined) {
	const configured = timeoutMs !== undefined && timeoutMs > 0 ? timeoutMs : undefined;
	const deadlineMs = hostMatches(hostOf(model.baseUrl), "api.anthropic.com")
		? Math.min(configured ?? ANTHROPIC_FIRST_EVENT_TIMEOUT_MS, ANTHROPIC_FIRST_EVENT_TIMEOUT_MS)
		: configured;
	const controller = deadlineMs === undefined ? undefined : new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let timedOut = false;
	return {
		/** Aborts the request when the watchdog fires; undefined when there is no deadline. */
		signal: controller?.signal,
		/** Starts the deadline once the response headers arrived. */
		start(): void {
			if (!controller || deadlineMs === undefined) return;
			timer = setTimeout(() => {
				timedOut = true;
				controller.abort();
			}, deadlineMs);
		},
		/** Ends the watch: a message event arrived, or the request finished. */
		stop(): void {
			clearTimeout(timer);
			timer = undefined;
		},
		/** The error to report instead of the abort it caused, once the watchdog fired. */
		error(): Error | undefined {
			return timedOut
				? new Error(
						`Anthropic sent no message events for ${(deadlineMs ?? 0) / 1000} s after the response headers (timed out)`,
					)
				: undefined;
		},
	};
}

async function consumeAnthropicEvents(
	response: Response,
	signal: AbortSignal | undefined,
	onEvent: (event: RawMessageStreamEvent) => void | Promise<void>,
): Promise<void> {
	if (!response.body) {
		throw new Error("Attempted to iterate over an Anthropic response with no body");
	}

	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	const state = createSseDecoder({ captureRaw: false });
	let sawMessageStart = false;
	let sawMessageEnd = false;
	let finished = false;
	let endTimer: ReturnType<typeof setTimeout> | undefined;
	let cancellation: Promise<void> | undefined;
	const cancel = (): Promise<void> | undefined => {
		if (finished || cancellation) return cancellation;
		cancellation = reader.cancel();
		cancellation.catch(() => undefined);
		return cancellation;
	};
	const onAbort = () => {
		void cancel();
	};
	signal?.addEventListener("abort", onAbort, { once: true });

	let pendingPromise: Promise<void> | undefined;
	const deferredEventNames: Array<string | null> = [];
	const deferredData: string[] = [];

	const processFields = (sseEvent: string | null, sseData: string): boolean | undefined => {
		if (signal?.aborted) {
			throw new Error("Request was aborted");
		}
		if (sseEvent === "error") {
			throw new Error(sseData);
		}
		if (!sseEvent || !ANTHROPIC_MESSAGE_EVENTS.has(sseEvent)) {
			return undefined;
		}
		let event: RawMessageStreamEvent;
		try {
			event = parseJsonWithRepair<RawMessageStreamEvent>(sseData);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const raw = `event: ${sseEvent}\\ndata: ${sseData}`;
			throw new Error(`Could not parse Anthropic SSE event ${sseEvent}: ${message}; data=${sseData}; raw=${raw}`);
		}
		if (event.type === "message_start") {
			sawMessageStart = true;
		} else if (event.type === "message_stop") {
			sawMessageEnd = true;
		}
		const pending = onEvent(event);
		if (pending !== undefined) {
			pendingPromise = pending;
		}
		return undefined;
	};

	const handleFields = (sseEvent: string | null, sseData: string): boolean | undefined => {
		if (pendingPromise !== undefined) {
			deferredEventNames.push(sseEvent);
			deferredData.push(sseData);
			return undefined;
		}
		return processFields(sseEvent, sseData);
	};

	const drainDeferred = async (): Promise<void> => {
		try {
			while (pendingPromise !== undefined) {
				const p = pendingPromise;
				pendingPromise = undefined;
				await p;
				if (deferredData.length === 0) break;
				const names = deferredEventNames.splice(0, deferredEventNames.length);
				const data = deferredData.splice(0, deferredData.length);
				for (let i = 0; i < data.length; i++) {
					if (signal?.aborted) throw new Error("Request was aborted");
					processFields(names[i]!, data[i]!);
					if (pendingPromise !== undefined) {
						const next = pendingPromise;
						pendingPromise = undefined;
						await next;
					}
				}
			}
		} finally {
			deferredEventNames.length = 0;
			deferredData.length = 0;
		}
	};

	try {
		while (true) {
			if (signal?.aborted) {
				throw new Error("Request was aborted");
			}
			let result: Awaited<ReturnType<typeof reader.read>>;
			try {
				result = await reader.read();
			} catch (error) {
				// A connection that breaks off after the reply is no error: there is nothing left to read.
				if (!sawMessageEnd || signal?.aborted) throw error;
				finished = true;
				return;
			}
			const { done, value } = result;
			if (signal?.aborted) {
				throw new Error("Request was aborted");
			}
			if (done) {
				finished = true;
				break;
			}
			forEachSseEventFields(state, decoder.decode(value, { stream: true }), false, handleFields);
			if (pendingPromise !== undefined) await drainDeferred();
			// The reply is complete; the cancelled reader reports its end.
			if (sawMessageEnd) endTimer ??= setTimeout(() => void cancel(), ANTHROPIC_END_TIMEOUT_MS);
		}
		if (!signal?.aborted) {
			// An event the connection closed inside of is left out; the text of an error is reported as far as it arrived.
			forEachSseEventFields(state, decoder.decode(), true, (sseEvent, sseData) =>
				sseEvent === "error" || isWholeSseData(sseData, parseJsonWithRepair)
					? handleFields(sseEvent, sseData)
					: undefined,
			);
			if (pendingPromise !== undefined) await drainDeferred();
		}
	} finally {
		clearTimeout(endTimer);
		signal?.removeEventListener("abort", onAbort);
		try {
			await cancel();
		} finally {
			reader.releaseLock();
		}
	}

	if (sawMessageStart && !sawMessageEnd) {
		throw new Error("Anthropic stream ended before message_stop");
	}
}

// Stop reason of Claude 5.6 and later when its output cannot match a strict tool schema or output format. The reply
// holds only thinking, text before the failure, or nothing; Anthropic advises discarding it and sending the request
// again.
// https://platform.claude.com/docs/en/build-with-claude/structured-outputs/output-that-never-matches
const SCHEMA_ENFORCEMENT_FAILED = "schema_enforcement_failed";

export const stream: StreamFunction<"anthropic-messages", AnthropicOptions> = (
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	options?: AnthropicOptions,
): AssistantMessageEventStream => {
	const stream = new AssistantMessageEventStream(options);
	const compat = getAnthropicCompat(model);
	const normalizedContext = resolveTranscript(context, compat.supportsMidConvoSystemMessages);

	(async () => {
		const output: AssistantMessage = {
			role: "assistant",
			content: [],
			api: model.api as Api,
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

		let cache: RequestCacheRun | undefined;
		const firstEvent = firstEventWatchdog(model, options?.timeoutMs);
		let releaseRequestSignal: (() => void) | undefined;
		try {
			let client: Anthropic;
			let isOAuth: boolean;
			let usageModel = model;
			let inputTransformations: BetaInputTransformation[] | undefined;
			const cacheRetention = resolveCacheRetention(options?.cacheRetention, options?.env);
			const cacheSessionId = cacheRetention === "none" ? undefined : options?.sessionId;
			// Session whose requests may use threads; undefined when threads don't apply. Sessions where
			// the endpoint rejected threads ("off") still send the threads beta, which the resend that
			// turned them off was accepted with; `prepareThreadRequest()` just sends no `thread`.
			const threadSessionId = compat.supportsMessageThreads ? cacheSessionId : undefined;

			let sessionAffinityHeaders: Record<string, string> | undefined;
			if (options?.client) {
				client = options.client;
				isOAuth = false;
			} else {
				const apiKey = options?.apiKey;
				const federation = getAnthropicFederation(model, apiKey, options?.headers, options?.env);
				if (!federation) assertRequestAuth(model.provider, apiKey, options?.headers);

				let copilotDynamicHeaders: Record<string, string> | undefined;
				if (model.provider === "github-copilot") {
					const hasImages = hasCopilotVisionInput(normalizedContext.messages);
					copilotDynamicHeaders = buildCopilotDynamicHeaders({
						messages: normalizedContext.messages,
						hasImages,
					});
				}

				const created = createClient(
					model,
					apiKey,
					options?.headers,
					options?.fetch,
					copilotDynamicHeaders,
					cacheSessionId,
					federation,
					options?.identity,
				);
				client = created.client;
				isOAuth = created.isOAuthToken;
				sessionAffinityHeaders = created.sessionAffinityHeaders;
			}
			const requestSignal = combineAbortSignals([options?.signal, firstEvent.signal]);
			releaseRequestSignal = requestSignal.cleanup;
			const claudeCodeToolNames = isOAuth && options?.claudeCodeToolNames !== false;
			// The tools as this request declares them: the caller may change the transcript before the reply names one.
			const sentTools = claudeCodeToolNames ? getCurrentTools(normalizedContext.messages) : undefined;
			const requestOptions = {
				...(requestSignal.signal ? { signal: requestSignal.signal } : {}),
				...(options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
				...(sessionAffinityHeaders ? { headers: sessionAffinityHeaders } : {}),
				maxRetries: 0,
			};
			cache = beginRequestCache("anthropic-messages", options, [
				model.id,
				model.provider,
				model.api,
				model.input,
				model.reasoning,
				isOAuth,
				claudeCodeToolNames,
				compat.allowEmptySignature,
				model.compat?.supportsMidConvoEffort === true,
				compat.supportsEagerToolInputStreaming,
				compat.supportsStrictTools,
			]);
			const built = buildParams(
				model,
				normalizedContext,
				isOAuth,
				options,
				{ messageThreads: threadSessionId !== undefined },
				cache,
			);
			if (built.providerThinkingLevel) output.providerThinkingLevel = built.providerThinkingLevel;
			let params = built.params;
			const nextParams = await options?.onPayload?.(params, model);
			if (nextParams !== undefined) {
				params = { ...(nextParams as MessageCreateParamsStreaming), stream: true };
			}
			// A client passed in by the caller is not wrapped. A thread `continue` sends a slice of the messages, which the
			// SDK serializes itself; a full request (with or without `thread: create`) is sent as bytes.
			cacheRequestBody(options?.client ? undefined : client, params.messages, "messages", options?.sessionId, cache);
			const reuseThreadContent = cache !== undefined && options?.client === undefined;
			// The messages of the last attempt as sent, which the paths of `input_transformations` index: a thread
			// `continue` sends only the new messages.
			let sentMessages = params.messages;
			const send = (body: ThreadedParams, prepared?: PreparedThreadRequest): Promise<ThreadResponse> =>
				retryProviderRequest(
					async () => {
						// Snapshot this attempt before the response hook or stream consumer can edit a retained payload.
						// On a transport retry, only the omitted server prefix is shared across attempts.
						const fingerprint =
							prepared && (prepared.prefix?.copy() ?? threadFingerprint(model, body, reuseThreadContent));
						fingerprint?.append(body.messages.slice());
						sentMessages = body.messages;
						let response: Response;
						if (
							!options?.client &&
							body.stream === true &&
							!(body as { output_format?: unknown }).output_format &&
							typeof client.post === "function"
						) {
							// Bypass beta.messages.create()'s O(messages) stainlessHelperHeader symbol walk (Pi never attaches MCP SDK symbols).
							const { betas, user_profile_id, workspace_id, ...postBody } = body as ThreadedParams & {
								user_profile_id?: string | null;
								workspace_id?: string | null;
							};
							const betaHeaders: Record<string, string> = sessionAffinityHeaders
								? { ...sessionAffinityHeaders }
								: {};
							if (betas?.toString() != null) betaHeaders["anthropic-beta"] = betas.toString();
							if (user_profile_id != null) betaHeaders["anthropic-user-profile-id"] = user_profile_id;
							if (workspace_id != null) betaHeaders["anthropic-workspace-id"] = workspace_id;
							response = await client
								.post("/v1/messages?beta=true", {
									body: postBody,
									timeout: requestOptions.timeout ?? 600000,
									...requestOptions,
									headers: betaHeaders,
									stream: true,
								})
								.asResponse();
						} else {
							response = await client.beta.messages.create(body, requestOptions).asResponse();
						}
						return {
							response,
							thread: prepared && fingerprint ? { sessionId: prepared.sessionId, fingerprint } : undefined,
						};
					},
					{
						maxRetries: options?.maxRetries,
						maxRetryDelayMs: options?.maxRetryDelayMs,
						signal: options?.signal,
						onErrorResponse: (errorResponse) => options?.onResponse?.(errorResponse, model),
					},
				);

			const prepared =
				threadSessionId !== undefined && options?.disableContinuation !== true
					? prepareThreadRequest(model, threadSessionId, params, reuseThreadContent)
					: undefined;
			// The thread request that produced the response; undefined when no `thread` was sent.
			const { response, thread } = prepared
				? await sendThreadRequest(prepared, params, send, output, options?.signal)
				: await send(params);
			cache?.end();
			if (options?.onResponse) await reportResponse(options.onResponse, response, model);
			stream.push({ type: "start", partial: output });

			// Stream state per Anthropic block index, kept off the content blocks so it never reaches partials.
			const openBlocks = new Map<
				number,
				{
					contentIndex: number;
					block: AssistantMessage["content"][number];
					arguments?: ToolCallArgumentsStream;
					/** The input a tool call's start event carried. */
					input?: ToolCall["arguments"];
				}
			>();
			const finishToolCall = (block: ToolCall, streamed: ToolCallArgumentsStream, input: ToolCall["arguments"]) => {
				const finished = streamed.finish();
				// Anthropic streams the input; some proxies send it whole with the start event instead.
				block.arguments = streamed.text === "" ? input : finished.arguments;
				if (finished.argumentsError !== undefined) block.argumentsError = finished.argumentsError;
			};

			const onProviderStreamEvent = options?.onProviderStreamEvent;
			let sawFirstEvent = false;
			const handleAnthropicEvent = (event: RawMessageStreamEvent): void => {
				if (event.type === "message_start") {
					output.responseId = event.message.id;
					const transformations = event.message.input_transformations;
					if (Array.isArray(transformations)) inputTransformations = transformations;
					const responseModel = event.message.model;
					if (responseModel !== model.id) output.responseModel = responseModel;
					const fallbackCost =
						responseModel === model.id
							? undefined
							: model.compat?.allowedFallbackModels?.find(
									(fallback) => fallback.provider === model.provider && fallback.model === responseModel,
								)?.cost;
					usageModel = fallbackCost ? { ...model, id: responseModel, cost: fallbackCost } : model;
					// Capture initial token usage from message_start event
					// This ensures we have input token counts even if the stream is aborted early
					output.usage.input = event.message.usage.input_tokens || 0;
					output.usage.output = event.message.usage.output_tokens || 0;
					output.usage.cacheRead = event.message.usage.cache_read_input_tokens || 0;
					output.usage.cacheWrite = event.message.usage.cache_creation_input_tokens || 0;
					output.usage.cacheWrite1h = event.message.usage.cache_creation?.ephemeral_1h_input_tokens || 0;
					// Anthropic doesn't provide total_tokens, compute from components
					output.usage.totalTokens =
						iterationContextTokens(event.message.usage.iterations) ??
						output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
					calculateCost(usageModel, output.usage);
				} else if (event.type === "content_block_start") {
					if (event.content_block.type === "fallback") {
						if (output.content.length > 0) {
							throw new Error("Anthropic performed an unsupported mid-output model fallback");
						}
						return;
					}
					if (event.content_block.type === "text") {
						const block: AssistantMessage["content"][number] = {
							type: "text",
							text: event.content_block.text ?? "",
						};
						output.content.push(block);
						openBlocks.set(event.index, { contentIndex: output.content.length - 1, block });
						stream.push({ type: "text_start", contentIndex: output.content.length - 1, partial: output });
					} else if (event.content_block.type === "thinking") {
						const block: AssistantMessage["content"][number] = {
							type: "thinking",
							thinking: event.content_block.thinking ?? "",
							thinkingSignature: event.content_block.signature ?? "",
						};
						output.content.push(block);
						openBlocks.set(event.index, { contentIndex: output.content.length - 1, block });
						stream.push({ type: "thinking_start", contentIndex: output.content.length - 1, partial: output });
					} else if (event.content_block.type === "redacted_thinking") {
						const block: AssistantMessage["content"][number] = {
							type: "thinking",
							thinking: "[Reasoning redacted]",
							thinkingSignature: event.content_block.data,
							redacted: true,
						};
						output.content.push(block);
						openBlocks.set(event.index, { contentIndex: output.content.length - 1, block });
						stream.push({ type: "thinking_start", contentIndex: output.content.length - 1, partial: output });
					} else if (event.content_block.type === "tool_use") {
						const sent = event.content_block.input;
						const input: ToolCall["arguments"] =
							typeof sent === "object" && sent !== null && !Array.isArray(sent)
								? (sent as Record<string, any>)
								: {};
						const block: AssistantMessage["content"][number] = {
							type: "toolCall",
							id: event.content_block.id,
							name: sentTools
								? fromClaudeCodeName(event.content_block.name, sentTools)
								: event.content_block.name,
							arguments: input,
						};
						output.content.push(block);
						openBlocks.set(event.index, {
							contentIndex: output.content.length - 1,
							block,
							arguments: new ToolCallArgumentsStream(stream),
							input,
						});
						stream.push({ type: "toolcall_start", contentIndex: output.content.length - 1, partial: output });
					}
				} else if (event.type === "content_block_delta") {
					const open = openBlocks.get(event.index);
					if (event.delta.type === "text_delta") {
						if (open?.block.type === "text") {
							open.block.text += event.delta.text;
							stream.push({
								type: "text_delta",
								contentIndex: open.contentIndex,
								delta: event.delta.text,
								partial: output,
							});
						}
					} else if (event.delta.type === "thinking_delta") {
						if (open?.block.type === "thinking") {
							open.block.thinking += event.delta.thinking;
							stream.push({
								type: "thinking_delta",
								contentIndex: open.contentIndex,
								delta: event.delta.thinking,
								partial: output,
							});
						}
					} else if (event.delta.type === "input_json_delta") {
						if (open?.block.type === "toolCall" && open.arguments !== undefined) {
							open.arguments.appendTo(open.block, event.delta.partial_json);
							stream.push({
								type: "toolcall_delta",
								contentIndex: open.contentIndex,
								delta: event.delta.partial_json,
								partial: output,
							});
						}
					} else if (event.delta.type === "signature_delta") {
						if (open?.block.type === "thinking") {
							open.block.thinkingSignature = open.block.thinkingSignature || "";
							open.block.thinkingSignature += event.delta.signature;
						}
					}
				} else if (event.type === "content_block_stop") {
					const open = openBlocks.get(event.index);
					openBlocks.delete(event.index);
					if (open) {
						const { block, contentIndex: index } = open;
						if (block.type === "text") {
							stream.push({
								type: "text_end",
								contentIndex: index,
								content: block.text,
								partial: output,
							});
						} else if (block.type === "thinking") {
							stream.push({
								type: "thinking_end",
								contentIndex: index,
								content: block.thinking,
								partial: output,
							});
						} else if (block.type === "toolCall" && open.arguments !== undefined) {
							finishToolCall(block, open.arguments, open.input ?? {});
							stream.push({
								type: "toolcall_end",
								contentIndex: index,
								toolCall: block,
								partial: output,
							});
						}
					}
				} else if (event.type === "message_delta") {
					const transformations = event.input_transformations;
					if (Array.isArray(transformations)) inputTransformations = transformations;
					if (event.delta.stop_reason) {
						output.rawStopReason = event.delta.stop_reason;
						const stopReasonResult = mapStopReason(event.delta.stop_reason, event.delta.stop_details);
						output.stopReason = stopReasonResult.stopReason;
						if (stopReasonResult.errorMessage) {
							output.errorMessage = stopReasonResult.errorMessage;
						}
					}
					// Only update usage fields if present (not null).
					// Preserves input_tokens from message_start when proxies omit it in message_delta.
					if (event.usage) {
						if (event.usage.input_tokens != null) {
							output.usage.input = event.usage.input_tokens;
						}
						if (event.usage.output_tokens != null) {
							output.usage.output = event.usage.output_tokens;
						}
						if (event.usage.cache_read_input_tokens != null) {
							output.usage.cacheRead = event.usage.cache_read_input_tokens;
						}
						if (event.usage.cache_creation_input_tokens != null) {
							output.usage.cacheWrite = event.usage.cache_creation_input_tokens;
						}
						// Vercel AI Gateway includes the TTL breakdown in deltas, though the SDK only types it on message_start.
						const cacheCreation = (
							event.usage as typeof event.usage & { cache_creation?: { ephemeral_1h_input_tokens?: number } }
						).cache_creation;
						if (cacheCreation?.ephemeral_1h_input_tokens != null) {
							output.usage.cacheWrite1h = cacheCreation.ephemeral_1h_input_tokens;
						}
						// Anthropic reports reasoning tokens as a subset of output tokens.
						const thinkingTokens = event.usage.output_tokens_details?.thinking_tokens;
						if (thinkingTokens != null) {
							output.usage.reasoning = thinkingTokens;
						}
					}
					// Anthropic doesn't provide total_tokens, compute from components
					output.usage.totalTokens =
						iterationContextTokens(event.usage?.iterations) ??
						output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
					calculateCost(usageModel, output.usage);
					if (isOpenRouterModel(model) && event.usage) {
						// OpenRouter adds billing fields to streamed message_delta usage at runtime,
						// although its OpenAPI schema and the Anthropic SDK do not type those fields.
						applyOpenRouterReportedCost(
							output.usage,
							event.usage as typeof event.usage & OpenRouterUsageAccounting,
						);
					}
				}
			};

			firstEvent.start();
			const yieldForIterator = !stream.hasDirectConsumer();
			await consumeAnthropicEvents(response, options?.signal, (event) => {
				if (!sawFirstEvent) {
					sawFirstEvent = true;
					firstEvent.stop();
				}
				if (onProviderStreamEvent) {
					const pending = onProviderStreamEvent(event, model);
					if (pending) return pending.then(() => handleAnthropicEvent(event));
				}
				handleAnthropicEvent(event);
				if (yieldForIterator && !stream.hasDirectConsumer()) return Promise.resolve();
			});

			if (options?.signal?.aborted) {
				throw new Error("Request was aborted");
			}

			if (output.stopReason === "pending") {
				throw new Error("Anthropic stream ended without a stop reason");
			}
			if (output.stopReason === "aborted" || output.stopReason === "error") {
				throw new Error(output.errorMessage || "An unknown error occurred");
			}
			// A tool call without its content_block_stop: its complete text decides, not the preview of a cut-off one.
			if (output.stopReason !== "length") {
				for (const { block, arguments: streamed, input } of openBlocks.values()) {
					if (block.type === "toolCall" && streamed) finishToolCall(block, streamed, input ?? {});
				}
			}
			if (thread) recordThreadReply(model, thread, output, claudeCodeToolNames, compat.allowEmptySignature);
			if (inputTransformations && inputTransformations.length > 0) {
				appendAssistantMessageDiagnostic(output, {
					type: "anthropic_input_transformations",
					timestamp: Date.now(),
					details: {
						transformations: inputTransformations.map((transformation) => {
							const signatureHash = droppedSignatureHash(sentMessages, transformation);
							return {
								type: transformation.type ?? undefined,
								path: transformation.path ?? undefined,
								reason: transformation.reason ?? undefined,
								...(signatureHash === undefined ? {} : { signatureHash }),
							};
						}),
					},
				});
			}

			stream.push({ type: "done", reason: output.stopReason, message: output });
			stream.end();
		} catch (caught) {
			const error = firstEvent.error() ?? caught;
			cache?.end();
			output.stopReason = options?.signal?.aborted ? "aborted" : "error";
			output.errorMessage = error instanceof Error ? withCauseDetail(error) : JSON.stringify(error);
			const retryAfterMs = getServerRetryDelayMs(error);
			if (retryAfterMs !== undefined) output.retryAfterMs = retryAfterMs;
			stream.push({ type: "error", reason: output.stopReason, error: output });
			stream.end();
		} finally {
			firstEvent.stop();
			releaseRequestSignal?.();
		}
	})();

	return stream;
};

/**
 * Map ThinkingLevel to Anthropic effort levels for adaptive thinking.
 * Note: effort "max" is available on all adaptive-thinking Claude models, while native
 * "xhigh" is only available on Opus 4.7/4.8, Sonnet 5, and Fable 5.
 */
function mapThinkingLevelToEffort(
	model: Model<"anthropic-messages">,
	level: SimpleStreamOptions["reasoning"],
): AnthropicEffort {
	const mapped = level ? model.thinkingLevelMap?.[level] : undefined;
	if (typeof mapped === "string") return mapped as AnthropicEffort;

	switch (level) {
		case "minimal":
		case "low":
			return "low";
		case "medium":
			return "medium";
		case "high":
			return "high";
		default:
			return "high";
	}
}

export const streamSimple: StreamFunction<"anthropic-messages", SimpleStreamOptions> = (model, context, options) =>
	streamSimpleWith(model, context, {}, options);

/** `stream` and `streamSimple` with `settings` applied to every request; a request's own options win. */
export function anthropicMessagesStreams(settings: AnthropicMessagesSettings): ProviderStreams {
	return {
		stream: (model: Model<"anthropic-messages">, context: TranscriptContext, options?: AnthropicOptions) =>
			stream(model, context, { ...settings, ...options }),
		streamSimple: (model: Model<"anthropic-messages">, context: TranscriptContext, options?: SimpleStreamOptions) =>
			streamSimpleWith(model, context, settings, options),
	};
}

function streamSimpleWith(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	settings: AnthropicMessagesSettings,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream {
	if (!getAnthropicFederation(model, options?.apiKey, options?.headers, options?.env)) {
		assertRequestAuth(model.provider, options?.apiKey, options?.headers);
	}

	const base = {
		...settings,
		...buildBaseOptions(model, context, options, options?.apiKey),
		toolChoice: options?.toolChoice,
	} satisfies AnthropicOptions;
	if (!options?.reasoning) {
		return stream(model, context, {
			...base,
			thinkingEnabled: false,
		} satisfies AnthropicOptions);
	}

	// For models with adaptive thinking: use an effort level.
	// For older models: use budget-based thinking.
	if (model.compat?.forceAdaptiveThinking === true) {
		const effort = mapThinkingLevelToEffort(model, options.reasoning);
		return stream(model, context, {
			...base,
			thinkingEnabled: true,
			effort,
		} satisfies AnthropicOptions);
	}

	// Undefined means the caller did not request an output cap; let the helper use the model cap.
	// Do not coerce to 0 here, or the thinking budget would become the entire max_tokens value.
	const adjusted = adjustMaxTokensForThinking(
		base.maxTokens,
		model.maxTokens,
		options.reasoning,
		options.thinkingBudgets,
	);

	const maxTokens = clampMaxTokensToContext(model, context, adjusted.maxTokens, options);
	// The API takes a budget of at least 1024 tokens that is smaller than max_tokens. Without room for that and an
	// answer, near the end of the context window, this reply does without thinking.
	if (maxTokens < 2048) return stream(model, context, { ...base, maxTokens, thinkingEnabled: false });

	return stream(model, context, {
		...base,
		maxTokens,
		thinkingEnabled: true,
		thinkingBudgetTokens: Math.min(adjusted.thinkingBudget, Math.max(0, maxTokens - 1024)),
	} satisfies AnthropicOptions);
}

/**
 * Context size of a response from its usage iterations. After a server-tool loop the top-level usage fields are sums
 * over the loop's sampling iterations, which count the context once per iteration; the context is the last sampling
 * iteration's (upstream #12293). Undefined without iterations. The top-level fields stay the billed sums for cost.
 */
function iterationContextTokens(iterations: BetaIterationsUsage | null | undefined): number | undefined {
	if (!iterations) return undefined;
	for (let i = iterations.length - 1; i >= 0; i--) {
		const iteration = iterations[i];
		if (iteration.type === "message" || iteration.type === "fallback_message") {
			return (
				iteration.input_tokens +
				iteration.output_tokens +
				iteration.cache_read_input_tokens +
				iteration.cache_creation_input_tokens
			);
		}
	}
	return undefined;
}

function isOAuthToken(apiKey: string): boolean {
	return apiKey.includes("sk-ant-oat");
}

function createClient(
	model: Model<"anthropic-messages">,
	apiKey: string | undefined,
	optionsHeaders?: ProviderHeaders,
	fetch?: typeof globalThis.fetch,
	dynamicHeaders?: Record<string, string>,
	sessionId?: string,
	federation?: AnthropicFederationConfig,
	identity?: ClientIdentity,
): { client: Anthropic; isOAuthToken: boolean; sessionAffinityHeaders?: Record<string, string> } {
	// Copilot: Bearer auth.
	if (model.provider === "github-copilot") {
		const defaultHeaders = mergeHeaders(
			getIdentityHeaders(model, identity),
			{
				accept: "application/json",
				"anthropic-dangerous-direct-browser-access": "true",
			},
			model.headers,
			dynamicHeaders,
			optionsHeaders,
		);
		const client = reusableClient(
			{
				kind: apiKey === undefined ? "anthropic-copilot-none" : "anthropic-copilot",
				apiKey: apiKey ?? "",
				baseUrl: model.baseUrl,
				headers: defaultHeaders,
				fetch,
			},
			() =>
				new PiAnthropic({
					apiKey: null,
					authToken: apiKey ?? null,
					baseURL: model.baseUrl,
					dangerouslyAllowBrowser: true,
					fetch,
					defaultHeaders,
				}),
		);

		return { client, isOAuthToken: false };
	}

	// OAuth: Bearer auth, Claude Code identity headers instead of the client identity.
	if (apiKey && isOAuthToken(apiKey)) {
		const defaultHeaders = mergeHeaders(
			{
				accept: "application/json",
				"anthropic-dangerous-direct-browser-access": "true",
				"user-agent": `claude-cli/${claudeCodeVersion}`,
				"x-app": "cli",
			},
			model.headers,
			optionsHeaders,
		);
		const client = reusableClient(
			{
				kind: "anthropic-oauth",
				apiKey,
				baseUrl: model.baseUrl,
				headers: defaultHeaders,
				fetch,
			},
			() =>
				new PiAnthropic({
					apiKey: null,
					authToken: apiKey,
					baseURL: model.baseUrl,
					dangerouslyAllowBrowser: true,
					fetch,
					defaultHeaders,
				}),
		);

		return { client, isOAuthToken: true };
	}

	// API key, header-owned auth, or workload identity federation.
	// Keep session affinity headers off defaultHeaders so reusableClient shares one client across concurrent sessions.
	const compat = getAnthropicCompat(model);
	let sessionAffinityHeaders: Record<string, string> | undefined;
	if (sessionId && compat.sendSessionAffinityHeaders) {
		const header = compat.sessionAffinityFormat === "openrouter" ? "x-session-id" : "x-session-affinity";
		const overridden =
			(model.headers !== undefined && Object.keys(model.headers).some((k) => k.toLowerCase() === header)) ||
			(optionsHeaders !== undefined && Object.keys(optionsHeaders).some((k) => k.toLowerCase() === header));
		if (!overridden) {
			sessionAffinityHeaders = { [header]: sessionId };
		}
	}
	const defaultHeaders = mergeHeaders(
		getIdentityHeaders(model, identity),
		{
			accept: "application/json",
			"anthropic-dangerous-direct-browser-access": "true",
		},
		model.headers,
		optionsHeaders,
	);
	if (federation) {
		const key = JSON.stringify([model.baseUrl, federation]);
		if (federationClient?.key !== key || federationClient.fetch !== fetch) {
			const client = new PiAnthropic({
				apiKey: null,
				authToken: null,
				config: federation,
				baseURL: model.baseUrl,
				dangerouslyAllowBrowser: true,
				fetch,
			});
			federationClient = { key, fetch, client };
		}
		return {
			client: federationClient.client.withOptions({ defaultHeaders }),
			isOAuthToken: false,
			sessionAffinityHeaders,
		};
	}

	const client = reusableClient(
		{
			kind: apiKey === undefined ? "anthropic-apikey-none" : "anthropic-apikey",
			apiKey: apiKey ?? "",
			baseUrl: model.baseUrl,
			headers: defaultHeaders,
			fetch,
		},
		() =>
			new PiAnthropic({
				apiKey: apiKey ?? null,
				authToken: null,
				baseURL: model.baseUrl,
				dangerouslyAllowBrowser: true,
				fetch,
				defaultHeaders,
			}),
	);

	return { client, isOAuthToken: false, sessionAffinityHeaders };
}

interface BetaFeatureFlags {
	isOAuthToken: boolean;
	/** Tool changes are sent as native `tool_addition` / `tool_removal` blocks. */
	nativeToolChanges: boolean;
	/** The session uses message threads. */
	messageThreads: boolean;
}

function getBetaFeatures(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	options: AnthropicOptions | undefined,
	{ isOAuthToken, nativeToolChanges, messageThreads }: BetaFeatureFlags,
): NonNullable<MessageCreateParamsStreaming["betas"]> {
	let configuredFeatures: string | null | undefined;
	for (const headers of [model.headers, options?.headers]) {
		for (const [name, value] of Object.entries(headers ?? {})) {
			if (name.toLowerCase() === "anthropic-beta") configuredFeatures = value;
		}
	}
	if (configuredFeatures === null) return [];
	if (configuredFeatures !== undefined) {
		return [
			...new Set(
				configuredFeatures
					.split(",")
					.map((feature) => feature.trim())
					.filter((feature) => feature.length > 0),
			),
		];
	}

	const features: NonNullable<MessageCreateParamsStreaming["betas"]> = [];
	if (isOAuthToken) features.push("claude-code-20250219", "oauth-2025-04-20");
	if (shouldUseFineGrainedToolStreamingBeta(model, context)) features.push(FINE_GRAINED_TOOL_STREAMING_BETA);
	if (
		model.reasoning &&
		options?.thinkingEnabled === true &&
		(options.interleavedThinking ?? true) &&
		model.compat?.forceAdaptiveThinking !== true
	) {
		features.push(INTERLEAVED_THINKING_BETA);
	}
	if (shouldUseServerSideFallbackBeta(model)) features.push(SERVER_SIDE_FALLBACK_BETA);
	if (model.compat?.supportsMidConvoEffort === true) {
		features.push(MID_CONVERSATION_OUTPUT_CONFIG_BETA, THINKING_BINDING_CONTROLS_BETA);
	}
	if (nativeToolChanges) features.push(INLINE_TOOLS_BETA);
	if (messageThreads) features.push(MESSAGE_THREADS_BETA);
	return [...new Set(features)];
}

/**
 * Anthropic names a removed thinking block only by its place in the request (`messages.{i}.content.{j}`), and that
 * place moves as soon as anything before it changes. The reply records a hash of the block's signature instead
 * (`signatureHash`, from `droppedSignatureHash`), and the converter leaves out the blocks whose signature hashes to a
 * recorded one (#346).
 */
const ANTHROPIC_REASONING_DROPS: ReasoningDropFormat = {
	diagnostic: "anthropic_input_transformations",
	droppedType: "thinking_dropped",
	keyField: "signatureHash",
	prefixReason: "prefix_binding_mismatch",
	modelReason: "model_binding_mismatch",
	// A redacted block is sent with its signature as `data`.
	blockKey: (block) => (block.thinkingSignature ? shortHash(block.thinkingSignature) : undefined),
};

const TRANSFORMATION_PATH = /^messages\.(\d+)\.content\.(\d+)$/;

/**
 * The hash of the signature of the thinking block a `thinking_dropped` transformation names in the messages that
 * were sent; undefined for other transformations and for a path that names no signed thinking block, which then
 * stays in later requests.
 */
function droppedSignatureHash(
	sent: readonly MessageParam[],
	transformation: BetaInputTransformation,
): string | undefined {
	// Wire input: the path is the API's.
	if (transformation.type !== "thinking_dropped" || typeof transformation.path !== "string") return undefined;
	const match = TRANSFORMATION_PATH.exec(transformation.path);
	if (!match) return undefined;
	const content = sent[Number(match[1])]?.content;
	if (!Array.isArray(content)) return undefined;
	const block = content[Number(match[2])];
	const signature =
		block?.type === "thinking" ? block.signature : block?.type === "redacted_thinking" ? block.data : undefined;
	return signature ? shortHash(signature) : undefined;
}

interface BuildParamsFlags {
	/** The session uses message threads, so the threads beta is sent. */
	messageThreads: boolean;
}

function buildParams(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	isOAuthToken: boolean,
	options: AnthropicOptions | undefined,
	flags: BuildParamsFlags,
	cache?: RequestCacheRun,
): {
	params: MessageCreateParamsStreaming;
	/** Effort of the final effort marker, recorded on the reply so later requests can replay it. */
	providerThinkingLevel: AnthropicEffort | undefined;
} {
	const { cacheControl } = getCacheControl(model, options?.cacheRetention, options?.env);
	const compat = getAnthropicCompat(model);
	const claudeCodeToolNames = isOAuthToken && options?.claudeCodeToolNames !== false;
	const initialSystemMessage = getInitialSystemMessage(context.messages);
	const initialSystemText = initialSystemMessage ? getSystemMessageText(initialSystemMessage) : "";
	// Effort cannot change between messages while thinking is disabled, so "off" sends no effort markers.
	const thinkingDisabled =
		model.reasoning && options?.thinkingEnabled === false && model.thinkingLevelMap?.off !== null;
	const effortMessages = model.compat?.supportsMidConvoEffort === true && !thinkingDisabled;
	const initialTools = initialSystemMessage?.toolsAdded ?? [];
	const nativeToolChanges =
		compat.supportsMidConvoSystemMessages && compat.supportsMidConvoToolChanges && initialTools.length > 0;
	const managedProvider = effortMessages ? model.provider : undefined;
	const drops = collectReasoningDrops(context.messages, ANTHROPIC_REASONING_DROPS, model);
	// What converting the messages before a checkpoint's boundary reads besides them and the cache context
	// (request-cache.ts); the leading system message is not converted with them.
	const extras = [nativeToolChanges, managedProvider, drops];
	const resumed = cache?.resume<undefined>(context.messages, extras);
	const sources: (Message | undefined)[] | undefined = cache ? [] : undefined;
	const transformedMessages = transformMessages(context.messages, model, normalizeToolCallId, cache, sources);
	// When the run continues from a checkpoint, transformMessages' result starts at its boundary, after the leading
	// system message.
	const leading = initialSystemMessage && !resumed ? 1 : 0;
	const conversationMessages = leading ? transformedMessages.slice(1) : transformedMessages;
	const conversationSources = leading ? sources?.slice(1) : sources;
	const boundary = cache?.boundaryIndex();
	// Native tool changes keep the request-level tool list fixed and define every later tool
	// by value in a `tool_addition` block, which also expresses same-name redefinitions.
	// Anthropic rejects a tool list where every tool is deferred, so there must be an initial
	// active tool to anchor the placeholder. Otherwise the current tool list is sent.
	const allowToolCache = options?.immutableMessages === true && options?.onPayload === undefined;
	const convertToolDefinitions = (tools: Tool[], toolCacheControl?: CacheControlEphemeral): BetaTool[] =>
		convertTools(
			tools,
			claudeCodeToolNames,
			compat.supportsEagerToolInputStreaming,
			compat.supportsStrictTools,
			toolCacheControl,
			allowToolCache,
		);
	const activeEffort = options?.effort ?? "high";
	const messages = convertMessages(
		conversationMessages,
		claudeCodeToolNames,
		cacheControl,
		compat.allowEmptySignature,
		managedProvider,
		nativeToolChanges ? convertToolDefinitions : undefined,
		cache,
		conversationSources,
		drops,
		cache && { resumed, boundary: boundary === undefined ? undefined : boundary - leading, extras },
	);
	// The effort of the reply being generated, after the messages' own.
	if (effortMessages) messages.push({ role: "system", content: [], output_config: { effort: activeEffort } });
	const betaFeatures = getBetaFeatures(model, context, options, {
		isOAuthToken,
		nativeToolChanges,
		messageThreads: flags.messageThreads,
	});
	const params: MessageCreateParamsStreaming = {
		model: model.id,
		messages,
		max_tokens: options?.maxTokens ?? model.maxTokens,
		stream: true,
		...(betaFeatures.length > 0 ? { betas: betaFeatures } : {}),
	};

	// For OAuth tokens, we MUST include Claude Code identity
	if (isOAuthToken) {
		params.system = [
			{
				type: "text",
				text: "You are Claude Code, Anthropic's official CLI for Claude.",
				...(cacheControl ? { cache_control: cacheControl } : {}),
			},
		];
		if (initialSystemText) {
			params.system.push({
				type: "text",
				text: sanitizeSurrogates(initialSystemText),
				...(cacheControl ? { cache_control: cacheControl } : {}),
			});
		}
	} else if (initialSystemText) {
		// Add cache control to system prompt for non-OAuth tokens
		params.system = [
			{
				type: "text",
				text: sanitizeSurrogates(initialSystemText),
				...(cacheControl ? { cache_control: cacheControl } : {}),
			},
		];
	}

	// Temperature is incompatible with extended thinking and unsupported on Claude Opus 4.7+.
	if (
		options?.temperature !== undefined &&
		!options?.thinkingEnabled &&
		model.compat?.supportsMidConvoEffort !== true &&
		compat.supportsTemperature
	) {
		params.temperature = options.temperature;
	}

	const toolCacheControl = compat.supportsCacheControlOnTools ? cacheControl : undefined;
	if (nativeToolChanges) {
		// Initial tools stay active with the cache breakpoint on the last one, followed by the
		// placeholder. The list never changes afterwards: later tools are defined by value in
		// `tool_addition` blocks and withdrawn by `tool_removal`, so the cached prefix survives
		// every tool change.
		params.tools = [...convertToolDefinitions(initialTools, toolCacheControl), DEFERRED_TOOL_PLACEHOLDER];
	} else {
		const tools = getCurrentTools(context.messages);
		if (tools.length > 0) {
			params.tools = convertToolDefinitions(tools, toolCacheControl);
		}
	}

	if (thinkingDisabled) {
		// No effort is sent, so the model default applies. Anthropic rejects `block_binding`
		// with disabled thinking.
		params.thinking = { type: "disabled" };
	} else if (effortMessages) {
		// Managed effort models use adaptive thinking so prefix mismatches can
		// be dropped instead of surfacing as persistent 400 responses.
		params.thinking = {
			type: "adaptive",
			display: options?.thinkingDisplay ?? "summarized",
			block_binding: { prefix_mismatch_behavior: "drop_block" },
		};
		// Effort markers set the level for every reply. The top-level effort is part of the cached
		// prompt, so it stays fixed. It is "low" because organizations can cap effort and reject
		// requests containing any level above the cap.
		params.output_config = { effort: "low" };
	} else if (model.reasoning && options?.thinkingEnabled) {
		// Default to "summarized" so Opus 4.7 and Mythos Preview behave like
		// older Claude 4 models (whose API default is also "summarized").
		const display: AnthropicThinkingDisplay = options.thinkingDisplay ?? "summarized";
		if (model.compat?.forceAdaptiveThinking === true) {
			// Adaptive thinking: Claude decides when and how much to think.
			params.thinking = { type: "adaptive", display };
			if (options.effort) {
				params.output_config = { effort: options.effort };
			}
		} else {
			// Budget-based thinking for older models
			params.thinking = {
				type: "enabled",
				budget_tokens: options.thinkingBudgetTokens || 1024,
				display,
			};
		}
	}

	if (options?.metadata) {
		const userId = options.metadata.user_id;
		if (typeof userId === "string") {
			params.metadata = { user_id: userId };
		}
	}

	if (options?.toolChoice) {
		if (typeof options.toolChoice === "string") {
			params.tool_choice = { type: options.toolChoice };
		} else {
			params.tool_choice = options.toolChoice;
		}
	}

	const allowedFallbackModels = model.compat?.allowedFallbackModels;
	if (allowedFallbackModels && allowedFallbackModels.length > 0) {
		params.fallbacks = allowedFallbackModels.map((fallback) => ({ model: fallback.model }));
	}

	return { params, providerThinkingLevel: effortMessages ? activeEffort : undefined };
}

// Normalize tool call IDs to match Anthropic's required pattern and length
function normalizeToolCallId(id: string): string {
	return limitToolCallId(id, id.replace(/[^a-zA-Z0-9_-]/g, "_"), 64);
}

function convertToolResult(msg: ToolResultMessage, content = msg.content): ContentBlockParam {
	return {
		type: "tool_result",
		tool_use_id: msg.toolCallId,
		content: convertContentBlocks(content),
		is_error: msg.isError,
	};
}

/** How convertMessages uses and makes request-cache.ts checkpoints. */
interface AnthropicCheckpointing {
	/**
	 * The checkpoint the run continues from: `transformedMessages` start at its boundary. The loop carries no state but
	 * the values themselves (system messages are never held at a boundary).
	 */
	resumed: Checkpoint<undefined> | undefined;
	/** Index in `transformedMessages` at which to capture this run's checkpoint. */
	boundary: number | undefined;
	extras: readonly unknown[];
}

function convertMessages(
	transformedMessages: Message[],
	claudeCodeToolNames: boolean,
	cacheControl?: CacheControlEphemeral,
	allowEmptySignature = false,
	/** The provider whose replies' effort is replayed in markers before them; undefined for no markers. */
	managedProvider?: string,
	/** Converts tool definitions for native `tool_addition` blocks; undefined when tool changes are not native. */
	convertToolDefinitions?: (tools: Tool[]) => BetaTool[],
	/** Reuse what unchanged messages converted to before (request-cache.ts); `sources` as transformMessages fills it. */
	cache?: RequestCacheRun,
	sources?: (Message | undefined)[],
	/** Thinking blocks the API removed for good, which are left out (ANTHROPIC_REASONING_DROPS). */
	drops?: ReadonlySet<string>,
	checkpointing?: AnthropicCheckpointing,
): MessageParam[] {
	const params: MessageParam[] = [];
	/**
	 * Converts one unit (a message, or a run of tool results) from `first` to `end` with `convert`, which pushes what it
	 * converts to; with the cache, the values of an unchanged unit are reused. The conversions are module functions given
	 * their inputs, so a reused unit costs no closure.
	 */
	const unit = <A, B, C>(
		first: number,
		end: number,
		extra: unknown,
		target: MessageParam[],
		convert: (out: unknown[], a: A, b: B, c: C) => void,
		a: A,
		b: B,
		c: C,
	): void => {
		if (!cache || !sources) {
			convert(target, a, b, c);
		} else if (end - first === 1) {
			const source = sources[first];
			if (source === undefined) convert(target, a, b, c);
			else cache.unitOf(source, extra, target, convert, a, b, c);
		} else {
			const unitSources = sources.slice(first, end);
			if (unitSources.length !== end - first || unitSources.includes(undefined)) convert(target, a, b, c);
			else cache.unitWith(unitSources as Message[], extra, target, convert, a, b, c);
		}
	};
	const assistantOptions: AnthropicAssistantConversion = { claudeCodeToolNames, allowEmptySignature, drops };
	// Later system messages are held back and emitted directly before the next assistant
	// message that is sent (or at the end of the transcript). Assistant messages that convert to
	// no blocks are dropped, so holding past them keeps an update from landing before a user
	// message (#11091). Anthropic requires `tool_result` blocks to
	// immediately follow their `tool_use`, so a system message between them is rejected; this
	// also mirrors where the managed-effort system messages are inserted. As a result an
	// update placed before a user message in the transcript lands after it on the wire.
	const pendingSystemMessages: MessageParam[] = [];
	const flushPendingSystemMessages = (): void => {
		params.push(...pendingSystemMessages);
		pendingSystemMessages.length = 0;
	};

	const resumed = checkpointing?.resumed;
	if (resumed) cache?.pushResumed(params);
	const boundary = checkpointing?.boundary;

	for (let i = 0; i < transformedMessages.length; i++) {
		const msg = transformedMessages[i];
		// No checkpoint while system messages are held: they would land after the boundary's message.
		if (i === boundary && checkpointing && pendingSystemMessages.length === 0) {
			cache?.capture(checkpointing.extras, params.slice(), undefined);
		}

		if (msg.role === "system") {
			// Later system messages only reach this point when the model accepts them natively;
			// otherwise the transcript was collapsed into the leading message before conversion.
			const text = renderSystemMessageUpdate(msg);
			const blocks: ContentBlockParam[] = [];
			if (text.length > 0) blocks.push({ type: "text", text: sanitizeSurrogates(text) });
			if (convertToolDefinitions) {
				const added = msg.toolsAdded ?? [];
				const redefined = new Set(added.map((tool) => tool.name));
				for (const tool of msg.toolsRemoved ?? []) {
					// A new definition under the same name replaces the old one, so no removal is needed.
					if (redefined.has(tool.name)) continue;
					blocks.push({
						type: "tool_removal",
						tool: {
							type: "tool_reference",
							name: claudeCodeToolNames ? toClaudeCodeName(tool.name) : tool.name,
						},
					});
				}
				for (const definition of convertToolDefinitions(added)) {
					blocks.push({ type: "tool_addition", tool: { type: "tool_definition", definition } });
				}
			}
			if (blocks.length > 0) pendingSystemMessages.push({ role: "system", content: blocks });
		} else if (msg.role === "user") {
			unit(i, i + 1, undefined, params, convertAnthropicUser, msg, undefined, undefined);
		} else if (msg.role === "assistant") {
			// Held system messages go before the assistant message, outside its unit.
			const held = pendingSystemMessages.length > 0;
			const assistantParams: MessageParam[] = held ? [] : params;
			const before = assistantParams.length;
			// Only the messages that have a removed block convert again when it is first reported.
			const dropped = droppedBlocksOf(msg, drops, ANTHROPIC_REASONING_DROPS);
			unit(i, i + 1, dropped, assistantParams, convertAnthropicAssistant, msg, dropped, assistantOptions);
			if (assistantParams.length === before) continue;
			if (held) flushPendingSystemMessages();
			// The effort the reply was generated with goes directly before it (after the held system messages).
			if (
				managedProvider !== undefined &&
				msg.api === "anthropic-messages" &&
				msg.provider === managedProvider &&
				isAnthropicEffort(msg.providerThinkingLevel)
			) {
				const marker: MessageParam = {
					role: "system",
					content: [],
					output_config: { effort: msg.providerThinkingLevel },
				};
				if (held) params.push(marker);
				else params.splice(before, 0, marker);
			}
			if (held) params.push(...assistantParams);
		} else if (msg.role === "toolResult") {
			// Collect all consecutive toolResult messages, needed for z.ai Anthropic endpoint.
			let j = i;
			while (j < transformedMessages.length && transformedMessages[j].role === "toolResult") j++;
			// A tool result's conversion also reads its (possibly renamed) tool call id.
			const extra = !cache
				? undefined
				: j === i + 1
					? (msg as ToolResultMessage).toolCallId
					: toolCallIds(transformedMessages.slice(i, j) as ToolResultMessage[]);
			unit(i, j, extra, params, convertAnthropicToolResults, transformedMessages, i, j);

			// Skip the messages we've already processed.
			i = j - 1;
		}
	}

	flushPendingSystemMessages();

	// Add cache_control to the last user or system message to cache conversation history. On a copy: the message may
	// be reused by the next request (request-cache.ts), where it is not the last.
	if (cacheControl && params.length > 0) {
		const lastMessage = params[params.length - 1];
		if (lastMessage.role === "user" || lastMessage.role === "system") {
			if (Array.isArray(lastMessage.content)) {
				const lastBlock = lastMessage.content[lastMessage.content.length - 1];
				if (
					lastBlock &&
					(lastBlock.type === "text" ||
						lastBlock.type === "image" ||
						lastBlock.type === "tool_result" ||
						lastBlock.type === "tool_addition" ||
						lastBlock.type === "tool_removal")
				) {
					const markedBlock = { ...lastBlock };
					(markedBlock as any).cache_control = cacheControl;
					params[params.length - 1] = {
						...lastMessage,
						content: [...lastMessage.content.slice(0, -1), markedBlock],
					} as MessageParam;
				}
			} else if (typeof lastMessage.content === "string") {
				params[params.length - 1] = {
					...lastMessage,
					content: [
						{
							type: "text",
							text: lastMessage.content,
							cache_control: cacheControl,
						},
					] as any,
				};
			}
		}
	}

	return params;
}

/** What converting an assistant message reads besides the message: the same for every message of a request. */
interface AnthropicAssistantConversion {
	claudeCodeToolNames: boolean;
	allowEmptySignature: boolean;
	drops: ReadonlySet<string> | undefined;
}

/** A user message onto `out`, unless it has no content to send. */
function convertAnthropicUser(out: unknown[], msg: UserMessage): void {
	if (typeof msg.content === "string") {
		if (msg.content.trim().length > 0) {
			out.push({
				role: "user",
				content: sanitizeSurrogates(msg.content),
			});
		}
		return;
	}
	const blocks: ContentBlockParam[] = msg.content.map((item) => {
		if (item.type === "text") {
			return {
				type: "text",
				text: sanitizeSurrogates(item.text),
			};
		} else {
			return convertImageBlock(item);
		}
	});
	const filteredBlocks = blocks.filter((b) => {
		if (b.type === "text") {
			return b.text.trim().length > 0;
		}
		return true;
	});
	if (filteredBlocks.length === 0) return;
	out.push({
		role: "user",
		content: filteredBlocks,
	});
}

/** An assistant message onto `out`, unless it converts to no blocks; `dropped` as droppedBlocksOf() gives it. */
function convertAnthropicAssistant(
	out: unknown[],
	msg: AssistantMessage,
	dropped: string | undefined,
	conversion: AnthropicAssistantConversion,
): void {
	const { claudeCodeToolNames, allowEmptySignature, drops } = conversion;
	const blocks: ContentBlockParam[] = [];

	for (const block of msg.content) {
		if (block.type === "text") {
			if (block.text.trim().length === 0) continue;
			blocks.push({
				type: "text",
				text: sanitizeSurrogates(block.text),
			});
		} else if (block.type === "thinking") {
			if (dropped && isDroppedBlock(block, drops, ANTHROPIC_REASONING_DROPS)) continue;
			// Redacted thinking: pass the opaque payload back as redacted_thinking
			if (block.redacted) {
				blocks.push({
					type: "redacted_thinking",
					data: block.thinkingSignature!,
				});
				continue;
			}
			const thinkingSignature = block.thinkingSignature;
			const hasThinkingSignature = !!thinkingSignature && thinkingSignature.trim().length > 0;
			if (block.thinking.trim().length === 0 && !hasThinkingSignature) continue;
			// If thinking signature is missing/empty (e.g., from aborted stream),
			// convert to plain text for Anthropic. Some compatible providers emit
			// and accept empty signatures, so let marked models preserve the block.
			if (!hasThinkingSignature) {
				blocks.push(
					allowEmptySignature
						? {
								type: "thinking",
								thinking: sanitizeSurrogates(block.thinking),
								signature: "",
							}
						: {
								type: "text",
								text: sanitizeSurrogates(block.thinking),
							},
				);
			} else {
				blocks.push({
					type: "thinking",
					thinking: sanitizeSurrogates(block.thinking),
					signature: thinkingSignature,
				});
			}
		} else if (block.type === "toolCall") {
			blocks.push({
				type: "tool_use",
				id: block.id,
				name: claudeCodeToolNames ? toClaudeCodeName(block.name) : block.name,
				input: block.arguments ?? {},
			});
		}
	}
	if (blocks.length === 0) return;
	out.push({
		role: "assistant",
		content: blocks,
	});
}

/** The tool results from `start` to `end` onto `out`, as one user message. */
function convertAnthropicToolResults(out: unknown[], messages: readonly Message[], start: number, end: number): void {
	const results = messages.slice(start, end) as ToolResultMessage[];
	const toolResults: ContentBlockParam[] = [];
	// Anthropic rejects error tool results that contain anything but text, so their images follow
	// all tool results of the turn, which must come first in the user message (#10794).
	const errorImages: ContentBlockParam[] = [];
	for (const toolMsg of results) {
		const split = splitErrorToolResultImages(toolMsg);
		toolResults.push(convertToolResult(toolMsg, split?.content));
		if (split) {
			errorImages.push({ type: "text", text: split.caption }, ...split.images.map(convertImageBlock));
		}
	}
	out.push({
		role: "user",
		content: [...toolResults, ...errorImages],
	});
}

function isAnthropicEffort(value: unknown): value is AnthropicEffort {
	return value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max";
}

function shouldUseFineGrainedToolStreamingBeta(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
): boolean {
	return !getAnthropicCompat(model).supportsEagerToolInputStreaming && getCurrentTools(context.messages).length > 0;
}

// Keywords Anthropic strict tool use rejects with a 400 for the whole request.
// https://platform.claude.com/docs/en/build-with-claude/structured-outputs#json-schema-limitations
const ANTHROPIC_STRICT_UNSUPPORTED_KEYWORDS = new Set([
	"minimum",
	"maximum",
	"exclusiveMinimum",
	"exclusiveMaximum",
	"multipleOf",
	"maxItems",
	"uniqueItems",
	"minContains",
	"maxContains",
	"minProperties",
	"maxProperties",
]);
const ANTHROPIC_STRICT_STRING_FORMATS = new Set([
	"date-time",
	"time",
	"date",
	"duration",
	"email",
	"hostname",
	"uri",
	"ipv4",
	"ipv6",
	"uuid",
]);

const isAnthropicStrictUnsupportedKeyword: UnsupportedStrictSchemaKeywordCheck = (key, value) => {
	if (ANTHROPIC_STRICT_UNSUPPORTED_KEYWORDS.has(key)) return true;
	if (key === "minItems") return value !== 0 && value !== 1;
	if (key === "format") return typeof value !== "string" || !ANTHROPIC_STRICT_STRING_FORMATS.has(value);
	return false;
};

const convertedAnthropicToolsCache = new WeakMap<
	Tool[],
	{
		/** The tools `result` was made of: a caller may use its array again with other tools in it. */
		snapshot: Tool[];
		claudeCodeToolNames: boolean;
		supportsEagerToolInputStreaming: boolean;
		supportsStrictTools: boolean;
		cacheControlType: string | undefined;
		cacheControlTtl: string | undefined;
		result: BetaTool[];
	}
>();

function convertTools(
	tools: Tool[],
	claudeCodeToolNames: boolean,
	supportsEagerToolInputStreaming: boolean,
	supportsStrictTools: boolean,
	cacheControl?: CacheControlEphemeral,
	allowCache = false,
): BetaTool[] {
	if (!tools) return [];
	const cacheControlType = cacheControl?.type;
	const cacheControlTtl = cacheControl?.ttl;
	if (allowCache) {
		const cached = convertedAnthropicToolsCache.get(tools);
		if (
			cached &&
			cached.snapshot.length === tools.length &&
			cached.claudeCodeToolNames === claudeCodeToolNames &&
			cached.supportsEagerToolInputStreaming === supportsEagerToolInputStreaming &&
			cached.supportsStrictTools === supportsStrictTools &&
			cached.cacheControlType === cacheControlType &&
			cached.cacheControlTtl === cacheControlTtl &&
			cached.snapshot.every((tool, index) => tool === tools[index])
		) {
			return cached.result;
		}
	}

	const result = tools.map((tool, index) => {
		// Anthropic's strict grammar breaks `\uXXXX` escapes in string arguments: `—` arrives as
		// `\b2014`, `\f2014` or `\ndash`, so edits with non-ASCII text fail or corrupt files
		// (earendil-works/pi#10074). Only "require" tools, which cannot work without it, use strict.
		const strict = prefersJsonSchemaStrictSampling(tool)
			? undefined
			: resolveJsonSchemaStrictSampling(tool, supportsStrictTools, isAnthropicStrictUnsupportedKeyword);
		const parameters = getJsonSchemaToolParameters(tool, strict);
		const schema = parameters as {
			properties?: unknown;
			required?: string[];
			additionalProperties?: unknown;
			$schema?: string;
			$defs?: unknown;
			definitions?: unknown;
		};
		// Keep the declared dialect so nested keywords (such as Draft 7 tuple items) are read correctly.
		// Keep shared definitions for property $refs and additionalProperties for extra arguments.
		// Other root keywords stay out: Anthropic rejects root anyOf/oneOf/allOf with a 400.
		const legacyInputSchema = {
			type: "object" as const,
			properties: schema.properties ?? {},
			required: schema.required ?? [],
			...(schema.additionalProperties === undefined ? {} : { additionalProperties: schema.additionalProperties }),
			...(schema.$schema === undefined ? {} : { $schema: schema.$schema }),
			...(schema.$defs === undefined ? {} : { $defs: schema.$defs }),
			...(schema.definitions === undefined ? {} : { definitions: schema.definitions }),
		};
		const inputSchema: BetaTool["input_schema"] =
			strict === true
				? (() => {
						const merged: Record<string, unknown> = {};
						const params = parameters as Record<string, unknown>;
						for (const key of Object.keys(params)) merged[key] = params[key];
						for (const key of Object.keys(legacyInputSchema)) {
							merged[key] = (legacyInputSchema as Record<string, unknown>)[key];
						}
						return merged as BetaTool["input_schema"];
					})()
				: legacyInputSchema;

		return {
			name: claudeCodeToolNames ? toClaudeCodeName(tool.name) : tool.name,
			description: tool.description,
			...(supportsEagerToolInputStreaming ? { eager_input_streaming: true } : {}),
			...(strict === true ? { strict: true } : {}),
			input_schema: inputSchema,
			...(cacheControl && index === tools.length - 1 ? { cache_control: cacheControl } : {}),
		};
	});
	if (allowCache) {
		convertedAnthropicToolsCache.set(tools, {
			snapshot: tools.slice(),
			claudeCodeToolNames,
			supportsEagerToolInputStreaming,
			supportsStrictTools,
			cacheControlType,
			cacheControlTtl,
			result,
		});
	}
	return result;
}

function mapStopReason(
	reason: BetaStopReason | string,
	stopDetails?: RefusalStopDetails | null,
): { stopReason: StopReason; errorMessage?: string } {
	switch (reason) {
		case "end_turn":
			return { stopReason: "stop" };
		case "max_tokens":
			return { stopReason: "length" };
		case "tool_use":
			return { stopReason: "toolUse" };
		case "refusal":
			return {
				stopReason: "error",
				errorMessage: stopDetails?.explanation || `The model refused to complete the request`,
			};
		case "pause_turn": // Stop is good enough -> resubmit
			return { stopReason: "stop" };
		case "stop_sequence":
			return { stopReason: "stop" }; // We don't supply stop sequences, so this should never happen
		case "sensitive": // Content flagged by safety filters (not yet in SDK types)
			return { stopReason: "error", errorMessage: "Provider stopped with: sensitive" };
		case SCHEMA_ENFORCEMENT_FAILED:
			return {
				stopReason: "error",
				errorMessage: `Claude's output did not match a strict schema (${SCHEMA_ENFORCEMENT_FAILED}); the request can be sent again`,
			};
		default:
			// Handle unknown stop reasons gracefully (API may add new values)
			throw new Error(`Unhandled stop reason: ${reason}`);
	}
}
