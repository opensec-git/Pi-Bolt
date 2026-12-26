import { dirname, join } from "node:path";
import {
	type AnyModel,
	type Api,
	type ApiStreamOptions,
	type AssistantImages,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type AuthCheck,
	type AuthInteraction,
	type AuthOperationOptions,
	type AuthResult,
	type AuthType,
	type ClassifierApi,
	type ClassifierContext,
	type ClassifierModel,
	type ClassifierOptions,
	type ClassifierResult,
	type Context,
	type Credential,
	type CredentialInfo,
	type CredentialStore,
	clampThinkingLevel,
	createModels,
	type DeferredCancelOptions,
	type DeferredFetchOptions,
	type DeferredHandle,
	getOpenCodeSessionHeaders,
	type ImageApi,
	type ImageModel,
	type ImagesContext,
	type ImagesOptions,
	type LoginOptions,
	lazyStream,
	type Message,
	type Model,
	type Models,
	type ModelsApiStreamOptions,
	type ModelsClassifierOptions,
	type ModelsDeferredCancelOptions,
	type ModelsDeferredFetchOptions,
	ModelsError,
	type ModelsImagesOptions,
	type ModelsRefreshOptions,
	type ModelsRefreshResult,
	type ModelsRequestTransforms,
	type ModelsSimpleStreamOptions,
	type ModelsStore,
	type ModelThinkingLevel,
	type ModelType,
	type ModelTypeMap,
	type MutableModels,
	normalizeContext,
	type Provider,
	type ProviderHeaders,
	type ProviderRequestOptions,
	type SimpleStreamOptions,
	type StreamOptions,
} from "@earendil-works/pi-ai";
import * as builtinProviderCatalog from "@earendil-works/pi-ai/providers/all";
import { getModelListing, type ModelListing } from "@earendil-works/pi-ai/providers/model-listing";
import { personalizeOpenRouterCatalog } from "@earendil-works/pi-ai/providers/openrouter";
import {
	assertChatModel,
	assertClassifierInputSupported,
	assertClassifierModel,
	assertImageModel,
	classifierErrorResult,
	imageErrorResult,
} from "@earendil-works/pi-ai/utils/model-operations";
import { allowsStartupNetwork, getAgentDir } from "../config.ts";
import { operationSignal, raceWithAbortSignal } from "../utils/abort.ts";
import { AuthStorage as DefaultAuthStorage } from "./auth-storage.ts";
import { getGoogleAiUltraClient } from "./client-identity.ts";
import { ModelConfig } from "./model-config.ts";
import { FileModelsStore, InMemoryCodingAgentModelsStore } from "./models-store.ts";
import {
	type AuthStatus,
	type CompatibilityRequestConfig,
	composeModelProvider,
	configuredRequestAuthStatus,
	type ProviderConfigInput,
	resolveCompatibilityRequestConfig,
	resolveConfiguredModelHeaders,
	validateExtensionProvider,
	withRefreshedModels,
} from "./provider-composer.ts";
import { withPersonalizedCatalog, withRemoteCatalog } from "./remote-catalog-provider.ts";
import { RuntimeCredentials } from "./runtime-credentials.ts";
import {
	createVirtualModel,
	findLatestResponse,
	isVirtualModel,
	type ModelRoute,
	type ModelRouteReason,
	type VirtualModelDefinition,
	withVirtualModels,
} from "./virtual-models.ts";

interface RegisteredVirtualModel {
	model: Model<Api>;
	route: VirtualModelDefinition["route"];
	/** Who registered it: sessions that share this runtime each register the virtual models of their extensions. */
	owner: object | undefined;
	/** The extension that registered it. */
	extensionPath?: string;
	/** The owner has ended. The registration stays until another one takes over. */
	released?: boolean;
	/** The other owners' registrations of the model, which this one replaces while it is there. */
	replaced: RegisteredVirtualModel[];
}

/** The registrations of one virtual model, latest last, without those of `owner` and of owners that have ended. */
function registrationsWithout(current: RegisteredVirtualModel, owner: object | undefined): RegisteredVirtualModel[] {
	return [...current.replaced, current].filter((entry) => entry.owner !== owner && !entry.released);
}

/**
 * Every provider's chat models as they were when taken (what `getModels()` returned then, in its order), without building the
 * catalogs not yet built: such a provider is held as its listing, whose models are built when first needed. Every model of a
 * listing has the listing's provider as its `provider`.
 */
class ChatModelsSnapshot {
	private readonly parts: readonly (
		| { provider: string; listing: ModelListing; models?: undefined }
		| { provider: string; models: readonly Model<Api>[] }
	)[];

	constructor(providers: readonly Provider[]) {
		this.parts = providers.map((provider) => {
			const listing = getModelListing(provider);
			if (listing) return { provider: provider.id, listing };
			try {
				return { provider: provider.id, models: provider.getModels() };
			} catch {
				// As in Models.getModels(): a provider whose getModels() throws has no models.
				return { provider: provider.id, models: [] };
			}
		});
	}

	/** The models whose `provider` is one of `providers`, in order. */
	ofProviders(providers: ReadonlySet<string>): Model<Api>[] {
		const models: Model<Api>[] = [];
		for (const part of this.parts) {
			if (part.models) {
				for (const model of part.models) if (providers.has(model.provider)) models.push(model);
			} else if (providers.has(part.provider)) {
				models.push(...part.listing.models());
			}
		}
		return models;
	}
}

interface ModelRuntimeSnapshot {
	all: ChatModelsSnapshot;
	available: readonly Model<Api>[];
	configuredProviders: ReadonlySet<string>;
	storedProviders: ReadonlySet<string>;
	auth: ReadonlyMap<string, AuthCheck | undefined>;
}

export interface CreateModelRuntimeOptions {
	/** Credential storage. Defaults to the file at authPath. */
	credentials?: CredentialStore;
	authPath?: string;
	modelsPath?: string | null;
	modelsStore?: ModelsStore;
	modelsStorePath?: string;
	/** Allow create() to refresh model catalogs over the network. Defaults to false. */
	allowModelNetwork?: boolean;
	/** Timeout for the create-time network model refresh. */
	modelRefreshTimeoutMs?: number;
	catalogBaseUrl?: string;
	/** Optional caller cancellation for initial cache restoration and availability checks. */
	signal?: AbortSignal;
	/** Skip initial catalog and availability refresh. Static models remain available. */
	refreshOnCreate?: boolean;
}

export interface ModelRuntimeAuthOverrides extends AuthOperationOptions {
	apiKey?: string;
	env?: Record<string, string>;
	/** Require this much remaining OAuth-token validity; defaults to five minutes. */
	minOAuthValidityMs?: number;
}

export type CredentialSynchronizationOperation = "login" | "logout" | "setRuntimeApiKey" | "removeRuntimeApiKey";

/** Credentials changed successfully, but the local model/auth snapshot could not be synchronized. */
export class CredentialSynchronizationError extends Error {
	readonly providerId: string;
	readonly operation: CredentialSynchronizationOperation;
	readonly credential: Credential | undefined;

	constructor(
		providerId: string,
		operation: CredentialSynchronizationOperation,
		credential: Credential | undefined,
		options: ErrorOptions,
	) {
		super(`Credential ${operation} committed for ${providerId}, but local synchronization failed`, options);
		this.name = "CredentialSynchronizationError";
		this.providerId = providerId;
		this.operation = operation;
		this.credential = credential;
	}
}

function mergeHeaders(
	base: ProviderHeaders | undefined,
	override: ProviderHeaders | undefined,
): ProviderHeaders | undefined {
	if (!base && !override) return undefined;
	const merged = { ...base };
	for (const [name, value] of Object.entries(override ?? {})) {
		const lowerName = name.toLowerCase();
		for (const existingName of Object.keys(merged)) {
			if (existingName.toLowerCase() === lowerName) delete merged[existingName];
		}
		merged[name] = value;
	}
	return merged;
}

/**
 * Whether two loads of models.json configure the same providers: the same load (ModelConfig.load() returns the previous
 * one while the file is unchanged), or two that configure none and report no error (no models.json at all).
 */
function sameModelConfig(a: ModelConfig, b: ModelConfig): boolean {
	if (a === b) return true;
	return (
		a.getProviderIds().length === 0 &&
		b.getProviderIds().length === 0 &&
		a.getError() === undefined &&
		b.getError() === undefined
	);
}

/** Configured pi-ai Models collection used by coding-agent and SDK consumers. */
export class ModelRuntime implements Models {
	private readonly models: MutableModels;
	private readonly credentials: RuntimeCredentials;
	private readonly defaultBuiltins: ReadonlyMap<string, Provider>;
	private readonly builtins = new Map<string, Provider>();
	private readonly nativeExtensionProviders = new Map<string, Provider>();
	private readonly extensionProviders = new Map<string, ProviderConfigInput>();
	/** The extension that registered a provider last, by its path. */
	private readonly providerExtensions = new Map<string, string>();
	/** Virtual models by provider id, then model id. */
	private readonly virtualModels = new Map<string, Map<string, RegisteredVirtualModel>>();
	private readonly compositionErrors = new Map<string, string>();
	/** What each provider was last composed from and to: a request takes its model's headers from the same layers. */
	private readonly compositions = new Map<string, { config: ModelConfig; provider: Provider | undefined }>();
	private readonly modelsPath: string | undefined;
	private readonly modelNetworkEnabled: boolean;
	private config: ModelConfig;
	/** The models.json load the providers were last all composed from (rebuildProviders()). */
	private composedConfig: ModelConfig | undefined;
	private snapshot: ModelRuntimeSnapshot = {
		all: new ChatModelsSnapshot([]),
		available: [],
		configuredProviders: new Set(),
		storedProviders: new Set(),
		auth: new Map(),
	};
	/** A completed check may allow no models. Keep that result distinct from a provider with no check yet. */
	private readonly checkedFilters = new Map<string, ReadonlySet<string>>();
	/** Set while registerWithoutRefresh() runs its registrations. */
	private registeringWithoutRefresh = false;
	private availabilityRefreshSeq = 0;
	private availabilityErrorSeq = 0;
	private readonly providerAvailabilitySeq = new Map<string, number>();
	private availabilityError: string | undefined;
	private readonly credentialOperations = new Map<string, Promise<unknown>>();
	/** The base URL each model's latest request went to, after its auth (which may set its own) was resolved. */
	private readonly requestBaseUrls = new Map<string, string>();
	/** Aborted by dispose(), so a replaced runtime starts no new OAuth refresh. */
	private readonly lifetime = new AbortController();

	private constructor(
		credentials: RuntimeCredentials,
		config: ModelConfig,
		modelsPath: string | undefined,
		modelsStore: ModelsStore,
		providers: readonly Provider[],
		modelNetworkEnabled: boolean,
	) {
		this.credentials = credentials;
		this.config = config;
		this.modelsPath = modelsPath;
		this.modelNetworkEnabled = modelNetworkEnabled;
		this.defaultBuiltins = new Map(providers.map((provider) => [provider.id, provider]));
		for (const [providerId, provider] of this.defaultBuiltins) this.builtins.set(providerId, provider);
		this.models = createModels({ credentials, modelsStore });
		// (create() composes the providers: once the radius ones are configured.)
	}

	static async create(options: CreateModelRuntimeOptions = {}): Promise<ModelRuntime> {
		const credentials = new RuntimeCredentials(options.credentials ?? DefaultAuthStorage.create(options.authPath));
		const modelsPath =
			options.modelsPath === null ? undefined : (options.modelsPath ?? join(getAgentDir(), "models.json"));
		const config = await ModelConfig.load(modelsPath);
		const modelsStore =
			options.modelsStore ??
			(modelsPath
				? new FileModelsStore(options.modelsStorePath ?? join(dirname(modelsPath), "models-store.json"))
				: new InMemoryCodingAgentModelsStore());
		const builtinModelDataGeneratedAt = builtinProviderCatalog.getBuiltinModelDataGeneratedAt();
		const providers = [
			...builtinProviderCatalog.builtinProviders(),
			builtinProviderCatalog.googleAiUltraProvider(() => getGoogleAiUltraClient(process.env)),
		].map((provider) => {
			if (provider.id === "radius") return provider;
			// OpenRouter narrows the catalog to the models, limits and prices of the user's key.
			if (provider.id === "openrouter") {
				return withPersonalizedCatalog(
					provider,
					personalizeOpenRouterCatalog,
					options.catalogBaseUrl,
					builtinModelDataGeneratedAt,
				);
			}
			return withRemoteCatalog(provider, options.catalogBaseUrl, builtinModelDataGeneratedAt);
		});
		const runtime = new ModelRuntime(credentials, config, modelsPath, modelsStore, providers, allowsStartupNetwork());
		// refresh() configures and composes the providers itself, first thing.
		if (options.refreshOnCreate === false) {
			runtime.configureRadiusProviders();
			runtime.rebuildProviders(false);
		}
		const refreshFromNetwork = runtime.modelNetworkEnabled && options.allowModelNetwork === true;
		const controller =
			refreshFromNetwork && options.modelRefreshTimeoutMs !== undefined ? new AbortController() : undefined;
		const timeout = controller ? setTimeout(() => controller.abort(), options.modelRefreshTimeoutMs) : undefined;
		const signal = controller
			? options.signal
				? AbortSignal.any([options.signal, controller.signal])
				: controller.signal
			: options.signal;
		try {
			if (options.refreshOnCreate !== false) {
				await runtime.refresh({ allowNetwork: refreshFromNetwork, signal });
			}
		} finally {
			if (timeout) clearTimeout(timeout);
		}
		return runtime;
	}

	private configureRadiusProviders(): void {
		this.builtins.clear();
		for (const [providerId, provider] of this.defaultBuiltins) this.builtins.set(providerId, provider);
		for (const providerId of this.config.getProviderIds()) {
			const config = this.config.getProvider(providerId);
			if (config?.oauth !== "radius" || !config.baseUrl) continue;
			this.builtins.set(
				providerId,
				builtinProviderCatalog.radiusProvider({
					id: providerId,
					name: config.name ?? providerId,
					gateway: config.baseUrl.replace(/\/v1\/?$/u, ""),
				}),
			);
		}
	}

	private providerIds(): Set<string> {
		return new Set([
			...this.builtins.keys(),
			...this.nativeExtensionProviders.keys(),
			...this.config.getProviderIds(),
			...this.extensionProviders.keys(),
			...this.virtualModels.keys(),
		]);
	}

	/** Returns the provider without virtual models, or undefined when only virtual models define it. */
	private recomposeProvider(providerId: string): Provider | undefined {
		const provider = this.composeProvider(providerId);
		this.compositions.set(providerId, { config: this.config, provider });
		const virtualModels = [...(this.virtualModels.get(providerId)?.values() ?? [])].map((entry) => entry.model);
		if (virtualModels.length > 0) this.models.setProvider(withVirtualModels(providerId, provider, virtualModels));
		else if (provider) this.models.setProvider(provider);
		else this.models.deleteProvider(providerId);
		return provider;
	}

	/** The provider without virtual models, or undefined when nothing defines it. */
	private composeProvider(providerId: string): Provider | undefined {
		const base = this.nativeExtensionProviders.get(providerId) ?? this.builtins.get(providerId);
		const extension = this.extensionProviders.get(providerId);
		if (!this.config.getProvider(providerId) && !extension) {
			// No overlays: use the builtin untouched so its auth/login/stream behavior is exact.
			this.compositionErrors.delete(providerId);
			return base;
		}
		try {
			const provider = composeModelProvider(
				providerId,
				base,
				this.config,
				extension,
				this.compositions.get(providerId)?.provider,
			);
			this.compositionErrors.delete(providerId);
			return provider;
		} catch (error) {
			this.compositionErrors.set(providerId, error instanceof Error ? error.message : String(error));
			return base;
		}
	}

	private rebuildProviders(updateSnapshot = true): void {
		this.composedConfig = this.config;
		this.models.clearProviders();
		this.compositionErrors.clear();
		for (const providerId of this.providerIds()) this.recomposeProvider(providerId);
		if (updateSnapshot) this.updateModelSnapshot();
	}

	/**
	 * Whether the providers are held in the order rebuildProviders() would give them (providerIds(), less the ids that
	 * compose to no provider): a registration since the last rebuild adds its provider at the end.
	 */
	private providersInCompositionOrder(): boolean {
		const held = this.models.getProviders();
		let index = 0;
		for (const providerId of this.providerIds()) {
			if (held[index]?.id === providerId) index++;
			else if (this.models.getProvider(providerId)) return false;
		}
		return index === held.length;
	}

	private updateModelSnapshot(): void {
		const all = new ChatModelsSnapshot(this.models.getProviders());
		this.snapshot = {
			...this.snapshot,
			all,
			available: this.applyCheckedFilters(all.ofProviders(this.snapshot.configuredProviders)),
		};
	}

	private recordFilter(providerId: string, available: readonly Model<Api>[] | undefined): void {
		if (available && this.compositions.get(providerId)?.provider?.filterModels) {
			// Virtual models bypass the filter. Removing the last one must not undo an empty result.
			const ids = new Set<string>();
			for (const model of available) {
				if (!isVirtualModel(model)) ids.add(model.id);
			}
			this.checkedFilters.set(providerId, ids);
		} else {
			this.checkedFilters.delete(providerId);
		}
	}

	/**
	 * Rebuilding the catalog for one provider must preserve the others' filters. Match the last check by ID so a
	 * cancelled refresh still lists current model definitions. A wholly replaced list keeps its provisional entries.
	 */
	private applyCheckedFilters(available: Model<Api>[]): Model<Api>[] {
		if (this.checkedFilters.size === 0) return available;
		const byProvider = Map.groupBy(available, (model) => model.provider);
		return [...byProvider].flatMap(([providerId, models]) => {
			const ids = this.checkedFilters.get(providerId);
			if (!ids || !this.compositions.get(providerId)?.provider?.filterModels) return models;
			if (ids.size > 0 && !models.some((model) => ids.has(model.id))) return models;
			return models.filter((model) => ids.has(model.id) || isVirtualModel(model));
		});
	}

	/** `callerSignal`: the caller's own signal, if any (`signal` is made from it). */
	private async runAvailabilityRefresh(
		seq: number,
		errorSeq: number,
		signal: AbortSignal,
		callerSignal: AbortSignal | undefined,
	): Promise<void> {
		const providers = this.models.getProviders();
		// (Without a caller's signal, nothing can abort the checks: none is passed for them to wait on.)
		const checkOptions = callerSignal ? { signal } : undefined;
		const [checks, credentials] = await Promise.all([
			Promise.all(
				providers.map(
					async (provider): Promise<[string, AuthCheck | undefined]> => [
						provider.id,
						await this.models.checkAuth(provider.id, checkOptions),
					],
				),
			),
			this.credentials.list({ signal }),
		]);
		// What getAvailable() returns, without checking every provider's auth a second time: the models of each provider
		// whose check found auth, in order. Only a provider that filters its models by credential is asked for them.
		const available = await Promise.all(
			providers.map((provider, index) =>
				checks[index][1] === undefined
					? []
					: provider.filterModels
						? this.models.getAvailable(provider.id, { signal })
						: provider.getModels(),
			),
		);
		if (seq !== this.availabilityRefreshSeq) return;
		const auth = new Map(checks);
		const configuredProviders = new Set(
			checks
				.filter((entry): entry is [string, AuthCheck] => entry[1] !== undefined)
				.map(([providerId]) => providerId),
		);
		this.snapshot = {
			all: new ChatModelsSnapshot(this.models.getProviders()),
			available: available.flat(),
			configuredProviders,
			storedProviders: new Set(credentials.map((entry) => entry.providerId)),
			auth,
		};
		this.checkedFilters.clear();
		for (const [index, provider] of providers.entries()) {
			if (configuredProviders.has(provider.id)) this.recordFilter(provider.id, available[index]);
		}
		if (errorSeq === this.availabilityErrorSeq) this.availabilityError = undefined;
	}

	private queueAvailabilityRefresh(signal?: AbortSignal): Promise<void> {
		const seq = ++this.availabilityRefreshSeq;
		for (const [providerId, providerSeq] of this.providerAvailabilitySeq) {
			this.providerAvailabilitySeq.set(providerId, providerSeq + 1);
		}
		const errorSeq = ++this.availabilityErrorSeq;
		const effectiveSignal = operationSignal(signal);
		return this.runAvailabilityRefresh(seq, errorSeq, effectiveSignal, signal).catch((error) => {
			if (errorSeq === this.availabilityErrorSeq && !effectiveSignal.aborted) {
				this.availabilityError = error instanceof Error ? error.message : String(error);
			}
			throw error;
		});
	}

	/**
	 * Both models.json and a provider refresh can change the catalog before an availability
	 * check runs. Cancellation does not roll those changes back.
	 * Keep eligibility by provider and ID, not by model object: a removed ID disappears,
	 * a retained ID uses its current definition, and a new ID waits for approval.
	 * Unlike updateModelSnapshot(), this never infers eligibility from configured auth.
	 */
	private filteredCatalog(approved: readonly Model<Api>[]) {
		const ids = new Map<string, Set<string>>();
		for (const model of approved) {
			const providerIds = ids.get(model.provider);
			if (providerIds) providerIds.add(model.id);
			else ids.set(model.provider, new Set([model.id]));
		}
		const all = new ChatModelsSnapshot(this.models.getProviders());
		// (Only the approved models' providers have models to look up.)
		const candidates = all.ofProviders(new Set(ids.keys()));
		return { all, available: candidates.filter((model) => ids.get(model.provider)?.has(model.id)) };
	}

	/** A scoped check can change eligibility only for its own provider. */
	private async refreshProviderAvailability(providerId: string, signal: AbortSignal): Promise<void> {
		// Invalidate any full availability pass that started before this credential change.
		++this.availabilityRefreshSeq;
		const providerSeq = (this.providerAvailabilitySeq.get(providerId) ?? 0) + 1;
		this.providerAvailabilitySeq.set(providerId, providerSeq);
		const errorSeq = ++this.availabilityErrorSeq;
		try {
			const [available, auth, credential] = await Promise.all([
				this.models.getAvailable(providerId, { signal }),
				this.models.checkAuth(providerId, { signal }),
				this.credentials.read(providerId, { signal }),
			]);
			signal.throwIfAborted();
			if (this.providerAvailabilitySeq.get(providerId) !== providerSeq) return;
			const configuredProviders = new Set(this.snapshot.configuredProviders);
			const storedProviders = new Set(this.snapshot.storedProviders);
			const authByProvider = new Map(this.snapshot.auth);
			if (auth) {
				configuredProviders.add(providerId);
				authByProvider.set(providerId, auth);
			} else {
				configuredProviders.delete(providerId);
				authByProvider.delete(providerId);
			}
			if (credential) storedProviders.add(providerId);
			else storedProviders.delete(providerId);
			const others = this.snapshot.available.filter((model) => model.provider !== providerId);
			this.snapshot = {
				...this.filteredCatalog([...others, ...available]),
				configuredProviders,
				storedProviders,
				auth: authByProvider,
			};
			this.recordFilter(providerId, auth ? available : undefined);
			if (errorSeq === this.availabilityErrorSeq) this.availabilityError = undefined;
		} catch (error) {
			if (
				this.providerAvailabilitySeq.get(providerId) === providerSeq &&
				errorSeq === this.availabilityErrorSeq &&
				!signal.aborted
			) {
				this.availabilityError = error instanceof Error ? error.message : String(error);
			}
			throw error;
		}
	}

	getProviders(): readonly Provider[] {
		return this.models.getProviders();
	}

	getProvider(providerId: string): Provider | undefined {
		return this.models.getProvider(providerId);
	}

	getModels(providerId?: string): readonly Model<Api>[] {
		return this.models.getModels(providerId);
	}

	getModel(providerId: string, modelId: string): Model<Api> | undefined {
		return this.models.getModel(providerId, modelId);
	}

	/**
	 * Every chat model in `getModels()` order, for choosing models by provider, id and name without building every catalog:
	 * a provider whose catalog is not built yet is listed by stand-ins that have only `provider`, `id` and `name`.
	 * `model()` returns the model a stand-in stands for (building that provider's catalog), and a model as it is.
	 */
	getModelChoices(): { models: readonly Model<Api>[]; model(choice: Model<Api>): Model<Api> } {
		const models: Model<Api>[] = [];
		const listings = new Map<string, { listing: ModelListing; entries: ModelListing["entries"] }>();
		for (const provider of this.models.getProviders()) {
			const listing = getModelListing(provider);
			if (!listing) {
				try {
					models.push(...provider.getModels());
				} catch {
					// As in Models.getModels(): a provider whose getModels() throws has no models.
				}
				continue;
			}
			const entries = listing.entries;
			listings.set(provider.id, { listing, entries });
			for (const entry of entries) models.push(entry as Model<Api>);
		}
		return {
			models,
			model: (choice) => {
				const snapshot = listings.get(choice.provider);
				if (!snapshot) return choice;
				const index = snapshot.entries.indexOf(choice);
				return index < 0 ? choice : snapshot.listing.models()[index];
			},
		};
	}

	getModelsOfType<TType extends ModelType>(type: TType, providerId?: string): readonly ModelTypeMap[TType][] {
		return this.models.getModelsOfType(type, providerId);
	}

	getModelOfType<TType extends ModelType>(
		type: TType,
		providerId: string,
		modelId: string,
	): ModelTypeMap[TType] | undefined {
		return this.models.getModelOfType(type, providerId, modelId);
	}

	getAllModels(providerId?: string): readonly AnyModel[] {
		return this.models.getAllModels(providerId);
	}

	getAvailableOfType<TType extends ModelType>(
		type: TType,
		providerId?: string,
		options?: AuthOperationOptions,
	): Promise<readonly ModelTypeMap[TType][]> {
		return this.models.getAvailableOfType(type, providerId, options);
	}

	getAllAvailable(providerId?: string, options?: AuthOperationOptions): Promise<readonly AnyModel[]> {
		return this.models.getAllAvailable(providerId, options);
	}

	async checkAuth(providerId: string, options?: AuthOperationOptions): Promise<AuthCheck | undefined> {
		return this.models.checkAuth(providerId, options);
	}

	async getAvailable(providerId?: string, options?: AuthOperationOptions): Promise<readonly Model<Api>[]> {
		if (providerId) {
			const errorSeq = ++this.availabilityErrorSeq;
			try {
				const available = await this.models.getAvailable(providerId, options);
				if (errorSeq === this.availabilityErrorSeq) this.availabilityError = undefined;
				return available;
			} catch (error) {
				if (errorSeq === this.availabilityErrorSeq && !options?.signal?.aborted) {
					this.availabilityError = error instanceof Error ? error.message : String(error);
				}
				throw error;
			}
		}
		await this.queueAvailabilityRefresh(options?.signal);
		return this.snapshot.available;
	}

	getAvailableSnapshot(): readonly Model<Api>[] {
		return this.snapshot.available;
	}

	getError(): string | undefined {
		const errors: string[] = [];
		const configError = this.config.getError();
		if (configError) errors.push(configError);
		for (const [providerId, error] of this.compositionErrors) {
			errors.push(`Provider "${providerId}": ${error}`);
		}
		if (this.availabilityError) errors.push(`Availability refresh: ${this.availabilityError}`);
		return errors.length > 0 ? errors.join("\n\n") : undefined;
	}

	getRegisteredProviderConfig(providerId: string): ProviderConfigInput | undefined {
		return this.extensionProviders.get(providerId);
	}

	getRegisteredProviderIds(): readonly string[] {
		return [...new Set([...this.extensionProviders.keys(), ...this.nativeExtensionProviders.keys()])];
	}

	getRegisteredNativeProvider(providerId: string): Provider | undefined {
		return this.nativeExtensionProviders.get(providerId);
	}

	/**
	 * Where a provider comes from: Pi's built-in catalog (also when an extension or models.json changes it), an
	 * extension, models.json, or only virtual models. Undefined for an unknown id.
	 */
	getProviderOrigin(providerId: string): "builtin" | "extension" | "models_json" | "virtual" | undefined {
		if (this.defaultBuiltins.has(providerId)) return "builtin";
		if (this.nativeExtensionProviders.has(providerId) || this.extensionProviders.has(providerId)) return "extension";
		// A radius gateway in models.json is composed as a built-in provider.
		if (this.config.getProvider(providerId) || this.builtins.has(providerId)) return "models_json";
		if (this.virtualModels.has(providerId)) return "virtual";
		return undefined;
	}

	/** @internal Compatibility fallback for ModelRegistry when provider auth is unconfigured. */
	getCompatibilityRequestConfig(model: Model<Api>): CompatibilityRequestConfig {
		const { config, extension } = this.modelLayers(model.provider);
		return resolveCompatibilityRequestConfig(model, config, extension);
	}

	/**
	 * The models.json and extension layers the provider's current models were built from. A refresh of other providers
	 * loads a changed models.json without composing this one, whose models then keep their earlier base URLs.
	 */
	private modelLayers(providerId: string): {
		config: ReturnType<ModelConfig["getProvider"]>;
		extension: ProviderConfigInput | undefined;
	} {
		const composition = this.compositions.get(providerId);
		return {
			config: (composition?.config ?? this.config).getProvider(providerId),
			extension: withRefreshedModels(this.extensionProviders.get(providerId), composition?.provider),
		};
	}

	isUsingOAuth(providerId: string): boolean {
		return this.snapshot.auth.get(providerId)?.type === "oauth";
	}

	isUsingSubscription(providerId: string): boolean {
		return this.isUsingOAuth(providerId) && this.models.getProvider(providerId)?.auth.oauth?.isSubscription === true;
	}

	hasConfiguredAuth(providerId: string): boolean {
		return this.snapshot.configuredProviders.has(providerId);
	}

	getAuth(providerId: string, overrides?: ModelRuntimeAuthOverrides): Promise<AuthResult | undefined>;
	getAuth(model: AnyModel, overrides?: ModelRuntimeAuthOverrides): Promise<AuthResult | undefined>;
	async getAuth(
		providerOrModel: string | AnyModel,
		overrides: ModelRuntimeAuthOverrides = {},
	): Promise<AuthResult | undefined> {
		// Auth resolution refreshes an expiring OAuth token, so it stops with the runtime.
		const resolutionOverrides = { ...overrides, signal: this.withLifetime(overrides.signal) };
		if (typeof providerOrModel === "string") return this.models.getAuth(providerOrModel, resolutionOverrides);
		const resolution = await this.models.getAuth(providerOrModel, resolutionOverrides);
		if (!resolution) return undefined;
		const { config, extension } = this.modelLayers(providerOrModel.provider);
		const configuredHeaders = resolveConfiguredModelHeaders(providerOrModel, config, extension, {
			...(resolution.env ?? {}),
			...(overrides.env ?? {}),
		});
		return {
			...resolution,
			auth: {
				...resolution.auth,
				headers: mergeHeaders(resolution.auth.headers, configuredHeaders),
			},
		};
	}

	private enqueueCredentialOperation<T>(providerId: string, signal: AbortSignal, task: () => Promise<T>): Promise<T> {
		const previous = this.credentialOperations.get(providerId) ?? Promise.resolve();
		let markStarted: (() => void) | undefined;
		const started = new Promise<void>((resolve) => {
			markStarted = resolve;
		});
		const operation = (async () => {
			await previous.catch(() => {});
			signal.throwIfAborted();
			markStarted?.();
			return task();
		})();
		const tail = operation.catch(() => {});
		this.credentialOperations.set(providerId, tail);
		void tail.then(() => {
			if (this.credentialOperations.get(providerId) === tail) this.credentialOperations.delete(providerId);
		});
		return raceWithAbortSignal(started, signal).then(() => operation);
	}

	private async synchronizeCredentialState(
		providerId: string,
		operation: CredentialSynchronizationOperation,
		credential: Credential | undefined,
		signal: AbortSignal,
	): Promise<void> {
		try {
			signal.throwIfAborted();
			// The models an extension published may be those of the previous credential.
			this.compositions.delete(providerId);
			this.recomposeProvider(providerId);
			const compositionError = this.compositionErrors.get(providerId);
			if (compositionError) throw new Error(compositionError);
			const result = await this.models.refresh({ allowNetwork: false, providers: [providerId], signal });
			if (result.aborted) signal.throwIfAborted();
			const refreshError = result.errors.get(providerId);
			if (refreshError) throw refreshError;
			await this.refreshProviderAvailability(providerId, signal);
		} catch (cause) {
			throw new CredentialSynchronizationError(providerId, operation, credential, { cause });
		}
	}

	setRuntimeApiKey(providerId: string, apiKey: string, options: AuthOperationOptions = {}): Promise<void> {
		const signal = operationSignal(options.signal);
		return this.enqueueCredentialOperation(providerId, signal, async () => {
			this.credentials.setRuntimeApiKey(providerId, apiKey);
			await this.synchronizeCredentialState(
				providerId,
				"setRuntimeApiKey",
				{ type: "api_key", key: apiKey },
				signal,
			);
		});
	}

	removeRuntimeApiKey(providerId: string, options: AuthOperationOptions = {}): Promise<void> {
		const signal = operationSignal(options.signal);
		return this.enqueueCredentialOperation(providerId, signal, async () => {
			this.credentials.removeRuntimeApiKey(providerId);
			await this.synchronizeCredentialState(providerId, "removeRuntimeApiKey", undefined, signal);
		});
	}

	/**
	 * Wait until credential writes already in progress finish, such as an OAuth refresh started by a
	 * background catalog refresh. Call before the process exits so a rotated token is not lost.
	 */
	settleCredentialWrites(): Promise<void> {
		return this.credentials.settled();
	}

	/**
	 * Retire this runtime when a session replaces it: its catalog refreshes and auth resolution stop,
	 * so it starts no new OAuth refresh. Resolves when credential writes in progress have finished. pi-ai
	 * finishes and saves an OAuth refresh whose token request has started even when it is aborted, so
	 * exiting after this does not lose a rotated refresh token (#11692).
	 */
	dispose(): Promise<void> {
		this.lifetime.abort();
		return this.credentials.settled();
	}

	private withLifetime(signal: AbortSignal | undefined): AbortSignal {
		return signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
	}

	listCredentials(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		return this.credentials.list(options);
	}

	getProviderAuthStatus(providerId: string): AuthStatus {
		if (this.credentials.hasRuntimeApiKey(providerId)) return { configured: true, source: "runtime" };
		// A stored credential owns the provider, so it is configured only when it resolves. A failing
		// `!command` key leaves it unresolved, and requests fail with it (#12164). The source still says
		// that a stored credential exists, so the UI can tell this apart from no credential at all.
		if (this.snapshot.storedProviders.has(providerId)) {
			return { configured: this.snapshot.configuredProviders.has(providerId), source: "stored" };
		}
		const configured = configuredRequestAuthStatus(
			this.config.getProvider(providerId),
			this.extensionProviders.get(providerId),
		);
		if (configured) return configured;
		const check = this.snapshot.auth.get(providerId);
		return check ? { configured: true, source: "environment", label: check.source } : { configured: false };
	}

	/**
	 * The base URL the latest request for `model` was sent to, or undefined if there was none in this process. Auth can
	 * replace the model's own (an OAuth credential's endpoint), and resolving it may itself make requests, so this only
	 * reports what a request already resolved.
	 */
	lastRequestBaseUrl(model: AnyModel): string | undefined {
		return this.requestBaseUrls.get(`${model.provider}\u0000${model.id}`);
	}

	private async prepareRequest<
		TModel extends AnyModel,
		TOptions extends ProviderRequestOptions<TModel> & ModelsRequestTransforms,
	>(
		model: TModel,
		options: TOptions | undefined,
	): Promise<{
		provider: Provider;
		model: TModel;
		options: Omit<TOptions, "transformHeaders"> & ProviderRequestOptions<TModel>;
	}> {
		const provider = this.models.getProvider(model.provider);
		if (!provider) throw new ModelsError("provider", `Unknown provider: ${model.provider}`);
		const resolution = await this.getAuth(model, {
			apiKey: options?.apiKey,
			env: options?.env,
			signal: options?.signal,
		});
		if (!resolution) throw new ModelsError("auth", `Provider is not configured: ${model.provider}`);

		const { transformHeaders, ...rawProviderOptions } = options ?? {};
		const providerOptions = rawProviderOptions as Omit<TOptions, "transformHeaders"> & ProviderRequestOptions<TModel>;
		const requestModel: TModel = resolution.auth.baseUrl ? { ...model, baseUrl: resolution.auth.baseUrl } : model;
		const sessionId =
			"sessionId" in providerOptions && typeof providerOptions.sessionId === "string"
				? providerOptions.sessionId
				: undefined;
		let headers = mergeHeaders(
			mergeHeaders(getOpenCodeSessionHeaders(requestModel, sessionId), resolution.auth.headers),
			providerOptions.headers,
		);
		if (transformHeaders) headers = await transformHeaders(headers ?? {});
		const env =
			resolution.env || providerOptions.env
				? { ...(resolution.env ?? {}), ...(providerOptions.env ?? {}) }
				: undefined;
		this.requestBaseUrls.set(`${model.provider}\u0000${model.id}`, requestModel.baseUrl);
		return {
			provider,
			model: requestModel,
			options: {
				...providerOptions,
				apiKey: providerOptions.apiKey ?? resolution.auth.apiKey,
				headers,
				env,
			} as Omit<TOptions, "transformHeaders"> & ProviderRequestOptions<TModel>,
		};
	}

	stream<TApi extends Api>(
		model: Model<TApi>,
		context: Context,
		options?: ModelsApiStreamOptions<TApi>,
	): AssistantMessageEventStream {
		const transcript = normalizeContext(context);
		return lazyStream(
			model,
			async () => {
				assertChatModel(model);
				const prepared = await this.prepareRequest(
					model,
					options as (StreamOptions & ModelsRequestTransforms) | undefined,
				);
				return prepared.provider.stream(prepared.model, transcript, prepared.options as ApiStreamOptions<TApi>);
			},
			undefined,
			options?.signal,
		);
	}

	complete<TApi extends Api>(
		model: Model<TApi>,
		context: Context,
		options?: ModelsApiStreamOptions<TApi>,
	): Promise<AssistantMessage> {
		return this.stream(model, context, options).result();
	}

	streamSimple(model: Model<Api>, context: Context, options?: ModelsSimpleStreamOptions): AssistantMessageEventStream {
		const transcript = normalizeContext(context);
		if (isVirtualModel(model)) {
			// Requests outside the agent loop are routed here. Callers sized them before routing, so
			// cap the output budget to the routed model.
			return lazyStream(
				model,
				async () => {
					const route = await this.resolveModel(model, transcript.messages, {
						reason: "direct",
						thinkingLevel: options?.reasoning ?? "off",
						signal: options?.signal,
					});
					const { maxTokens: limit } = route.model;
					const maxTokens =
						options?.maxTokens && limit > 0 ? Math.min(options.maxTokens, limit) : options?.maxTokens;
					const reasoning = route.thinkingLevel === "off" ? undefined : route.thinkingLevel;
					// Caller credentials were resolved for the virtual model's provider. Another provider
					// resolves its own, so they are not sent to the wrong vendor.
					const { apiKey, headers, env, ...rest } = options ?? {};
					const auth = route.model.provider === model.provider ? { apiKey, headers, env } : {};
					return this.streamSimple(route.model, context, { ...rest, ...auth, maxTokens, reasoning });
				},
				undefined,
				options?.signal,
			);
		}
		return lazyStream(
			model,
			async () => {
				assertChatModel(model);
				const prepared = await this.prepareRequest(model, options);
				return prepared.provider.streamSimple(prepared.model, transcript, prepared.options as SimpleStreamOptions);
			},
			undefined,
			options?.signal,
		);
	}

	completeSimple(model: Model<Api>, context: Context, options?: ModelsSimpleStreamOptions): Promise<AssistantMessage> {
		return this.streamSimple(model, context, options).result();
	}

	streamDeferred(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: ModelsDeferredFetchOptions,
	): AssistantMessageEventStream {
		return lazyStream(
			model,
			async () => {
				assertChatModel(model);
				const prepared = await this.prepareRequest(model, options);
				if (!prepared.provider.fetchDeferred) {
					throw new ModelsError("provider", `Provider ${model.provider} does not support deferred responses`);
				}
				return prepared.provider.fetchDeferred(prepared.model, handle, prepared.options as DeferredFetchOptions);
			},
			undefined,
			options?.signal,
		);
	}

	async fetchDeferred(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: ModelsDeferredFetchOptions,
	): Promise<AssistantMessage> {
		return this.streamDeferred(model, handle, options).result();
	}

	async cancelDeferred(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: ModelsDeferredCancelOptions,
	): Promise<void> {
		assertChatModel(model);
		const prepared = await this.prepareRequest(model, options);
		if (!prepared.provider.cancelDeferred) {
			throw new ModelsError("provider", `Provider ${model.provider} does not support deferred responses`);
		}
		await prepared.provider.cancelDeferred(prepared.model, handle, prepared.options as DeferredCancelOptions);
	}

	async generateImages(
		model: ImageModel<ImageApi>,
		context: ImagesContext,
		options?: ModelsImagesOptions,
	): Promise<AssistantImages> {
		try {
			assertImageModel(model);
			const prepared = await this.prepareRequest(model, options);
			if (!prepared.provider.generateImages) {
				throw new ModelsError("provider", `Provider ${model.provider} does not support image generation`);
			}
			return await prepared.provider.generateImages(prepared.model, context, prepared.options as ImagesOptions);
		} catch (error) {
			return imageErrorResult(model, error, options?.signal?.aborted);
		}
	}

	async classify(
		model: ClassifierModel<ClassifierApi>,
		context: ClassifierContext,
		options?: ModelsClassifierOptions,
	): Promise<ClassifierResult> {
		try {
			assertClassifierModel(model);
			assertClassifierInputSupported(model, context);
			const prepared = await this.prepareRequest(model, options);
			if (!prepared.provider.classify) {
				throw new ModelsError("provider", `Provider ${model.provider} does not support classification`);
			}
			return await prepared.provider.classify(prepared.model, context, prepared.options as ClassifierOptions);
		} catch (error) {
			return classifierErrorResult(model, error, options?.signal?.aborted);
		}
	}

	login(
		providerId: string,
		type: AuthType,
		interaction: AuthInteraction,
		options?: LoginOptions,
	): Promise<Credential> {
		const signal = operationSignal(interaction.signal);
		return this.enqueueCredentialOperation(providerId, signal, async () => {
			const credential = await this.models.login(providerId, type, { ...interaction, signal }, options);
			await this.synchronizeCredentialState(providerId, "login", credential, signal);
			return credential;
		});
	}

	logout(providerId: string, options: AuthOperationOptions = {}): Promise<void> {
		const signal = operationSignal(options.signal);
		return this.enqueueCredentialOperation(providerId, signal, async () => {
			await this.models.logout(providerId, { signal });
			await this.synchronizeCredentialState(providerId, "logout", undefined, signal);
		});
	}

	async refresh(options: ModelsRefreshOptions = {}): Promise<ModelsRefreshResult> {
		// A catalog refresh resolves (and so refreshes) expired OAuth credentials; it stops with the runtime.
		const signal = this.withLifetime(options.signal);
		if (this.lifetime.signal.aborted) return { aborted: true, errors: new Map() };
		this.config = await ModelConfig.load(this.modelsPath);
		if (options.providers) {
			this.configureRadiusProviders();
			for (const providerId of new Set(options.providers)) this.recomposeProvider(providerId);
		} else if (
			!this.composedConfig ||
			!sameModelConfig(this.composedConfig, this.config) ||
			!this.providersInCompositionOrder()
		) {
			this.configureRadiusProviders();
			this.rebuildProviders();
		}
		// (Otherwise the providers are composed from this models.json already, in the order a rebuild gives them: every
		// registration since recomposed its own.)
		const refreshOptions = {
			...options,
			signal,
			allowNetwork: options.allowNetwork ?? this.modelNetworkEnabled,
		};
		// Published pi-ai builds before ModelsStore returned void and accepted a provider ID.
		// The fallback keeps source-mode CLI tests working without rebuilding workspace dependencies.
		const result = ((await this.models.refresh(refreshOptions)) as ModelsRefreshResult | undefined) ?? {
			aborted: signal.aborted,
			errors: new Map(),
		};
		const errors = new Map(result.errors);
		if (options.providers) {
			this.snapshot = { ...this.snapshot, ...this.filteredCatalog(this.snapshot.available) };
			await Promise.all(
				[...new Set(options.providers)].map(async (providerId) => {
					try {
						await this.refreshProviderAvailability(providerId, signal);
					} catch (error) {
						if (!signal.aborted) {
							errors.set(providerId, error instanceof Error ? error : new Error(String(error)));
						}
					}
				}),
			);
		} else {
			this.updateModelSnapshot();
			try {
				// (Only a caller's signal is passed on: the checks refresh no token, so they need not stop with the runtime.)
				await this.queueAvailabilityRefresh(options.signal && signal);
			} catch {
				// Availability errors are recorded by the latest pass; ensure refreshed models remain visible.
				this.updateModelSnapshot();
			}
		}
		return { aborted: result.aborted || signal.aborted, errors };
	}

	/**
	 * Runs `register`, whose provider and model registrations start no refresh of their own, for a caller that refreshes
	 * once they are all made (createAgentSessionServices()): each would otherwise start a full refresh, which the caller's
	 * then repeats.
	 */
	registerWithoutRefresh(register: () => void): void {
		this.registeringWithoutRefresh = true;
		try {
			register();
		} finally {
			this.registeringWithoutRefresh = false;
		}
	}

	/** After a registration: a refresh in the background, unless registerWithoutRefresh() leaves it to its caller. */
	private refreshAfterChange(): void {
		if (!this.registeringWithoutRefresh) void this.refresh({ allowNetwork: false });
	}

	registerNativeProvider(provider: Provider, extensionPath?: string): void {
		if (!provider.id.trim()) throw new Error("Provider id must not be empty.");
		if (extensionPath !== undefined) this.providerExtensions.set(provider.id, extensionPath);
		this.extensionProviders.delete(provider.id);
		this.nativeExtensionProviders.set(provider.id, provider);
		this.recomposeProvider(provider.id);
		if (!this.registeringWithoutRefresh) {
			this.updateModelSnapshot();
			this.markProvisionallyConfigured(
				provider.id,
				configuredRequestAuthStatus(this.config.getProvider(provider.id), undefined),
				provider.auth.oauth && !provider.auth.apiKey ? "oauth" : "api_key",
			);
		}
		this.refreshAfterChange();
	}

	/**
	 * Mark a newly registered provider as configured when it has a stored credential or a configured
	 * API key. Availability checks run asynchronously, and callers such as initial model selection
	 * read the snapshot before they finish. The next availability pass replaces this entry.
	 */
	private markProvisionallyConfigured(
		providerId: string,
		configuredStatus: AuthStatus | undefined,
		type: AuthType,
	): void {
		if (!this.snapshot.storedProviders.has(providerId) && !configuredStatus?.configured) return;
		const configuredProviders = new Set(this.snapshot.configuredProviders).add(providerId);
		const auth = new Map(this.snapshot.auth);
		// Never clobber a real check result.
		if (!auth.get(providerId)) auth.set(providerId, { type, source: "configured provider" });
		this.snapshot = {
			...this.snapshot,
			auth,
			configuredProviders,
			available: this.applyCheckedFilters(this.snapshot.all.ofProviders(configuredProviders)),
		};
	}

	registerProvider(providerId: string, config: ProviderConfigInput, extensionPath?: string): void {
		// Validate the incoming registration on its own, like the legacy registry:
		// a broken re-registration must throw without touching the stored config.
		validateExtensionProvider(providerId, this.builtins.get(providerId), this.config.getProvider(providerId), config);
		if (extensionPath !== undefined) this.providerExtensions.set(providerId, extensionPath);
		this.nativeExtensionProviders.delete(providerId);
		// Re-registration merges defined values over the previous registration and
		// preserves undefined ones, matching the legacy ModelRegistry contract.
		const previous = this.extensionProviders.get(providerId);
		const effective: ProviderConfigInput = { ...previous };
		for (const [key, value] of Object.entries(config)) {
			if (value !== undefined) (effective as Record<string, unknown>)[key] = value;
		}
		this.extensionProviders.set(providerId, effective);
		this.recomposeProvider(providerId);
		this.updateModelSnapshot();
		this.markProvisionallyConfigured(
			providerId,
			configuredRequestAuthStatus(this.config.getProvider(providerId), effective),
			effective.oauth && !effective.apiKey ? "oauth" : "api_key",
		);
		this.refreshAfterChange();
	}

	/** Unregister the providers and virtual models of extensions that are gone, by their paths. Returns whether there were any. */
	releaseProviders(extensionPaths: ReadonlySet<string>): boolean {
		const released = [...this.providerExtensions].filter(([, path]) => extensionPaths.has(path));
		for (const [providerId] of released) this.unregisterProvider(providerId);
		const changed = new Set<string>();
		for (const [providerId, models] of this.virtualModels) {
			for (const [id, current] of models) {
				const all = [...current.replaced, current];
				const rest = all.filter(({ extensionPath }) => !extensionPath || !extensionPaths.has(extensionPath));
				if (rest.length === all.length) continue;
				const next = rest.pop();
				if (next) models.set(id, { ...next, replaced: rest });
				else models.delete(id);
				changed.add(providerId);
			}
			if (models.size === 0) this.virtualModels.delete(providerId);
			if (changed.has(providerId)) this.recomposeProvider(providerId);
		}
		if (changed.size > 0) {
			this.updateModelSnapshot();
			this.refreshAfterChange();
		}
		return changed.size > 0 || released.length > 0;
	}

	unregisterProvider(providerId: string): void {
		this.providerExtensions.delete(providerId);
		this.extensionProviders.delete(providerId);
		this.nativeExtensionProviders.delete(providerId);
		this.recomposeProvider(providerId);
		this.updateModelSnapshot();
		this.refreshAfterChange();
	}

	/**
	 * Register a virtual model under `definition.provider`, which may also list physical models or
	 * several virtual models. Re-registering the same provider and id replaces the virtual model.
	 * Throws when the id belongs to a physical model of that provider. With an `owner`, the registrations
	 * of other owners come back once this owner unregisters the model or is released.
	 */
	registerVirtualModel(definition: VirtualModelDefinition, owner?: object, extensionPath?: string): void {
		const { provider: providerId, id } = definition;
		if (!providerId.trim() || !id.trim()) throw new Error("Virtual model provider and id must not be empty.");
		const existing = this.models.getModel(providerId, id);
		if (existing && !isVirtualModel(existing)) {
			throw new Error(`Virtual model ${providerId}/${id} conflicts with a physical model.`);
		}
		const models = this.virtualModels.get(providerId) ?? new Map<string, RegisteredVirtualModel>();
		const current = models.get(id);
		models.set(id, {
			model: createVirtualModel(definition),
			route: (request) => definition.route(request),
			owner,
			extensionPath,
			replaced: current ? registrationsWithout(current, owner) : [],
		});
		this.virtualModels.set(providerId, models);
		if (!this.recomposeProvider(providerId) && !this.snapshot.configuredProviders.has(providerId)) {
			// A provider of only virtual models needs no credentials. Mark it configured now: session
			// restore checks auth before the refresh below lands.
			const auth = new Map(this.snapshot.auth).set(providerId, { type: "api_key", source: "virtual" });
			const configuredProviders = new Set(this.snapshot.configuredProviders).add(providerId);
			this.snapshot = { ...this.snapshot, auth, configuredProviders };
		}
		this.updateModelSnapshot();
		this.refreshAfterChange();
	}

	unregisterVirtualModel(providerId: string, id: string, owner?: object): void {
		const models = this.virtualModels.get(providerId);
		const current = models?.get(id);
		if (!models || !current) return;
		const isOwn = owner !== undefined && [current, ...current.replaced].some((entry) => entry.owner === owner);
		const rest = isOwn ? registrationsWithout(current, owner) : [];
		const next = rest.pop();
		if (next) models.set(id, { ...next, replaced: rest });
		else models.delete(id);
		if (models.size === 0) this.virtualModels.delete(providerId);
		this.recomposeProvider(providerId);
		this.updateModelSnapshot();
		this.refreshAfterChange();
	}

	/**
	 * An owner of virtual models has ended: the registrations of the other owners come back. A model nobody else
	 * registered stays listed until it is registered again, as on a reload.
	 */
	releaseVirtualModels(owner: object): void {
		let changed = false;
		for (const [providerId, models] of this.virtualModels) {
			for (const [id, current] of models) {
				if (current.owner !== owner) {
					current.replaced = current.replaced.filter((entry) => entry.owner !== owner);
					continue;
				}
				const next = current.replaced.pop();
				if (!next) {
					current.released = true;
					continue;
				}
				models.set(id, { ...next, replaced: current.replaced });
				this.recomposeProvider(providerId);
				changed = true;
			}
		}
		if (!changed) return;
		this.updateModelSnapshot();
		this.refreshAfterChange();
	}

	/**
	 * Ask a virtual model's router for the model and thinking level of one request. The router must
	 * return a physical catalog model whose provider has credentials; the thinking level is clamped
	 * to that model. Throws when routing fails.
	 *
	 * `previous` reports the latest successful response in `messages`. A retry passes the failed
	 * response as `options.failed`; `messages` no longer contains it. `options.state` is the router
	 * state stored by the caller, which also stores the returned state.
	 */
	async resolveModel(
		model: Model<Api>,
		messages: readonly Message[],
		options: {
			reason: ModelRouteReason;
			thinkingLevel: ModelThinkingLevel;
			signal?: AbortSignal;
			failed?: AssistantMessage;
			state?: unknown;
		},
	): Promise<ModelRoute> {
		const name = `Virtual model ${model.provider}/${model.id}`;
		const virtual = this.virtualModels.get(model.provider)?.get(model.id);
		if (!virtual) throw new Error(`${name} is not registered.`);
		const { failed, ...request } = options;
		const latest = findLatestResponse(messages);
		const previousModel = latest && this.getPhysicalModel(latest.provider, latest.model);
		// A failed routing attempt names the virtual model; there is no physical request to report.
		const failedModel = failed && this.getPhysicalModel(failed.provider, failed.model);
		const route = await virtual.route({
			...request,
			model,
			previous: previousModel && { model: previousModel, thinkingLevel: latest?.thinkingLevel },
			failed: failedModel && failed && { model: failedModel, thinkingLevel: failed.thinkingLevel, message: failed },
			messages,
		});
		const target = this.getPhysicalModel(route.model.provider, route.model.id);
		const routed = `${name} routed to ${route.model.provider}/${route.model.id}`;
		if (!target) throw new Error(`${routed}, which is not a physical model.`);
		if (!this.hasConfiguredAuth(target.provider)) throw new Error(`${routed}, which has no credentials.`);
		return { model: target, thinkingLevel: clampThinkingLevel(target, route.thinkingLevel), state: route.state };
	}

	/** A catalog chat model that is not virtual. */
	getPhysicalModel(providerId: string, modelId: string): Model<Api> | undefined {
		const model = this.models.getModel(providerId, modelId);
		return model && !isVirtualModel(model) ? model : undefined;
	}
}
