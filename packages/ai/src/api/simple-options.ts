import { clampThinkingLevel } from "../models.ts";
import { registerSessionResourceCleanup } from "../session-resources.ts";
import type {
	Api,
	Model,
	ModelThinkingLevel,
	SamplingParams,
	SimpleStreamOptions,
	StreamOptions,
	ThinkingBudgets,
	ThinkingLevel,
	TranscriptContext,
} from "../types.ts";
import { CHARS_PER_TOKEN, estimateContextTokens, forgetContextEstimates } from "../utils/estimate.ts";
import { countReplacedSystemChars, keepsLaterSystemMessages } from "../utils/transcript.ts";

registerSessionResourceCleanup(forgetContextEstimates, "request-cache");

const CONTEXT_SAFETY_TOKENS = 4096;
// OpenRouter counts the input with its own tokenizer and rejects input + max_tokens above the
// window before routing. It counted prose up to 12% above the provider's count (#10497).
const CONTEXT_SAFETY_RATIO = 0.15;
// The 15% margin is kept only while it leaves at least this much output. Otherwise (a nearly full
// large window, or any small window such as a 32k local model) only the fixed margin is kept, and
// output is capped at this size so an OpenRouter overcount still fits for a while before compaction.
const MIN_OUTPUT_WITH_RATIO_MARGIN = 32768;
const MIN_MAX_TOKENS = 1;
// Least output worth a request. With less room the request fails as a context overflow instead of being sent with a
// cap of a few tokens, so overflow recovery compacts first (upstream #12626, #12293, #12482).
const MIN_USABLE_OUTPUT_TOKENS = 1024;

/**
 * Fit maxTokens into the context window, leaving room for the input being counted higher than estimated. Throws a
 * context overflow error when the room left is below the least usable output (or below `maxTokens`, when that is
 * smaller), unless the window itself is too small for that. With the options of a session whose messages are never
 * changed in place, the estimate continues the session's previous one (estimateContextTokens).
 */
export function clampMaxTokensToContext(
	model: Model<Api>,
	context: TranscriptContext,
	maxTokens: number,
	options?: Pick<StreamOptions, "sessionId" | "immutableMessages">,
): number {
	if (model.contextWindow <= 0) return Math.max(MIN_MAX_TOKENS, maxTokens);
	// A window smaller than the fixed margin plus the least usable output keeps a share of itself free instead, and the
	// old floor of 1.
	const usableWindow = model.contextWindow > CONTEXT_SAFETY_TOKENS + MIN_USABLE_OUTPUT_TOKENS;
	const fixedMargin = usableWindow ? CONTEXT_SAFETY_TOKENS : Math.ceil(model.contextWindow * CONTEXT_SAFETY_RATIO);
	const session = options?.immutableMessages === true ? options.sessionId : undefined;
	const estimate = estimateContextTokens(context, session);
	let input = estimate.tokens;
	if (!keepsLaterSystemMessages(model)) {
		const replaced = countReplacedSystemChars(context.messages, (estimate.lastUsageIndex ?? -1) + 1);
		input = Math.max(0, input - Math.floor(replaced / CHARS_PER_TOKEN));
	}
	const margin = Math.max(fixedMargin, Math.ceil(input * CONTEXT_SAFETY_RATIO));
	let room = model.contextWindow - input - margin;
	if (room < MIN_OUTPUT_WITH_RATIO_MARGIN) {
		room = Math.min(MIN_OUTPUT_WITH_RATIO_MARGIN, model.contextWindow - input - fixedMargin);
	}
	if (usableWindow && room < Math.max(MIN_MAX_TOKENS, Math.min(maxTokens, MIN_USABLE_OUTPUT_TOKENS))) {
		throw new Error(
			`Context window exceeded: the input (about ${input} tokens) leaves ${Math.max(0, room)} tokens for output in the ${model.contextWindow}-token context window`,
		);
	}
	return Math.min(maxTokens, Math.max(MIN_MAX_TOKENS, room));
}

export function resolveSamplingParams(
	model: Model<Api>,
	thinkingLevel: ModelThinkingLevel,
	requestParams?: SamplingParams,
): SamplingParams | undefined {
	const effectiveThinkingLevel = clampThinkingLevel(model, thinkingLevel);
	const thinkingLevelParams = model.samplingParamsByThinkingLevel?.[effectiveThinkingLevel];
	return model.samplingParams || thinkingLevelParams || requestParams
		? { ...model.samplingParams, ...thinkingLevelParams, ...requestParams }
		: undefined;
}

export function buildBaseOptions(
	model: Model<Api>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
	apiKey?: string,
): StreamOptions {
	const samplingParams = resolveSamplingParams(model, options?.reasoning ?? "off", options?.samplingParams);
	return {
		temperature: options?.temperature,
		samplingParams,
		maxTokens: clampMaxTokensToContext(model, context, options?.maxTokens ?? model.maxTokens, options),
		signal: options?.signal,
		telemetry: options?.telemetry,
		apiKey: apiKey || options?.apiKey,
		fetch: options?.fetch,
		transport: options?.transport,
		cacheRetention: options?.cacheRetention,
		sessionId: options?.sessionId,
		immutableMessages: options?.immutableMessages,
		disableContinuation: options?.disableContinuation,
		headers: options?.headers,
		identity: options?.identity,
		onPayload: options?.onPayload,
		onResponse: options?.onResponse,
		onProviderStreamEvent: options?.onProviderStreamEvent,
		skipToolArgumentPreviews: options?.skipToolArgumentPreviews,
		skipTextDeltas: options?.skipTextDeltas,
		coalesceTextDeltas: options?.coalesceTextDeltas,
		timeoutMs: options?.timeoutMs,
		websocketConnectTimeoutMs: options?.websocketConnectTimeoutMs,
		maxRetries: options?.maxRetries,
		maxRetryDelayMs: options?.maxRetryDelayMs,
		metadata: options?.metadata,
		env: options?.env,
	};
}

/** Tokens always left for the answer when a thinking budget shares the response ceiling. */
export const MIN_ANSWER_TOKENS = 1024;

export const DEFAULT_THINKING_BUDGETS: ThinkingBudgets = {
	minimal: 1024,
	low: 2048,
	medium: 8192,
	high: 16384,
};

export function clampReasoning(effort: ThinkingLevel | undefined): Exclude<ThinkingLevel, "xhigh" | "max"> | undefined {
	return effort === "xhigh" || effort === "max" ? "high" : effort;
}

export function thinkingBudgetForLevel(reasoningLevel: ThinkingLevel, customBudgets?: ThinkingBudgets): number {
	const budgets = { ...DEFAULT_THINKING_BUDGETS, ...customBudgets };
	const level = clampReasoning(reasoningLevel)!;
	return budgets[level]!;
}

/** Cap a thinking budget so at least MIN_ANSWER_TOKENS remain under a shared response ceiling. */
export function clampThinkingBudgetToAnswerRoom(thinkingBudget: number, ceiling: number): number {
	return Math.min(thinkingBudget, Math.max(0, ceiling - MIN_ANSWER_TOKENS));
}

export function adjustMaxTokensForThinking(
	// Undefined means no explicit caller cap. Use the model cap and fit thinking inside it.
	baseMaxTokens: number | undefined,
	modelMaxTokens: number,
	reasoningLevel: ThinkingLevel,
	customBudgets?: ThinkingBudgets,
): { maxTokens: number; thinkingBudget: number } {
	let thinkingBudget = thinkingBudgetForLevel(reasoningLevel, customBudgets);
	const maxTokens =
		baseMaxTokens === undefined ? modelMaxTokens : Math.min(baseMaxTokens + thinkingBudget, modelMaxTokens);

	if (maxTokens <= thinkingBudget) {
		thinkingBudget = clampThinkingBudgetToAnswerRoom(thinkingBudget, maxTokens);
	}

	return { maxTokens, thinkingBudget };
}
