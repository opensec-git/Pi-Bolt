/**
 * Print mode (single-shot): Send prompts, output result, exit.
 *
 * Used for:
 * - `pi -p "prompt"` - text output
 * - `pi --mode json "prompt"` - JSON event stream
 */

import type { AssistantMessage, ImageContent } from "@earendil-works/pi-ai";
import { sanitizeTerminalText } from "@earendil-works/pi-tui";
import type { AgentSessionRuntime } from "../core/agent-session-runtime.ts";
import { flushRawStdout, waitForRawStdoutBackpressure, writeRawStdout } from "../core/output-guard.ts";
import { killTrackedDetachedChildren } from "../utils/shell.ts";
import { writeDiagnosticsToStderr } from "./diagnostics-stderr.ts";
import { createJsonEventLineSerializer } from "./json-event.ts";
import { exitOnUncaughtErrors } from "./uncaught-errors.ts";

/**
 * Options for print mode.
 */
export interface PrintModeOptions {
	/** Output mode: "text" for final response only, "json" for all events */
	mode: "text" | "json";
	/** Array of additional prompts to send after initialMessage */
	messages?: string[];
	/** First message to send (may contain @file content) */
	initialMessage?: string;
	/** Text of files and stdin to put before the initial message, once its command is expanded */
	initialAttachedText?: string;
	/** Images to attach to the initial message */
	initialImages?: ImageContent[];
}

/**
 * How long disposal may take before pi exits anyway, after the run or after the first SIGTERM/SIGHUP. Disposal can
 * wait on things outside pi's control, such as a stdio MCP server's descendant that keeps its pipes open
 * (upstream #12238).
 */
const DISPOSE_TIMEOUT_MS = 5_000;

/**
 * Run in print (single-shot) mode.
 * Sends prompts to the agent and outputs the result.
 */
export async function runPrintMode(runtimeHost: AgentSessionRuntime, options: PrintModeOptions): Promise<number> {
	const { mode, messages = [], initialMessage, initialAttachedText, initialImages } = options;
	let exitCode = 0;
	let session = runtimeHost.session;
	// Why the current prompt's overflow recovery gave up, if it did. Recovery removes the failed reply before it
	// compacts, so when it fails the session ends without an assistant message that says so.
	let overflowRecoveryFailure: string | undefined;
	/** The last reply the current prompt produced, as it ended. */
	let promptReply: AssistantMessage | undefined;
	/** Whether a prompt of this run has had a reply: without one, the session's last reply is of an earlier run. */
	let replied = false;
	/** The session's last message before the current prompt: a reply it still ends on is not the prompt's. */
	let beforePrompt: unknown;
	/** The session's last message before the first prompt. */
	let beforeRun: unknown;
	let unsubscribe: (() => void) | undefined;
	let unsubscribeBackpressure: (() => void) | undefined;
	let disposing: Promise<void> | undefined;
	// SIGTERM/SIGHUP received so far. Only a repeated signal forces exit during disposal.
	let signalCount = 0;
	const signalCleanupHandlers: Array<() => void> = [];

	// Callers share one disposal, so a signal during the final disposal waits for it to finish.
	const disposeRuntime = (): Promise<void> => {
		disposing ??= (async () => {
			unsubscribe?.();
			unsubscribeBackpressure?.();
			await runtimeHost.dispose();
		})();
		return disposing;
	};

	const registerSignalHandlers = (): void => {
		const signals: NodeJS.Signals[] = ["SIGTERM", "SIGHUP"];

		for (const signal of signals) {
			const exitCode = signal === "SIGHUP" ? 129 : 143;
			const handler = () => {
				signalCount++;
				killTrackedDetachedChildren();
				if (signalCount > 1) process.exit(exitCode);
				// The first signal waits for disposal, but not forever (upstream #12238).
				const forceExit = setTimeout(() => process.exit(exitCode), DISPOSE_TIMEOUT_MS);
				void disposeRuntime().finally(() => {
					clearTimeout(forceExit);
					process.exit(exitCode);
				});
			};
			process.on(signal, handler);
			signalCleanupHandlers.push(() => process.off(signal, handler));
		}
	};

	registerSignalHandlers();
	// (Kept after the run: main exits once it returns, and a rejection can surface in between.)
	exitOnUncaughtErrors();

	runtimeHost.setRebindSession(async () => {
		// The messages of a session a command opened are not this run's either.
		beforePrompt = beforeRun = runtimeHost.session.state.messages.at(-1);
		await rebindSession();
		writeDiagnosticsToStderr(runtimeHost.takeUnreportedDiagnostics());
	});

	const rebindSession = async (): Promise<void> => {
		session = runtimeHost.session;
		// Subscribe before binding so events emitted by session_start handlers (e.g. appended entries) reach the JSON output.
		unsubscribe?.();
		unsubscribeBackpressure?.();
		const serializeEventLine = mode === "json" ? createJsonEventLineSerializer() : undefined;
		unsubscribe = session.subscribe((event) => {
			if (event.type === "compaction_end" && event.reason === "overflow" && !event.result && !event.willRetry) {
				overflowRecoveryFailure = event.errorMessage ?? "Context overflow recovery did not complete";
			}
			if (event.type === "message_end" && event.message.role === "assistant") {
				promptReply = event.message as AssistantMessage;
				replied = true;
			}
			if (serializeEventLine) writeRawStdout(serializeEventLine(event));
		});
		if (mode === "json") {
			unsubscribeBackpressure = session.agent.subscribe(() => waitForRawStdoutBackpressure());
		}
		await session.bindExtensions({
			mode: mode === "json" ? "json" : "print",
			commandContextActions: {
				waitForIdle: () => session.waitForIdle(),
				newSession: async (newSessionOptions) => runtimeHost.newSession(newSessionOptions),
				fork: async (entryId, forkOptions) => {
					const result = await runtimeHost.fork(entryId, forkOptions);
					return { cancelled: result.cancelled };
				},
				navigateTree: async (targetId, navigateOptions) => {
					const result = await session.navigateTree(targetId, {
						summarize: navigateOptions?.summarize,
						customInstructions: navigateOptions?.customInstructions,
						replaceInstructions: navigateOptions?.replaceInstructions,
						label: navigateOptions?.label,
					});
					return { cancelled: result.cancelled };
				},
				switchSession: async (sessionPath, switchOptions) => {
					return runtimeHost.switchSession(sessionPath, switchOptions);
				},
				reload: async () => {
					await runtimeHost.reload();
					writeDiagnosticsToStderr(runtimeHost.takeUnreportedDiagnostics());
				},
			},
			onError: (err) => {
				console.error(`Extension error (${err.extensionPath}): ${err.error}`);
			},
		});
	};

	try {
		if (mode === "json") {
			const header = session.sessionManager.getHeader();
			if (header) {
				writeRawStdout(`${JSON.stringify(header)}\n`);
			}
		}

		await rebindSession();
		beforeRun = session.state.messages.at(-1);

		if (initialMessage) {
			overflowRecoveryFailure = undefined;
			promptReply = undefined;
			beforePrompt = session.state.messages.at(-1);
			await session.prompt(initialMessage, { images: initialImages, attachedText: initialAttachedText });
			// An extension command's own prompt runs after the command returns.
			await session.waitForExtensionMessages();
		}

		for (const message of messages) {
			overflowRecoveryFailure = undefined;
			promptReply = undefined;
			beforePrompt = session.state.messages.at(-1);
			await session.prompt(message);
			await session.waitForExtensionMessages();
		}

		// The run's outcome is its last prompt's: the last reply that prompt produced, as it ended (a retry or an overflow
		// recovery may take it out of the session afterwards, and an extension may add messages after it). A failed,
		// aborted or truncated reply, or an overflow recovery that gave up, exits 1 in both modes; a prompt that ran no
		// turn (a command) exits 0. JSON mode reports the failure in its events only.
		const state = session.state;
		const lastMessage = state.messages[state.messages.length - 1];
		// (A session that emits no message events: the reply is its last message, when the prompt added it.)
		const reply =
			promptReply ??
			(lastMessage?.role === "assistant" && lastMessage !== beforePrompt
				? (lastMessage as AssistantMessage)
				: undefined);

		if (overflowRecoveryFailure !== undefined && (!reply || reply.stopReason === "error")) {
			if (mode === "text") console.error(sanitizeTerminalText(overflowRecoveryFailure));
			exitCode = 1;
		} else if (reply && (reply.stopReason === "error" || reply.stopReason === "aborted")) {
			if (mode === "text") {
				console.error(sanitizeTerminalText(reply.errorMessage || `Request ${reply.stopReason}`));
			}
			exitCode = 1;
		} else {
			// (An extension's message may follow the reply: the prompt's reply is printed all the same.)
			const answer =
				lastMessage?.role === "custom" && reply
					? state.messages.findLast((message) => message.role !== "custom")
					: lastMessage;
			// A command that ran no turn in a resumed session prints nothing, not that session's old reply.
			const isOldReply = (initialMessage || messages.length > 0) && !replied && answer === beforeRun;
			if (mode === "text" && answer?.role === "assistant" && !isOldReply) {
				for (const content of (answer as AssistantMessage).content) {
					if (content.type === "text") {
						// The reply as text: escape sequences in it would act on the terminal it is printed to.
						writeRawStdout(`${sanitizeTerminalText(content.text)}\n`);
					}
				}
			}
			if (reply?.stopReason === "length") {
				if (mode === "text") {
					console.error("Response was truncated: the model reached its output token limit.");
				}
				exitCode = 1;
			}
		}

		return exitCode;
	} catch (error: unknown) {
		console.error(error instanceof Error ? error.message : String(error));
		exitCode = 1;
		return 1;
	} finally {
		// Keep the signal handlers until disposal is done: without one, a signal would kill the
		// process mid-dispose (for example during a pending MCP token refresh).
		let timer: ReturnType<typeof setTimeout> | undefined;
		const disposed = await Promise.race([
			disposeRuntime().then(() => true),
			new Promise<false>((resolve) => {
				timer = setTimeout(() => resolve(false), DISPOSE_TIMEOUT_MS);
			}),
		]);
		clearTimeout(timer);
		for (const cleanup of signalCleanupHandlers) {
			cleanup();
		}
		await flushRawStdout();
		if (!disposed) {
			// What disposal still waits on would keep the process alive after the answer (upstream #12238).
			console.error(`Shutdown did not finish within ${DISPOSE_TIMEOUT_MS / 1000} seconds; exiting.`);
			process.exit(exitCode);
		}
	}
}
