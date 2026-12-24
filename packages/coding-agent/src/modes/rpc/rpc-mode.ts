/**
 * RPC mode: Headless operation with JSON stdin/stdout protocol.
 *
 * Used for embedding the agent in other applications.
 * Receives commands as JSON on stdin, outputs events and responses as JSON on stdout.
 *
 * Protocol:
 * - Commands: JSON objects with `type` field, optional `id` for correlation
 * - Responses: JSON objects with `type: "response"`, `command`, `success`, and optional `data`/`error`
 * - Events: AgentSessionEvent objects streamed as they occur
 * - Extension UI: Extension UI requests are emitted, client responds with extension_ui_response
 */

import type { AgentSessionRuntime } from "../../core/agent-session-runtime.ts";
import type {
	ExtensionUIDialogOptions,
	ExtensionUIHost,
	ExtensionWidgetOptions,
	WorkingIndicatorOptions,
} from "../../core/extensions/index.ts";
import { IdleCollector, processHeapBytes, runtimeFullCollection } from "../../core/idle-gc.ts";
import type { ViewChannel, ViewClientEvent, ViewSheetAnswer } from "../../core/mobile-ui/host.ts";
import { VIEWS_FEATURE } from "../../core/mobile-ui/types.ts";
import {
	flushRawStdout,
	takeOverStdout,
	waitForRawStdoutBackpressure,
	writeRawStdout,
} from "../../core/output-guard.ts";
import { SubagentStreams } from "../../core/subagent-stream.ts";
import { killTrackedDetachedChildren } from "../../utils/shell.ts";
import { writeDiagnosticsToStderr } from "../diagnostics-stderr.ts";
import { type Theme, theme } from "../interactive/theme/theme.ts";
import { createJsonEventLineSerializer } from "../json-event.ts";
import { exitOnUncaughtErrors } from "../uncaught-errors.ts";
import { attachJsonlLineReader, serializeJsonLine } from "./jsonl.ts";
import { describeProviders } from "./rpc-providers.ts";
import {
	type RpcCommand,
	type RpcExtensionUIRequest,
	type RpcExtensionUIResponse,
	type RpcResponse,
	type RpcSessionState,
	type RpcSlashCommand,
	rpcPages,
} from "./rpc-types.ts";
import { serializeTreeResponse } from "./serialize-tree.ts";

// Re-export types for consumers
export type {
	RpcCommand,
	RpcExtensionUIRequest,
	RpcExtensionUIResponse,
	RpcResponse,
	RpcSessionState,
} from "./rpc-types.ts";

/**
 * Commands Pi finishes and answers when stdin ends while they run: they change what is saved, and take no longer than
 * the change. (Exiting ends the others that take time: a run, a shell command, a compaction, a provider lookup.)
 */
const FINISHED_BEFORE_EXIT: ReadonlySet<string> = new Set<RpcCommand["type"]>([
	"new_session",
	"switch_session",
	"fork",
	"clone",
	"set_model",
	"cycle_model",
	"export_html",
]);

/** What is wrong with the value a settings command sends, or undefined. Checked because these values are saved. */
function invalidSetting(command: RpcCommand): string | undefined {
	switch (command.type) {
		case "set_steering_mode":
		case "set_follow_up_mode": {
			const mode: unknown = command.mode;
			return mode === "all" || mode === "one-at-a-time" ? undefined : 'mode must be "all" or "one-at-a-time"';
		}
		case "set_auto_compaction":
		case "set_auto_retry": {
			const enabled: unknown = command.enabled;
			return typeof enabled === "boolean" ? undefined : "enabled must be true or false";
		}
		default:
			return undefined;
	}
}

/** How long those commands may keep Pi running after stdin ended, such as with an extension handler that never returns. */
const FINISH_TIMEOUT_MS = 5_000;

/**
 * Run in RPC mode.
 * Listens for JSON commands on stdin, outputs events and responses on stdout.
 */
export async function runRpcMode(runtimeHost: AgentSessionRuntime): Promise<never> {
	takeOverStdout();
	let session = runtimeHost.session;
	let unsubscribe: (() => void) | undefined;
	let unsubscribeBackpressure: (() => void) | undefined;

	const serializeEventLine = createJsonEventLineSerializer();
	const output = (obj: RpcResponse | RpcExtensionUIRequest | object) => {
		writeRawStdout(serializeJsonLine(obj));
	};
	/** Subagent runs the client follows (`subagent_subscribe`), made on the first. */
	let subagentStreams: SubagentStreams | undefined;

	const success = <T extends RpcCommand["type"]>(
		id: string | undefined,
		command: T,
		data?: object | null,
	): RpcResponse => {
		if (data === undefined) {
			return { id, type: "response", command, success: true } as RpcResponse;
		}
		return { id, type: "response", command, success: true, data } as RpcResponse;
	};

	const error = (id: string | undefined, command: string, message: string): RpcResponse => {
		return { id, type: "response", command, success: false, error: message };
	};

	// Pending extension UI requests waiting for response
	const pendingExtensionRequests = new Map<
		string,
		{ resolve: (value: any) => void; reject: (error: Error) => void }
	>();

	// The client renders views (the mobile UI kit): it sent `set_client_features` with "views".
	let clientViews = false;
	const viewChannel: ViewChannel = {
		hasNative: () => clientViews,
		keepText: false,
		send: (request) => output({ type: "extension_ui_request", id: crypto.randomUUID(), ...request }),
		// A sheet the host closes first (its timeout, an abort, the session ending) is closed on the client too.
		sheet: (request, signal) => {
			const id = crypto.randomUUID();
			return new Promise<ViewSheetAnswer | undefined>((resolve) => {
				if (inputEnded || signal.aborted) {
					void unansweredDialog(undefined).then(resolve);
					return;
				}
				const done = (answer: ViewSheetAnswer | undefined) => {
					signal.removeEventListener("abort", onAbort);
					pendingExtensionRequests.delete(id);
					resolve(answer);
				};
				const onAbort = () => {
					if (pendingExtensionRequests.has(id)) output({ type: "extension_ui_dismissed", id });
					done(undefined);
				};
				signal.addEventListener("abort", onAbort, { once: true });
				pendingExtensionRequests.set(id, {
					resolve: (response: RpcExtensionUIResponse) =>
						done("nodeId" in response || "cancelled" in response ? response : undefined),
					reject: () => done(undefined),
				});
				output({ type: "extension_ui_request", id, ...request });
			});
		},
	};

	// Extension shutdown requests (ctx.shutdown()) wait until input is attached, no command is
	// being handled, and the session is idle. See checkShutdownRequested().
	let shutdownRequested = false;
	let shuttingDown = false;
	let inputReady = false;
	// The client closed stdin: no dialog can be answered any more, so each gets its default at once.
	let inputEnded = false;
	let activeCommands = 0;
	// SIGTERM/SIGHUP received so far. Only a repeated signal forces exit during shutdown.
	let signalCount = 0;
	let idleCollector: IdleCollector | undefined;

	/**
	 * The default answer of a dialog opened after stdin ended. It comes in a later tick: an extension that asks until it gets
	 * a value would otherwise keep the shutdown from ever running.
	 */
	const unansweredDialog = <T>(defaultValue: T): Promise<T> =>
		new Promise((resolve) => setImmediate(() => resolve(defaultValue)));

	/** Helper for dialog methods with signal/timeout support */
	function createDialogPromise<T>(
		opts: ExtensionUIDialogOptions | undefined,
		defaultValue: T,
		request: Record<string, unknown>,
		parseResponse: (response: RpcExtensionUIResponse) => T,
	): Promise<T> {
		if (inputEnded) return unansweredDialog(defaultValue);
		if (opts?.signal?.aborted) return Promise.resolve(defaultValue);

		const id = crypto.randomUUID();
		return new Promise((resolve, reject) => {
			let timeoutId: ReturnType<typeof setTimeout> | undefined;

			const cleanup = () => {
				if (timeoutId) clearTimeout(timeoutId);
				opts?.signal?.removeEventListener("abort", onAbort);
				pendingExtensionRequests.delete(id);
			};

			const onAbort = () => {
				cleanup();
				resolve(defaultValue);
			};
			opts?.signal?.addEventListener("abort", onAbort, { once: true });

			if (opts?.timeout) {
				timeoutId = setTimeout(() => {
					cleanup();
					resolve(defaultValue);
				}, opts.timeout);
			}

			pendingExtensionRequests.set(id, {
				resolve: (response: RpcExtensionUIResponse) => {
					cleanup();
					resolve(parseResponse(response));
				},
				reject,
			});
			output({ type: "extension_ui_request", id, ...request } as RpcExtensionUIRequest);
		});
	}

	/**
	 * Create an extension UI context that uses the RPC protocol.
	 */
	const createExtensionUIContext = (): ExtensionUIHost => ({
		select: (title, options, opts) =>
			createDialogPromise(opts, undefined, { method: "select", title, options, timeout: opts?.timeout }, (r) =>
				"cancelled" in r && r.cancelled ? undefined : "value" in r ? r.value : undefined,
			),

		confirm: (title, message, opts) =>
			createDialogPromise(opts, false, { method: "confirm", title, message, timeout: opts?.timeout }, (r) =>
				"cancelled" in r && r.cancelled ? false : "confirmed" in r ? r.confirmed : false,
			),

		input: (title, placeholder, opts) =>
			createDialogPromise(opts, undefined, { method: "input", title, placeholder, timeout: opts?.timeout }, (r) =>
				"cancelled" in r && r.cancelled ? undefined : "value" in r ? r.value : undefined,
			),

		notify(message: string, type?: "info" | "warning" | "error"): void {
			// Fire and forget - no response needed
			output({
				type: "extension_ui_request",
				id: crypto.randomUUID(),
				method: "notify",
				message,
				notifyType: type,
			} as RpcExtensionUIRequest);
		},

		onTerminalInput(): () => void {
			// Raw terminal input not supported in RPC mode
			return () => {};
		},

		setStatus(key: string, text: string | undefined): void {
			// Fire and forget - no response needed
			output({
				type: "extension_ui_request",
				id: crypto.randomUUID(),
				method: "setStatus",
				statusKey: key,
				statusText: text,
			} as RpcExtensionUIRequest);
		},

		setWorkingMessage(_message?: string): void {
			// Working message not supported in RPC mode - requires TUI loader access
		},

		setWorkingVisible(_visible: boolean): void {
			// Working visibility not supported in RPC mode - requires TUI loader access
		},

		setWorkingIndicator(_options?: WorkingIndicatorOptions): void {
			// Working indicator customization not supported in RPC mode - requires TUI loader access
		},

		setHiddenThinkingLabel(_label?: string): void {
			// Hidden thinking label not supported in RPC mode - requires TUI message rendering access
		},

		setWidget(key: string, content: unknown, options?: ExtensionWidgetOptions): void {
			// Only support string arrays in RPC mode - factory functions are ignored
			if (content === undefined || Array.isArray(content)) {
				output({
					type: "extension_ui_request",
					id: crypto.randomUUID(),
					method: "setWidget",
					widgetKey: key,
					widgetLines: content as string[] | undefined,
					widgetPlacement: options?.placement,
				} as RpcExtensionUIRequest);
			}
			// Component factories are not supported in RPC mode - would need TUI access
		},

		setFooter(_factory: unknown): void {
			// Custom footer not supported in RPC mode - requires TUI access
		},

		setHeader(_factory: unknown): void {
			// Custom header not supported in RPC mode - requires TUI access
		},

		setTitle(title: string): void {
			// Fire and forget - host can implement terminal title control
			output({
				type: "extension_ui_request",
				id: crypto.randomUUID(),
				method: "setTitle",
				title,
			} as RpcExtensionUIRequest);
		},

		async custom() {
			// Custom UI not supported in RPC mode
			return undefined as never;
		},

		pasteToEditor(text: string): void {
			// Paste handling not supported in RPC mode - falls back to setEditorText
			this.setEditorText(text);
		},

		setEditorText(text: string): void {
			// Fire and forget - host can implement editor control
			output({
				type: "extension_ui_request",
				id: crypto.randomUUID(),
				method: "set_editor_text",
				text,
			} as RpcExtensionUIRequest);
		},

		getEditorText(): string {
			// Synchronous method can't wait for RPC response
			// Host should track editor state locally if needed
			return "";
		},

		async editor(title: string, prefill?: string): Promise<string | undefined> {
			if (inputEnded) return unansweredDialog(undefined);
			const id = crypto.randomUUID();
			return new Promise((resolve, reject) => {
				pendingExtensionRequests.set(id, {
					resolve: (response: RpcExtensionUIResponse) => {
						if ("cancelled" in response && response.cancelled) {
							resolve(undefined);
						} else if ("value" in response) {
							resolve(response.value);
						} else {
							resolve(undefined);
						}
					},
					reject,
				});
				output({ type: "extension_ui_request", id, method: "editor", title, prefill } as RpcExtensionUIRequest);
			});
		},

		addAutocompleteProvider(): void {
			// Autocomplete provider composition is not supported in RPC mode
		},

		setEditorComponent(): void {
			// Custom editor components not supported in RPC mode
		},

		getEditorComponent() {
			// Custom editor components not supported in RPC mode
			return undefined;
		},

		get theme() {
			return theme;
		},

		getAllThemes() {
			return [];
		},

		getTheme(_name: string) {
			return undefined;
		},

		setTheme(_theme: string | Theme) {
			// Theme switching not supported in RPC mode
			return { success: false, error: "Theme switching not supported in RPC mode" };
		},

		getToolsExpanded() {
			// Tool expansion not supported in RPC mode - no TUI
			return false;
		},

		setToolsExpanded(_expanded: boolean) {
			// Tool expansion not supported in RPC mode - no TUI
		},
	});

	runtimeHost.setRebindSession(async () => {
		await rebindSession();
		// stderr, never stdout: stdout carries the RPC protocol.
		writeDiagnosticsToStderr(runtimeHost.takeUnreportedDiagnostics());
	});

	const rebindSession = async (): Promise<void> => {
		session = runtimeHost.session;
		subagentStreams?.clear();
		// Subscribe before binding so events emitted by session_start handlers (e.g. appended entries) reach the client.
		unsubscribe?.();
		unsubscribeBackpressure?.();
		unsubscribe = session.subscribe((event) => {
			writeRawStdout(serializeEventLine(event));
			if (event.type === "agent_start") {
				idleCollector?.cancel();
			} else if (event.type === "agent_settled") {
				idleCollector?.schedule();
				checkShutdownRequested();
			}
		});
		unsubscribeBackpressure = session.agent.subscribe(() => waitForRawStdoutBackpressure());
		await session.bindExtensions({
			uiContext: createExtensionUIContext(),
			mode: "rpc",
			viewChannel,
			commandContextActions: {
				waitForIdle: () => session.waitForIdle(),
				newSession: async (options) => runtimeHost.newSession(options),
				fork: async (entryId, forkOptions) => {
					const result = await runtimeHost.fork(entryId, forkOptions);
					return { cancelled: result.cancelled };
				},
				navigateTree: async (targetId, options) => {
					const result = await session.navigateTree(targetId, {
						summarize: options?.summarize,
						customInstructions: options?.customInstructions,
						replaceInstructions: options?.replaceInstructions,
						label: options?.label,
					});
					return { cancelled: result.cancelled };
				},
				switchSession: async (sessionPath, options) => {
					return runtimeHost.switchSession(sessionPath, options);
				},
				reload: async () => {
					await runtimeHost.reload();
					// stderr, never stdout: stdout carries the RPC protocol.
					writeDiagnosticsToStderr(runtimeHost.takeUnreportedDiagnostics());
				},
			},
			shutdownHandler: () => {
				shutdownRequested = true;
				// An idle session has no command response or agent_settled left to check the flag.
				// Check on the next tick so the requesting handler finishes first.
				setImmediate(checkShutdownRequested);
			},
			onError: (err) => {
				output({ type: "extension_error", extensionPath: err.extensionPath, event: err.event, error: err.error });
			},
		});
	};

	const registerSignalHandlers = (): void => {
		const signals: NodeJS.Signals[] = ["SIGTERM", "SIGHUP"];

		for (const signal of signals) {
			const exitCode = signal === "SIGHUP" ? 129 : 143;
			// Handlers stay registered until exit: without one, a signal during shutdown would kill
			// the process before dispose() finishes (for example a pending MCP token refresh).
			process.on(signal, () => {
				signalCount++;
				killTrackedDetachedChildren();
				if (!shuttingDown) {
					void shutdown(exitCode, signal);
				} else if (signalCount > 1) {
					// Process managers often close stdin and send SIGTERM together, so one signal
					// during shutdown is not a request to skip cleanup; a repeated one is.
					process.exit(exitCode);
				}
			});
		}
	};

	registerSignalHandlers();
	exitOnUncaughtErrors();

	// Attach stdin before rebindSession() so extension dialogs opened during session_start
	// can receive extension_ui_response lines instead of deadlocking (#12147). Regular RPC
	// commands arriving during startup are buffered and drained once rebindSession() completes.
	let sessionReady = false;
	const bufferedStartupLines: string[] = [];
	let inputEndedBeforeReady = false;
	let dispatchInputLine: ((line: string) => Promise<void>) | undefined;
	/** The running commands of FINISHED_BEFORE_EXIT. */
	const unanswered = new Set<Promise<void>>();

	const onInputEnd = () => {
		inputEnded = true;
		// Cancel any dialog waiting on a closed stdin so rebindSession() or its command can finish.
		for (const [id, pending] of pendingExtensionRequests) {
			pendingExtensionRequests.delete(id);
			pending.resolve({ type: "extension_ui_response", id, cancelled: true });
		}
		if (!sessionReady) {
			inputEndedBeforeReady = true;
			return;
		}
		// In the next tick: the line reader hands over a last line without a line break at this event too.
		setImmediate(() => {
			if (unanswered.size === 0) {
				void shutdown();
				return;
			}
			setTimeout(() => void shutdown(), FINISH_TIMEOUT_MS);
			void Promise.all(unanswered).then(() => shutdown());
		});
	};
	process.stdin.on("end", onInputEnd);

	let detachInput = () => {};
	detachInput = (() => {
		const detachJsonl = attachJsonlLineReader(process.stdin, (line) => {
			if (!sessionReady || !dispatchInputLine) {
				try {
					const parsed = JSON.parse(line) as unknown;
					if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && "type" in parsed) {
						if (parsed.type === "extension_ui_response") {
							const response = parsed as RpcExtensionUIResponse;
							const pending = pendingExtensionRequests.get(response.id);
							if (pending) {
								pendingExtensionRequests.delete(response.id);
								pending.resolve(response);
							}
							return;
						}
						if (parsed.type === "extension_ui_event") {
							session.extensionRunner.handleViewEvent(parsed as ViewClientEvent);
							return;
						}
					}
				} catch {
					// Malformed startup lines are processed through the normal error path once ready.
				}
				bufferedStartupLines.push(line);
				return;
			}
			void dispatchInputLine(line);
		});
		return () => {
			detachJsonl();
			process.stdin.off("end", onInputEnd);
		};
	})();

	await rebindSession();

	// Handle a single command
	const handleCommand = async (command: RpcCommand): Promise<RpcResponse | undefined> => {
		const id = command.id;
		const invalid = invalidSetting(command);
		if (invalid) return error(id, command.type, invalid);

		switch (command.type) {
			// =================================================================
			// Prompting
			// =================================================================

			case "prompt": {
				// Start prompt handling immediately, but emit the authoritative response only after
				// prompt preflight succeeds. Queued and immediately handled prompts also count as success.
				let preflightSucceeded = false;
				// Extension commands run inside prompt(); defer shutdown requests until it settles.
				activeCommands++;
				void session
					.prompt(command.message, {
						images: command.images,
						streamingBehavior: command.streamingBehavior,
						source: "rpc",
						preflightResult: (disposition) => {
							preflightSucceeded = true;
							output(success(id, "prompt", { disposition }));
						},
						onDeferredError: (e) => {
							if (!preflightSucceeded) output(error(id, "prompt", e.message));
						},
					})
					.catch((e) => {
						if (!preflightSucceeded) {
							output(error(id, "prompt", e.message));
						}
					})
					.finally(() => {
						endCommand();
						checkShutdownRequested();
					});
				return undefined;
			}

			case "steer": {
				const disposition = await session.steer(command.message, command.images, { source: "rpc" });
				return success(id, "steer", { disposition });
			}

			case "follow_up": {
				const disposition = await session.followUp(command.message, command.images, { source: "rpc" });
				return success(id, "follow_up", { disposition });
			}

			case "abort": {
				await session.abort();
				return success(id, "abort");
			}

			case "clear_queue": {
				return success(id, "clear_queue", session.clearQueue());
			}

			case "new_session": {
				const options = command.parentSession ? { parentSession: command.parentSession } : undefined;
				const result = await runtimeHost.newSession(options);
				return success(id, "new_session", result);
			}

			// =================================================================
			// State
			// =================================================================

			case "get_state": {
				const state: RpcSessionState = {
					model: session.model,
					thinkingLevel: session.thinkingLevel,
					isStreaming: session.isStreaming,
					isCompacting: session.isCompacting,
					steeringMode: session.steeringMode,
					followUpMode: session.followUpMode,
					sessionFile: session.sessionFile,
					sessionId: session.sessionId,
					sessionName: session.sessionName,
					autoCompactionEnabled: session.autoCompactionEnabled,
					messageCount: session.messages.length,
					pendingMessageCount: session.pendingMessageCount,
					steering: session.getSteeringMessages(),
					followUp: session.getFollowUpMessages(),
				};
				return success(id, "get_state", state);
			}

			// =================================================================
			// Model
			// =================================================================

			case "set_model": {
				const models = session.modelRuntime.getAvailableSnapshot();
				const model = models.find((m) => m.provider === command.provider && m.id === command.modelId);
				if (!model) {
					return error(id, "set_model", `Model not found: ${command.provider}/${command.modelId}`);
				}
				await session.setModel(model);
				return success(id, "set_model", model);
			}

			case "cycle_model": {
				const result = await session.cycleModel();
				if (!result) {
					return success(id, "cycle_model", null);
				}
				return success(id, "cycle_model", result);
			}

			case "get_available_models": {
				const models = session.modelRuntime.getAvailableSnapshot();
				return success(id, "get_available_models", { models });
			}

			case "get_providers": {
				const providers = await describeProviders(session.modelRuntime, AbortSignal.timeout(15_000));
				return success(id, "get_providers", { providers });
			}

			// =================================================================
			// Thinking
			// =================================================================

			case "set_thinking_level": {
				session.setThinkingLevel(command.level);
				return success(id, "set_thinking_level");
			}

			case "cycle_thinking_level": {
				const level = session.cycleThinkingLevel();
				if (!level) {
					return success(id, "cycle_thinking_level", null);
				}
				return success(id, "cycle_thinking_level", { level });
			}

			case "get_available_thinking_levels": {
				const levels = session.getAvailableThinkingLevels();
				return success(id, "get_available_thinking_levels", { levels });
			}

			// =================================================================
			// Queue Modes
			// =================================================================

			case "set_steering_mode": {
				session.setSteeringMode(command.mode);
				return success(id, "set_steering_mode");
			}

			case "set_follow_up_mode": {
				session.setFollowUpMode(command.mode);
				return success(id, "set_follow_up_mode");
			}

			// =================================================================
			// Compaction
			// =================================================================

			case "compact": {
				const result = await session.compact(command.customInstructions);
				return success(id, "compact", result);
			}

			case "set_auto_compaction": {
				session.setAutoCompactionEnabled(command.enabled);
				return success(id, "set_auto_compaction");
			}

			// =================================================================
			// Retry
			// =================================================================

			case "set_auto_retry": {
				session.setAutoRetryEnabled(command.enabled);
				return success(id, "set_auto_retry");
			}

			case "abort_retry": {
				session.abortRetry();
				return success(id, "abort_retry");
			}

			// =================================================================
			// Bash
			// =================================================================

			case "bash": {
				// The command belongs to the session it was sent to, in that project's folder.
				const target = session;
				const eventResult = await target.extensionRunner.emitUserBash({
					type: "user_bash",
					command: command.command,
					excludeFromContext: command.excludeFromContext ?? false,
					cwd: target.sessionManager.getCwd(),
				});
				const replaced = runtimeHost.session !== target;

				if (eventResult?.result) {
					// (An extension ran it: the client gets the output, also when its session is closed by now.)
					if (!replaced) {
						target.recordBashResult(command.command, eventResult.result, {
							excludeFromContext: command.excludeFromContext,
						});
					}
					return success(id, "bash", eventResult.result);
				}
				if (replaced) return error(id, "bash", "The session was replaced before the command ran");

				const result = await target.executeBash(command.command, undefined, {
					excludeFromContext: command.excludeFromContext,
					id,
					operations: eventResult?.operations,
				});
				return success(id, "bash", result);
			}

			case "abort_bash": {
				session.abortBash();
				return success(id, "abort_bash");
			}

			// =================================================================
			// Session
			// =================================================================

			case "get_session_stats": {
				const stats = session.getSessionStats();
				return success(id, "get_session_stats", stats);
			}

			case "export_html": {
				const path = await session.exportToHtml(command.outputPath);
				return success(id, "export_html", { path });
			}

			case "switch_session": {
				const result = await runtimeHost.switchSession(command.sessionPath);
				return success(id, "switch_session", result);
			}

			case "fork": {
				const result = await runtimeHost.fork(command.entryId);
				return success(id, "fork", { text: result.selectedText, cancelled: result.cancelled });
			}

			case "clone": {
				const leafId = session.sessionManager.getLeafId();
				if (!leafId) {
					return error(id, "clone", "Cannot clone session: no current entry selected");
				}
				const result = await runtimeHost.fork(leafId, { position: "at" });
				return success(id, "clone", { cancelled: result.cancelled });
			}

			case "get_fork_messages": {
				const messages = session.getUserMessagesForForking();
				return success(id, "get_fork_messages", { messages });
			}

			case "get_entries": {
				const sessionManager = session.sessionManager;
				const entries =
					command.since === undefined
						? sessionManager.getEntries()
						: sessionManager.getEntriesAfter(command.since);
				if (!entries) return error(id, "get_entries", `Entry not found: ${command.since}`);
				return success(id, "get_entries", { entries, leafId: sessionManager.getLeafId() });
			}

			case "get_tree": {
				const sessionManager = session.sessionManager;
				return success(id, "get_tree", { tree: sessionManager.getTree(), leafId: sessionManager.getLeafId() });
			}

			case "get_last_assistant_text": {
				const text = session.getLastAssistantText();
				return success(id, "get_last_assistant_text", { text });
			}

			case "set_session_name": {
				const name = command.name.trim();
				if (!name) {
					return error(id, "set_session_name", "Session name cannot be empty");
				}
				session.setSessionName(name);
				return success(id, "set_session_name");
			}

			// =================================================================
			// Messages
			// =================================================================

			case "get_messages": {
				return success(id, "get_messages", { messages: session.messages });
			}

			// =================================================================
			// Commands (available for invocation via prompt)
			// =================================================================

			case "get_commands": {
				const commands: RpcSlashCommand[] = [];

				for (const command of session.extensionRunner.getRegisteredCommands()) {
					commands.push({
						name: command.invocationName,
						description: command.description,
						source: "extension",
						sourceInfo: command.sourceInfo,
					});
				}

				for (const template of session.promptTemplates) {
					commands.push({
						name: template.name,
						description: template.description,
						source: "prompt",
						sourceInfo: template.sourceInfo,
					});
				}

				for (const skill of session.resourceLoader.getSkills().skills) {
					commands.push({
						name: `skill:${skill.name}`,
						description: skill.description,
						source: "skill",
						sourceInfo: skill.sourceInfo,
					});
				}

				return success(id, "get_commands", { commands });
			}

			// =================================================================
			// Subagents (read-only live views)
			// =================================================================

			case "subagent_subscribe": {
				subagentStreams ??= new SubagentStreams({
					getSession: () => session,
					send: output,
					sendJson: (json) => writeRawStdout(`${json}\n`),
				}).withFixedLimits();
				subagentStreams.subscribe(command.runId);
				return success(id, "subagent_subscribe");
			}

			case "subagent_unsubscribe": {
				subagentStreams?.unsubscribe(command.runId);
				return success(id, "subagent_unsubscribe");
			}

			// =================================================================
			// Client features
			// =================================================================

			case "set_client_features": {
				const features = Array.isArray(command.features) ? command.features : [];
				clientViews = features.includes(VIEWS_FEATURE);
				// Views set before (at session start, say) reach the client now; their text widgets go.
				if (clientViews) session.extensionRunner.resyncViews();
				return success(id, "set_client_features", { features: clientViews ? [VIEWS_FEATURE] : [] });
			}

			// =================================================================
			// Package pages and Home tiles
			// =================================================================

			case "get_pages": {
				return success(id, "get_pages", { pages: rpcPages(session.extensionRunner.getRegisteredPages()) });
			}

			case "open_page": {
				if (!clientViews) return error(id, "open_page", 'Send set_client_features with "views" first');
				await session.extensionRunner.openPage(command.key);
				return success(id, "open_page", { viewKey: command.key });
			}

			case "close_page": {
				await session.extensionRunner.closePage(command.key);
				return success(id, "close_page");
			}

			default: {
				const unknownCommand = command as { type: string };
				return error(id, unknownCommand.type, `Unknown command: ${unknownCommand.type}`);
			}
		}
	};

	const idleCollect = runtimeFullCollection();
	idleCollector = idleCollect
		? new IdleCollector({
				collect: idleCollect,
				heapBytes: processHeapBytes,
				isBusy: () => session.isStreaming || session.isCompacting || activeCommands > 0,
			})
		: undefined;

	/** A command (or a prompt it started) ended. The last one schedules the idle collection that its arrival cancelled. */
	function endCommand(): void {
		activeCommands--;
		if (activeCommands === 0 && !session.isStreaming && !session.isCompacting) idleCollector?.schedule();
	}

	/** Dispose the runtime and exit. Runs once; later calls (stdin EOF after a signal) do nothing. */
	async function shutdown(exitCode = 0, signal?: NodeJS.Signals): Promise<void> {
		if (shuttingDown) return;
		shuttingDown = true;
		idleCollector?.dispose();
		subagentStreams?.clear();
		unsubscribe?.();
		unsubscribeBackpressure?.();
		await runtimeHost.dispose();
		detachInput();
		process.stdin.pause();
		if (signal !== "SIGTERM") {
			await flushRawStdout();
		}
		// dispose() only starts killing a running `bash` command, which on Windows loses the race with
		// exit. After the last await, so it also catches a shell spawned after the abort.
		killTrackedDetachedChildren();
		process.exit(exitCode);
	}

	/**
	 * Shut down if an extension requested it and nothing still needs the process: input is attached,
	 * no command (including a prompt that has not settled) is being handled, and the session is idle.
	 * Each of those ending calls this again.
	 */
	function checkShutdownRequested(): void {
		if (!shutdownRequested || shuttingDown || !inputReady || activeCommands > 0 || !session.isIdle) return;
		void shutdown();
	}

	const handleInputLine = async (line: string) => {
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch (parseError: unknown) {
			output(
				error(
					undefined,
					"parse",
					`Failed to parse command: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
				),
			);
			await waitForRawStdoutBackpressure();
			return;
		}
		// (`null` would fail reading the command's id, also in the error response.)
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			output(error(undefined, "parse", "Failed to parse command: not a JSON object"));
			await waitForRawStdoutBackpressure();
			return;
		}

		// Handle extension UI responses
		if (
			typeof parsed === "object" &&
			parsed !== null &&
			"type" in parsed &&
			parsed.type === "extension_ui_response"
		) {
			const response = parsed as RpcExtensionUIResponse;
			const pending = pendingExtensionRequests.get(response.id);
			if (pending) {
				pendingExtensionRequests.delete(response.id);
				pending.resolve(response);
			}
			return;
		}

		// A view's tap, change or submit: checked against the view, then a `view_event` for extensions. No response.
		if (typeof parsed === "object" && parsed !== null && "type" in parsed && parsed.type === "extension_ui_event") {
			session.extensionRunner.handleViewEvent(parsed as ViewClientEvent);
			return;
		}

		const command = parsed as RpcCommand;
		const running = runCommand(command);
		if (FINISHED_BEFORE_EXIT.has(command.type)) {
			unanswered.add(running);
			void running.finally(() => unanswered.delete(running));
		}
		await running;
	};

	/** Handle a command and write its response. */
	const runCommand = async (command: RpcCommand): Promise<void> => {
		idleCollector?.cancel();
		activeCommands++;
		try {
			let response: RpcResponse | undefined;
			try {
				response = await handleCommand(command);
			} finally {
				endCommand();
			}
			if (response) {
				if (response.success && response.command === "get_tree") {
					writeRawStdout(serializeTreeResponse(response));
				} else {
					output(response);
				}
				await waitForRawStdoutBackpressure();
			}
		} catch (commandError: unknown) {
			output(
				error(
					command.id,
					command.type,
					commandError instanceof Error ? commandError.message : String(commandError),
				),
			);
			await waitForRawStdoutBackpressure();
		}
		// After a failed command too: the shutdown may have been requested while it ran.
		checkShutdownRequested();
	};

	dispatchInputLine = handleInputLine;
	sessionReady = true;
	inputReady = true;
	const startupPromises: Promise<void>[] = [];
	if (bufferedStartupLines.length > 0) {
		for (const line of bufferedStartupLines.splice(0)) {
			startupPromises.push(handleInputLine(line));
		}
	}
	if (inputEndedBeforeReady) {
		void Promise.all(startupPromises).then(() => shutdown());
	}
	// Handle a shutdown requested during startup (e.g. from session_start).
	checkShutdownRequested();

	// Keep process alive forever
	return new Promise(() => {});
}
