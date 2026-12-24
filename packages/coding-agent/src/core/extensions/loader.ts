/**
 * Extension loader - loads TypeScript extension modules using jiti.
 *
 */

import * as fs from "node:fs";
import { createRequire, enableCompileCache } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { Provider } from "@earendil-works/pi-ai";
import { mcpNamespace } from "@earendil-works/pi-mcp";
import { type KeyId, ttiTrace } from "@earendil-works/pi-tui";
import type { createJiti } from "jiti";
import { CONFIG_DIR_NAME, getAgentDir, isBunBinary, isBundledNode } from "../../config.ts";
import { isHerdrPiIntegration } from "../../extensions/herdr/integration-file.ts";
import { PIBOLT } from "../../pi-bolt.ts";
import { canonicalizePath, readDirentsByName, resolvePath } from "../../utils/paths.ts";
import { createEventBus, type EventBus } from "../event-bus.ts";
import type { ExecOptions } from "../exec.ts";
import { execCommand } from "../exec.ts";
import { type McpServerConfig, McpServerRegistry, validateMcpServerConfig } from "../mcp-servers.ts";
import {
	MOBILE_VIEW_ICONS,
	MOBILE_VIEW_ID_PATTERN,
	type MobilePageDefinition,
	type MobileTileDefinition,
} from "../mobile-ui/types.ts";
import { type MessagesDeclaration, readPiManifest } from "../pi-manifest.ts";
import {
	BUILTIN_PATH_PREFIX,
	createSyntheticSourceInfo,
	getResourcePathKey,
	getSyntheticPathSource,
	isSyntheticPath,
} from "../source-info.ts";
import { time } from "../timings.ts";
import type { ModelRouteRequest, VirtualModelDefinition } from "../virtual-models.ts";
import { clearCompiledExtensionStatCache, compiledExtensionFor, firstLineOf } from "./compiled.ts";
import { PI_MODULE_NAMES, PI_PACKAGE_NAMES, provideModulesToFiles } from "./compiled-modules.ts";
import { extensionDisplayName, withJitHint } from "./jit-hint.ts";
import { loadJitiBunLoader } from "./jiti-bun-loader.lazy.ts";
import { MessageCheck } from "./message-check.ts";
import type {
	EntryRenderer,
	Extension,
	ExtensionAPI,
	ExtensionCapabilities,
	ExtensionContext,
	ExtensionFactory,
	ExtensionRuntime,
	ExtensionVirtualModel,
	LoadExtensionsResult,
	MarkdownMessageType,
	MarkdownTransformer,
	MarkdownTransformerOptions,
	MessageRenderer,
	PendingNamespace,
	ProviderConfig,
	RegisteredCommand,
	ToolDefinition,
	ToolNamespace,
	ToolRendererResolver,
	UsageRecord,
} from "./types.ts";

const require = createRequire(import.meta.url);

const isNodeSeaBinary =
	("sea" in process.features && process.features.sea === true) ||
	process.getBuiltinModule("node:sea")?.isSea() === true;
const isTypeScriptSourceRuntime = !isBunBinary && path.extname(fileURLToPath(import.meta.url)) === ".ts";
const usesEmbeddedModules = isBunBinary || isNodeSeaBinary || isBundledNode;

let createJitiPromise: Promise<typeof createJiti> | undefined;

function getCreateJiti(): Promise<typeof createJiti> {
	// (A compiled Bun binary evaluates jiti's embedded Babel only when jiti has a file to transform: jiti-bun-loader.ts.)
	createJitiPromise ??= (
		isBunBinary
			? loadJitiBunLoader()
			: usesEmbeddedModules
				? import("./jiti-static-loader.ts")
				: import("./jiti-loader.ts")
	).then((module) => module.createJiti);
	return createJitiPromise;
}

let virtualModulesPromise: Promise<Record<string, unknown>> | undefined;

function getVirtualModules(): Promise<Record<string, unknown>> {
	virtualModulesPromise ??= import("./virtual-modules.ts").then((module) =>
		PIBOLT && !PIBOLT.jit ? withoutJitOnlyPackages(module.VIRTUAL_MODULES) : module.VIRTUAL_MODULES,
	);
	return virtualModulesPromise;
}

/**
 * Packages that work only through bun:ffi and that their extensions have a Node.js alternative for. Pi-Bolt's build without the
 * JIT makes no machine code at run time, and bun:ffi's calls into native code are made at run time. There, importing one of
 * these fails, so that the extension takes its alternative: pi-fff, which tries @ff-labs/fff-bun first, then uses
 * @ff-labs/fff-node (the same native library, through ffi-rs, a Node-API module).
 */
export const JIT_ONLY_PACKAGES = ["@ff-labs/fff-bun"];

function withoutJitOnlyPackages(modules: Record<string, unknown>): Record<string, unknown> {
	const result = Object.assign(Object.create(null) as Record<string, unknown>, modules);
	for (const name of JIT_ONLY_PACKAGES) {
		Reflect.defineProperty(result, name, {
			enumerable: false,
			configurable: true,
			get() {
				throw new Error(
					`${name} needs the JIT (bun:ffi), which this build of Pi-Bolt does not have: install the -jit build`,
				);
			},
		});
	}
	return result;
}

/**
 * Get aliases for jiti (used in built Node.js mode).
 * In compiled binary mode, virtualModules is used instead.
 */
let _aliases: Record<string, string> | null = null;

function getAliases(): Record<string, string> {
	if (_aliases) return _aliases;

	const __dirname = path.dirname(fileURLToPath(import.meta.url));
	const packageIndex = path.resolve(__dirname, "../..", "index.js");

	const typeboxEntry = require.resolve("typebox");
	const typeboxCompileEntry = require.resolve("typebox/compile");
	const typeboxValueEntry = require.resolve("typebox/value");

	const packagesRoot = path.resolve(__dirname, "../../../../");
	const resolveWorkspaceOrImport = (workspaceRelativePath: string, specifier: string): string => {
		const workspacePath = path.join(packagesRoot, workspaceRelativePath);
		if (fs.existsSync(workspacePath)) {
			return workspacePath;
		}
		return fileURLToPath(import.meta.resolve(specifier));
	};

	const piCodingAgentEntry = packageIndex;
	const piAgentCoreEntry = resolveWorkspaceOrImport("agent/dist/index.js", "@earendil-works/pi-agent-core");
	const piTuiEntry = resolveWorkspaceOrImport("tui/dist/index.js", "@earendil-works/pi-tui");
	// Extensions resolve the pi-ai root to the extension view: the compat
	// entrypoint (a strict superset of the core entrypoint) plus TypeBox's Type,
	// Static and TSchema, so extensions using the old global API and pi-ai's
	// former TypeBox re-exports keep working.
	const piAiCompatEntry = path.resolve(__dirname, "pi-ai-extension-view.js");
	const piAiModelsEntry = resolveWorkspaceOrImport("ai/dist/models.js", "@earendil-works/pi-ai/models");
	const piAiOauthEntry = resolveWorkspaceOrImport("ai/dist/oauth.js", "@earendil-works/pi-ai/oauth");
	const piAiProvidersEntry = resolveWorkspaceOrImport(
		"ai/dist/providers/all.js",
		"@earendil-works/pi-ai/providers/all",
	);

	_aliases = {
		"@earendil-works/pi-coding-agent": piCodingAgentEntry,
		"@earendil-works/pi-agent-core": piAgentCoreEntry,
		"@earendil-works/pi-tui": piTuiEntry,
		"@earendil-works/pi-ai/providers/all": piAiProvidersEntry,
		"@earendil-works/pi-ai/compat": piAiCompatEntry,
		"@earendil-works/pi-ai/models": piAiModelsEntry,
		"@earendil-works/pi-ai/oauth": piAiOauthEntry,
		"@earendil-works/pi-ai": piAiCompatEntry,
		"@mariozechner/pi-coding-agent": piCodingAgentEntry,
		"@mariozechner/pi-agent-core": piAgentCoreEntry,
		"@mariozechner/pi-tui": piTuiEntry,
		"@mariozechner/pi-ai/providers/all": piAiProvidersEntry,
		"@mariozechner/pi-ai/compat": piAiCompatEntry,
		"@mariozechner/pi-ai/models": piAiModelsEntry,
		"@mariozechner/pi-ai/oauth": piAiOauthEntry,
		"@mariozechner/pi-ai": piAiCompatEntry,
		typebox: typeboxEntry,
		"typebox/compile": typeboxCompileEntry,
		"typebox/value": typeboxValueEntry,
		"@sinclair/typebox": typeboxEntry,
		"@sinclair/typebox/compile": typeboxCompileEntry,
		"@sinclair/typebox/value": typeboxValueEntry,
	};

	return _aliases;
}

type HandlerFn = (...args: unknown[]) => Promise<unknown>;

const MAX_EXTENSION_CACHE_CWDS = 64;
let extensionCacheGeneration = 0;
const extensionCacheByCwd = new Map<string, Map<string, ExtensionModule>>();
const inFlightExtensionLoads = new Map<string, Promise<ExtensionModule | undefined>>();

/** The `pi.messages` declaration of a package.json, and its path. */
type PackageMessages = { packageJsonPath: string; declaration: MessagesDeclaration | undefined };

/** An extension's factory, with what its package declared when its module was loaded: an update changes both. */
interface ExtensionModule {
	factory: ExtensionFactory;
	messages: PackageMessages | undefined;
}

interface ExtensionCacheToken {
	cwd: string;
	generation: number;
}

export function clearExtensionCache(): void {
	extensionCacheByCwd.clear();
	inFlightExtensionLoads.clear();
	packageMessagesDeclCache.clear();
	clearCompiledExtensionStatCache();
	extensionCacheGeneration++;
	cachedJitiKey = undefined;
	cachedJitiInstance = undefined;
}

function useExtensionCacheCwd(cwd: string): ExtensionCacheToken {
	const resolvedCwd = resolvePath(cwd);
	return { cwd: resolvedCwd, generation: extensionCacheGeneration };
}

function getExtensionCacheForCwd(cwd: string): Map<string, ExtensionModule> {
	let map = extensionCacheByCwd.get(cwd);
	if (map) {
		extensionCacheByCwd.delete(cwd);
		extensionCacheByCwd.set(cwd, map);
		return map;
	}
	map = new Map();
	if (extensionCacheByCwd.size >= MAX_EXTENSION_CACHE_CWDS) {
		const oldest = extensionCacheByCwd.keys().next().value;
		if (oldest !== undefined) extensionCacheByCwd.delete(oldest);
	}
	extensionCacheByCwd.set(cwd, map);
	return map;
}

/**
 * Create a runtime with throwing stubs for action methods.
 * Runner.bindCore() replaces these with real implementations.
 */
export function createExtensionRuntime(): ExtensionRuntime {
	const notInitialized = () => {
		throw new Error("Extension runtime not initialized. Action methods cannot be called during extension loading.");
	};
	const state: { staleMessage?: string } = {};
	const eventBusUnsubscribers = new Set<() => void>();
	const assertActive = () => {
		if (state.staleMessage) {
			throw new Error(state.staleMessage);
		}
	};

	const runtime: ExtensionRuntime = {
		handlersVersion: 0,
		sendMessage: notInitialized,
		sendUserMessage: notInitialized,
		appendEntry: notInitialized,
		appendUsage: notInitialized,
		setSessionName: notInitialized,
		getSessionName: notInitialized,
		setLabel: notInitialized,
		getActiveTools: notInitialized,
		getAllTools: notInitialized,
		getSettings: notInitialized,
		setActiveTools: notInitialized,
		// registerTool() is valid during extension load; refresh is only needed post-bind.
		refreshTools: () => {},
		getCommands: notInitialized,
		setModel: () => Promise.reject(new Error("Extension runtime not initialized")),
		getThinkingLevel: notInitialized,
		setThinkingLevel: notInitialized,
		flagValues: new Map(),
		explicitFlags: new Set(),
		pendingProviderRegistrations: [],
		pendingNativeProviderRegistrations: [],
		mcpServers: new McpServerRegistry(),
		pendingNamespaces: new Map(),
		pendingVirtualModelRegistrations: [],
		createContext: notInitialized,
		assertActive,
		invalidate: (message) => {
			if (state.staleMessage) return;
			const staleMessage =
				message ??
				"This extension ctx is stale after session replacement or reload. Do not use a captured pi or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload(). For newSession, fork, and switchSession, move post-replacement work into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload().";
			state.staleMessage = staleMessage;
			for (const unsubscribe of eventBusUnsubscribers) unsubscribe();
			eventBusUnsubscribers.clear();
			// Release closures bound to the disposed AgentSession so retained `pi` handles cannot pin session graphs.
			const throwStale = () => {
				throw new Error(staleMessage);
			};
			runtime.sendMessage = throwStale;
			runtime.sendUserMessage = throwStale;
			runtime.appendEntry = throwStale;
			runtime.appendUsage = throwStale;
			runtime.setSessionName = throwStale;
			runtime.getSessionName = throwStale;
			runtime.setLabel = throwStale;
			runtime.getActiveTools = throwStale;
			runtime.getAllTools = throwStale;
			runtime.getSettings = throwStale;
			runtime.setActiveTools = throwStale;
			runtime.refreshTools = () => {};
			runtime.getCommands = throwStale;
			runtime.setModel = () => Promise.reject(new Error(staleMessage));
			runtime.getThinkingLevel = throwStale;
			runtime.setThinkingLevel = throwStale;
			runtime.createContext = throwStale;
			runtime.reportError = () => {};
			runtime.registerProvider = throwStale;
			runtime.registerNativeProvider = throwStale;
			runtime.unregisterProvider = throwStale;
			runtime.registerVirtualModel = throwStale;
			runtime.unregisterVirtualModel = throwStale;
			runtime.mcpServers.setChangeListener(undefined);
		},
		trackEventBusSubscription: (unsubscribe) => {
			let active = true;
			const trackedUnsubscribe = () => {
				if (!active) return;
				active = false;
				eventBusUnsubscribers.delete(trackedUnsubscribe);
				unsubscribe();
			};
			eventBusUnsubscribers.add(trackedUnsubscribe);
			return trackedUnsubscribe;
		},
		// Nothing can show an error yet. The runner replaces this when it is created.
		reportError: () => {},
		// Pre-bind: queue registrations so bindCore() can flush them once the
		// model registry is available. bindCore() replaces both with direct calls.
		registerProvider: (name, config, extensionPath = "<unknown>") => {
			runtime.pendingProviderRegistrations.push({ name, config, extensionPath });
		},
		registerNativeProvider: (provider, extensionPath = "<unknown>") => {
			runtime.pendingNativeProviderRegistrations.push({ provider, extensionPath });
		},
		unregisterProvider: (name) => {
			runtime.pendingProviderRegistrations = runtime.pendingProviderRegistrations.filter((r) => r.name !== name);
			runtime.pendingNativeProviderRegistrations = runtime.pendingNativeProviderRegistrations.filter(
				(r) => r.provider.id !== name,
			);
		},
		registerVirtualModel: (definition, extensionPath = "<unknown>") => {
			runtime.pendingVirtualModelRegistrations.push({ definition, extensionPath });
		},
		unregisterVirtualModel: (provider, id) => {
			runtime.pendingVirtualModelRegistrations = runtime.pendingVirtualModelRegistrations.filter(
				({ definition }) => definition.provider !== provider || definition.id !== id,
			);
		},
		messageCheck: process.env.PI_CHECK_MESSAGES === "1" ? new MessageCheck() : undefined,
	};

	return runtime;
}

/**
 * Create the ExtensionAPI for an extension.
 * Registration methods write to the extension object.
 * Action methods delegate to the shared runtime.
 */
const DEFAULT_MARKDOWN_MESSAGE_TYPES: readonly MarkdownMessageType[] = ["user", "assistant", "assistant-thinking"];

function createExtensionAPI(
	extension: Extension,
	runtime: ExtensionRuntime,
	cwd: string,
	eventBus: EventBus,
): { api: ExtensionAPI; commit: () => () => void; discard: () => void; warnings: string[] } {
	const pendingFlagValues = new Map<string, boolean | string>();
	const warnings: string[] = [];
	const pendingRuntimeChanges: Array<() => void> = [];
	const loadingUnsubscribers: Array<() => void> = [];
	let state: "loading" | "active" | "failed" = "loading";
	const assertActive = () => {
		if (state === "failed") {
			throw new Error(`Extension "${extension.path}" failed to load and its API is no longer active.`);
		}
		runtime.assertActive();
	};
	const applyRuntimeChange = (change: () => void) => {
		if (state === "loading") pendingRuntimeChanges.push(change);
		else change();
	};
	const clearPending = () => {
		pendingFlagValues.clear();
		pendingRuntimeChanges.length = 0;
		loadingUnsubscribers.length = 0;
	};

	const api = {
		// Registration methods - write to extension
		on(event: string, handler: HandlerFn): () => void {
			assertActive();
			const registeredHandler: HandlerFn = (ev, ctx) => handler(ev, ctx);
			const list = extension.handlers.get(event) ?? [];
			list.push(registeredHandler);
			extension.handlers.set(event, list);
			runtime.handlersVersion++;

			return () => {
				const handlers = extension.handlers.get(event);
				if (!handlers) return;
				const handlerIndex = handlers.indexOf(registeredHandler);
				if (handlerIndex === -1) return;
				handlers.splice(handlerIndex, 1);
				if (handlers.length === 0) extension.handlers.delete(event);
				runtime.handlersVersion++;
			};
		},

		registerTool(tool: ToolDefinition): void {
			assertActive();
			if (typeof tool.parameters !== "object" || tool.parameters === null || Array.isArray(tool.parameters)) {
				throw new Error(
					`Tool "${tool.name}" registered by extension "${extension.path}" must define an object parameter schema.`,
				);
			}
			extension.tools.set(tool.name, {
				definition: tool,
				sourceInfo: extension.sourceInfo,
			});
			runtime.refreshTools();
		},

		registerCommand(name: string, options: Omit<RegisteredCommand, "name" | "sourceInfo">): void {
			assertActive();
			if (typeof name !== "string" || name.length === 0) {
				throw new Error(
					`Command registered by extension "${extension.path}" must have a non-empty string name. Use pi.registerCommand("name", { description, handler }).`,
				);
			}
			if (typeof options?.handler !== "function") {
				throw new Error(`Command "/${name}" registered by extension "${extension.path}" must define handler().`);
			}
			extension.commands.set(name, {
				name,
				sourceInfo: extension.sourceInfo,
				...options,
			});
		},

		registerPage(key: string, page: MobilePageDefinition<ExtensionContext>): void {
			assertActive();
			registerPage(extension, key, "page", page);
		},

		registerTile(key: string, tile: MobileTileDefinition<ExtensionContext>): void {
			assertActive();
			registerPage(extension, key, "tile", tile);
		},

		registerShortcut(
			shortcut: KeyId,
			options: {
				description?: string;
				handler: (ctx: import("./types.ts").ExtensionContext) => Promise<void> | void;
			},
		): void {
			assertActive();
			extension.shortcuts.set(shortcut, { shortcut, extensionPath: extension.path, ...options });
		},

		registerFlag(
			name: string,
			options: { description?: string; type: "boolean" | "string"; default?: boolean | string },
		): void {
			assertActive();
			if (options.default !== undefined && typeof options.default !== options.type) {
				throw new Error(
					`Invalid default for flag "${name}": expected ${options.type}, got ${typeof options.default}`,
				);
			}
			extension.flags.set(name, { name, extensionPath: extension.path, ...options });
			if (options.default !== undefined && !runtime.flagValues.has(name)) {
				if (state === "loading") {
					if (!pendingFlagValues.has(name)) pendingFlagValues.set(name, options.default);
				} else {
					runtime.flagValues.set(name, options.default);
				}
			}
		},

		registerMessageRenderer<T>(customType: string, renderer: MessageRenderer<T>): void {
			assertActive();
			extension.messageRenderers.set(customType, renderer as MessageRenderer);
		},

		registerMarkdownTransformer(transformer: MarkdownTransformer, options?: MarkdownTransformerOptions): void {
			assertActive();
			extension.markdownTransformer = {
				transformer,
				messageTypes: new Set(options?.messageTypes ?? DEFAULT_MARKDOWN_MESSAGE_TYPES),
			};
		},

		registerEntryRenderer<T>(customType: string, renderer: EntryRenderer<T>): void {
			assertActive();
			extension.entryRenderers ??= new Map();
			extension.entryRenderers.set(customType, renderer as EntryRenderer);
		},

		registerToolRenderer(resolver: ToolRendererResolver): void {
			assertActive();
			extension.toolRenderers ??= [];
			extension.toolRenderers.push(resolver);
		},

		registerCapabilities(capabilities: ExtensionCapabilities): void {
			assertActive();
			if (state !== "loading") {
				throw new Error(
					`Extension "${extension.path}" called registerCapabilities() after its factory returned; declare capabilities while the factory runs.`,
				);
			}
			// Extensions are JavaScript: their arguments are checked like wire input.
			const declared: unknown = capabilities;
			if (typeof declared !== "object" || declared === null) {
				throw new Error(`registerCapabilities() of extension "${extension.path}" needs an object.`);
			}
			for (const [name, value] of Object.entries(declared)) {
				if (name !== "messagesReadOnly") {
					warnings.push(`registerCapabilities(): unknown capability "${name}", ignored`);
					continue;
				}
				if (typeof value !== "boolean") {
					throw new Error(
						`registerCapabilities() of extension "${extension.path}": messagesReadOnly must be true or false.`,
					);
				}
				extension.messagesReadOnly = value;
			}
		},

		// Flag access - checks extension registered it, reads from runtime
		getFlag(name: string): boolean | string | undefined {
			assertActive();
			if (!extension.flags.has(name)) return undefined;
			return runtime.flagValues.has(name) ? runtime.flagValues.get(name) : pendingFlagValues.get(name);
		},

		// Action methods - delegate to shared runtime
		sendMessage(message, options): void {
			assertActive();
			runtime.sendMessage(message, options);
		},

		sendUserMessage(content, options): void {
			assertActive();
			runtime.sendUserMessage(content, options);
		},

		appendEntry(customType: string, data?: unknown): void {
			assertActive();
			runtime.appendEntry(customType, data);
		},

		appendUsage(record: UsageRecord): void {
			assertActive();
			runtime.appendUsage(record);
		},

		setSessionName(name: string): void {
			assertActive();
			runtime.setSessionName(name);
		},

		getSessionName(): string | undefined {
			assertActive();
			return runtime.getSessionName();
		},

		setLabel(entryId: string, label: string | undefined): void {
			assertActive();
			runtime.setLabel(entryId, label);
		},

		exec(command: string, args: string[], options?: ExecOptions) {
			assertActive();
			return execCommand(command, args, options?.cwd ?? cwd, options);
		},

		getActiveTools(): string[] {
			assertActive();
			return runtime.getActiveTools();
		},

		getAllTools() {
			assertActive();
			return runtime.getAllTools();
		},

		registerPendingNamespace(namespace: ToolNamespace, ready: Promise<unknown>) {
			assertActive();
			const entry: PendingNamespace = { namespace, ready: ready.then(() => undefined) };
			runtime.pendingNamespaces.set(namespace.name, entry);
			// A later declaration of the name replaced this one; its end is the later one's. Readers see a failure.
			const end = () => {
				if (runtime.pendingNamespaces.get(namespace.name) === entry)
					runtime.pendingNamespaces.delete(namespace.name);
			};
			entry.ready.then(end, end);
			// (One of an extension that then fails to load goes with it.)
			if (state === "loading") loadingUnsubscribers.push(end);
		},

		getPendingNamespaces() {
			assertActive();
			return [...runtime.pendingNamespaces.values()];
		},

		getSettings() {
			assertActive();
			return runtime.getSettings();
		},

		setActiveTools(toolNames: string[]): void {
			assertActive();
			runtime.setActiveTools(toolNames);
		},

		getCommands() {
			assertActive();
			return runtime.getCommands();
		},

		setModel(model) {
			assertActive();
			return runtime.setModel(model);
		},

		getThinkingLevel() {
			assertActive();
			return runtime.getThinkingLevel();
		},

		setThinkingLevel(level) {
			assertActive();
			runtime.setThinkingLevel(level);
		},

		registerProvider(providerOrName: Provider | string, config?: ProviderConfig) {
			assertActive();
			if (typeof providerOrName === "string") {
				if (!config) throw new Error("Provider config is required when registering by name");
				applyRuntimeChange(() => runtime.registerProvider(providerOrName, config, extension.path));
				return;
			}
			applyRuntimeChange(() => runtime.registerNativeProvider(providerOrName, extension.path));
		},

		unregisterProvider(name: string) {
			assertActive();
			applyRuntimeChange(() => runtime.unregisterProvider(name, extension.path));
		},

		registerMcpServer(name: string, config: McpServerConfig) {
			assertActive();
			const validated = validateMcpServerConfig(name, config);
			if (typeof validated === "string") {
				throw new Error(`Invalid MCP server registered by extension "${extension.path}": ${validated}`);
			}
			const owner = runtime.mcpServers.get(name)?.extensionPath;
			if (owner !== undefined && owner !== extension.path) {
				throw new Error(`MCP server "${name}" is already registered by extension "${owner}"`);
			}
			// Names that differ only in `-` and `_` would share a namespace.
			const clash = runtime.mcpServers
				.list()
				.find((server) => server.name !== name && mcpNamespace(server.name) === mcpNamespace(name));
			if (clash) throw new Error(`MCP server "${name}" conflicts with registered server "${clash.name}"`);
			const server = { name, config: structuredClone(validated), extensionPath: extension.path };
			applyRuntimeChange(() => runtime.mcpServers.register(server));
		},

		unregisterMcpServer(name: string) {
			assertActive();
			applyRuntimeChange(() => runtime.mcpServers.unregister(name, extension.path));
		},

		getMcpServers() {
			assertActive();
			return runtime.mcpServers.list();
		},

		registerVirtualModel<TState>(model: ExtensionVirtualModel<TState>) {
			assertActive();
			// Routing runs after the runner binds, so the context is created per request. The state
			// comes from the session branch that this router wrote.
			const definition: VirtualModelDefinition = {
				...model,
				route: (request) => model.route(request as ModelRouteRequest<TState>, runtime.createContext()),
			};
			applyRuntimeChange(() => runtime.registerVirtualModel(definition, extension.path));
		},

		unregisterVirtualModel(provider: string, id: string) {
			assertActive();
			applyRuntimeChange(() => runtime.unregisterVirtualModel(provider, id));
		},

		events: {
			emit(channel, data) {
				assertActive();
				eventBus.emit(channel, data);
			},
			on(channel, handler) {
				assertActive();
				// Report a throwing handler like other extension errors. The event bus would print it with
				// console.error, which draws over the interactive TUI (#11264).
				const reportingHandler = async (data: unknown) => {
					try {
						await handler(data);
					} catch (error) {
						runtime.reportError({
							extensionPath: extension.path,
							event: `events:${channel}`,
							error: error instanceof Error ? error.message : String(error),
							stack: error instanceof Error ? error.stack : undefined,
						});
					}
				};
				const unsubscribe = runtime.trackEventBusSubscription(eventBus.on(channel, reportingHandler));
				if (state === "loading") loadingUnsubscribers.push(unsubscribe);
				return unsubscribe;
			},
		},
	} as ExtensionAPI;

	return {
		api,
		warnings,
		commit: () => {
			runtime.assertActive();
			const defaults: string[] = [];
			for (const [name, value] of pendingFlagValues) {
				if (runtime.flagValues.has(name)) continue;
				runtime.flagValues.set(name, value);
				defaults.push(name);
			}
			for (const apply of pendingRuntimeChanges) apply();
			state = "active";
			const unsubscribers = [...loadingUnsubscribers];
			clearPending();
			return () => {
				for (const unsubscribe of unsubscribers) unsubscribe();
				for (const name of defaults) runtime.flagValues.delete(name);
				for (const { name } of runtime.mcpServers.list()) runtime.mcpServers.unregister(name, extension.path);
			};
		},
		discard: () => {
			if (state !== "loading") return;
			state = "failed";
			for (const unsubscribe of loadingUnsubscribers) unsubscribe();
			clearPending();
		},
	};
}

function isCurrentCacheToken(cacheToken: ExtensionCacheToken | undefined): cacheToken is ExtensionCacheToken {
	return cacheToken !== undefined && extensionCacheGeneration === cacheToken.generation;
}

/**
 * Where jiti keeps what it makes of an extension's TypeScript. Its own choice is a directory of the system's temporary
 * directory, which is emptied when the machine restarts (every extension is then transformed again on the first start,
 * seconds for a large one) and which other users of the machine can write to. A directory of the agent's own is neither.
 * jiti takes a file from it only when it was made of the source as it is now. JITI_FS_CACHE and JITI_CACHE still say
 * whether there is a cache at all.
 */
function extensionTransformCache(): { fsCache?: string } {
	if (process.env.JITI_FS_CACHE !== undefined || process.env.JITI_CACHE !== undefined) {
		return {};
	}
	return { fsCache: path.join(getAgentDir(), "cache", "jiti") };
}

/**
 * Pi-Bolt: the bytecode the runtime makes of the files extensions load from disk (their bundles, required or imported as they
 * are), kept in the agent's cache under the stamp of the engine that made it, so that later starts do not parse them again.
 * The runtime makes it when the process ends and takes an entry only for the same file text and the same bytecode version;
 * anything else is compiled from source. NODE_DISABLE_COMPILE_CACHE turns it off.
 *
 * Only while the executable runs without its compiled code (BUN_AOT=0). With it, the engine finds a module's compiled code by
 * the offset of its bytecode, and an entry of this cache has offset 0, that of one of Pi's own modules: a worker thread that
 * loads a file with an entry gets that module's source in place of the file's, and a CommonJS file then fails with "import.meta
 * is only valid inside modules" (#396).
 */
export function extensionBytecodeCacheDirectory(
	env: NodeJS.ProcessEnv,
	bunBinary: boolean,
	build: { runtimeStamp?: string } | undefined,
	agentDir: string,
): string | undefined {
	if (!bunBinary || !build?.runtimeStamp || env.BUN_AOT !== "0") return undefined;
	return path.join(agentDir, "cache", "bytecode", build.runtimeStamp);
}

let extensionBytecodeCacheEnabled = false;
function enableExtensionBytecodeCache(): void {
	if (extensionBytecodeCacheEnabled) return;
	extensionBytecodeCacheEnabled = true;
	const directory = extensionBytecodeCacheDirectory(process.env, isBunBinary, PIBOLT, getAgentDir());
	if (directory) enableCompileCache(directory);
}

let cachedJitiKey: string | undefined;
let cachedJitiInstance: ReturnType<Awaited<ReturnType<typeof getCreateJiti>>> | undefined;

async function loadExtensionModule(extensionPath: string, cacheToken?: ExtensionCacheToken) {
	if (isCurrentCacheToken(cacheToken)) {
		const cached = extensionCacheByCwd.get(cacheToken.cwd)?.get(extensionPath);
		if (cached) {
			return cached;
		}
		const inFlightKey = `${cacheToken.generation}\u0000${cacheToken.cwd}\u0000${extensionPath}`;
		const existing = inFlightExtensionLoads.get(inFlightKey);
		if (existing) {
			return existing;
		}
		const pending = loadExtensionModuleUncached(extensionPath, cacheToken).finally(() => {
			if (inFlightExtensionLoads.get(inFlightKey) === pending) {
				inFlightExtensionLoads.delete(inFlightKey);
			}
		});
		inFlightExtensionLoads.set(inFlightKey, pending);
		return pending;
	}
	return loadExtensionModuleUncached(extensionPath, cacheToken);
}

async function loadExtensionModuleUncached(
	extensionPath: string,
	cacheToken?: ExtensionCacheToken,
): Promise<ExtensionModule | undefined> {
	const messages = readPackageMessages(extensionPath);
	enableExtensionBytecodeCache();
	const createJitiImpl = await getCreateJiti();
	// Compiled binaries and the bundled Node distribution use embedded modules.
	// Source TypeScript reuses host modules and root tsconfig paths. Unbundled
	// Node builds use dist aliases and do not need the bundled virtual modules.
	const transformCache = extensionTransformCache();
	const jitiKey = transformCache.fsCache ?? "";
	if (isBunBinary) {
		// Pi-Bolt (#331): what jiti hands to the runtime as it is (an ES module imported, a CommonJS module required), in
		// node_modules or not, gets Pi's own packages, not a copy installed beside the extension (compiled-modules.ts).
		const providedNames = PIBOLT && !PIBOLT.jit ? [...PI_PACKAGE_NAMES, ...JIT_ONLY_PACKAGES] : PI_PACKAGE_NAMES;
		provideModulesToFiles(providedNames, getVirtualModules, await getVirtualModules());
	}
	let jiti = cachedJitiKey === jitiKey ? cachedJitiInstance : undefined;
	if (!jiti) {
		const resolutionOptions = usesEmbeddedModules
			? { virtualModules: await getVirtualModules(), tryNative: false }
			: isTypeScriptSourceRuntime
				? { virtualModules: await getVirtualModules(), tsconfigPaths: true }
				: { alias: getAliases() };
		jiti = createJitiImpl(import.meta.url, {
			moduleCache: false,
			...resolutionOptions,
			...transformCache,
		});
		cachedJitiKey = jitiKey;
		cachedJitiInstance = jiti;
	}

	const module = await jiti.import(canonicalizePath(extensionPath), { default: true });
	const factory = module as ExtensionFactory;
	if (typeof factory !== "function") {
		return undefined;
	}
	const loaded: ExtensionModule = { factory, messages };
	if (isCurrentCacheToken(cacheToken)) {
		getExtensionCacheForCwd(cacheToken.cwd).set(extensionPath, loaded);
	}
	return loaded;
}

/** Checks and stores a `registerPage` / `registerTile`. */
function registerPage(
	extension: Extension,
	key: string,
	kind: "page" | "tile",
	definition: MobileTileDefinition<ExtensionContext>,
): void {
	const what = kind === "page" ? "Page" : "Tile";
	if (typeof key !== "string" || !MOBILE_VIEW_ID_PATTERN.test(key)) {
		throw new Error(
			`${what} registered by extension "${extension.path}" needs a key of 1 to 64 of A-Z a-z 0-9 _ . : -`,
		);
	}
	if (typeof definition?.title !== "string" || definition.title.trim() === "" || definition.title.length > 200) {
		throw new Error(
			`${what} "${key}" registered by extension "${extension.path}" needs a title of at most 200 characters`,
		);
	}
	if (typeof definition.open !== "function") {
		throw new Error(`${what} "${key}" registered by extension "${extension.path}" must define open()`);
	}
	if (definition.icon !== undefined && !(MOBILE_VIEW_ICONS as readonly string[]).includes(definition.icon)) {
		throw new Error(
			`${what} "${key}" registered by extension "${extension.path}": unknown icon "${definition.icon}"`,
		);
	}
	if (
		definition.description !== undefined &&
		(typeof definition.description !== "string" || definition.description.length > 200)
	) {
		throw new Error(
			`${what} "${key}" registered by extension "${extension.path}": description: at most 200 characters`,
		);
	}
	const page = (definition as { page?: unknown }).page;
	if (kind === "tile" && page !== undefined && (typeof page !== "string" || !MOBILE_VIEW_ID_PATTERN.test(page))) {
		throw new Error(`Tile "${key}" registered by extension "${extension.path}": page: expected a page key`);
	}
	extension.pages ??= new Map();
	extension.pages.set(key, { key, kind, definition, sourceInfo: extension.sourceInfo });
}

/**
 * Create an Extension object with empty collections. Built-in extensions never change the messages they are handed.
 */
function createExtension(extensionPath: string, resolvedPath: string, messagesReadOnly: boolean): Extension {
	const source = getSyntheticPathSource(extensionPath) ?? "local";
	const baseDir = isSyntheticPath(extensionPath) ? undefined : path.dirname(resolvedPath);

	return {
		path: extensionPath,
		resolvedPath,
		sourceInfo: createSyntheticSourceInfo(extensionPath, { source, baseDir }),
		handlers: new Map(),
		tools: new Map(),
		messageRenderers: new Map(),
		entryRenderers: new Map(),
		commands: new Map(),
		flags: new Map(),
		shortcuts: new Map(),
		messagesReadOnly,
	};
}

/** What takes back each loaded extension's registrations with the runtime (withdrawExtension). */
const withdrawals = new WeakMap<Extension, () => void>();

/**
 * Takes back what `extension` registered with its runtime while it loaded, for one that turns out not to be wanted before the
 * runtime is bound (project settings turn it off): its event bus listeners, pending namespaces, MCP servers and flag
 * defaults. Its model providers stay: a session may be using one.
 */
export function withdrawExtension(extension: Extension): void {
	withdrawals.get(extension)?.();
	withdrawals.delete(extension);
}

async function initializeExtension(
	factory: ExtensionFactory,
	extensionPath: string,
	resolvedPath: string,
	cwd: string,
	eventBus: EventBus,
	runtime: ExtensionRuntime,
	messagesReadOnly: boolean,
	warnings: string[] = [],
): Promise<Extension> {
	const extension = createExtension(extensionPath, resolvedPath, messagesReadOnly);
	const load = createExtensionAPI(extension, runtime, cwd, eventBus);
	try {
		await factory(load.api);
		withdrawals.set(extension, load.commit());
	} catch (error) {
		load.discard();
		throw error;
	}
	warnings.push(...load.warnings);
	time(`${extensionPath} factory`, "extensions");
	ttiTrace("extension.ready", extensionPath);
	return extension;
}

/**
 * The `pi.messages` declaration that covers an extension file: that of the nearest package.json at or above the file's
 * directory (the file's package, as Node.js finds it), with that package.json's path.
 */
function readPackageMessages(resolvedPath: string): PackageMessages | undefined {
	let dir = path.dirname(resolvedPath);
	for (;;) {
		const packageJsonPath = path.join(dir, "package.json");
		if (fs.existsSync(packageJsonPath)) {
			return { packageJsonPath, declaration: readPiManifest(packageJsonPath)?.messages };
		}
		const parent = path.dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

/** Those of the extensions compiled in, whose factories stay the same as long as the process runs. */
const packageMessagesDeclCache = new Map<string, PackageMessages | undefined>();

function compiledPackageMessages(resolvedPath: string): PackageMessages | undefined {
	if (packageMessagesDeclCache.has(resolvedPath)) {
		return packageMessagesDeclCache.get(resolvedPath);
	}
	const result = readPackageMessages(resolvedPath);
	if (packageMessagesDeclCache.size >= 256) {
		const oldest = packageMessagesDeclCache.keys().next().value;
		if (oldest !== undefined) packageMessagesDeclCache.delete(oldest);
	}
	packageMessagesDeclCache.set(resolvedPath, result);
	return result;
}

async function loadExtension(
	extensionPath: string,
	cwd: string,
	eventBus: EventBus,
	runtime: ExtensionRuntime,
	cacheToken?: ExtensionCacheToken,
): Promise<{ extension: Extension | null; error: string | null; warnings: string[] }> {
	const resolvedPath = resolvePath(extensionPath, cwd);
	const warnings: string[] = [];
	/** Whether `messages` declares them read-only; any other value is reported. */
	const isReadOnly = (messages: PackageMessages | undefined): boolean => {
		if (messages?.declaration?.kind === "invalid") {
			warnings.push(
				`${messages.packageJsonPath}: "pi.messages" is ${messages.declaration.value}; the only value is "read-only". The extension is treated as one that may change messages.`,
			);
		}
		return messages?.declaration?.kind === "read-only";
	};

	// Pi-Bolt: an extension `pi-bolt compile` built in, while its files are as they were then (core/extensions/compiled.ts).
	const compiled = PIBOLT ? compiledExtensionFor(resolvedPath) : undefined;
	let failedCompiledIn: string | undefined;
	if (compiled && "factory" in compiled) {
		time(`${extensionPath} module import`, "extensions");
		// (What it loads from disk as it runs gets Pi's modules, as from jiti: core/extensions/compiled-modules.ts.)
		provideModulesToFiles(
			PIBOLT?.jit ? PI_MODULE_NAMES : [...PI_MODULE_NAMES, ...JIT_ONLY_PACKAGES],
			getVirtualModules,
		);
		try {
			const extension = await initializeExtension(
				compiled.factory,
				extensionPath,
				resolvedPath,
				cwd,
				eventBus,
				runtime,
				isReadOnly(compiledPackageMessages(resolvedPath)),
				warnings,
			);
			compiled.extension.loaded = true;
			return { extension, error: null, warnings };
		} catch (err) {
			// (What was reported so far is again from its files.)
			warnings.length = 0;
			// Compiled in, its module or factory threw: it is loaded from its files, as Pi loads it, and works or fails there.
			failedCompiledIn = firstLineOf(err);
		}
	}

	let module: ExtensionModule | undefined;
	try {
		module = await loadExtensionModule(resolvedPath, cacheToken);
		time(`${extensionPath} module import`, "extensions");
		ttiTrace("extension.imported", extensionPath);
		if (!module) {
			isReadOnly(readPackageMessages(resolvedPath));
			return {
				extension: null,
				error: `Extension does not export a valid factory function: ${extensionPath}`,
				warnings,
			};
		}

		const extension = await initializeExtension(
			module.factory,
			extensionPath,
			resolvedPath,
			cwd,
			eventBus,
			runtime,
			isReadOnly(module.messages),
			warnings,
		);

		if (compiled && "changed" in compiled) {
			warnings.push(
				`changed since it was compiled in, so it was loaded from its files: run \`pi-bolt compile\` to compile it in again`,
			);
			return { extension, error: null, warnings };
		}
		if (failedCompiledIn !== undefined && compiled && "extension" in compiled)
			compiled.extension.failed = failedCompiledIn;
		const failed = compiled && "failed" in compiled ? compiled.failed.failed : failedCompiledIn;
		if (failed !== undefined) {
			warnings.push(
				`it failed compiled in (${failed}), so it was loaded from its files: \`pi-bolt compile\` builds without it`,
			);
		}
		return { extension, error: null, warnings };
	} catch (err) {
		if (!module) isReadOnly(readPackageMessages(resolvedPath));
		const message = err instanceof Error ? err.message : String(err);
		return {
			extension: null,
			error: `Failed to load extension: ${withJitHint(message, () => extensionDisplayName(resolvedPath))}`,
			warnings,
		};
	}
}

/**
 * Create an Extension from an inline factory function.
 */
export async function loadExtensionFromFactory(
	factory: ExtensionFactory,
	cwd: string,
	eventBus: EventBus,
	runtime: ExtensionRuntime,
	extensionPath = "<inline>",
): Promise<Extension> {
	const resolvedCwd = resolvePath(cwd);
	return initializeExtension(
		factory,
		extensionPath,
		extensionPath,
		resolvedCwd,
		eventBus,
		runtime,
		extensionPath.startsWith(BUILTIN_PATH_PREFIX),
	);
}

/**
 * Load extensions from paths.
 */
async function loadExtensionsInternal(
	paths: string[],
	cwd: string,
	eventBus?: EventBus,
	runtime?: ExtensionRuntime,
	useCache = false,
	herdrIntegration = false,
): Promise<LoadExtensionsResult> {
	const extensions: Extension[] = [];
	const errors: Array<{ path: string; error: string }> = [];
	const warnings: Array<{ path: string; warning: string }> = [];
	const cacheToken = useCache ? useExtensionCacheCwd(cwd) : undefined;
	const resolvedCwd = cacheToken?.cwd ?? resolvePath(cwd);
	const resolvedEventBus = eventBus ?? createEventBus();
	const resolvedRuntime = runtime ?? createExtensionRuntime();

	for (const extPath of paths) {
		// Pi-Bolt's built-in Herdr extension takes the place of Herdr's Pi integration.
		if (PIBOLT && !herdrIntegration && isHerdrPiIntegration(resolvePath(extPath, resolvedCwd))) continue;
		const loaded = await loadExtension(extPath, resolvedCwd, resolvedEventBus, resolvedRuntime, cacheToken);
		const { extension, error } = loaded;
		for (const warning of loaded.warnings) warnings.push({ path: extPath, warning });

		if (error) {
			errors.push({ path: extPath, error });
			continue;
		}

		if (extension) {
			extensions.push(extension);
		}
	}

	return {
		extensions,
		errors,
		warnings,
		runtime: resolvedRuntime,
	};
}

export async function loadExtensions(
	paths: string[],
	cwd: string,
	eventBus?: EventBus,
	runtime?: ExtensionRuntime,
): Promise<LoadExtensionsResult> {
	return loadExtensionsInternal(paths, cwd, eventBus, runtime);
}

/** `herdrIntegration`: also load Herdr's Pi integration, for a session without the built-in Herdr extension. */
export async function loadExtensionsCached(
	paths: string[],
	cwd: string,
	eventBus?: EventBus,
	runtime?: ExtensionRuntime,
	herdrIntegration?: boolean,
): Promise<LoadExtensionsResult> {
	return loadExtensionsInternal(paths, cwd, eventBus, runtime, true, herdrIntegration);
}

function isExtensionFile(name: string): boolean {
	return name.endsWith(".ts") || name.endsWith(".js");
}

/**
 * Resolve extension entry points from a directory.
 *
 * Checks for:
 * 1. package.json with "pi.extensions" field -> returns declared paths
 * 2. index.ts or index.js -> returns the index file
 *
 * Returns resolved paths or null if no entry points found.
 */
function resolveExtensionEntries(dir: string): string[] | null {
	// Check for package.json with "pi" field first
	const packageJsonPath = path.join(dir, "package.json");
	if (fs.existsSync(packageJsonPath)) {
		const manifest = readPiManifest(packageJsonPath);
		if (manifest?.extensions?.length) {
			const entries: string[] = [];
			for (const extPath of manifest.extensions) {
				const resolvedExtPath = path.resolve(dir, extPath);
				if (fs.existsSync(resolvedExtPath)) {
					entries.push(resolvedExtPath);
				}
			}
			if (entries.length > 0) {
				return entries;
			}
		}
	}

	// Check for index.ts or index.js
	const indexTs = path.join(dir, "index.ts");
	const indexJs = path.join(dir, "index.js");
	if (fs.existsSync(indexTs)) {
		return [indexTs];
	}
	if (fs.existsSync(indexJs)) {
		return [indexJs];
	}

	return null;
}

/**
 * Discover extensions in a directory.
 *
 * Discovery rules:
 * 1. Direct files: `extensions/*.ts` or `*.js` → load
 * 2. Subdirectory with index: `extensions/* /index.ts` or `index.js` → load
 * 3. Subdirectory with package.json: `extensions/* /package.json` with "pi" field → load what it declares
 *
 * No recursion beyond one level. Complex packages must use package.json manifest.
 */
function discoverExtensionsInDir(dir: string): string[] {
	if (!fs.existsSync(dir)) {
		return [];
	}

	const discovered: string[] = [];

	try {
		const entries = readDirentsByName(dir);

		for (const entry of entries) {
			const entryPath = path.join(dir, entry.name);

			// 1. Direct files: *.ts or *.js
			if ((entry.isFile() || entry.isSymbolicLink()) && isExtensionFile(entry.name)) {
				discovered.push(entryPath);
				continue;
			}

			// 2 & 3. Subdirectories
			if (entry.isDirectory() || entry.isSymbolicLink()) {
				const entries = resolveExtensionEntries(entryPath);
				if (entries) {
					discovered.push(...entries);
				}
			}
		}
	} catch {
		return [];
	}

	return discovered;
}

/**
 * Discover and load extensions from standard locations.
 */
export async function discoverAndLoadExtensions(
	configuredPaths: string[],
	cwd: string,
	agentDir: string = getAgentDir(),
	eventBus?: EventBus,
): Promise<LoadExtensionsResult> {
	const resolvedCwd = resolvePath(cwd);
	const resolvedAgentDir = resolvePath(agentDir);
	const allPaths: string[] = [];
	const seen = new Set<string>();

	const addPaths = (paths: string[]) => {
		for (const p of paths) {
			const pathKey = getResourcePathKey(p);
			if (!seen.has(pathKey)) {
				seen.add(pathKey);
				allPaths.push(p);
			}
		}
	};

	// 1. Project-local extensions: cwd/${CONFIG_DIR_NAME}/extensions/
	const localExtDir = path.join(resolvedCwd, CONFIG_DIR_NAME, "extensions");
	addPaths(discoverExtensionsInDir(localExtDir));

	// 2. Global extensions: agentDir/extensions/
	const globalExtDir = path.join(resolvedAgentDir, "extensions");
	addPaths(discoverExtensionsInDir(globalExtDir));

	// 3. Explicitly configured paths
	for (const p of configuredPaths) {
		const resolved = resolvePath(p, resolvedCwd);
		if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
			// Check for package.json with pi manifest or index.ts
			const entries = resolveExtensionEntries(resolved);
			if (entries) {
				addPaths(entries);
				continue;
			}
			// No explicit entries - discover individual files in directory
			addPaths(discoverExtensionsInDir(resolved));
			continue;
		}

		addPaths([resolved]);
	}

	return loadExtensions(allPaths, resolvedCwd, eventBus);
}
