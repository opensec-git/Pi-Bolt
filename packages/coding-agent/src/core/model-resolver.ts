/**
 * Model resolution, scoping, and initial selection
 */

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, AuthOperationOptions, KnownProvider, Model } from "@earendil-works/pi-ai";
import { Minimatch } from "minimatch";
import { isValidThinkingLevel } from "../cli/args.ts";
import { allowsStartupNetwork } from "../config.ts";
import { DEFAULT_THINKING_LEVEL } from "./defaults.ts";
import type { ModelRuntime } from "./model-runtime.ts";

/** Default chat model IDs for providers with built-in chat models. */
export const defaultModelPerProvider: Partial<Record<KnownProvider, string>> = {
	"amazon-bedrock": "us.anthropic.claude-opus-5-5",
	"ant-ling": "Ling-3.1-flash",
	anthropic: "claude-opus-5-5",
	openai: "gpt-6.2-sol",
	azure: "gpt-6.2-sol",
	"openai-codex": "gpt-6.2-sol",
	radius: "deepseek-v4.1-flash",
	nvidia: "nvidia/nemotron-3.5-super-vl-120b-a12b",
	deepseek: "deepseek-v4-pro",
	google: "gemini-4-argon",
	"google-vertex": "gemini-4-argon",
	"google-ai-ultra": "gemini-helium",
	"github-copilot": "gpt-6.1-sol",
	openrouter: "moonshotai/kimi-k2.7-code",
	"vercel-ai-gateway": "zai/glm-5.3",
	xai: "grok-4.7",
	groq: "openai/gpt-oss-120b",
	cerebras: "gpt-oss-120b",
	zai: "glm-5.3",
	"zai-coding-cn": "glm-5.3",
	mistral: "mistral-medium-latest",
	minimax: "MiniMax-M3",
	"minimax-cn": "MiniMax-M3",
	moonshotai: "kimi-k2.7-code",
	"moonshotai-cn": "kimi-k2.7-code",
	huggingface: "moonshotai/Kimi-K2.7-Code",
	fireworks: "accounts/fireworks/models/kimi-k3",
	together: "moonshotai/Kimi-K3",
	baseten: "zai-org/GLM-5.3",
	opencode: "kimi-k3.1-pro",
	"opencode-go": "kimi-k3.1-pro",
	"kimi-coding": "kimi-for-coding",
	meta: "muse-spark-1.3",
	"cloudflare-workers-ai": "@cf/zai-org/glm-5.3",
	"cloudflare-ai-gateway": "workers-ai/@cf/zai-org/glm-5.3",
	"qwen-token-plan": "qwen3.8-max",
	"qwen-token-plan-cn": "qwen3.8-max",
	"qwen-token-plan-individual": "qwen3.8-max",
	"qwen-token-plan-individual-cn": "qwen3.8-max",
	xiaomi: "mimo-v2.6-pro",
	"xiaomi-token-plan-cn": "mimo-v2.6-pro",
	"xiaomi-token-plan-ams": "mimo-v2.6-pro",
	"xiaomi-token-plan-sgp": "mimo-v2.6-pro",
};

export interface ScopedModel {
	model: Model<Api>;
	/** Thinking level if explicitly specified in pattern (e.g., "model:high"), undefined otherwise */
	thinkingLevel?: ThinkingLevel;
}

/*
 * Model reference resolution. Candidates are collected before a provider is chosen, so catalog order
 * never decides the provider and an ambiguous match is reported instead of falling through to a
 * weaker one.
 */

export interface ModelReferenceRequest {
	/** Bare model id or `provider/id`, optionally followed by `:<thinking>`. */
	text: string;
	/** Only consider models from this provider. */
	provider?: string;
	/**
	 * A trailing `:<suffix>` is only considered when the full text matches no model, since ids such as
	 * OpenRouter's `qwen/qwen3-coder:exacto` contain colons.
	 * - `none`: the suffix stays part of the id
	 * - `strict`: a valid thinking level is parsed; any other suffix stays part of the id
	 * - `lenient`: like `strict`, but an invalid suffix is dropped with a warning
	 */
	thinkingSuffix: "none" | "strict" | "lenient";
	/** Match id and name substrings when no exact match exists. */
	fuzzy: boolean;
}

export type ModelReferenceResult =
	| { status: "resolved"; model: Model<Api>; thinkingLevel?: ThinkingLevel; warning?: string }
	| {
			status: "ambiguous";
			candidates: Model<Api>[];
			usableCount: number;
			thinkingLevel?: ThinkingLevel;
			warning?: string;
	  }
	| {
			status: "not-found";
			/** Set when a provider is explicit or named by a `provider/` prefix, for building a custom model id. */
			target?: ModelReferenceTarget;
	  };

export interface ModelReferenceTarget {
	provider: string;
	providerModels: [Model<Api>, ...Model<Api>[]];
	/** Text after the provider prefix as typed, including any `:<suffix>`. */
	modelText: string;
	/** `modelText` without a valid thinking suffix (unless `thinkingSuffix` is `none`). */
	modelId: string;
	thinkingLevel?: ThinkingLevel;
}

type ResolvedOrAmbiguous = Exclude<ModelReferenceResult, { status: "not-found" }>;

function splitThinkingSuffix(text: string): { base: string; thinkingLevel: ThinkingLevel } | undefined {
	const colonIndex = text.lastIndexOf(":");
	const suffix = text.substring(colonIndex + 1);
	if (colonIndex === -1 || !isValidThinkingLevel(suffix)) return undefined;
	return { base: text.substring(0, colonIndex), thinkingLevel: suffix };
}

/** Whether a suffix stood alone, as in `:high` or `anthropic/:high`: the text before it would match any model. */
function namesNoModel(base: string): boolean {
	return !base.trim() || base.endsWith("/");
}

function splitProviderPrefix(
	text: string,
	models: readonly Model<Api>[],
): { providers: string[]; modelText: string } | undefined {
	// Provider ids may contain "/" themselves (e.g. URL-derived ids), so match known ids, longest first
	if (!text.includes("/")) return undefined;
	const seen = new Set<string>();
	let best: { providers: string[]; modelText: string } | undefined;
	for (const { provider } of models) {
		if (seen.has(provider)) continue;
		seen.add(provider);
		const prefix = provider.trim();
		if (!prefix || (best && best.providers[0].length > provider.length)) continue;
		const slashIndex = text.indexOf("/", prefix.length);
		if (slashIndex === -1) continue;
		const typed = text.substring(0, slashIndex).trim();
		if (typed !== prefix && typed.toLowerCase() !== prefix.toLowerCase()) continue;
		const modelText = text.substring(slashIndex + 1).trim();
		if (!modelText) continue;
		// URL paths can differ only in case. Prefer the spelling that was typed, otherwise keep all ties.
		if (!best || best.providers[0].length < provider.length || typed === prefix) {
			best = { providers: [provider], modelText };
		} else if (best.providers[0].trim() !== typed) {
			best.providers.push(provider);
		}
	}
	return best;
}

/**
 * `usable` only breaks ties between providers, so a unique match resolves even without credentials
 * (`--api-key` first-time setup).
 */
export function resolveModelReference(
	request: ModelReferenceRequest,
	models: readonly Model<Api>[],
	usable: (provider: string) => boolean,
): ModelReferenceResult {
	const text = request.text.trim();
	if (!text) return { status: "not-found" };
	const constraint = request.provider;
	let pool = models;
	if (constraint) {
		pool = models.filter((model) => model.provider === constraint);
		if (pool.length === 0) {
			const lower = constraint.toLowerCase();
			pool = models.filter((model) => model.provider.toLowerCase() === lower);
		}
	}
	const result = resolveText(text, request, pool, usable);
	if (result.status !== "not-found") return result;

	const split = splitProviderPrefix(text, pool);
	if (!constraint && !split) return result;
	// A custom model has no catalog entry to decide between providers with the same case-insensitive name.
	const providers = split?.providers ?? [...new Set(pool.map((model) => model.provider))];
	if (providers.length !== 1) return result;
	const anchor = pool.find((model) => model.provider === providers[0]);
	if (!anchor) return result;
	const modelText = split?.modelText ?? text;
	const suffix = request.thinkingSuffix === "none" ? undefined : splitThinkingSuffix(modelText);
	if (suffix && namesNoModel(suffix.base)) return result;
	return {
		status: "not-found",
		target: {
			provider: anchor.provider,
			providerModels: [anchor, ...pool.filter((model) => model.provider === anchor.provider && model !== anchor)],
			modelText,
			modelId: suffix?.base ?? modelText,
			thinkingLevel: suffix?.thinkingLevel,
		},
	};
}

/** Exact `provider/id` or bare id lookup without thinking suffixes or fuzzy matching. */
export function findExactModelReferenceMatch(
	modelReference: string,
	models: readonly Model<Api>[],
): Model<Api> | undefined {
	const result = resolveModelReference(
		{ text: modelReference, thinkingSuffix: "none", fuzzy: false },
		models,
		() => true,
	);
	return result.status === "resolved" ? result.model : undefined;
}

function resolveText(
	text: string,
	request: ModelReferenceRequest,
	pool: readonly Model<Api>[],
	usable: (provider: string) => boolean,
): ModelReferenceResult {
	const reference = selectReference(text, pool, request.fuzzy, usable);
	if (reference) return reference;

	if (request.fuzzy) {
		const fuzzy = selectFuzzy(fuzzyMatches(text, pool), usable);
		if (fuzzy) return fuzzy;
	}

	if (request.thinkingSuffix === "none") return { status: "not-found" };
	const thinking = splitThinkingSuffix(text);
	if (thinking) {
		if (namesNoModel(thinking.base)) return { status: "not-found" };
		const inner = resolveText(thinking.base, request, pool, usable);
		if (inner.status === "not-found") return inner;
		// Only use this thinking level if no warning from inner recursion
		return { ...inner, thinkingLevel: inner.warning ? undefined : thinking.thinkingLevel };
	}
	// Keep an invalid suffix as part of the id and fail, rather than resolve a different model
	if (request.thinkingSuffix === "strict") return { status: "not-found" };
	const colonIndex = text.lastIndexOf(":");
	if (colonIndex === -1 || namesNoModel(text.substring(0, colonIndex))) return { status: "not-found" };

	const suffix = text.substring(colonIndex + 1);
	const inner = resolveText(text.substring(0, colonIndex), request, pool, usable);
	if (inner.status === "not-found") return inner;
	return {
		...inner,
		thinkingLevel: undefined,
		warning: `Invalid thinking level "${suffix}" in pattern "${text}". Using default instead.`,
	};
}

/** Keep at most one match per provider, preferring the ID spelling the caller used. */
function exactMatches(text: string, pool: readonly Model<Api>[]): Model<Api>[] {
	const lowerText = text.toLowerCase();
	const matches = new Map<string, Model<Api>>();
	for (const model of pool) {
		if (model.id === text || (model.id.toLowerCase() === lowerText && !matches.has(model.provider))) {
			matches.set(model.provider, model);
		}
	}
	return [...matches.values()].sort((a, b) => Number(b.id === text) - Number(a.id === text));
}

/**
 * `provider/rest` is only a hint: the whole text may also be a model id on another provider, such as
 * gateway id `zai/glm-5` or commandcode id `xiaomi/mimo-v2.6-pro`. The named provider wins when usable,
 * since that is what the syntax usually means; otherwise a sole usable raw match wins, since the named
 * provider could not serve the request. An unusable named match is still preferred over unusable raw
 * matches, so `--api-key` can set up the named provider.
 */
function selectReference(
	text: string,
	pool: readonly Model<Api>[],
	fuzzy: boolean,
	usable: (provider: string) => boolean,
): ResolvedOrAmbiguous | undefined {
	const raw = exactMatches(text, pool);
	const split = splitProviderPrefix(text, pool);
	if (!split && raw.length === 0) return undefined;
	let named: Model<Api>[] = [];
	if (split) {
		const providerModels = pool.filter((model) => split.providers.includes(model.provider));
		named = exactMatches(split.modelText, providerModels);
		// The provider's own literal id (OpenRouter's `openrouter/free`) beats its fuzzy matches
		if (named.length === 0) named = raw.filter((model) => split.providers.includes(model.provider));
		if (named.length === 0 && fuzzy) {
			const best = selectFuzzy(fuzzyMatches(split.modelText, providerModels), usable);
			if (best) named = best.status === "resolved" ? [best.model] : best.candidates;
		}
	}

	const others = raw.filter((model) => !named.some((match) => model.provider === match.provider));
	const candidates = [...named, ...others];
	if (candidates.length === 0) return undefined;
	if (candidates.length === 1) return { status: "resolved", model: candidates[0] };
	const usableNamed = named.filter((model) => usable(model.provider));
	const preferred = usableNamed.length > 0 ? usableNamed : others.filter((model) => usable(model.provider));
	if (preferred.length === 1) return { status: "resolved", model: preferred[0] };
	if (preferred.length === 0 && named.length === 1) return { status: "resolved", model: named[0] };
	return { status: "ambiguous", candidates, usableCount: preferred.length };
}

function fuzzyMatches(text: string, models: readonly Model<Api>[]): Model<Api>[] {
	const lowerText = text.toLowerCase();
	return models.filter(
		(model) => model.id.toLowerCase().includes(lowerText) || model.name?.toLowerCase().includes(lowerText),
	);
}

function selectFuzzy(matches: Model<Api>[], usable: (provider: string) => boolean): ResolvedOrAmbiguous | undefined {
	if (matches.length === 0) return undefined;
	const firstProvider = matches[0].provider;
	const multipleProviders = matches.some((model) => model.provider !== firstProvider);
	const usableMatches = multipleProviders ? matches.filter((model) => usable(model.provider)) : [];
	const pool = usableMatches.length > 0 ? usableMatches : matches;
	const best = bestFuzzyMatch(pool);
	if (!best) return undefined;
	if (!multipleProviders) return { status: "resolved", model: best };
	// The same id on several providers would otherwise be decided by catalog order
	const tied = pool.filter((model) => model.id === best.id && (model.rank ?? 0) === (best.rank ?? 0));
	if (new Set(tied.map((model) => model.provider)).size === 1) return { status: "resolved", model: best };
	return {
		status: "ambiguous",
		candidates: tied,
		usableCount: usableMatches.length > 0 ? tied.length : 0,
	};
}

/** Prefer aliases (`claude-sonnet-4-5`) over dated versions (`claude-sonnet-4-5-20250929`), then the latest. */
function bestFuzzyMatch(matches: readonly Model<Api>[]): Model<Api> | undefined {
	// A provider's rank goes first: "qwen3.8" must not pick llama.cpp's draft model over the preset using it.
	let lowestRank = Number.POSITIVE_INFINITY;
	for (const model of matches) lowestRank = Math.min(lowestRank, model.rank ?? 0);
	let best: Model<Api> | undefined;
	let bestIsAlias = false;
	for (const model of matches) {
		if ((model.rank ?? 0) !== lowestRank) continue;
		const alias = isAlias(model.id);
		if (!best || (alias && !bestIsAlias) || (alias === bestIsAlias && model.id.localeCompare(best.id) > 0)) {
			best = model;
			bestIsAlias = alias;
		}
	}
	return best;
}

function isAlias(id: string): boolean {
	return id.endsWith("-latest") || !/-\d{8}$/.test(id);
}

function buildFallbackModel(
	providerModels: [Model<Api>, ...Model<Api>[]],
	modelId: string,
	materialize: (choice: Model<Api>) => Model<Api>,
): Model<Api> {
	const defaultId = defaultModelPerProvider[providerModels[0].provider as KnownProvider];
	const baseModel = defaultId
		? (providerModels.find((m) => m.id === defaultId) ?? providerModels[0])
		: providerModels[0];

	return {
		...materialize(baseModel),
		id: modelId,
		name: modelId,
	};
}

export interface ModelScopeDiagnostic {
	type: "warning";
	code: "no-match" | "invalid-thinking-level" | "ambiguous";
	message: string;
	pattern: string;
}

export interface ResolveModelScopeResult {
	scopedModels: ScopedModel[];
	diagnostics: ModelScopeDiagnostic[];
}

/**
 * Resolve scope patterns (`--models`, `enabledModels`) to models with optional thinking levels.
 *
 * Every model in `models` is usable, so credentials cannot choose between providers offering the same
 * id. All of them are added, with a warning so the user can pick one with `provider/id`.
 */
export function resolveModelScopeFromModels(
	patterns: string[],
	models: readonly Model<Api>[],
): ResolveModelScopeResult {
	const scopedModels: ScopedModel[] = [];
	const diagnostics: ModelScopeDiagnostic[] = [];
	const idsByProvider = new Map<string, Set<string>>();
	const add = (model: Model<Api>, thinkingLevel: ThinkingLevel | undefined) => {
		let ids = idsByProvider.get(model.provider);
		if (!ids) {
			ids = new Set();
			idsByProvider.set(model.provider, ids);
		}
		if (ids.has(model.id)) return;
		ids.add(model.id);
		scopedModels.push({ model, thinkingLevel });
	};
	const noMatch = (pattern: string) =>
		diagnostics.push({ type: "warning", code: "no-match", message: `No models match pattern "${pattern}"`, pattern });
	const ambiguous = (pattern: string, candidates: readonly Model<Api>[]) => {
		const providers = [...new Set(candidates.map((m) => m.provider))].sort((a, b) => a.localeCompare(b));
		diagnostics.push({
			type: "warning",
			code: "ambiguous",
			message: `Pattern "${pattern}" matches several providers: ${providers.join(", ")}. Use provider/id to choose one.`,
			pattern,
		});
	};

	for (const pattern of patterns) {
		// Check if pattern contains glob characters
		if (pattern.includes("*") || pattern.includes("?") || pattern.includes("[")) {
			// Extract optional thinking level suffix (e.g., "provider/*:high")
			const suffix = splitThinkingSuffix(pattern);
			const literal = (text: string) =>
				resolveModelReference({ text, thinkingSuffix: "none", fuzzy: false }, models, () => true);
			// Ids such as `bracketed-model[1m]` are not globs, and `bracketed-model[1m]:high` may be one as well
			const whole = literal(pattern);
			const thinking = whole.status === "not-found" ? suffix : undefined;
			const globPattern = thinking?.base ?? pattern;
			const thinkingLevel = thinking?.thinkingLevel;
			const exact = thinking ? literal(globPattern) : whole;
			let matches: readonly Model<Api>[] = [];
			if (exact.status === "resolved") matches = [exact.model];
			else if (exact.status === "ambiguous") {
				matches = exact.candidates;
				ambiguous(pattern, matches);
			} else if (models.length > 0) {
				// Match against "provider/modelId" format OR just model ID
				// This allows "*sonnet*" to match without requiring "anthropic/*sonnet*"
				const matcher = new Minimatch(globPattern, { nocase: true });
				matches = models.filter((m) => matcher.match(`${m.provider}/${m.id}`) || matcher.match(m.id));
			}
			if (matches.length === 0) noMatch(pattern);
			for (const model of matches) add(model, thinkingLevel);
			continue;
		}

		const result = resolveModelReference(
			{ text: pattern, thinkingSuffix: "lenient", fuzzy: true },
			models,
			() => true,
		);
		if (result.status === "not-found") {
			noMatch(pattern);
			continue;
		}
		if (result.warning) {
			diagnostics.push({ type: "warning", code: "invalid-thinking-level", message: result.warning, pattern });
		}
		if (result.status === "ambiguous") ambiguous(pattern, result.candidates);
		const matches = result.status === "resolved" ? [result.model] : result.candidates;
		for (const model of matches) add(model, result.thinkingLevel);
	}

	return { scopedModels, diagnostics };
}

export async function resolveModelScopeWithDiagnostics(
	patterns: string[],
	modelRuntime: ModelRuntime,
	options?: AuthOperationOptions,
): Promise<ResolveModelScopeResult> {
	return resolveModelScopeFromModels(patterns, await modelRuntime.getAvailable(undefined, options));
}

export interface ResolveCliModelResult {
	model: Model<Api> | undefined;
	thinkingLevel?: ThinkingLevel;
	warning: string | undefined;
	/**
	 * Error message suitable for CLI display.
	 * When set, model will be undefined.
	 */
	error: string | undefined;
}

/**
 * Resolve a single model from CLI flags.
 *
 * Supports:
 * - --provider <provider> --model <pattern>
 * - --model <provider>/<pattern>
 * - Fuzzy matching (same rules as model scoping: exact id, then partial id/name)
 *
 * Note: This does not apply the thinking level by itself, but it may *parse* and
 * return a thinking level from "<pattern>:<thinking>" so the caller can apply it.
 */
export function resolveCliModel(options: {
	cliProvider?: string;
	cliModel?: string;
	cliThinking?: ThinkingLevel;
	/** `--api-key` was supplied for the selected provider. */
	inlineApiKey?: boolean;
	modelRuntime: ModelRuntime;
}): ResolveCliModelResult {
	const { cliProvider, cliModel, cliThinking, inlineApiKey, modelRuntime } = options;

	if (!cliModel) {
		return { model: undefined, warning: undefined, error: undefined };
	}

	// Important: use *all* models here, not just models with pre-configured auth.
	// This allows "--api-key" to be used for first-time setup.
	// (Catalogs not built yet take part by provider, id and name; only the chosen model's provider is built.)
	// Extensions written for stock Pi pass an object with stock's getModels() and hasConfiguredAuth() only (#456).
	const choices =
		typeof modelRuntime.getModelChoices === "function"
			? modelRuntime.getModelChoices()
			: { models: modelRuntime.getModels(), model: (model: Model<Api>) => model };
	const models = choices.models;
	if (models.length === 0) {
		return {
			model: undefined,
			warning: undefined,
			error: "No models available. Check your installation or add models to models.json.",
		};
	}

	const lowerProvider = cliProvider?.toLowerCase();
	if (cliProvider && !models.some((model) => model.provider.toLowerCase() === lowerProvider)) {
		return {
			model: undefined,
			warning: undefined,
			error: `Unknown provider "${cliProvider}". Use --list-models to see available providers/models.`,
		};
	}

	const result = resolveModelReference(
		{ text: cliModel, provider: cliProvider, thinkingSuffix: "strict", fuzzy: true },
		models,
		// An inline key goes to whichever provider is selected, so stored credentials must not choose it
		inlineApiKey ? () => false : (providerId) => modelRuntime.hasConfiguredAuth(providerId),
	);
	if (result.status === "resolved") {
		return {
			model: choices.model(result.model),
			thinkingLevel: result.thinkingLevel,
			warning: result.warning,
			error: undefined,
		};
	}
	if (result.status === "ambiguous") {
		const matches = result.candidates
			.map((m) => `${m.provider}/${m.id}`)
			.sort((a, b) => a.localeCompare(b))
			.join(", ");
		const authHint = inlineApiKey
			? "--api-key does not choose a provider."
			: result.usableCount === 0
				? "No matching provider is authenticated."
				: "More than one matching provider is authenticated.";
		return {
			model: undefined,
			warning: undefined,
			error: `Model "${cliModel}" is ambiguous across providers: ${matches}. ${authHint} Use --provider or provider/model.`,
		};
	}

	const { target } = result;
	if (!target) {
		return {
			model: undefined,
			warning: undefined,
			error: `Model "${cliModel}" not found. Use --list-models to see available models.`,
		};
	}

	// Use the thinking level suffix only when --thinking is not explicitly provided; otherwise it
	// stays part of the custom model id.
	// e.g. "zai-org/GLM-5.1-FP8:high" → modelId="zai-org/GLM-5.1-FP8", fallbackThinking="high"
	const modelId = cliThinking ? target.modelText : target.modelId;
	const fallbackThinking = cliThinking ? undefined : target.thinkingLevel;
	const fallbackModel = buildFallbackModel(target.providerModels, modelId, choices.model);
	const requestedThinking = cliThinking ?? fallbackThinking;
	return {
		model: requestedThinking && requestedThinking !== "off" ? { ...fallbackModel, reasoning: true } : fallbackModel,
		thinkingLevel: fallbackThinking,
		warning: `Model "${modelId}" not found for provider "${target.provider}". Using custom model id.`,
		error: undefined,
	};
}

export interface InitialModelResult {
	model: Model<Api> | undefined;
	thinkingLevel: ThinkingLevel;
	fallbackMessage: string | undefined;
}

/** A recommendation may name a model the credential doesn't allow. Try the built-in default next. */
export function findProviderDefault(
	runtime: ModelRuntime,
	provider: string,
	models: readonly Model<Api>[],
): Model<Api> | undefined {
	let recommended: string | undefined;
	try {
		recommended = runtime.getProvider(provider)?.getDefaultModelId?.();
	} catch {
		// Treat a failed recommendation like an absent one.
	}
	return (
		models.find((model) => model.id === recommended) ??
		models.find((model) => model.id === defaultModelPerProvider[provider as KnownProvider])
	);
}

/**
 * Find the initial model to use based on priority:
 * 1. First model from scoped models (if not continuing/resuming)
 * 2. Resumed session, then saved default from settings
 * 3. Provider recommendation or built-in default, then first available model
 */
export async function findInitialModel(options: {
	scopedModels: ScopedModel[];
	isContinuing: boolean;
	sessionModel?: { provider: string; modelId: string };
	defaultProvider?: string;
	defaultModelId?: string;
	defaultThinkingLevel?: ThinkingLevel;
	modelThinkingLevels?: Record<string, ThinkingLevel>;
	modelRuntime: ModelRuntime;
}): Promise<InitialModelResult> {
	const {
		scopedModels,
		isContinuing,
		defaultProvider,
		defaultModelId,
		defaultThinkingLevel,
		modelThinkingLevels,
		modelRuntime,
	} = options;

	let model: Model<Api> | undefined;

	// 1. Use first model from scoped models (skip if continuing/resuming)
	if (scopedModels.length > 0 && !isContinuing) {
		const scopedModel = scopedModels[0];
		const perModel = modelThinkingLevels?.[`${scopedModel.model.provider}/${scopedModel.model.id}`];
		return {
			model: scopedModel.model,
			thinkingLevel: scopedModel.thinkingLevel ?? perModel ?? defaultThinkingLevel ?? DEFAULT_THINKING_LEVEL,
			fallbackMessage: undefined,
		};
	}

	// Only dynamic recommendations need an authenticated catalog, possibly before the
	// provider has any cached models. Share one deadline and one attempt per provider
	// across restoration, saved preferences and automatic selection.
	const pending = new Map<string, string>();
	if (allowsStartupNetwork()) {
		for (const provider of modelRuntime.getProviders()) {
			if (provider.getDefaultModelId && provider.refreshModels && modelRuntime.hasConfiguredAuth(provider.id)) {
				pending.set(provider.id, provider.name);
			}
		}
	}
	const warnings: string[] = [];
	let signal: AbortSignal | undefined;
	async function discover(id: string) {
		const name = pending.get(id);
		if (name === undefined || signal?.aborted) return;
		pending.delete(id);
		signal ??= AbortSignal.timeout(5000);
		const { aborted, errors } = await modelRuntime.refresh({ providers: [id], signal });
		if (aborted) warnings.push(`The ${name} model catalog refresh timed out.`);
		else if (errors.has(id)) warnings.push(`Could not refresh the ${name} model catalog.`);
	}

	async function restore(provider: string, id: string) {
		if (!modelRuntime.hasConfiguredAuth(provider)) return undefined;
		// getModel() includes models this account cannot use. Check the same snapshot before and after discovery.
		const available = () =>
			modelRuntime.getAvailableSnapshot().find((entry) => entry.provider === provider && entry.id === id);
		const cached = available();
		if (cached || !pending.has(provider)) return cached;
		await discover(provider);
		return available();
	}

	const previous = options.sessionModel;
	if (previous) {
		model = await restore(previous.provider, previous.modelId);
		if (!model) warnings.push(`Could not restore model ${previous.provider}/${previous.modelId}.`);
	}
	if (!model && defaultProvider && defaultModelId) {
		model = await restore(defaultProvider, defaultModelId);
		// Another model can cost more, so the session does not start on one without a word (#10812).
		if (!model) warnings.push(`Could not use the default model ${defaultProvider}/${defaultModelId}.`);
	}

	if (!model) {
		const byProvider = Map.groupBy(modelRuntime.getAvailableSnapshot(), (entry) => entry.provider);
		const providers = new Set([...Object.keys(defaultModelPerProvider), ...byProvider.keys(), ...pending.keys()]);
		for (const id of providers) {
			let models = byProvider.get(id);
			if (pending.has(id)) {
				await discover(id);
				models = modelRuntime.getAvailableSnapshot().filter((entry) => entry.provider === id);
			}
			if (!models?.length) continue;
			model = findProviderDefault(modelRuntime, id, models);
			if (model) break;
		}
		model ??= modelRuntime.getAvailableSnapshot()[0];
	}
	const perModel = model && modelThinkingLevels?.[`${model.provider}/${model.id}`];
	return {
		model,
		thinkingLevel: perModel ?? defaultThinkingLevel ?? DEFAULT_THINKING_LEVEL,
		fallbackMessage: warnings.join(" ") || undefined,
	};
}
