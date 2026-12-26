/**
 * Extension runner - executes extensions and manages their lifecycle.
 */

import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import {
	getCurrentSystemMessage,
	type ImageContent,
	type Model,
	type Provider,
	type ProviderHeaders,
} from "@earendil-works/pi-ai";
import type { KeyId } from "@earendil-works/pi-tui";
import { type Theme, theme } from "../../modes/interactive/theme/theme.ts";
import { PIBOLT } from "../../pi-bolt.ts";
import type { CacheWarmingAction } from "../cache-warmer.ts";
import type { ResourceDiagnostic } from "../diagnostics.ts";
import type { KeybindingsConfig } from "../keybindings.ts";
import {
	type ViewAnchor,
	type ViewChannel,
	type ViewClientEvent,
	ViewHost,
	type ViewSnapshot,
} from "../mobile-ui/host.ts";
import { MOBILE_VIEW_LIMITS, type MobileView } from "../mobile-ui/types.ts";
import { assertView } from "../mobile-ui/validate.ts";
import type { ModelRegistry } from "../model-registry.ts";
import type { ScopedModel } from "../model-resolver.ts";
import type { SessionManager } from "../session-manager.ts";
import { BUILTIN_PATH_PREFIX } from "../source-info.ts";
import {
	type BuildSystemPromptOptions,
	buildSystemPrompt,
	type NormalizedBuildSystemPromptOptions,
	normalizeBuildSystemPromptOptions,
} from "../system-prompt.ts";
import type { VirtualModelDefinition } from "../virtual-models.ts";
import { extensionDisplayName, extensionOfStack, isJitRequiredMessage, withJitHint } from "./jit-hint.ts";
import type { MessageCheck } from "./message-check.ts";
import type {
	AgentBeforeSettleEvent,
	BeforeAgentStartCustomEvent,
	BeforeAgentStartEvent,
	BeforeAgentStartEventResult,
	BeforeAgentStartUserEvent,
	BeforeProviderHeadersEvent,
	BeforeProviderRequestEvent,
	BoundaryContextPreview,
	BoundaryResult,
	CacheWarmingDecisionEvent,
	CacheWarmingDecisionEventResult,
	CompactOptions,
	ContextEvent,
	ContextEventResult,
	ContextUsage,
	ContextWithSystemEvent,
	EntryRenderer,
	ExecuteToolOptions,
	Extension,
	ExtensionActions,
	ExtensionCommandContext,
	ExtensionCommandContextActions,
	ExtensionContext,
	ExtensionContextActions,
	ExtensionError,
	ExtensionEvent,
	ExtensionFlag,
	ExtensionMode,
	ExtensionRuntime,
	ExtensionShortcut,
	ExtensionToolContext,
	ExtensionUIContext,
	ExtensionUIDialogOptions,
	ExtensionUIHost,
	InputEvent,
	InputEventResult,
	InputSource,
	LoadExtensionsResult,
	MarkdownTransformer,
	MessageEndEvent,
	MessageEndEventResult,
	MessageRenderer,
	ProjectTrustContext,
	ProjectTrustEvent,
	ProjectTrustEventResult,
	ProviderConfig,
	RegisteredCommand,
	RegisteredPage,
	RegisteredTool,
	ReplacedSessionContext,
	ResolvedCommand,
	ResourcesDiscoverEvent,
	ResourcesDiscoverResult,
	SessionBeforeCompactResult,
	SessionBeforeForkResult,
	SessionBeforeSwitchResult,
	SessionBeforeTreeResult,
	SessionBoundaryDraft,
	SessionShutdownEvent,
	ToolCallEvent,
	ToolCallEventResult,
	ToolRenderers,
	ToolResultEvent,
	ToolResultEventResult,
	TurnEndEvent,
	UIPromptKind,
	UserBashEvent,
	UserBashEventResult,
} from "./types.ts";

// Extension shortcuts compete with canonical keybinding ids from keybindings.json.
// Only editor-global shortcuts are reserved here. Picker-specific bindings are not.
const RESERVED_KEYBINDINGS_FOR_EXTENSION_CONFLICTS = [
	"app.interrupt",
	"app.clear",
	"app.exit",
	"app.suspend",
	"app.thinking.cycle",
	"app.model.cycleForward",
	"app.model.cycleBackward",
	"app.model.select",
	"app.tools.expand",
	"app.thinking.toggle",
	"app.editor.external",
	"app.message.copy",
	"app.message.followUp",
	"tui.input.submit",
	"tui.select.confirm",
	"tui.select.cancel",
	"tui.input.copy",
	"tui.editor.deleteToLineEnd",
] as const;

type BuiltInKeyBindings = Map<KeyId, { keybinding: string; restrictOverride: boolean }>;

const buildBuiltinKeybindings = (resolvedKeybindings: KeybindingsConfig): BuiltInKeyBindings => {
	const builtinKeybindings: BuiltInKeyBindings = new Map();
	for (const [keybinding, keys] of Object.entries(resolvedKeybindings)) {
		if (keys === undefined) continue;
		const keyList = Array.isArray(keys) ? keys : [keys];
		const restrictOverride = (RESERVED_KEYBINDINGS_FOR_EXTENSION_CONFLICTS as readonly string[]).includes(keybinding);
		for (const key of keyList) {
			const normalizedKey = key.toLowerCase() as KeyId;
			// If multiple actions bind the same key, the reserved action wins so extensions
			// remain blocked by reserved shortcuts regardless of iteration order.
			const existing = builtinKeybindings.get(normalizedKey);
			if (existing?.restrictOverride && !restrictOverride) continue;
			builtinKeybindings.set(normalizedKey, {
				keybinding,
				restrictOverride,
			});
		}
	}
	return builtinKeybindings;
};

function isUserBashEventResult(value: unknown): value is UserBashEventResult {
	if (typeof value !== "object" || value === null) return false;
	const candidate = value as Record<string, unknown>;
	const hasOperations = candidate.operations !== undefined;
	const hasResult = candidate.result !== undefined;
	if (hasOperations === hasResult) return false;

	if (hasOperations) {
		const operations = candidate.operations;
		if (typeof operations !== "object" || operations === null) return false;
		return typeof (operations as Record<string, unknown>).exec === "function";
	}

	const result = candidate.result;
	if (typeof result !== "object" || result === null) return false;
	const resultRecord = result as Record<string, unknown>;
	return (
		typeof resultRecord.output === "string" &&
		"exitCode" in resultRecord &&
		(resultRecord.exitCode === undefined || typeof resultRecord.exitCode === "number") &&
		typeof resultRecord.cancelled === "boolean" &&
		typeof resultRecord.truncated === "boolean" &&
		(resultRecord.fullOutputPath === undefined || typeof resultRecord.fullOutputPath === "string") &&
		(resultRecord.fullOutputError === undefined || typeof resultRecord.fullOutputError === "string")
	);
}

/** The message that starts a run: the before_agent_start event without its prompt fields. */
export type BeforeAgentStartTrigger =
	| Pick<BeforeAgentStartUserEvent, "messageType" | "prompt" | "images">
	| Pick<BeforeAgentStartCustomEvent, "messageType" | "message">;

/** Combined result from all before_agent_start handlers. */
interface BeforeAgentStartCombinedResult {
	messages: NonNullable<BeforeAgentStartEventResult["message"]>[];
	systemPromptOptions: NormalizedBuildSystemPromptOptions;
}

/**
 * Events handled by the generic emit() method.
 * Events with dedicated emitXxx() methods are excluded for stronger type safety.
 */
type RunnerEmitEvent = Exclude<
	ExtensionEvent,
	| ToolCallEvent
	| ProjectTrustEvent
	| ToolResultEvent
	| UserBashEvent
	| ContextEvent
	| ContextWithSystemEvent
	| CacheWarmingDecisionEvent
	| BeforeProviderRequestEvent
	| BeforeProviderHeadersEvent
	| BeforeAgentStartEvent
	| MessageEndEvent
	| ResourcesDiscoverEvent
	| InputEvent
	| TurnEndEvent
	| AgentBeforeSettleEvent
>;

type SessionBeforeEvent = Extract<
	RunnerEmitEvent,
	{ type: "session_before_switch" | "session_before_fork" | "session_before_compact" | "session_before_tree" }
>;

type SessionBeforeEventResult =
	| SessionBeforeSwitchResult
	| SessionBeforeForkResult
	| SessionBeforeCompactResult
	| SessionBeforeTreeResult;

type RunnerEmitResult<TEvent extends RunnerEmitEvent> = TEvent extends { type: "session_before_switch" }
	? SessionBeforeSwitchResult | undefined
	: TEvent extends { type: "session_before_fork" }
		? SessionBeforeForkResult | undefined
		: TEvent extends { type: "session_before_compact" }
			? SessionBeforeCompactResult | undefined
			: TEvent extends { type: "session_before_tree" }
				? SessionBeforeTreeResult | undefined
				: undefined;

export type ExtensionErrorListener = (error: ExtensionError) => void;

type BoundaryBaseEvent =
	| Omit<TurnEndEvent, "entries" | "continue" | "context">
	| Omit<AgentBeforeSettleEvent, "entries" | "continue" | "context">;

interface BoundaryDispatchResult {
	entries: SessionBoundaryDraft[];
	continue: boolean;
	context: BoundaryContextPreview;
	valid: boolean;
}

export type NewSessionHandler = (options?: {
	parentSession?: string;
	setup?: (sessionManager: SessionManager) => Promise<void>;
	withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
}) => Promise<{ cancelled: boolean }>;

export type ForkHandler = (
	entryId: string,
	options?: { position?: "before" | "at"; withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
) => Promise<{ cancelled: boolean }>;

export type NavigateTreeHandler = (
	targetId: string,
	options?: { summarize?: boolean; customInstructions?: string; replaceInstructions?: boolean; label?: string },
) => Promise<{ cancelled: boolean }>;

export type SwitchSessionHandler = (
	sessionPath: string,
	options?: { withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
) => Promise<{ cancelled: boolean }>;

export type ReloadHandler = () => Promise<void>;

export type ShutdownHandler = () => void;

/**
 * Helper function to emit session_shutdown event to extensions.
 * Returns true if the event was emitted, false if there were no handlers.
 */
export async function emitSessionShutdownEvent(
	extensionRunner: ExtensionRunner,
	event: SessionShutdownEvent,
): Promise<boolean> {
	if (extensionRunner.hasHandlers("session_shutdown")) {
		await extensionRunner.emit(event);
		return true;
	}
	return false;
}

type ExtensionHandler = Extension["handlers"] extends Map<string, Array<infer Handler>> ? Handler : never;

const EMPTY_HANDLER_SNAPSHOT: Array<{ ext: Extension; handlers: ExtensionHandler[] }> = [];

/**
 * The handlers of `event` per extension, copied so that handlers registered or removed during the dispatch do not change
 * it. Extensions without a handler are left out: they would contribute nothing, and an entry for each of them cost more
 * than the dispatch on every streamed event.
 */
function snapshotEventHandlers(
	extensions: Extension[],
	event: ExtensionEvent["type"],
): Array<{ ext: Extension; handlers: ExtensionHandler[] }> {
	let snapshot: Array<{ ext: Extension; handlers: ExtensionHandler[] }> | null = null;
	for (let i = 0; i < extensions.length; i++) {
		const ext = extensions[i]!;
		const map = ext.handlers;
		if (map.size === 0) continue;
		const handlers = map.get(event);
		if (handlers !== undefined && handlers.length > 0) {
			snapshot ??= [];
			snapshot.push({ ext, handlers: handlers.slice() });
		}
	}
	return snapshot ?? EMPTY_HANDLER_SNAPSHOT;
}

/** Whether `PI_CHECK_MESSAGES=1` checks the extension: it declares messages read-only and is not built in. */
function isCheckedExtension(ext: Extension): boolean {
	return ext.messagesReadOnly === true && !ext.path.startsWith(BUILTIN_PATH_PREFIX);
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
	return (
		(typeof value === "object" || typeof value === "function") &&
		value !== null &&
		typeof (value as { then?: unknown }).then === "function"
	);
}

function sameMessages(left: AgentMessage[], right: AgentMessage[]): boolean {
	return left.length === right.length && left.every((message, index) => message === right[index]);
}

/**
 * Re-attach the prompt and tool state after a `context` handler. Handlers only see the
 * conversation; the system messages belong to Pi. An unchanged conversation keeps every
 * system message in place, so models with mid-conversation support keep their cached
 * prefix. A changed one gets the replayed prompt sections and tool declarations as one
 * leading system message, so pruning, windowing, or slicing from a compaction summary
 * cannot drop them.
 */
function restoreSystemMessages(
	current: AgentMessage[],
	visible: AgentMessage[],
	returned: AgentMessage[],
): AgentMessage[] {
	if (sameMessages(returned, visible)) return current;
	const head = getCurrentSystemMessage(current);
	return head ? [head, ...returned] : returned;
}

export async function emitProjectTrustEvent(
	extensionsResult: LoadExtensionsResult,
	event: ProjectTrustEvent,
	ctx: ProjectTrustContext,
): Promise<{ result?: ProjectTrustEventResult; errors: ExtensionError[] }> {
	const errors: ExtensionError[] = [];
	for (const { ext, handlers } of snapshotEventHandlers(extensionsResult.extensions, "project_trust")) {
		// A single extension may register multiple handlers for the same event.
		// The first project_trust handler that returns yes/no wins; undecided falls through.
		for (const handler of handlers) {
			try {
				const handlerResult = (await handler(event, ctx)) as ProjectTrustEventResult;
				if (handlerResult.trusted === "undecided") {
					continue;
				}
				return { result: handlerResult, errors };
			} catch (error) {
				errors.push({
					extensionPath: ext.path,
					event: event.type,
					error: error instanceof Error ? error.message : String(error),
					stack: error instanceof Error ? error.stack : undefined,
				});
			}
		}
	}
	return { errors };
}

const noOpUIContext: ExtensionUIContext = {
	select: async () => undefined,
	confirm: async () => false,
	input: async () => undefined,
	notify: () => {},
	onTerminalInput: () => () => {},
	setStatus: () => {},
	setWorkingMessage: () => {},
	setWorkingVisible: () => {},
	setWorkingIndicator: () => {},
	setHiddenThinkingLabel: () => {},
	setWidget: () => {},
	setFooter: () => {},
	setHeader: () => {},
	setTitle: () => {},
	custom: async () => undefined as never,
	pasteToEditor: () => {},
	setEditorText: () => {},
	getEditorText: () => "",
	editor: async () => undefined,
	addAutocompleteProvider: () => {},
	setEditorComponent: () => {},
	getEditorComponent: () => undefined,
	get theme() {
		return theme;
	},
	getAllThemes: () => [],
	getTheme: () => undefined,
	setTheme: (_theme: string | Theme) => ({ success: false, error: "UI not available" }),
	getToolsExpanded: () => false,
	setToolsExpanded: () => {},
	// No UI shows views; they are still checked, so a mistake shows in print mode too.
	setView: (key, view) => {
		if (view !== undefined) assertView(view, JSON.stringify(key));
	},
	updateView: () => {},
	showView: async (view) => {
		assertView(view, "sheet");
		return undefined;
	},
	getView: () => undefined,
};

export class ExtensionRunner {
	private extensions: Extension[];
	private runtime: ExtensionRuntime;
	private uiContext: ExtensionUIContext;
	private mode: ExtensionMode = "print";
	private cwd: string;
	private sessionManager: SessionManager;
	private modelRegistry: ModelRegistry;
	private errorListeners: Set<ExtensionErrorListener> = new Set();
	private getModel: () => Model<any> | undefined = () => undefined;
	private getScopedModels: () => readonly ScopedModel[] = () => [];
	private isIdleFn: () => boolean = () => true;
	private isProjectTrustedFn: () => boolean = () => true;
	private getSignalFn: () => AbortSignal | undefined = () => undefined;
	private waitForIdleFn: () => Promise<void> = async () => {};
	private abortFn: () => void = () => {};
	private hasPendingMessagesFn: () => boolean = () => false;
	private getContextUsageFn: () => ContextUsage | undefined = () => undefined;
	private compactFn: (options?: CompactOptions) => void = () => {};
	private getSystemPromptFn: () => string = () => "";
	private getSystemPromptOptionsFn: () => BuildSystemPromptOptions = () =>
		normalizeBuildSystemPromptOptions({ cwd: this.cwd });
	private executeToolFn: ExtensionContextActions["executeTool"];
	private getCallableToolsFn: () => readonly AgentTool[] = () => [];
	/** Registered MCP servers already reported as unhandled. */
	private readonly reportedMcpServers = new Set<string>();
	private newSessionHandler: NewSessionHandler = async () => ({ cancelled: false });
	private forkHandler: ForkHandler = async () => ({ cancelled: false });
	private navigateTreeHandler: NavigateTreeHandler = async () => ({ cancelled: false });
	private switchSessionHandler: SwitchSessionHandler = async () => ({ cancelled: false });
	private reloadHandler: ReloadHandler = async () => {};
	private shutdownHandler: ShutdownHandler = () => {};
	private shortcutDiagnostics: ResourceDiagnostic[] = [];
	private commandDiagnostics: ResourceDiagnostic[] = [];
	private staleMessage: string | undefined;
	/** The mobile UI kit's views of this session (docs/mobile-ui.md), made when a mode binds its UI. */
	private views: ViewHost | undefined;
	/** Registered pages and tiles whose `open()` returned and that are not closed yet. */
	private readonly openPages = new Set<string>();
	/**
	 * Per page key, the tail of its queue: opens, closes and the session-end cleanup of one key run one after the
	 * other, in the order they were asked for, so none of them sees another half done.
	 */
	private readonly pageQueues = new Map<string, Promise<void>>();
	private uiPromptDepth = 0;
	private activeUIPrompt: { kind: UIPromptKind; title?: string } | undefined;

	constructor(
		extensions: Extension[],
		runtime: ExtensionRuntime,
		cwd: string,
		sessionManager: SessionManager,
		modelRegistry: ModelRegistry,
	) {
		this.extensions = extensions;
		this.runtime = runtime;
		this.runtime.hasRunner = true;
		// A handler still running when its session is replaced must not report into the replacement's UI.
		this.runtime.reportError = (error) => {
			if (!this.staleMessage) this.emitError(error);
		};
		this.uiContext = noOpUIContext;
		this.cwd = cwd;
		this.sessionManager = sessionManager;
		this.modelRegistry = modelRegistry;
	}

	bindCore(
		actions: ExtensionActions,
		contextActions: ExtensionContextActions,
		providerActions?: {
			registerProvider?: (name: string, config: ProviderConfig, extensionPath?: string) => void;
			registerNativeProvider?: (provider: Provider, extensionPath?: string) => void;
			unregisterProvider?: (name: string) => void;
			registerVirtualModel?: (definition: VirtualModelDefinition, extensionPath?: string) => void;
			unregisterVirtualModel?: (provider: string, id: string) => void;
		},
	): void {
		// Copy actions into the shared runtime (all extension APIs reference this)
		this.runtime.sendMessage = actions.sendMessage;
		this.runtime.sendUserMessage = actions.sendUserMessage;
		this.runtime.appendEntry = actions.appendEntry;
		this.runtime.appendUsage = actions.appendUsage;
		this.runtime.setSessionName = actions.setSessionName;
		this.runtime.getSessionName = actions.getSessionName;
		this.runtime.setLabel = actions.setLabel;
		this.runtime.getActiveTools = actions.getActiveTools;
		this.runtime.getAllTools = actions.getAllTools;
		this.runtime.getSettings = actions.getSettings;
		this.runtime.setActiveTools = actions.setActiveTools;
		this.runtime.refreshTools = actions.refreshTools;
		this.runtime.getCommands = actions.getCommands;
		this.runtime.setModel = actions.setModel;
		this.runtime.getThinkingLevel = actions.getThinkingLevel;
		this.runtime.setThinkingLevel = actions.setThinkingLevel;
		this.runtime.createContext = () => this.createContext();

		// Context actions (required)
		this.getModel = contextActions.getModel;
		this.getScopedModels = contextActions.getScopedModels;
		this.isIdleFn = contextActions.isIdle;
		this.isProjectTrustedFn = contextActions.isProjectTrusted;
		this.getSignalFn = contextActions.getSignal;
		this.abortFn = contextActions.abort;
		this.hasPendingMessagesFn = contextActions.hasPendingMessages;
		this.shutdownHandler = contextActions.shutdown;
		this.getContextUsageFn = contextActions.getContextUsage;
		this.compactFn = contextActions.compact;
		this.getSystemPromptFn = contextActions.getSystemPrompt;
		this.getSystemPromptOptionsFn =
			contextActions.getSystemPromptOptions ?? (() => normalizeBuildSystemPromptOptions({ cwd: this.cwd }));
		this.executeToolFn = contextActions.executeTool;
		this.getCallableToolsFn = contextActions.getCallableTools ?? (() => []);

		// Servers registered from now on reach the extension that connects them right away. Servers
		// registered during loading are read on session_start.
		this.runtime.mcpServers.setChangeListener(() => {
			void this.emit({ type: "mcp_servers_change", servers: this.runtime.mcpServers.list() });
			this.reportUnhandledMcpServers();
		});

		// Flush provider registrations queued during extension loading
		for (const { name, config, extensionPath } of this.runtime.pendingProviderRegistrations) {
			try {
				if (providerActions?.registerProvider) {
					providerActions.registerProvider(name, config, extensionPath);
				} else {
					this.modelRegistry.registerProvider(name, config);
				}
			} catch (err) {
				this.emitError({
					extensionPath,
					event: "register_provider",
					error: err instanceof Error ? err.message : String(err),
					stack: err instanceof Error ? err.stack : undefined,
				});
			}
		}
		this.runtime.pendingProviderRegistrations = [];
		for (const { provider, extensionPath } of this.runtime.pendingNativeProviderRegistrations) {
			try {
				if (providerActions?.registerNativeProvider) {
					providerActions.registerNativeProvider(provider, extensionPath);
				} else {
					this.modelRegistry.registerProvider(provider);
				}
			} catch (err) {
				this.emitError({
					extensionPath,
					event: "register_provider",
					error: err instanceof Error ? err.message : String(err),
					stack: err instanceof Error ? err.stack : undefined,
				});
			}
		}
		this.runtime.pendingNativeProviderRegistrations = [];
		const registerVirtualModel = (definition: VirtualModelDefinition, extensionPath?: string) => {
			if (providerActions?.registerVirtualModel) providerActions.registerVirtualModel(definition, extensionPath);
			else this.modelRegistry.registerVirtualModel(definition);
		};
		for (const { definition, extensionPath } of this.runtime.pendingVirtualModelRegistrations) {
			try {
				registerVirtualModel(definition, extensionPath);
			} catch (err) {
				this.emitError({
					extensionPath,
					event: "register_virtual_model",
					error: err instanceof Error ? err.message : String(err),
					stack: err instanceof Error ? err.stack : undefined,
				});
			}
		}
		this.runtime.pendingVirtualModelRegistrations = [];

		// From this point on, provider registration/unregistration takes effect immediately
		// without requiring a /reload.
		this.runtime.registerProvider = (name, config, extensionPath) => {
			if (providerActions?.registerProvider) {
				providerActions.registerProvider(name, config, extensionPath);
				return;
			}
			this.modelRegistry.registerProvider(name, config);
		};
		this.runtime.registerNativeProvider = (provider, extensionPath) => {
			if (providerActions?.registerNativeProvider) {
				providerActions.registerNativeProvider(provider, extensionPath);
				return;
			}
			this.modelRegistry.registerProvider(provider);
		};
		this.runtime.unregisterProvider = (name) => {
			if (providerActions?.unregisterProvider) {
				providerActions.unregisterProvider(name);
				return;
			}
			this.modelRegistry.unregisterProvider(name);
		};
		this.runtime.registerVirtualModel = registerVirtualModel;
		this.runtime.unregisterVirtualModel = (provider, id) => {
			if (providerActions?.unregisterVirtualModel) providerActions.unregisterVirtualModel(provider, id);
			else this.modelRegistry.unregisterVirtualModel(provider, id);
		};
	}

	bindCommandContext(actions?: ExtensionCommandContextActions): void {
		if (actions) {
			this.waitForIdleFn = actions.waitForIdle;
			this.newSessionHandler = actions.newSession;
			this.forkHandler = actions.fork;
			this.navigateTreeHandler = actions.navigateTree;
			this.switchSessionHandler = actions.switchSession;
			this.reloadHandler = actions.reload;
			return;
		}

		this.waitForIdleFn = async () => {};
		this.newSessionHandler = async () => ({ cancelled: false });
		this.forkHandler = async () => ({ cancelled: false });
		this.navigateTreeHandler = async () => ({ cancelled: false });
		this.switchSessionHandler = async () => ({ cancelled: false });
		this.reloadHandler = async () => {};
	}

	setUIContext(uiContext?: ExtensionUIHost, mode: ExtensionMode = "print", viewChannel?: ViewChannel): void {
		this.uiContext = uiContext ? this.wrapUIPromptContext(uiContext, viewChannel) : noOpUIContext;
		this.mode = mode;
	}

	private wrapUIPromptContext(ui: ExtensionUIHost, viewChannel: ViewChannel | undefined): ExtensionUIContext {
		const dialogs = {
			select: (title: string, options: string[], opts?: ExtensionUIDialogOptions) =>
				this.withUIPrompt("select", title, () => ui.select(title, options, opts)),
			confirm: (title: string, message: string, opts?: ExtensionUIDialogOptions) =>
				this.withUIPrompt("confirm", title, () => ui.confirm(title, message, opts)),
			input: (title: string, placeholder?: string, opts?: ExtensionUIDialogOptions) =>
				this.withUIPrompt("input", title, () => ui.input(title, placeholder, opts)),
		};
		const viewUI = {
			select: ui.select,
			confirm: ui.confirm,
			input: ui.input,
			setWidget: (key: string, lines: string[] | undefined) => ui.setWidget(key, lines),
		};
		if (this.views) this.views.rebind(viewUI, viewUI, viewChannel);
		else {
			this.views = new ViewHost({
				ui: viewUI,
				channel: viewChannel,
				emit: (event) => void this.emit(event),
				anchor: () => this.viewAnchor(),
			});
		}
		const views = this.views;
		return {
			...ui,
			...dialogs,
			setView: (key, view, options) => views.set(key, view, options),
			updateView: (key, ops) => views.update(key, ops),
			showView: (view, options) => this.withUIPrompt("view", view.title, () => views.show(view, options)),
			getView: (key) => views.get(key),
			editor: (title, prefill) => this.withUIPrompt("editor", title, () => ui.editor(title, prefill)),
			custom: (factory, options) => this.withUIPrompt("custom", undefined, () => ui.custom(factory, options)),
			// Pi-Bolt without the JIT: an extension's own notice of "bun:ffi requires the JIT" says which extension needs the JIT
			// build (core/extensions/jit-hint.ts). The extension is the one whose code called notify().
			...(PIBOLT && !PIBOLT.jit
				? {
						notify: (message: string, type?: "info" | "warning" | "error") =>
							ui.notify(
								withJitHint(message, () =>
									this.jitExtensionName(
										extensionOfStack(
											new Error().stack,
											this.extensions.map((extension) => extension.resolvedPath),
										),
									),
								),
								type,
							),
					}
				: {}),
		};
	}

	/** How the JIT hint names an extension, by its path as loaded or as configured. */
	private jitExtensionName(extensionPath: string | undefined): string | undefined {
		if (extensionPath === undefined) return undefined;
		const extension = this.extensions.find((e) => e.path === extensionPath || e.resolvedPath === extensionPath);
		return extensionDisplayName(extension?.resolvedPath ?? extensionPath);
	}

	private withUIPrompt<T>(kind: UIPromptKind, title: string | undefined, run: () => Promise<T>): Promise<T> {
		const outerPrompt = this.uiPromptDepth++ === 0;
		if (outerPrompt) {
			this.activeUIPrompt = { kind, title };
			this.emitUIPromptEvent({ type: "ui_prompt_start", reason: "ui_prompt", kind, ...(title ? { title } : {}) });
		}

		const finish = () => {
			if (--this.uiPromptDepth > 0) return;
			this.uiPromptDepth = 0;

			const prompt = this.activeUIPrompt ?? { kind, title };
			this.activeUIPrompt = undefined;
			this.emitUIPromptEvent({
				type: "ui_prompt_end",
				reason: "ui_prompt",
				kind: prompt.kind,
				...(prompt.title ? { title: prompt.title } : {}),
			});
		};

		try {
			return run().finally(finish);
		} catch (err) {
			finish();
			throw err;
		}
	}

	private emitUIPromptEvent(event: Extract<RunnerEmitEvent, { type: "ui_prompt_start" | "ui_prompt_end" }>): void {
		queueMicrotask(() => {
			void this.emit(event);
		});
	}

	getUIContext(): ExtensionUIContext {
		return this.uiContext;
	}

	/**
	 * Where an inline view set now belongs (docs/mobile-ui.md#slots): under the latest tool call while the turn is at
	 * one, else at the end of the latest turn (its user message's timestamp).
	 */
	private viewAnchor(): ViewAnchor | undefined {
		const branch = this.sessionManager.getBranch();
		let finished = false;
		for (let i = branch.length - 1; i >= 0; i--) {
			const entry = branch[i];
			if (entry.type !== "message") continue;
			const message = entry.message as { role?: string; content?: unknown; toolCallId?: string; timestamp?: number };
			if (message.role === "user")
				return typeof message.timestamp === "number" ? { turn: message.timestamp } : undefined;
			if (finished) continue;
			if (message.role === "toolResult" && message.toolCallId) return { toolCallId: message.toolCallId };
			if (message.role === "assistant") {
				const calls = Array.isArray(message.content)
					? message.content.filter(
							(block: { type?: string; id?: string }) => block.type === "toolCall" && block.id,
						)
					: [];
				if (calls.length > 0) return { toolCallId: (calls.at(-1) as { id: string }).id };
				// The turn ended with an answer: the view goes at the end of the turn.
				finished = true;
			}
		}
		return undefined;
	}

	/** Every view now, for a client that connects (remote control's `remote_hello`). */
	viewSnapshot(): ViewSnapshot[] {
		return this.views?.snapshot() ?? [];
	}

	/** A client started rendering views (`set_client_features`): it gets them all. */
	resyncViews(): void {
		this.views?.resync();
	}

	/** The registered pages and tiles (first registration per key wins), at most 16. */
	getRegisteredPages(): RegisteredPage[] {
		const pages = new Map<string, RegisteredPage>();
		for (const extension of this.extensions) {
			for (const [key, page] of extension.pages ?? []) {
				if (!pages.has(key) && pages.size < MOBILE_VIEW_LIMITS.registeredPages) pages.set(key, page);
			}
		}
		return [...pages.values()];
	}

	/** Runs `op` after every earlier page operation of `key` settled; resolves or rejects with it. */
	private queuePage(key: string, op: () => Promise<void>): Promise<void> {
		const previous = this.pageQueues.get(key) ?? Promise.resolve();
		const result = previous.then(op);
		const tail = result.catch(() => {});
		this.pageQueues.set(key, tail);
		void tail.then(() => {
			if (this.pageQueues.get(key) === tail) this.pageQueues.delete(key);
		});
		return result;
	}

	/**
	 * A client opens a registered page or tile: its `open()` builds the view, set under its key in its slot. A page that
	 * is open already is sent again as it is now (or built again if the extension removed its view).
	 */
	async openPage(key: string): Promise<void> {
		this.assertActive();
		const views = this.views;
		if (!views) throw new Error("No client shows views");
		const page = this.getRegisteredPages().find((candidate) => candidate.key === key);
		if (!page) throw new Error(`No page ${JSON.stringify(key)}`);
		await this.queuePage(key, async () => {
			if (this.staleMessage) return;
			if (this.openPages.has(key) && views.get(key)) {
				views.resend(key);
				return;
			}
			if (page.kind === "tile") views.allowTile(key, true);
			let view: MobileView;
			try {
				view = await page.definition.open(this.createContext());
			} catch (error) {
				if (!this.openPages.has(key)) views.allowTile(key, false);
				throw error;
			}
			// From here the page holds what open() started: a close, or the session's end, runs its close().
			this.openPages.add(key);
			if (this.staleMessage) return;
			try {
				views.set(key, view, { slot: page.kind });
			} catch (error) {
				// Not shown (an invalid view, the session's view limit): what open() started is cleaned up.
				this.openPages.delete(key);
				views.allowTile(key, false);
				await this.runPageClose(page);
				throw error;
			}
		});
	}

	/** A context with every value read now: it keeps working after the runner goes stale (a page's cleanup). */
	private cleanupContext(): ExtensionContext {
		const live = this.getSharedContext() as unknown as Record<string, unknown>;
		const values: Record<string, unknown> = {};
		for (const name of Object.keys(Object.getOwnPropertyDescriptors(live))) {
			try {
				values[name] = live[name];
			} catch {
				// A value this runner cannot give (no session yet, say) stays absent.
			}
		}
		return values as unknown as ExtensionContext;
	}

	/** A client closed a registered page or tile: its view goes and its `close()` runs (after any open in progress). */
	async closePage(key: string): Promise<void> {
		if (!this.openPages.has(key) && !this.pageQueues.has(key)) return;
		// Read now, while the runner is live: the close may run after an open in progress, when the session has ended.
		const ctx = this.cleanupContext();
		await this.queuePage(key, async () => {
			if (!this.openPages.delete(key)) return;
			const page = this.getRegisteredPages().find((candidate) => candidate.key === key);
			this.views?.set(key, undefined);
			this.views?.allowTile(key, false);
			await this.runPageClose(page, ctx);
		});
	}

	/** Runs a page's `close()`; `ctx` defaults to a live context. */
	private async runPageClose(page: RegisteredPage | undefined, ctx?: ExtensionContext): Promise<void> {
		if (!page?.definition.close) return;
		try {
			await page.definition.close(ctx ?? this.createContext());
		} catch (error) {
			this.emitError({
				extensionPath: page.sourceInfo.path,
				event: "page_close",
				error: error instanceof Error ? error.message : String(error),
				stack: error instanceof Error ? error.stack : undefined,
			});
		}
	}

	/** A client's `extension_ui_event`: emitted as a `view_event` when it fits the view, else dropped (false). */
	handleViewEvent(event: ViewClientEvent): boolean {
		return this.views?.handleEvent(event) ?? false;
	}

	hasUI(): boolean {
		return this.uiContext !== noOpUIContext;
	}

	getExtensionPaths(): string[] {
		return this.extensions.map((e) => e.path);
	}

	/**
	 * Whether no loaded extension changes a message object in place: each is built in or declares messages read-only.
	 * Read for every request (the providers' request cache).
	 */
	messagesImmutable(): boolean {
		for (const ext of this.extensions) {
			if (!ext.messagesReadOnly) return false;
		}
		return true;
	}

	private handlerIndexVersion = -1;
	private handlerIndex = new Map<string, Array<{ ext: Extension; handlers: ExtensionHandler[] }>>();
	private providerStreamEventCachedVersion = -1;
	private providerStreamEventHasHandlers = false;

	/** Fast boolean check for the per-SSE-chunk `provider_stream_event` hot path. */
	hasProviderStreamEventHandlers(): boolean {
		const version = this.runtime.handlersVersion;
		if (this.providerStreamEventCachedVersion !== version) {
			this.providerStreamEventHasHandlers = this.getCachedHandlers("provider_stream_event").length > 0;
			this.providerStreamEventCachedVersion = version;
		}
		return this.providerStreamEventHasHandlers;
	}

	private getCachedHandlers(event: string): Array<{ ext: Extension; handlers: ExtensionHandler[] }> {
		const version = this.runtime.handlersVersion;
		if (this.handlerIndexVersion !== version) {
			this.handlerIndex.clear();
			this.handlerIndexVersion = version;
		}
		let cached = this.handlerIndex.get(event);
		if (cached === undefined) {
			cached = snapshotEventHandlers(this.extensions, event as ExtensionEvent["type"]);
			this.handlerIndex.set(event, cached);
		}
		return cached;
	}

	/**
	 * The handlers of `event` per extension (snapshotEventHandlers). With `PI_CHECK_MESSAGES=1`, the handlers of extensions
	 * that declare messages read-only are checked.
	 */
	private handlersOf(event: ExtensionEvent["type"]): Array<{ ext: Extension; handlers: ExtensionHandler[] }> {
		const snapshot = this.getCachedHandlers(event);
		const check = this.runtime.messageCheck;
		if (check === undefined) return snapshot;
		if (snapshot.length === 0) return snapshot;
		const checked: Array<{ ext: Extension; handlers: ExtensionHandler[] }> = new Array(snapshot.length);
		for (let i = 0; i < snapshot.length; i++) {
			const entry = snapshot[i]!;
			if (!isCheckedExtension(entry.ext)) {
				checked[i] = entry;
				continue;
			}
			const ext = entry.ext;
			checked[i] = {
				ext,
				handlers: entry.handlers.map((handler) => this.checkedHandler(check, ext, event, handler)),
			};
		}
		return checked;
	}

	/** `handler` with the tracked messages compared before it runs and after it returns or settles. */
	private checkedHandler(
		check: MessageCheck,
		ext: Extension,
		event: string,
		handler: ExtensionHandler,
	): ExtensionHandler {
		const during = { ext, event };
		const after = () => this.checkMessages(check, during);
		// Returns what the handler returns, a promise or not: dispatch() runs synchronous handlers without an await.
		return ((...args: unknown[]) => {
			this.checkMessages(check, undefined);
			let result: unknown;
			try {
				result = handler(...args);
			} catch (err) {
				after();
				throw err;
			}
			if (!isPromiseLike(result)) {
				after();
				return result;
			}
			return Promise.resolve(result).finally(after);
		}) as ExtensionHandler;
	}

	/**
	 * `PI_CHECK_MESSAGES=1`: when a tracked message changed, reports the extension that broke its declaration and treats it
	 * as one that may change messages for the rest of the session. `during` is the handler that just ran; without it the
	 * change happened outside a checked handler, which only a declared extension can be blamed for when every loaded
	 * extension declares messages read-only.
	 */
	private checkMessages(check: MessageCheck, during: { ext: Extension; event: string } | undefined): void {
		const change = check.findChange();
		if (!change) return;
		check.retrack();
		if (!during && !this.messagesImmutable()) return;
		const culprits = during ? [during.ext] : this.extensions.filter(isCheckedExtension);
		const where = during
			? `in its ${during.event} handler`
			: culprits.length > 1
				? `outside its event handlers (one of ${culprits.length} extensions that declare messages read-only)`
				: "outside its event handlers";
		for (const ext of culprits) {
			ext.messagesReadOnly = false;
			this.emitError({
				extensionPath: ext.path,
				event: "messages_read_only",
				error: `changed message ${change.index} (${change.message.role}) of the conversation ${where}, although it declares messages read-only (PI_CHECK_MESSAGES=1); it is treated as an extension that changes messages for the rest of the session`,
			});
		}
	}

	/** Get all registered tools from all extensions (first registration per name wins). */
	getAllRegisteredTools(): RegisteredTool[] {
		const toolsByName = new Map<string, RegisteredTool>();
		for (const ext of this.extensions) {
			for (const tool of ext.tools.values()) {
				if (!toolsByName.has(tool.definition.name)) {
					toolsByName.set(tool.definition.name, tool);
				}
			}
		}
		return Array.from(toolsByName.values());
	}

	/** Get a tool definition by name. Returns undefined if not found. */
	getToolDefinition(toolName: string): RegisteredTool["definition"] | undefined {
		for (const ext of this.extensions) {
			const tool = ext.tools.get(toolName);
			if (tool) {
				return tool.definition;
			}
		}
		return undefined;
	}

	getFlags(): Map<string, ExtensionFlag> {
		const allFlags = new Map<string, ExtensionFlag>();
		for (const ext of this.extensions) {
			for (const [name, flag] of ext.flags) {
				if (!allFlags.has(name)) {
					allFlags.set(name, flag);
				}
			}
		}
		return allFlags;
	}

	setFlagValue(name: string, value: boolean | string): void {
		this.runtime.flagValues.set(name, value);
	}

	getFlagValues(): Map<string, boolean | string> {
		return new Map(this.runtime.flagValues);
	}

	getShortcuts(resolvedKeybindings: KeybindingsConfig): Map<KeyId, ExtensionShortcut> {
		this.shortcutDiagnostics = [];
		const builtinKeybindings = buildBuiltinKeybindings(resolvedKeybindings);
		const extensionShortcuts = new Map<KeyId, ExtensionShortcut>();

		const addDiagnostic = (message: string, extensionPath: string) => {
			this.shortcutDiagnostics.push({ type: "warning", message, path: extensionPath });
			if (!this.hasUI()) {
				console.warn(message);
			}
		};

		for (const ext of this.extensions) {
			for (const [key, shortcut] of ext.shortcuts) {
				const normalizedKey = key.toLowerCase() as KeyId;

				const builtInKeybinding = builtinKeybindings.get(normalizedKey);
				if (builtInKeybinding?.restrictOverride === true) {
					addDiagnostic(
						`Extension shortcut '${key}' from ${shortcut.extensionPath} conflicts with built-in shortcut. Skipping.`,
						shortcut.extensionPath,
					);
					continue;
				}

				if (builtInKeybinding?.restrictOverride === false) {
					addDiagnostic(
						`Extension shortcut conflict: '${key}' is built-in shortcut for ${builtInKeybinding.keybinding} and ${shortcut.extensionPath}. Using ${shortcut.extensionPath}.`,
						shortcut.extensionPath,
					);
				}

				const existingExtensionShortcut = extensionShortcuts.get(normalizedKey);
				if (existingExtensionShortcut) {
					addDiagnostic(
						`Extension shortcut conflict: '${key}' registered by both ${existingExtensionShortcut.extensionPath} and ${shortcut.extensionPath}. Using ${shortcut.extensionPath}.`,
						shortcut.extensionPath,
					);
				}
				extensionShortcuts.set(normalizedKey, shortcut);
			}
		}
		return extensionShortcuts;
	}

	getShortcutDiagnostics(): ResourceDiagnostic[] {
		return this.shortcutDiagnostics;
	}

	invalidate(
		message = "This extension ctx is stale after session replacement or reload. Do not use a captured pi or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload(). For newSession, fork, and switchSession, move post-replacement work into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload().",
	): void {
		if (!this.staleMessage) {
			// Open pages and tiles close with the session: queued behind their operations in progress (so close() cleans
			// up what a late open() started), with a context whose values were read now, before the runner went stale.
			for (const page of this.getRegisteredPages()) {
				if (!this.openPages.has(page.key) && !this.pageQueues.has(page.key)) continue;
				const ctx = this.cleanupContext();
				void this.queuePage(page.key, async () => {
					if (this.openPages.delete(page.key)) await this.runPageClose(page, ctx);
				});
			}
			this.staleMessage = message;
			this.runtime.invalidate(message);
			// The session's views go with it; the next runner starts without any.
			this.views?.dispose();
			this.sharedContext = undefined;
			this.sharedContextDescriptors = undefined;
			this.handlerIndex.clear();
			this.handlerIndexVersion = -1;
			this.uiContext = noOpUIContext;
		}
	}

	private assertActive(): void {
		if (this.staleMessage) {
			throw new Error(this.staleMessage);
		}
	}

	onError(listener: ExtensionErrorListener): () => void {
		this.errorListeners.add(listener);
		return () => this.errorListeners.delete(listener);
	}

	emitError(error: ExtensionError): void {
		if (isJitRequiredMessage(error.error)) {
			error = { ...error, error: withJitHint(error.error, () => this.jitExtensionName(error.extensionPath)) };
		}
		for (const listener of this.errorListeners) {
			listener(error);
		}
	}

	/**
	 * Report registered MCP servers when no extension handles `mcp_servers_change`, which means
	 * nothing connects them (for example when another MCP extension replaced the built-in one).
	 */
	reportUnhandledMcpServers(): void {
		if (this.hasHandlers("mcp_servers_change")) return;
		for (const server of this.runtime.mcpServers.list()) {
			if (this.reportedMcpServers.has(server.name)) continue;
			this.reportedMcpServers.add(server.name);
			this.emitError({
				extensionPath: server.extensionPath,
				event: "register_mcp_server",
				error: `MCP server "${server.name}" is registered, but no loaded extension connects MCP servers; another extension may have replaced the built-in MCP support`,
			});
		}
	}

	hasHandlers(eventType: string): boolean {
		return this.getCachedHandlers(eventType).length > 0;
	}

	/** Whether an extension other than those loaded from `extensionPaths` handles `eventType`. */
	hasHandlersOutside(eventType: string, extensionPaths: ReadonlySet<string>): boolean {
		const cached = this.getCachedHandlers(eventType);
		for (let i = 0; i < cached.length; i++) {
			if (!extensionPaths.has(cached[i]!.ext.path)) {
				return true;
			}
		}
		return false;
	}

	getMessageRenderer(customType: string): MessageRenderer | undefined {
		for (const ext of this.extensions) {
			const renderer = ext.messageRenderers.get(customType);
			if (renderer) {
				return renderer;
			}
		}
		return undefined;
	}

	/** Markdown transformers in extension load order; each one leaves Markdown of unregistered surfaces unchanged. */
	getMarkdownTransformers(): MarkdownTransformer[] {
		let result: MarkdownTransformer[] | undefined;
		for (let i = 0; i < this.extensions.length; i++) {
			const mt = this.extensions[i]!.markdownTransformer;
			if (!mt) continue;
			const { transformer, messageTypes } = mt;
			result ??= [];
			result.push((markdown, context) =>
				messageTypes.has(context.messageType) ? transformer(markdown, context) : markdown,
			);
		}
		return result ?? [];
	}

	/** Renderers of calls to `toolName`: extension resolvers in load order, then `base`. */
	resolveToolRenderers(toolName: string, base: () => ToolRenderers | undefined): ToolRenderers | undefined {
		let resolvers:
			| Array<(toolName: string, next: () => ToolRenderers | undefined) => ToolRenderers | undefined>
			| undefined;
		for (let i = 0; i < this.extensions.length; i++) {
			const extResolvers = this.extensions[i]!.toolRenderers;
			if (!extResolvers || extResolvers.length === 0) continue;
			resolvers ??= [];
			for (let j = 0; j < extResolvers.length; j++) resolvers.push(extResolvers[j]!);
		}
		if (!resolvers) return base();
		const list = resolvers;
		const resolve = (index: number): ToolRenderers | undefined =>
			index < list.length ? list[index]!(toolName, () => resolve(index + 1)) : base();
		return resolve(0);
	}

	getEntryRenderer(customType: string): EntryRenderer | undefined {
		for (const ext of this.extensions) {
			const renderer = ext.entryRenderers?.get(customType);
			if (renderer) {
				return renderer;
			}
		}
		return undefined;
	}

	private resolveRegisteredCommands(): ResolvedCommand[] {
		const commands: RegisteredCommand[] = [];
		const counts = new Map<string, number>();

		for (const ext of this.extensions) {
			for (const command of ext.commands.values()) {
				commands.push(command);
				counts.set(command.name, (counts.get(command.name) ?? 0) + 1);
			}
		}

		const seen = new Map<string, number>();
		const takenInvocationNames = new Set<string>();

		return commands.map((command) => {
			const occurrence = (seen.get(command.name) ?? 0) + 1;
			seen.set(command.name, occurrence);

			let invocationName = (counts.get(command.name) ?? 0) > 1 ? `${command.name}:${occurrence}` : command.name;

			if (takenInvocationNames.has(invocationName)) {
				let suffix = occurrence;
				do {
					suffix++;
					invocationName = `${command.name}:${suffix}`;
				} while (takenInvocationNames.has(invocationName));
			}

			takenInvocationNames.add(invocationName);
			return {
				...command,
				invocationName,
			};
		});
	}

	getModelRegistry(): ModelRegistry {
		return this.modelRegistry;
	}

	getRegisteredCommands(): ResolvedCommand[] {
		this.commandDiagnostics = [];
		return this.resolveRegisteredCommands();
	}

	getCommandDiagnostics(): ResourceDiagnostic[] {
		return this.commandDiagnostics;
	}

	getCommand(name: string): ResolvedCommand | undefined {
		return this.resolveRegisteredCommands().find((command) => command.invocationName === name);
	}

	/**
	 * Request a graceful shutdown. Called by extension tools and event handlers.
	 * The actual shutdown behavior is provided by the mode via bindExtensions().
	 */
	shutdown(): void {
		this.shutdownHandler();
	}

	getActiveTools(): string[] {
		this.assertActive();
		return this.runtime.getActiveTools();
	}

	private sharedContext: ExtensionContext | undefined;
	private sharedContextDescriptors: PropertyDescriptorMap | undefined;

	private getSharedContextDescriptors(): PropertyDescriptorMap {
		if (this.sharedContextDescriptors === undefined) {
			this.sharedContextDescriptors = Object.getOwnPropertyDescriptors(this.getSharedContext());
		}
		return this.sharedContextDescriptors;
	}

	/**
	 * What every context is made from (createContext). Every property resolves live via `runner`, so one set of closures does
	 * for all. Not handed to extensions: one may set properties of the context it gets.
	 */
	private getSharedContext(): ExtensionContext {
		if (this.sharedContext !== undefined) return this.sharedContext;
		const runner = this;
		this.sharedContext = {
			get ui() {
				runner.assertActive();
				return runner.uiContext;
			},
			get mode() {
				runner.assertActive();
				return runner.mode;
			},
			get hasUI() {
				runner.assertActive();
				return runner.hasUI();
			},
			get cwd() {
				runner.assertActive();
				return runner.cwd;
			},
			get sessionManager() {
				runner.assertActive();
				return runner.sessionManager;
			},
			get modelRegistry() {
				runner.assertActive();
				return runner.modelRegistry;
			},
			get model() {
				runner.assertActive();
				return runner.getModel();
			},
			get scopedModels() {
				runner.assertActive();
				return runner.getScopedModels();
			},
			get thinkingLevel() {
				runner.assertActive();
				return runner.runtime.getThinkingLevel();
			},
			isIdle: () => {
				runner.assertActive();
				return runner.isIdleFn();
			},
			isProjectTrusted: () => {
				runner.assertActive();
				return runner.isProjectTrustedFn();
			},
			get signal() {
				runner.assertActive();
				return runner.getSignalFn();
			},
			abort: () => {
				runner.assertActive();
				runner.abortFn();
			},
			hasPendingMessages: () => {
				runner.assertActive();
				return runner.hasPendingMessagesFn();
			},
			shutdown: () => {
				runner.assertActive();
				runner.shutdownHandler();
			},
			getContextUsage: () => {
				runner.assertActive();
				return runner.getContextUsageFn();
			},
			compact: (options) => {
				runner.assertActive();
				runner.compactFn(options);
			},
			getSystemPrompt: () => {
				runner.assertActive();
				return runner.getSystemPromptFn();
			},
		};
		return this.sharedContext;
	}

	/**
	 * Create an ExtensionContext for use in event handlers and tool execution.
	 * Context values are resolved at call time, so changes via bindCore/bindUI are reflected.
	 */
	createContext(): ExtensionContext {
		return Object.defineProperties({}, this.getSharedContextDescriptors()) as ExtensionContext;
	}

	/**
	 * Create the context for executing the tool call `toolCallId`: the extension context plus
	 * `tools` and `executeTool()`. `signal` is the default signal of nested calls.
	 */
	createToolContext(toolCallId: string, signal: AbortSignal | undefined): ExtensionToolContext {
		const runner = this;
		// createContext() returns a fresh object with own enumerable properties, so adding properties
		// does not affect other contexts and detached `{ executeTool } = ctx` keeps working.
		return Object.defineProperties(this.createContext() as ExtensionToolContext, {
			tools: {
				get() {
					runner.assertActive();
					return runner.getCallableToolsFn();
				},
				enumerable: false,
				configurable: true,
			},
			executeTool: {
				value: async (name: string, args: unknown, options: ExecuteToolOptions = {}) => {
					runner.assertActive();
					if (!runner.executeToolFn) {
						return {
							toolCall: { type: "toolCall", id: `${toolCallId}/0`, name, arguments: {} },
							result: {
								content: [{ type: "text", text: "Nested tool calls are not available in this context" }],
								details: {},
							},
							isError: true,
						};
					}
					return runner.executeToolFn(toolCallId, name, args, { ...options, signal: options.signal ?? signal });
				},
				enumerable: false,
				configurable: true,
				writable: true,
			},
		});
	}

	createCommandContext(): ExtensionCommandContext {
		// Use property descriptors instead of object spread so the guarded getters stay lazy
		// and remain own properties for callers such as createReplacedSessionContext().
		const context = Object.defineProperties({}, this.getSharedContextDescriptors()) as ExtensionCommandContext;
		context.getSystemPromptOptions = () => {
			this.assertActive();
			return this.getSystemPromptOptionsFn();
		};
		context.waitForIdle = () => {
			this.assertActive();
			return this.waitForIdleFn();
		};
		context.newSession = (options) => {
			this.assertActive();
			return this.newSessionHandler(options);
		};
		context.fork = (entryId, options) => {
			this.assertActive();
			return this.forkHandler(entryId, options);
		};
		context.navigateTree = (targetId, options) => {
			this.assertActive();
			return this.navigateTreeHandler(targetId, options);
		};
		context.switchSession = (sessionPath, options) => {
			this.assertActive();
			return this.switchSessionHandler(sessionPath, options);
		};
		context.reload = () => {
			this.assertActive();
			return this.reloadHandler();
		};
		return context;
	}

	async emitBoundary(
		baseEvent: BoundaryBaseEvent,
		buildContext: (entries: SessionBoundaryDraft[]) => BoundaryContextPreview | Promise<BoundaryContextPreview>,
	): Promise<BoundaryDispatchResult> {
		const snapshot = this.handlersOf(baseEvent.type);
		let entries: SessionBoundaryDraft[] = [];
		let shouldContinue = false;
		let context = await buildContext(entries);
		if (snapshot.length === 0) {
			return { entries, continue: false, context, valid: true };
		}
		const ctx = this.createContext();
		let valid = true;
		let contextCurrent = true;

		for (const { ext, handlers } of snapshot) {
			for (const handler of handlers) {
				// The handler before this one may have queued messages or appended entries.
				if (!contextCurrent) context = await buildContext(entries);
				contextCurrent = false;
				const prevEntries = entries;
				const prevLength = entries.length;
				const event = {
					...baseEvent,
					entries,
					continue: shouldContinue,
					context,
				} as TurnEndEvent | AgentBeforeSettleEvent;
				let entriesReplaced = false;
				try {
					const handlerResult = (await handler(event, ctx)) as BoundaryResult | undefined;
					if (handlerResult?.entries !== undefined) {
						entries = handlerResult.entries;
						entriesReplaced = true;
					}
					if (handlerResult?.continue !== undefined) shouldContinue = handlerResult.continue;
				} catch (err) {
					this.emitError({
						extensionPath: ext.path,
						event: baseEvent.type,
						error: err instanceof Error ? err.message : String(err),
						stack: err instanceof Error ? err.stack : undefined,
					});
				}

				if (entriesReplaced || entries !== prevEntries || prevLength !== 0 || entries.length !== 0 || !valid) {
					contextCurrent = true;
					try {
						context = await buildContext(entries);
						valid = true;
					} catch (err) {
						valid = false;
						this.emitError({
							extensionPath: ext.path,
							event: baseEvent.type,
							error: `Invalid boundary entries: ${err instanceof Error ? err.message : String(err)}`,
							stack: err instanceof Error ? err.stack : undefined,
						});
					}
				}
			}
		}

		return {
			entries: valid ? entries : [],
			continue: valid ? shouldContinue : false,
			context,
			valid,
		};
	}

	private isSessionBeforeEvent(event: RunnerEmitEvent): event is SessionBeforeEvent {
		return (
			event.type === "session_before_switch" ||
			event.type === "session_before_fork" ||
			event.type === "session_before_compact" ||
			event.type === "session_before_tree"
		);
	}

	async emit<TEvent extends RunnerEmitEvent>(event: TEvent): Promise<RunnerEmitResult<TEvent>> {
		// Streaming emits an event per delta, and most have no handler: skip building the context and the snapshot.
		const snapshot = this.handlersOf(event.type);
		if (snapshot.length === 0) return undefined as RunnerEmitResult<TEvent>;
		const ctx = this.createContext();
		let result: SessionBeforeEventResult | undefined;

		for (const { ext, handlers } of snapshot) {
			for (const handler of handlers) {
				try {
					const handlerResult = await handler(event, ctx);

					if (this.isSessionBeforeEvent(event) && handlerResult) {
						const next = handlerResult as SessionBeforeEventResult;
						if (next.cancel) return next as RunnerEmitResult<TEvent>;
						// Each handler sets its own fields: one that is left out keeps the value of a handler before it.
						// (`replaceInstructions` belongs to the instructions it came with.)
						const own = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined));
						if (own.customInstructions !== undefined) own.replaceInstructions ??= false;
						result = result ? { ...result, ...own } : next;
					}
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					const stack = err instanceof Error ? err.stack : undefined;
					this.emitError({
						extensionPath: ext.path,
						event: event.type,
						error: message,
						stack,
					});
				}
			}
		}

		return result as RunnerEmitResult<TEvent>;
	}

	/**
	 * `emit` for an event whose handlers' results are not used (`agent_start`, `message_update`, `tool_execution_end`,
	 * ...), without an await while handlers return synchronously. Returns undefined when every handler returned
	 * synchronously, or a promise of the rest of the dispatch from the first handler that returned a promise. Handlers
	 * run in the same order, with the same context and error reporting, as with `emit`.
	 */
	dispatch(event: Exclude<RunnerEmitEvent, SessionBeforeEvent>): Promise<void> | undefined {
		const snapshot = this.handlersOf(event.type);
		if (snapshot.length === 0) return undefined;
		const ctx = this.createContext();
		for (let extensionIndex = 0; extensionIndex < snapshot.length; extensionIndex++) {
			const { ext, handlers } = snapshot[extensionIndex];
			for (let handlerIndex = 0; handlerIndex < handlers.length; handlerIndex++) {
				let result: unknown;
				try {
					result = handlers[handlerIndex](event, ctx);
				} catch (err) {
					this.emitHandlerError(ext, event.type, err);
					continue;
				}
				if (isPromiseLike(result)) {
					return this.finishDispatch(result, event, ctx, snapshot, extensionIndex, handlerIndex);
				}
			}
		}
		return undefined;
	}

	private async finishDispatch(
		pending: PromiseLike<unknown>,
		event: Exclude<RunnerEmitEvent, SessionBeforeEvent>,
		ctx: ExtensionContext,
		snapshot: Array<{ ext: Extension; handlers: ExtensionHandler[] }>,
		extensionIndex: number,
		handlerIndex: number,
	): Promise<void> {
		try {
			await pending;
		} catch (err) {
			this.emitHandlerError(snapshot[extensionIndex].ext, event.type, err);
		}
		for (let e = extensionIndex; e < snapshot.length; e++) {
			const { ext, handlers } = snapshot[e];
			for (let h = e === extensionIndex ? handlerIndex + 1 : 0; h < handlers.length; h++) {
				try {
					await handlers[h](event, ctx);
				} catch (err) {
					this.emitHandlerError(ext, event.type, err);
				}
			}
		}
	}

	private emitHandlerError(ext: Extension, event: string, err: unknown): void {
		this.emitError({
			extensionPath: ext.path,
			event,
			error: err instanceof Error ? err.message : String(err),
			stack: err instanceof Error ? err.stack : undefined,
		});
	}

	/** Returns the event's own action unless a handler overrides it; the last override wins. */
	async emitCacheWarmingDecision(event: CacheWarmingDecisionEvent): Promise<CacheWarmingAction> {
		const snapshot = this.handlersOf(event.type);
		if (snapshot.length === 0) return event.action;
		const ctx = this.createContext();
		let action = event.action;

		for (const { ext, handlers } of snapshot) {
			for (const handler of handlers) {
				try {
					const result = (await handler(event, ctx)) as CacheWarmingDecisionEventResult | undefined;
					if (result?.action !== undefined) action = result.action;
				} catch (err) {
					this.emitError({
						extensionPath: ext.path,
						event: event.type,
						error: err instanceof Error ? err.message : String(err),
						stack: err instanceof Error ? err.stack : undefined,
					});
				}
			}
		}

		return action;
	}

	async emitMessageEnd(event: MessageEndEvent): Promise<AgentMessage | undefined> {
		const snapshot = this.handlersOf("message_end");
		if (snapshot.length === 0) return undefined;
		const ctx = this.createContext();
		let currentMessage = event.message;
		let modified = false;

		for (const { ext, handlers } of snapshot) {
			for (const handler of handlers) {
				try {
					const currentEvent: MessageEndEvent = { ...event, message: currentMessage };
					const handlerResult = (await handler(currentEvent, ctx)) as MessageEndEventResult | undefined;
					if (!handlerResult?.message) continue;

					if (handlerResult.message.role !== currentMessage.role) {
						this.emitError({
							extensionPath: ext.path,
							event: "message_end",
							error: "message_end handlers must return a message with the same role",
						});
						continue;
					}

					currentMessage = handlerResult.message;
					modified = true;
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					const stack = err instanceof Error ? err.stack : undefined;
					this.emitError({
						extensionPath: ext.path,
						event: "message_end",
						error: message,
						stack,
					});
				}
			}
		}

		return modified ? currentMessage : undefined;
	}

	async emitToolResult(event: ToolResultEvent): Promise<ToolResultEventResult | undefined> {
		const snapshot = this.handlersOf("tool_result");
		if (snapshot.length === 0) return undefined;
		const ctx = this.createContext();
		const currentEvent: ToolResultEvent = { ...event };
		let modified = false;

		for (const { ext, handlers } of snapshot) {
			for (const handler of handlers) {
				try {
					const handlerResult = (await handler(currentEvent, ctx)) as ToolResultEventResult | undefined;
					if (!handlerResult) continue;

					if (handlerResult.content !== undefined) {
						currentEvent.content = handlerResult.content;
						// Structured content that is not replaced along with the content may no longer match it.
						if (handlerResult.structuredContent === undefined) delete currentEvent.structuredContent;
						modified = true;
					}
					if (handlerResult.details !== undefined) {
						currentEvent.details = handlerResult.details;
						modified = true;
					}
					if (handlerResult.structuredContent !== undefined) {
						currentEvent.structuredContent = handlerResult.structuredContent;
						modified = true;
					}
					if (handlerResult.isError !== undefined) {
						currentEvent.isError = handlerResult.isError;
						modified = true;
					}
					if (handlerResult.usage !== undefined) {
						currentEvent.usage = handlerResult.usage;
						modified = true;
					}
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					const stack = err instanceof Error ? err.stack : undefined;
					this.emitError({
						extensionPath: ext.path,
						event: "tool_result",
						error: message,
						stack,
					});
				}
			}
		}

		if (!modified) {
			return undefined;
		}

		return {
			content: currentEvent.content,
			details: currentEvent.details,
			structuredContent: currentEvent.structuredContent,
			isError: currentEvent.isError,
			usage: currentEvent.usage,
		};
	}

	emitToolCall(event: ToolCallEvent): ToolCallEventResult | undefined | Promise<ToolCallEventResult | undefined> {
		const groups = this.handlersOf("tool_call");
		if (groups.length === 0) return undefined;
		const ctx = this.createContext();
		let result: ToolCallEventResult | undefined;

		for (let gi = 0; gi < groups.length; gi++) {
			const handlers = groups[gi]!.handlers;
			for (let hi = 0; hi < handlers.length; hi++) {
				const raw = handlers[hi]!(event, ctx);
				if (raw !== undefined && typeof (raw as PromiseLike<unknown>)?.then === "function") {
					return this.finishEmitToolCallAsync(raw as Promise<unknown>, groups, gi, hi + 1, event, ctx, result);
				}
				if (raw) {
					result = raw as ToolCallEventResult;
					if (result.block) {
						return result;
					}
				}
			}
		}

		return result;
	}

	private async finishEmitToolCallAsync(
		pending: Promise<unknown>,
		groups: readonly { ext: Extension; handlers: ((...args: any[]) => any)[] }[],
		groupIndex: number,
		handlerIndex: number,
		event: ToolCallEvent,
		ctx: ExtensionContext,
		initialResult: ToolCallEventResult | undefined,
	): Promise<ToolCallEventResult | undefined> {
		let result = initialResult;
		const first = await pending;
		if (first) {
			result = first as ToolCallEventResult;
			if (result.block) return result;
		}
		for (let gi = groupIndex; gi < groups.length; gi++) {
			const handlers = groups[gi]!.handlers;
			for (let hi = gi === groupIndex ? handlerIndex : 0; hi < handlers.length; hi++) {
				const handlerResult = await handlers[hi]!(event, ctx);
				if (handlerResult) {
					result = handlerResult as ToolCallEventResult;
					if (result.block) return result;
				}
			}
		}
		return result;
	}

	async emitUserBash(event: UserBashEvent): Promise<UserBashEventResult | undefined> {
		const ctx = this.createContext();

		for (const { ext, handlers } of this.handlersOf("user_bash")) {
			for (const handler of handlers) {
				try {
					const handlerResult = await handler(event, ctx);
					if (handlerResult === undefined) continue;
					if (!isUserBashEventResult(handlerResult)) {
						throw new Error(
							"Invalid user_bash handler result: return undefined for local execution or exactly one valid { operations } or { result } object",
						);
					}
					return handlerResult;
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					const stack = err instanceof Error ? err.stack : undefined;
					this.emitError({
						extensionPath: ext.path,
						event: "user_bash",
						error: message,
						stack,
					});
					throw err;
				}
			}
		}

		return undefined;
	}

	/**
	 * Run the request-time transforms in two phases. `context` handlers see the conversation
	 * only and Pi restores the prompt and tool state after each; `context_with_system`
	 * handlers then see the full transcript and their output is used as returned.
	 *
	 * Handlers get a fresh array. Extensions that declare messages read-only get the message
	 * objects themselves; the first handler of an extension that does not declare it, and every
	 * handler after it, get copies, made once right before it runs so that handlers keep their order.
	 */
	async emitContext(messages: AgentMessage[]): Promise<AgentMessage[]> {
		const check = this.runtime.messageCheck;
		if (check !== undefined && this.extensions.some(isCheckedExtension)) {
			this.checkMessages(check, undefined);
			check.track(messages);
		}
		if (!this.hasHandlers("context") && !this.hasHandlers("context_with_system")) return messages;
		const ctx = this.createContext();
		let currentMessages = messages;
		let copied = false;
		let modified = false;
		const copyBefore = (ext: Extension) => {
			if (copied || ext.messagesReadOnly) return;
			// Protects the transcript from handlers that edit its messages in place. It copies the whole context, images
			// included, so it is made only for an extension that may need it. Messages that earlier handlers made are
			// copied too: they may share objects with the transcript's.
			currentMessages = structuredClone(currentMessages);
			copied = true;
		};

		const contextHandlers = this.handlersOf("context");
		let cachedVisible: AgentMessage[] | undefined;
		const totalContextHandlers =
			contextHandlers.length === 1 ? contextHandlers[0]!.handlers.length : contextHandlers.length;
		for (const { ext, handlers } of contextHandlers) {
			const beforeCopy = currentMessages;
			copyBefore(ext);
			if (currentMessages !== beforeCopy) cachedVisible = undefined;
			for (const handler of handlers) {
				try {
					let visibleMessages: AgentMessage[];
					if (totalContextHandlers === 1) {
						visibleMessages = [];
						for (let i = 0; i < currentMessages.length; i++) {
							const msg = currentMessages[i]!;
							if (msg.role !== "system") visibleMessages.push(msg);
						}
					} else {
						if (cachedVisible === undefined) {
							cachedVisible = currentMessages.filter((message) => message.role !== "system");
						}
						visibleMessages = cachedVisible.slice();
					}
					const event: ContextEvent = { type: "context", messages: visibleMessages };
					const handlerResult = (await handler(event, ctx)) as ContextEventResult | undefined;

					// Handlers may return a new list or edit event.messages in place.
					let returned: AgentMessage[] | undefined;
					if (handlerResult?.messages) {
						returned = handlerResult.messages;
					} else if (totalContextHandlers === 1) {
						let vIdx = 0;
						let unchanged = true;
						for (let i = 0; i < currentMessages.length; i++) {
							const msg = currentMessages[i]!;
							if (msg.role === "system") continue;
							if (vIdx >= visibleMessages.length || visibleMessages[vIdx++] !== msg) {
								unchanged = false;
								break;
							}
						}
						if (!unchanged || vIdx !== visibleMessages.length) {
							returned = visibleMessages;
						}
					} else if (!sameMessages(visibleMessages, cachedVisible!)) {
						returned = visibleMessages;
					}
					if (!returned) continue;
					const beforeVisible = cachedVisible ?? currentMessages.filter((message) => message.role !== "system");
					currentMessages = restoreSystemMessages(currentMessages, beforeVisible, returned);
					cachedVisible = undefined;
					modified = true;
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					const stack = err instanceof Error ? err.stack : undefined;
					this.emitError({
						extensionPath: ext.path,
						event: "context",
						error: message,
						stack,
					});
				}
			}
		}

		for (const { ext, handlers } of this.handlersOf("context_with_system")) {
			copyBefore(ext);
			for (const handler of handlers) {
				try {
					if (currentMessages === messages) {
						currentMessages = messages.slice();
					}
					const hadLeadingSystemMessage = currentMessages[0]?.role === "system";
					const event: ContextWithSystemEvent = { type: "context_with_system", messages: currentMessages };
					const handlerResult = (await handler(event, ctx)) as ContextEventResult | undefined;
					if (handlerResult?.messages && handlerResult.messages !== currentMessages) {
						currentMessages = handlerResult.messages;
						modified = true;
					} else if (!sameMessages(currentMessages, messages)) {
						modified = true;
					}
					// Providers read the prompt and initial tools from the leading system message.
					// Losing it is never intended; report it but honor the handler's output.
					if (hadLeadingSystemMessage && currentMessages[0]?.role !== "system") {
						this.emitError({
							extensionPath: ext.path,
							event: "context_with_system",
							error: "Handler removed the leading system message; the request has no prompt or initial tool declarations. Keep it at index 0 or replace a dropped prefix with getCurrentSystemMessage().",
						});
					}
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					const stack = err instanceof Error ? err.stack : undefined;
					this.emitError({
						extensionPath: ext.path,
						event: "context_with_system",
						error: message,
						stack,
					});
				}
			}
		}

		return modified || copied ? currentMessages : messages;
	}

	async emitBeforeProviderRequest(payload: unknown): Promise<unknown> {
		const snapshot = this.handlersOf("before_provider_request");
		if (snapshot.length === 0) return payload;
		const ctx = this.createContext();
		let currentPayload = payload;

		for (const { ext, handlers } of snapshot) {
			for (const handler of handlers) {
				try {
					const event: BeforeProviderRequestEvent = {
						type: "before_provider_request",
						payload: currentPayload,
					};
					const handlerResult = await handler(event, ctx);
					if (handlerResult !== undefined) {
						currentPayload = handlerResult;
					}
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					const stack = err instanceof Error ? err.stack : undefined;
					this.emitError({
						extensionPath: ext.path,
						event: "before_provider_request",
						error: message,
						stack,
					});
				}
			}
		}

		return currentPayload;
	}

	async emitBeforeProviderHeaders(headers: ProviderHeaders): Promise<ProviderHeaders> {
		const snapshot = this.handlersOf("before_provider_headers");
		if (snapshot.length === 0) return headers;
		const ctx = this.createContext();

		for (const { ext, handlers } of snapshot) {
			for (const handler of handlers) {
				try {
					// Handlers mutate `headers` in place; the return value is ignored.
					const event: BeforeProviderHeadersEvent = {
						type: "before_provider_headers",
						headers,
					};
					await handler(event, ctx);
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					const stack = err instanceof Error ? err.stack : undefined;
					this.emitError({
						extensionPath: ext.path,
						event: "before_provider_headers",
						error: message,
						stack,
					});
				}
			}
		}

		return headers;
	}

	/** `afterHandler` brings the options up to date with what a handler changed in the session, for the handlers after it. */
	async emitBeforeAgentStart(
		trigger: BeforeAgentStartTrigger,
		systemPromptOptions: BuildSystemPromptOptions,
		afterHandler?: (options: NormalizedBuildSystemPromptOptions) => void,
	): Promise<BeforeAgentStartCombinedResult> {
		const currentOptions = normalizeBuildSystemPromptOptions(systemPromptOptions);
		const snapshot = this.handlersOf("before_agent_start");
		if (snapshot.length === 0) {
			return { messages: [], systemPromptOptions: currentOptions };
		}
		const renderCurrentSystemPrompt = (): string => buildSystemPrompt(currentOptions);
		const ctx = this.createContext();
		ctx.getSystemPrompt = () => {
			this.assertActive();
			return renderCurrentSystemPrompt();
		};
		const messages: NonNullable<BeforeAgentStartEventResult["message"]>[] = [];

		for (const { ext, handlers } of snapshot) {
			for (const handler of handlers) {
				try {
					const event: BeforeAgentStartEvent = {
						...trigger,
						type: "before_agent_start",
						get systemPrompt() {
							return renderCurrentSystemPrompt();
						},
						systemPromptOptions: currentOptions,
					};
					const handlerResult = await handler(event, ctx);

					if (handlerResult) {
						const result = handlerResult as BeforeAgentStartEventResult;
						if (result.message) messages.push(result.message);
						if (result.systemPrompt !== undefined) {
							currentOptions.forceSystemPrompt = result.systemPrompt;
						}
					}
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					const stack = err instanceof Error ? err.stack : undefined;
					this.emitError({
						extensionPath: ext.path,
						event: "before_agent_start",
						error: message,
						stack,
					});
				}
				afterHandler?.(currentOptions);
			}
		}

		return { messages, systemPromptOptions: currentOptions };
	}

	async emitResourcesDiscover(
		cwd: string,
		reason: ResourcesDiscoverEvent["reason"],
	): Promise<{
		skillPaths: Array<{ path: string; extensionPath: string }>;
		promptPaths: Array<{ path: string; extensionPath: string }>;
		themePaths: Array<{ path: string; extensionPath: string }>;
	}> {
		const snapshot = this.handlersOf("resources_discover");
		if (snapshot.length === 0) {
			return { skillPaths: [], promptPaths: [], themePaths: [] };
		}
		const ctx = this.createContext();
		const skillPaths: Array<{ path: string; extensionPath: string }> = [];
		const promptPaths: Array<{ path: string; extensionPath: string }> = [];
		const themePaths: Array<{ path: string; extensionPath: string }> = [];

		for (const { ext, handlers } of snapshot) {
			for (const handler of handlers) {
				try {
					const event: ResourcesDiscoverEvent = { type: "resources_discover", cwd, reason };
					const handlerResult = await handler(event, ctx);
					const result = handlerResult as ResourcesDiscoverResult | undefined;

					if (result?.skillPaths?.length) {
						skillPaths.push(...result.skillPaths.map((path) => ({ path, extensionPath: ext.path })));
					}
					if (result?.promptPaths?.length) {
						promptPaths.push(...result.promptPaths.map((path) => ({ path, extensionPath: ext.path })));
					}
					if (result?.themePaths?.length) {
						themePaths.push(...result.themePaths.map((path) => ({ path, extensionPath: ext.path })));
					}
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					const stack = err instanceof Error ? err.stack : undefined;
					this.emitError({
						extensionPath: ext.path,
						event: "resources_discover",
						error: message,
						stack,
					});
				}
			}
		}

		return { skillPaths, promptPaths, themePaths };
	}

	/** Emit input event. Transforms chain, "handled" short-circuits. */
	async emitInput(
		text: string,
		images: ImageContent[] | undefined,
		source: InputSource,
		streamingBehavior?: "steer" | "followUp",
	): Promise<InputEventResult> {
		const snapshot = this.handlersOf("input");
		if (snapshot.length === 0) return { action: "continue" };
		const ctx = this.createContext();
		let currentText = text;
		let currentImages = images;

		for (const { ext, handlers } of snapshot) {
			for (const handler of handlers) {
				try {
					const event: InputEvent = {
						type: "input",
						text: currentText,
						images: currentImages,
						source,
						streamingBehavior,
					};
					const result = (await handler(event, ctx)) as InputEventResult | undefined;
					if (result?.action === "handled") return result;
					if (result?.action === "transform") {
						currentText = result.text;
						currentImages = result.images ?? currentImages;
					}
				} catch (err) {
					this.emitError({
						extensionPath: ext.path,
						event: "input",
						error: err instanceof Error ? err.message : String(err),
						stack: err instanceof Error ? err.stack : undefined,
					});
				}
			}
		}
		return currentText !== text || currentImages !== images
			? { action: "transform", text: currentText, images: currentImages }
			: { action: "continue" };
	}
}
