/**
 * ACP mode (`--acp`): Pi as an Agent Client Protocol agent (https://agentclientprotocol.com), so editors that speak ACP
 * (Zed, JetBrains IDEs, VS Code and Neovim through their ACP clients) run Pi in their agent panel. The editor starts the
 * process and talks JSON-RPC over stdin and stdout.
 *
 * Every ACP session is a Pi session of its own, created as the other modes create theirs (the same runtime factory, so
 * settings, extensions, skills, prompt templates, MCP servers, and project trust apply as usual) in the directory the
 * editor names. Sessions are Pi's session files: `session/list` and `session/load` find the sessions of the terminal too,
 * and a session started in the editor resumes with `pi --session`. Pi runs its own tools; the editor sees each call with
 * its file locations, edits as diffs, and command output (in a terminal view, for editors that take one). Extension
 * dialogs reach the user as permission requests (confirm, select) and forms (input, editor), when the editor offers them.
 */

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { COMMAND_NAME, getDocsPath, PRODUCT_NAME, VERSION } from "../../config.ts";
import type { AgentSession } from "../../core/agent-session.ts";
import {
	type AgentSessionRuntime,
	type CreateAgentSessionRuntimeFactory,
	createAgentSessionRuntime,
} from "../../core/agent-session-runtime.ts";
import type { AgentSessionRuntimeDiagnostic } from "../../core/agent-session-services.ts";
import { formatNoApiKeyFoundMessage } from "../../core/auth-guidance.ts";
import type { ExtensionUIDialogOptions, ExtensionUIHost, SessionStartEvent } from "../../core/extensions/index.ts";
import { findExactModelReferenceMatch } from "../../core/model-resolver.ts";
import {
	flushRawStdout,
	takeOverStdout,
	waitForRawStdoutBackpressure,
	writeRawStdout,
} from "../../core/output-guard.ts";
import { splitSlashCommand } from "../../core/prompt-templates.ts";
import { type SessionInfo as PiSessionInfo, readSessionId, SessionManager } from "../../core/session-manager.ts";
import { SettingsManager } from "../../core/settings-manager.ts";
import { writeDiagnosticsToStderr } from "../../modes/diagnostics-stderr.ts";
import { attachJsonlLineReader } from "../../modes/rpc/jsonl.ts";
import { exitOnUncaughtErrors } from "../../modes/uncaught-errors.ts";
import { pathsEqual } from "../../utils/paths.ts";
import { killTrackedDetachedChildren } from "../../utils/shell.ts";
import { clientUIContext, settleWithin } from "../client-ui.ts";
import { errorText, isRecord, JsonRpcConnection, JsonRpcError } from "../json-rpc.ts";
import { READ_ONLY_TOOLS, setSessionMcpServers, setSessionReadOnly } from "./extension.ts";
import {
	bashExitCode,
	bashOutputTail,
	bashResultContent,
	fenced,
	type OutputTail,
	promptToPi,
	replayMessages,
	resultText,
	runError,
	stopReasonOf,
	TERMINAL_START,
	type TerminalSent,
	terminalOutputDelta,
	toolCallInfo,
	toolPath,
	toolResultContent,
} from "./translate.ts";
import {
	ACP_PROTOCOL_VERSION,
	AcpErrorCode,
	type AvailableCommand,
	type ClientCapabilities,
	type ConfigOption,
	type ContentBlock,
	type CreateElicitationResponse,
	type InitializeResponse,
	type McpServer,
	type PermissionOption,
	type RequestPermissionResponse,
	type SessionInfo,
	type SessionModeState,
	type SessionUpdate,
	type StopReason,
	type ToolCallContent,
} from "./types.ts";

export { acpExtension } from "./extension.ts";

export interface AcpModeOptions {
	/** The runtime factory of main.ts, which builds each session as the other modes build theirs. */
	createRuntime: CreateAgentSessionRuntimeFactory;
	agentDir: string;
	/** Session directory from `--session-dir` or the environment; otherwise each directory's setting or default. */
	sessionDir?: string;
	/** `--offline`: no model catalog refresh. */
	offline?: boolean;
}

/** Files larger than this get no diff (an editor would not show it well, and reading it costs). */
const MAX_DIFF_BYTES = 1024 * 1024;
/** Live command output sent while a command runs: the end of it, at most this many characters, every 250 ms. */
const MAX_LIVE_OUTPUT_CHARS = 64 * 1024;
const LIVE_OUTPUT_INTERVAL_MS = 250;
const SESSION_LIST_PAGE_SIZE = 50;

/** Built-in commands ACP mode runs itself; Pi's other built-in commands need its terminal UI. */
const ACP_COMMANDS: AvailableCommand[] = [
	{
		name: "compact",
		description: "Compact the conversation",
		input: { hint: "optional instructions for the summary" },
	},
	{ name: "name", description: "Name this session", input: { hint: "session name" } },
	{ name: "model", description: "Set the model", input: { hint: "provider/model" } },
	{ name: "thinking", description: "Set the thinking level", input: { hint: "level" } },
	{ name: "session", description: "Show session info and stats" },
	{
		name: "export",
		description: "Export the session (HTML, or JSONL for a .jsonl path)",
		input: { hint: "optional file path" },
	},
	{ name: "reload", description: "Reload extensions, skills, prompt templates and context files" },
];
const ACP_COMMAND_NAMES = new Set(ACP_COMMANDS.map((command) => command.name));

type AcpModeId = "default" | "read-only";
const ACP_MODES: { id: AcpModeId; name: string; description: string }[] = [
	{ id: "default", name: "Default", description: "Pi's usual tools: it reads, edits, and runs commands" },
	{ id: "read-only", name: "Read-only", description: "Only tools that read: read, grep, find, and ls" },
];

/** Runs ACP on stdin and stdout until the editor closes them. */
export async function runAcpMode(options: AcpModeOptions): Promise<never> {
	takeOverStdout();
	const agent = new AcpAgent(options, (line) => writeRawStdout(line));
	let shuttingDown = false;
	const shutdown = async (exitCode: number, flush: boolean) => {
		if (shuttingDown) process.exit(exitCode);
		shuttingDown = true;
		detach();
		process.stdin.pause();
		await agent.dispose();
		if (flush) await flushRawStdout();
		process.exit(exitCode);
	};
	const signals: NodeJS.Signals[] = process.platform === "win32" ? ["SIGTERM"] : ["SIGTERM", "SIGHUP"];
	for (const signal of signals) {
		process.on(signal, () => {
			killTrackedDetachedChildren();
			void shutdown(signal === "SIGHUP" ? 129 : 143, false);
		});
	}
	exitOnUncaughtErrors();
	const detach = agent.attach(process.stdin, () => void shutdown(0, true));
	return new Promise<never>(() => {});
}

/** The agent side of one ACP connection. Exported for tests, which drive it without stdio. */
export class AcpAgent {
	readonly connection: JsonRpcConnection;
	private readonly options: AcpModeOptions;
	private readonly sessions = new Map<string, AcpSession>();
	/** Sessions being opened from their files by `session/load` or `session/resume`, by id. */
	private readonly loading = new Map<string, Promise<AcpSession>>();
	private clientCapabilities: ClientCapabilities = {};
	/** Session creation runs one at a time: extensions load and project trust is decided per session. */
	private creating: Promise<unknown> = Promise.resolve();
	private refreshedModels = false;
	/** Files of the sessions `session/list` has shown, by id: found again without listing every session. */
	private readonly listed = new Map<string, string>();

	constructor(options: AcpModeOptions, write: (line: string) => void) {
		this.options = options;
		this.connection = new JsonRpcConnection({
			write,
			onRequest: (method, params) => this.handleRequest(method, params),
			onNotification: (method, params) => this.handleNotification(method, params),
		});
	}

	/** Reads the client's messages from `input`; `onEnd` runs when it closes. Returns a function that stops reading. */
	attach(input: Readable, onEnd: () => void): () => void {
		const detachLines = attachJsonlLineReader(input, (line) => this.connection.receive(line));
		input.on("end", onEnd);
		return () => {
			detachLines();
			input.off("end", onEnd);
		};
	}

	get capabilities(): ClientCapabilities {
		return this.clientCapabilities;
	}

	async dispose(): Promise<void> {
		const sessions = [...this.sessions.values()];
		this.sessions.clear();
		await Promise.allSettled(sessions.map((session) => session.dispose()));
		this.connection.close();
	}

	sendUpdate(sessionId: string, update: SessionUpdate): void {
		this.connection.notify("session/update", { sessionId, update });
	}

	private async handleRequest(method: string, raw: unknown): Promise<unknown> {
		const params = isRecord(raw) ? raw : {};
		switch (method) {
			case "initialize":
				return this.initialize(params);
			case "authenticate":
				// No authentication methods are advertised: Pi uses its own credentials (`/login`, API keys).
				return {};
			case "session/new":
				return this.newSession(params);
			case "session/load":
				return this.loadSession(params, true);
			case "session/resume":
				return this.loadSession(params, false);
			case "session/list":
				return this.listSessions(params);
			case "session/close": {
				const session = this.session(params);
				this.sessions.delete(session.id);
				await session.dispose();
				return {};
			}
			case "session/delete":
				return this.deleteSession(params);
			case "session/fork":
				return this.forkSession(params);
			case "session/prompt":
				return this.session(params).prompt(Array.isArray(params.prompt) ? (params.prompt as ContentBlock[]) : []);
			case "session/set_mode":
				await this.session(params).setConfigOption("mode", requireString(params, "modeId"));
				return {};
			case "session/set_config_option":
				return {
					configOptions: await this.session(params).setConfigOption(
						requireString(params, "configId"),
						params.value,
					),
				};
			default:
				throw new JsonRpcError(AcpErrorCode.MethodNotFound, `Method not found: ${method}`);
		}
	}

	private handleNotification(method: string, raw: unknown): void {
		if (method === "session/cancel" && isRecord(raw) && typeof raw.sessionId === "string") {
			this.sessions.get(raw.sessionId)?.cancel();
		}
	}

	private initialize(params: Record<string, unknown>): InitializeResponse {
		this.clientCapabilities = isRecord(params.clientCapabilities)
			? (params.clientCapabilities as ClientCapabilities)
			: {};
		return {
			protocolVersion: ACP_PROTOCOL_VERSION,
			agentCapabilities: {
				loadSession: true,
				promptCapabilities: { image: true, audio: false, embeddedContext: true },
				mcpCapabilities: { http: true, sse: false },
				sessionCapabilities: { list: {}, resume: {}, close: {}, delete: {}, fork: {} },
			},
			agentInfo: { name: COMMAND_NAME, title: PRODUCT_NAME, version: VERSION },
			authMethods: [],
		};
	}

	private session(params: Record<string, unknown>): AcpSession {
		const id = requireString(params, "sessionId");
		const session = this.sessions.get(id);
		if (!session) throw new JsonRpcError(AcpErrorCode.ResourceNotFound, `Session not found: ${id}`);
		return session;
	}

	private cachedSessionDir: string | undefined;
	private sessionDirLoaded = false;

	/** Where sessions are kept: `--session-dir`, else the user's `sessionDir` setting, else (undefined) Pi's default. */
	private get sessionDir(): string | undefined {
		if (this.options.sessionDir !== undefined) return this.options.sessionDir;
		if (!this.sessionDirLoaded) {
			this.cachedSessionDir = SettingsManager.create(homedir(), this.options.agentDir, {
				projectTrusted: false,
			}).getSessionDir();
			this.sessionDirLoaded = true;
		}
		return this.cachedSessionDir;
	}

	private async newSession(params: Record<string, unknown>) {
		const cwd = requireDirectory(params);
		const sessionManager = SessionManager.create(cwd, this.sessionDir);
		const session = await this.open(sessionManager, mcpServersOf(params));
		return { sessionId: session.id, ...session.settings() };
	}

	private async loadSession(params: Record<string, unknown>, replay: boolean) {
		const id = requireString(params, "sessionId");
		const cwd = requireDirectory(params);
		// A load of a session another load is still opening waits for that one: one runtime per session file.
		const session =
			this.sessions.get(id) ?? (await (this.loading.get(id) ?? this.openById(id, cwd, mcpServersOf(params))));
		if (replay) session.replay();
		return session.settings();
	}

	/** Opens a session from its file. */
	private openById(id: string, cwd: string, mcpServers: McpServer[]): Promise<AcpSession> {
		const opening = (async () => {
			const path = await this.findSession(id, cwd);
			if (!path) throw new JsonRpcError(AcpErrorCode.ResourceNotFound, `Session not found: ${id}`);
			return this.open(SessionManager.open(path, this.sessionDir, cwd), mcpServers, {
				type: "session_start",
				reason: "resume",
			});
		})().finally(() => this.loading.delete(id));
		this.loading.set(id, opening);
		return opening;
	}

	private async listSessions(params: Record<string, unknown>) {
		const cwd = typeof params.cwd === "string" && params.cwd !== "" ? params.cwd : undefined;
		// (Sessions of old Pi versions have no directory, which ACP requires.)
		const all = (
			cwd ? await SessionManager.list(cwd, this.sessionDir) : await SessionManager.listAll(this.sessionDir)
		).filter((info) => info.cwd !== "");
		let start = 0;
		if (typeof params.cursor === "string" && params.cursor !== "") {
			start = Number.parseInt(params.cursor, 10);
			if (!Number.isSafeInteger(start) || start < 0)
				throw new JsonRpcError(AcpErrorCode.InvalidParams, "Invalid cursor");
		}
		const page = all.slice(start, start + SESSION_LIST_PAGE_SIZE);
		for (const info of page) this.listed.set(info.id, info.path);
		const next = start + page.length;
		return {
			sessions: page.map(sessionInfo),
			...(next < all.length ? { nextCursor: String(next) } : {}),
		};
	}

	/** Deletes a session's file as `/resume` in the terminal does: to the trash when the `trash` command is there. */
	private async deleteSession(params: Record<string, unknown>) {
		const id = requireString(params, "sessionId");
		const open = this.sessions.get(id);
		// (An extension can move an open session to another Pi session, whose file stays when `id` is deleted.)
		const path = open?.piSessionId === id ? open.sessionFile : await this.savedSessionFile(id);
		for (const [openId, session] of this.sessions) {
			const hasFile =
				path !== undefined && session.sessionFile !== undefined && pathsEqual(session.sessionFile, path);
			if (openId !== id && !hasFile) continue;
			this.sessions.delete(openId);
			await session.dispose();
		}
		this.listed.delete(id);
		// Deleting a session that is not there (deleted already, or never saved) succeeds, as ACP asks.
		if (path === undefined || !existsSync(path)) return {};
		if (readSessionId(path) !== id)
			throw new JsonRpcError(AcpErrorCode.InternalError, `Could not delete the session: ${path} is not its file`);
		await deleteSessionFile(path);
		return {};
	}

	/** A new session with the history of another one, as `--fork` makes it. */
	private async forkSession(params: Record<string, unknown>) {
		const id = requireString(params, "sessionId");
		const cwd = requireDirectory(params);
		const source = this.sessions.get(id)?.sessionFile ?? (await this.findSession(id, cwd));
		let sessionManager: SessionManager;
		const exists = source !== undefined && existsSync(source);
		if (source && exists) {
			sessionManager = SessionManager.forkFrom(source, cwd, this.sessionDir);
		} else if (this.sessions.has(id)) {
			// An open session that has nothing saved yet has no history to copy.
			sessionManager = SessionManager.create(cwd, this.sessionDir);
		} else {
			throw new JsonRpcError(AcpErrorCode.ResourceNotFound, `Session not found: ${id}`);
		}
		const session = await this.open(sessionManager, mcpServersOf(params), {
			type: "session_start",
			reason: "fork",
			...(exists ? { previousSessionFile: source } : {}),
		});
		return { sessionId: session.id, ...session.settings() };
	}

	private async findSession(id: string, cwd: string): Promise<string | undefined> {
		return SessionManager.findById(cwd, id, this.sessionDir) ?? (await this.savedSessionFile(id));
	}

	/** The file of session `id`, of any directory. A file listed earlier counts only while its header names `id`. */
	private async savedSessionFile(id: string): Promise<string | undefined> {
		const listed = this.listed.get(id);
		if (listed !== undefined && readSessionId(listed) === id) return listed;
		this.listed.delete(id);
		// The session directory of the settings holds the sessions of every directory, and the default one too.
		for (const dir of new Set([this.sessionDir, this.options.sessionDir])) {
			const infos = await SessionManager.listAll(dir, undefined, undefined, id);
			const path = infos.find((info) => info.id === id)?.path;
			if (path) return path;
		}
		return undefined;
	}

	private async open(
		sessionManager: SessionManager,
		mcpServers: McpServer[],
		sessionStartEvent?: SessionStartEvent,
	): Promise<AcpSession> {
		const create = this.creating.then(async () => {
			const id = sessionManager.getSessionId();
			const runtime = await createAgentSessionRuntime(this.options.createRuntime, {
				cwd: sessionManager.getCwd(),
				agentDir: this.options.agentDir,
				sessionManager,
				sessionStartEvent,
			});
			// Taking them marks them reported, so a reload reports only what is new.
			const diagnostics = runtime.takeUnreportedDiagnostics();
			// As the other modes exit on them: a session whose extension failed to load, or whose `--provider` is unknown
			// (it would run on another model), is not the session asked for.
			const errors = diagnostics.filter((diagnostic) => diagnostic.type === "error");
			if (errors.length > 0) {
				writeDiagnosticsToStderr(diagnostics);
				await runtime.dispose();
				throw new JsonRpcError(AcpErrorCode.InternalError, errors.map((error) => error.message).join("\n"));
			}
			const session = new AcpSession(this, id, runtime, mcpServers);
			this.sessions.set(id, session);
			await session.bind();
			if (!this.refreshedModels && !this.options.offline) {
				this.refreshedModels = true;
				void runtime.services.modelRuntime.refresh({ signal: AbortSignal.timeout(15_000) }).catch(() => {});
			}
			// After the response that tells the client the session exists (and has its settings).
			setTimeout(() => {
				session.announce(false);
				session.reportDiagnostics(diagnostics);
			}, 0);
			return session;
		});
		this.creating = create.catch(() => {});
		return create;
	}
}

/** One ACP session: a Pi session runtime and the translation of its events. */
class AcpSession {
	readonly id: string;
	private readonly agent: AcpAgent;
	private readonly runtime: AgentSessionRuntime;
	/** The MCP servers the editor passed, which every Pi session opened here connects to. */
	private readonly mcpServers: readonly McpServer[];
	private unsubscribe?: () => void;
	private unsubscribeBackpressure?: () => void;
	/** Prompts of this session, one after the other. */
	private queue: Promise<unknown> = Promise.resolve();
	/**
	 * Aborted by `session/cancel`, which cancels every prompt received before it (queued ones too, as ACP asks); each
	 * prompt keeps the signal of its arrival.
	 */
	private cancelling = new AbortController();
	/** The signal of the prompt that runs: its cancellation also ends the dialogs the prompt opened. */
	private promptSignal: AbortSignal | undefined;
	/** The last assistant message of the prompt that runs. (A compaction replaces the session's messages meanwhile.) */
	private lastAnswer: AssistantMessage | undefined;
	private messageCount = 0;
	private messageId: string | undefined;
	/** File contents before an edit or write, for its diff. */
	private readonly before = new Map<string, { path: string; text: string | null }>();
	private readonly runningTools = new Map<string, { name: string; args: unknown }>();
	/** Output of running commands: the end of it for a text view, or the latest report for a terminal. */
	private readonly liveOutput = new Map<
		string,
		{
			timer?: ReturnType<typeof setTimeout>;
			text?: string;
			tail?: OutputTail;
			pendingPartial?: unknown;
			hasPending?: boolean;
		}
	>();
	/** Commands shown in a terminal view, with what each terminal has been sent. */
	private readonly terminals = new Map<string, TerminalSent>();
	/** The mode the editor chose: "read-only" limits the model to tools that only read. */
	private mode: AcpModeId = "default";
	/** The tools that were active before read-only mode, to give back. */
	/** What the default mode gets back: the tools active before read-only mode, and those that came since (`known`: the rest). */
	private toolsBeforeReadOnly: { active: string[]; known: Set<string> } | undefined;
	/** The Pi session id that ACP's extension holds to read-only mode (the session's id can change). */
	private readOnlySessionId: string | undefined;
	/** Set while the editor changes a setting, whose response carries the new settings. */
	private settingConfig = false;
	/** The compaction running, for clients that show compactions. */
	private compactionId: string | undefined;
	private disposed = false;

	constructor(agent: AcpAgent, id: string, runtime: AgentSessionRuntime, mcpServers: readonly McpServer[]) {
		this.agent = agent;
		this.id = id;
		this.runtime = runtime;
		this.mcpServers = mcpServers;
	}

	private get session(): AgentSession {
		return this.runtime.session;
	}

	private get cwd(): string {
		return this.runtime.cwd;
	}

	/** The id of the Pi session that is open, which can change when an extension starts or switches sessions. */
	get piSessionId(): string {
		return this.session.sessionId;
	}

	/** The session's file; it exists once the session has a conversation. */
	get sessionFile(): string | undefined {
		return this.session.sessionManager.getSessionFile();
	}

	private send(update: SessionUpdate): void {
		if (!this.disposed) this.agent.sendUpdate(this.id, update);
	}

	async bind(): Promise<void> {
		this.runtime.setRebindSession(async () => {
			await this.rebind();
			this.applyMode();
			this.announce();
			this.reportDiagnostics(this.runtime.takeUnreportedDiagnostics());
		});
		await this.rebind();
	}

	private async rebind(): Promise<void> {
		const session = this.session;
		setSessionMcpServers(session.sessionManager, this.mcpServers);
		await session.bindExtensions({
			uiContext: this.createUIContext(),
			// Extensions see a headless host whose dialogs a client answers, as in RPC mode.
			mode: "rpc",
			commandContextActions: {
				waitForIdle: () => this.session.waitForIdle(),
				newSession: async (options) => this.runtime.newSession(options),
				fork: async (entryId, forkOptions) => {
					const result = await this.runtime.fork(entryId, forkOptions);
					return { cancelled: result.cancelled };
				},
				navigateTree: async (targetId, options) => {
					const result = await this.session.navigateTree(targetId, {
						summarize: options?.summarize,
						customInstructions: options?.customInstructions,
						replaceInstructions: options?.replaceInstructions,
						label: options?.label,
					});
					return { cancelled: result.cancelled };
				},
				switchSession: async (sessionPath, options) => this.runtime.switchSession(sessionPath, options),
				reload: async () => {
					await this.reload();
				},
			},
			onError: (err) => console.error(`Extension error (${err.extensionPath}): ${err.error}`),
		});
		this.unsubscribe?.();
		this.unsubscribeBackpressure?.();
		this.unsubscribe = session.subscribe((event) => this.onEvent(event));
		this.unsubscribeBackpressure = session.agent.subscribe(() => waitForRawStdoutBackpressure());
	}

	/**
	 * Sends what the editor shows next to the session: its commands, settings, title, and context use. Settings only when
	 * they may have changed: the response that opens a session has them, and a JetBrains IDE answers an update with its
	 * own earlier values.
	 */
	announce(settings = true): void {
		this.send({ sessionUpdate: "available_commands_update", availableCommands: this.availableCommands() });
		if (settings) this.send({ sessionUpdate: "config_option_update", configOptions: this.configOptions() });
		const title = this.session.sessionName;
		if (title) this.send({ sessionUpdate: "session_info_update", title });
		this.sendUsage();
	}

	replay(): void {
		const compaction = Boolean(this.agent.capabilities.session?.compaction);
		for (const update of replayMessages(this.session.messages, this.cwd, { compaction })) this.send(update);
	}

	async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;
		for (const live of this.liveOutput.values()) clearTimeout(live.timer);
		this.holdReadOnly(false);
		this.unsubscribe?.();
		this.unsubscribeBackpressure?.();
		await this.runtime.dispose();
	}

	cancel(): void {
		this.cancelling.abort();
		this.cancelling = new AbortController();
		void this.session.abort();
	}

	prompt(blocks: ContentBlock[]): Promise<{ stopReason: StopReason }> {
		const signal = this.cancelling.signal;
		const run = this.queue.then(async () => {
			// (A cancel that came before the prompt started had nothing to abort.)
			if (signal.aborted) return { stopReason: "cancelled" as const };
			this.promptSignal = signal;
			try {
				return await this.runPrompt(blocks, signal);
			} finally {
				this.promptSignal = undefined;
			}
		});
		this.queue = run.catch(() => {});
		return run;
	}

	private async runPrompt(blocks: ContentBlock[], signal: AbortSignal): Promise<{ stopReason: StopReason }> {
		// Tools registered since the mode was set (an MCP server that connected) are not offered in read-only mode.
		this.applyMode();
		const { text, images, attachedText } = promptToPi(blocks);
		const command = /^\/([a-z-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
		if (command && ACP_COMMAND_NAMES.has(command[1]) && images.length === 0) {
			await this.runCommand(command[1], command[2]?.trim() ?? "", signal);
			return { stopReason: signal.aborted ? "cancelled" : "end_turn" };
		}
		const session = this.session;
		if (!session.model) {
			throw new JsonRpcError(AcpErrorCode.InternalError, `No models available. ${setupHelp()}`);
		}
		this.lastAnswer = undefined;
		try {
			// An extension command takes no attachments: it runs without the files, as without images.
			const isExtensionCommand =
				text.startsWith("/") && session.extensionRunner.getCommand(splitSlashCommand(text).name) !== undefined;
			await session.prompt(text, {
				images: images.length > 0 ? images : undefined,
				attachedText: isExtensionCommand ? undefined : attachedText,
				source: "rpc",
			});
			await session.waitForIdle();
		} catch (error) {
			if (signal.aborted) return { stopReason: "cancelled" };
			// Pi's own message points to /login, which the editor does not have. (Not AuthRequired: Zed shows its own
			// message for that, and ACP mode has no authentication methods to offer.)
			const provider = session.model?.provider;
			if (provider && errorText(error) === formatNoApiKeyFoundMessage(provider)) {
				// (A provider of "unknown" is the placeholder model of a Pi with nothing set up.)
				const problem = provider === "unknown" ? "No model is set up." : `No API key found for ${provider}.`;
				throw new JsonRpcError(AcpErrorCode.InternalError, `${problem} ${setupHelp()}`);
			}
			throw error;
		} finally {
			this.sendUsage();
		}
		const messages = this.lastAnswer ? [this.lastAnswer] : [];
		const error = signal.aborted ? undefined : runError(messages);
		if (error) throw new JsonRpcError(AcpErrorCode.InternalError, error);
		return { stopReason: stopReasonOf(messages, signal.aborted) };
	}

	private async runCommand(name: string, argument: string, signal: AbortSignal): Promise<void> {
		const reply = (text: string) =>
			this.send({ sessionUpdate: "agent_message_chunk", messageId: randomUUID(), content: { type: "text", text } });
		const session = this.session;
		switch (name) {
			case "name":
				if (!argument) {
					reply(session.sessionName ? `Session name: ${session.sessionName}` : "Usage: /name <name>");
					return;
				}
				session.setSessionName(argument);
				reply(`Session named "${argument}".`);
				return;
			case "model": {
				const models = [...this.selectableModels()];
				if (!argument) {
					const current = session.model ? modelKey(session.model) : "none";
					reply(`Model: ${current}\n\nAvailable: ${models.map(modelKey).join(", ") || "none"}`);
					return;
				}
				const model = findExactModelReferenceMatch(argument, models);
				if (!model) throw new JsonRpcError(AcpErrorCode.InvalidParams, `Unknown model: ${argument}`);
				await session.setModel(model, { persist: false });
				this.send({ sessionUpdate: "config_option_update", configOptions: this.configOptions() });
				this.sendUsage();
				reply(`Model: ${modelKey(model)}`);
				return;
			}
			case "thinking": {
				const levels = session.getAvailableThinkingLevels();
				if (!argument) {
					reply(`Thinking level: ${session.thinkingLevel}\n\nAvailable: ${levels.join(", ")}`);
					return;
				}
				const level = levels.find((candidate) => candidate === argument.toLowerCase());
				if (!level) {
					throw new JsonRpcError(
						AcpErrorCode.InvalidParams,
						`Unknown thinking level "${argument}". Available levels: ${levels.join(", ")}.`,
					);
				}
				// (The thinking_level_changed event updates the editor's setting.)
				session.setThinkingLevel(level, { persist: false });
				reply(`Thinking level: ${level}`);
				return;
			}
			case "session":
				reply(sessionInfoText(session));
				return;
			case "export": {
				const path = argument ? resolve(this.cwd, unquote(argument)) : undefined;
				try {
					const file = path?.endsWith(".jsonl")
						? session.exportToJsonl(path)
						: await session.exportToHtml(path ?? join(this.cwd, exportFileName(session.sessionId)));
					this.send({
						sessionUpdate: "agent_message_chunk",
						messageId: randomUUID(),
						content: { type: "resource_link", uri: pathToFileURL(file).href, name: basename(file) },
					});
					reply(`Session exported to: ${file}`);
				} catch (error) {
					throw new JsonRpcError(AcpErrorCode.InternalError, `Failed to export session: ${errorText(error)}`);
				}
				return;
			}
			case "reload":
				await this.reload();
				reply("Reloaded extensions, skills, prompt templates and context files.");
				return;
			default:
				break;
		}
		try {
			const result = await session.compact(argument || undefined);
			// Clients that show compactions have it with its summary already.
			if (!this.agent.capabilities.session?.compaction)
				reply(`Compacted the conversation (${result.tokensBefore.toLocaleString("en-US")} tokens before).`);
		} catch (error) {
			if (signal.aborted) return;
			throw new JsonRpcError(AcpErrorCode.InternalError, errorText(error));
		} finally {
			this.sendUsage();
		}
	}

	private sendUsage(): void {
		const usage = this.session.getContextUsage();
		if (!usage || usage.tokens === null) return;
		const cost = this.session.sessionManager.getEntryStats().cost;
		this.send({
			sessionUpdate: "usage_update",
			used: usage.tokens,
			size: usage.contextWindow,
			...(cost > 0 ? { cost: { amount: cost, currency: "USD" } } : {}),
		});
	}

	private availableCommands(): AvailableCommand[] {
		const commands = new Map<string, AvailableCommand>();
		const add = (name: string, description: string | undefined, hint?: string) => {
			if (!commands.has(name))
				commands.set(name, { name, description: description || name, input: hint ? { hint } : null });
		};
		// Built-in commands first: a prompt runs them before an extension's command or a template of the same name.
		for (const command of ACP_COMMANDS) commands.set(command.name, command);
		for (const command of this.session.extensionRunner.getRegisteredCommands()) {
			add(command.invocationName, command.description);
		}
		for (const template of this.session.promptTemplates)
			add(template.name, template.description, template.argumentHint);
		for (const skill of this.session.resourceLoader.getSkills().skills) add(`skill:${skill.name}`, skill.description);
		return [...commands.values()];
	}

	/** The models to choose from: those of `--models` or the `enabledModels` setting, as in the terminal, else all. */
	private selectableModels(): readonly Model<Api>[] {
		const scoped = this.session.scopedModels;
		return scoped.length > 0 ? scoped.map((entry) => entry.model) : this.session.modelRuntime.getAvailableSnapshot();
	}

	/** The settings a response that opens a session carries: modes (for clients without config options) and options. */
	settings(): { modes: SessionModeState; configOptions: ConfigOption[] } {
		return {
			modes: { currentModeId: this.mode, availableModes: ACP_MODES },
			configOptions: this.configOptions(),
		};
	}

	configOptions(): ConfigOption[] {
		const options: ConfigOption[] = [
			{
				id: "mode",
				name: "Mode",
				category: "mode",
				type: "select",
				currentValue: this.mode,
				options: ACP_MODES.map(({ id, name, description }) => ({ value: id, name, description })),
			},
		];
		const session = this.session;
		const models = this.selectableModels();
		const current = session.model;
		if (models.length > 0 && current) {
			const choices = models.map((model) => ({
				value: modelKey(model),
				name: model.name || model.id,
				description: model.provider,
			}));
			if (!models.some((model) => modelKey(model) === modelKey(current))) {
				choices.unshift({
					value: modelKey(current),
					name: current.name || current.id,
					description: current.provider,
				});
			}
			options.push({
				id: "model",
				name: "Model",
				category: "model",
				type: "select",
				currentValue: modelKey(current),
				options: choices,
			});
		}
		const levels = session.getAvailableThinkingLevels();
		if (levels.length > 1) {
			options.push({
				id: "thinking",
				name: "Thinking",
				category: "thought_level",
				type: "select",
				currentValue: session.thinkingLevel,
				options: levels.map((level) => ({ value: level, name: level })),
			});
		}
		return options;
	}

	/** Changes a setting for the editor, which has the new settings from the response (and no update). */
	async setConfigOption(configId: string, value: unknown): Promise<ConfigOption[]> {
		if (typeof value !== "string") throw new JsonRpcError(AcpErrorCode.InvalidParams, "value must be a string");
		const session = this.session;
		this.settingConfig = true;
		try {
			if (configId === "mode") {
				const mode = ACP_MODES.find((candidate) => candidate.id === value);
				if (!mode) throw new JsonRpcError(AcpErrorCode.InvalidParams, `Unknown mode: ${value}`);
				this.setMode(mode.id);
			} else if (configId === "model") {
				const model = this.selectableModels().find((candidate) => modelKey(candidate) === value);
				if (!model) throw new JsonRpcError(AcpErrorCode.InvalidParams, `Unknown model: ${value}`);
				await session.setModel(model);
			} else if (configId === "thinking") {
				const level = session.getAvailableThinkingLevels().find((candidate) => candidate === value);
				if (!level) throw new JsonRpcError(AcpErrorCode.InvalidParams, `Unknown thinking level: ${value}`);
				session.setThinkingLevel(level);
			} else {
				throw new JsonRpcError(AcpErrorCode.InvalidParams, `Unknown config option: ${configId}`);
			}
		} finally {
			this.settingConfig = false;
		}
		this.sendUsage();
		return this.configOptions();
	}

	/** Read-only mode keeps the tools that only read; the default mode gives back the tools of before. */
	private setMode(mode: AcpModeId): void {
		if (mode === this.mode) return;
		const session = this.session;
		if (mode === "read-only") {
			this.toolsBeforeReadOnly = {
				active: session.getActiveToolNames(),
				known: new Set(session.getAllTools().map((tool) => tool.name)),
			};
			this.mode = mode;
			this.applyMode();
		} else {
			this.mode = mode;
			this.holdReadOnly(false);
			this.keepNewTools();
			if (this.toolsBeforeReadOnly) session.setActiveToolsByName(this.toolsBeforeReadOnly.active);
			this.toolsBeforeReadOnly = undefined;
		}
	}

	/**
	 * Puts read-only mode's tools back after something set the session's tools again (a reload, another session). The
	 * active tools are what the model is offered; ACP's extension also blocks any other tool when it is called.
	 */
	private applyMode(): void {
		if (this.mode !== "read-only") return;
		const session = this.session;
		this.holdReadOnly(true);
		this.keepNewTools();
		const registered = new Set(session.getAllTools().map((tool) => tool.name));
		session.setActiveToolsByName(READ_ONLY_TOOLS.filter((name) => registered.has(name)));
	}

	/** Notes the active tools registered since read-only mode began (by an MCP server that connected, for example). */
	private keepNewTools(): void {
		const before = this.toolsBeforeReadOnly;
		if (!before) return;
		for (const name of this.session.getActiveToolNames()) {
			if (before.known.has(name)) continue;
			before.known.add(name);
			before.active.push(name);
		}
	}

	/** Tells ACP's extension whether the session's current Pi session is read-only. */
	private holdReadOnly(readOnly: boolean): void {
		if (this.readOnlySessionId !== undefined) setSessionReadOnly(this.readOnlySessionId, false);
		this.readOnlySessionId = readOnly ? this.session.sessionId : undefined;
		if (this.readOnlySessionId !== undefined) setSessionReadOnly(this.readOnlySessionId, true);
	}

	// =========================================================================
	// Events
	// =========================================================================

	private onEvent(event: Parameters<Parameters<AgentSession["subscribe"]>[0]>[0]): void {
		switch (event.type) {
			case "agent_start":
				// A cancel while the prompt is checked (input handlers, credentials) finds no run to abort: abort it as it starts.
				if (this.promptSignal?.aborted) void this.session.abort();
				break;
			case "message_start":
				if (event.message.role === "assistant") this.messageId = `msg_${randomUUID()}`;
				break;
			case "message_end":
				if (event.message.role === "assistant") this.lastAnswer = event.message;
				break;
			case "message_update": {
				const update = event.assistantMessageEvent;
				const messageId = this.messageId ?? `msg_${this.messageCount++}`;
				if (update.type === "text_delta" && update.delta) {
					this.send({
						sessionUpdate: "agent_message_chunk",
						messageId,
						content: { type: "text", text: update.delta },
					});
				} else if (update.type === "thinking_delta" && update.delta) {
					this.send({
						sessionUpdate: "agent_thought_chunk",
						messageId,
						content: { type: "text", text: update.delta },
					});
				}
				break;
			}
			case "tool_execution_start": {
				if (event.parentToolCallId) break;
				this.runningTools.set(event.toolCallId, { name: event.toolName, args: event.args });
				if (event.toolName === "edit" || event.toolName === "write") this.snapshot(event.toolCallId, event.args);
				const info = toolCallInfo(event.toolName, event.args, this.cwd);
				// Zed's extension: the command's output in a terminal view, which updates append to.
				const terminal = event.toolName === "bash" && this.agent.capabilities._meta?.terminal_output === true;
				if (terminal) this.terminals.set(event.toolCallId, TERMINAL_START);
				this.send({
					sessionUpdate: "tool_call",
					toolCallId: event.toolCallId,
					name: event.toolName,
					title: info.title,
					kind: info.kind,
					status: "in_progress",
					locations: info.locations,
					rawInput: event.args,
					...(terminal
						? {
								content: [terminalContent(event.toolCallId)],
								_meta: { terminal_info: { terminal_id: event.toolCallId, cwd: this.cwd } },
							}
						: {}),
				});
				break;
			}
			case "tool_execution_update":
				if (!event.parentToolCallId && event.toolName === "bash")
					this.liveBashOutput(event.toolCallId, event.partialResult);
				break;
			case "tool_execution_end": {
				if (event.parentToolCallId) break;
				this.runningTools.delete(event.toolCallId);
				const live = this.liveOutput.get(event.toolCallId);
				if (live) clearTimeout(live.timer);
				if (this.terminals.has(event.toolCallId)) {
					this.endTerminal(event.toolCallId, event.result, event.isError);
					break;
				}
				this.liveOutput.delete(event.toolCallId);
				this.send({
					sessionUpdate: "tool_call_update",
					toolCallId: event.toolCallId,
					status: event.isError ? "failed" : "completed",
					content: this.resultContent(event.toolCallId, event.toolName, event.result, event.isError),
				});
				break;
			}
			case "session_info_changed":
				this.send({ sessionUpdate: "session_info_update", title: event.name ?? null });
				break;
			case "thinking_level_changed":
				// (Not for the editor's own change, which its response answers.)
				if (!this.settingConfig)
					this.send({ sessionUpdate: "config_option_update", configOptions: this.configOptions() });
				break;
			case "compaction_start":
				if (this.agent.capabilities.session?.compaction) {
					this.compactionId = `compaction_${randomUUID()}`;
					this.send({
						sessionUpdate: "compaction_update",
						compactionId: this.compactionId,
						status: "in_progress",
					});
				}
				break;
			case "compaction_end":
				if (this.compactionId) {
					const result = event.result;
					this.send({
						sessionUpdate: "compaction_update",
						compactionId: this.compactionId,
						status: result ? "completed" : event.aborted ? "cancelled" : "failed",
						...(result ? { summary: [{ type: "text", text: result.summary }] } : {}),
						...(event.errorMessage ? { error: event.errorMessage } : {}),
					});
					this.compactionId = undefined;
				}
				this.sendUsage();
				break;
			case "auto_retry_start":
				this.notice("warning", `Retrying (${event.attempt}/${event.maxAttempts})`, event.errorMessage);
				break;
			default:
				break;
		}
	}

	/** Reloads the session as `/reload` does, and reports the settings errors the reload found. */
	private async reload(): Promise<void> {
		await this.runtime.reload();
		this.applyMode();
		this.announce();
		this.reportDiagnostics(this.runtime.takeUnreportedDiagnostics());
	}

	/**
	 * Problems the runtime found (settings, extensions) at startup, after a reload or after a session change: notices
	 * for clients that show them, else the log on stderr.
	 */
	reportDiagnostics(diagnostics: readonly AgentSessionRuntimeDiagnostic[]): void {
		if (!this.agent.capabilities.session?.notices) {
			writeDiagnosticsToStderr(diagnostics);
			return;
		}
		for (const diagnostic of diagnostics) {
			this.send({ sessionUpdate: "notice", severity: diagnostic.type, title: diagnostic.message });
		}
	}

	private notice(severity: "info" | "warning" | "error", title: string, description?: string): void {
		if (this.agent.capabilities.session?.notices) {
			this.send({ sessionUpdate: "notice", severity, title, ...(description ? { description } : {}) });
		} else {
			console.error(description ? `${title}: ${description}` : title);
		}
	}

	private snapshot(toolCallId: string, args: unknown): void {
		const path = toolPath(args, this.cwd);
		if (!path) return;
		try {
			if (!existsSync(path)) {
				this.before.set(toolCallId, { path, text: null });
			} else if (statSync(path).size <= MAX_DIFF_BYTES) {
				this.before.set(toolCallId, { path, text: readFileSync(path, "utf8") });
			}
		} catch {
			// No diff for files that cannot be read.
		}
	}

	private resultContent(toolCallId: string, toolName: string, result: unknown, isError: boolean): ToolCallContent[] {
		const before = this.before.get(toolCallId);
		this.before.delete(toolCallId);
		if (before && !isError) {
			try {
				if (statSync(before.path).size <= MAX_DIFF_BYTES) {
					const after = readFileSync(before.path, "utf8");
					if (after !== before.text)
						return [{ type: "diff", path: before.path, oldText: before.text, newText: after }];
				}
			} catch {
				// Fall back to the tool's own result.
			}
		}
		return toolName === "bash" ? bashResultContent(result) : toolResultContent(result);
	}

	private materializeLiveBashOutput(toolCallId: string): void {
		const live = this.liveOutput.get(toolCallId);
		if (!live || !live.hasPending) return;
		const partialResult = live.pendingPartial;
		live.pendingPartial = undefined;
		live.hasPending = false;
		if (this.terminals.has(toolCallId)) {
			live.tail = bashOutputTail(partialResult);
		} else {
			const text = resultText(partialResult);
			live.text = text.length > MAX_LIVE_OUTPUT_CHARS ? `…${text.slice(-MAX_LIVE_OUTPUT_CHARS)}` : text;
		}
	}

	private liveBashOutput(toolCallId: string, partialResult: unknown): void {
		let live = this.liveOutput.get(toolCallId);
		if (!live) {
			live = {};
			this.liveOutput.set(toolCallId, live);
		}
		live.pendingPartial = partialResult;
		live.hasPending = true;
		if (live.timer) return;
		live.timer = setTimeout(() => {
			const current = this.liveOutput.get(toolCallId);
			if (!current) return;
			current.timer = undefined;
			this.materializeLiveBashOutput(toolCallId);
			if (this.terminals.has(toolCallId)) {
				this.sendTerminalOutput(toolCallId);
				return;
			}
			this.send({
				sessionUpdate: "tool_call_update",
				toolCallId,
				// (Some clients take an update without a status for a finished call.)
				status: "in_progress",
				content: current.text ? [textContent(fenced(current.text))] : [],
			});
		}, LIVE_OUTPUT_INTERVAL_MS);
	}

	/**
	 * Sends a terminal the output it has not been sent yet, and a last line. Without content, which would replace the
	 * terminal.
	 */
	private sendTerminalOutput(toolCallId: string, lastLine?: string): void {
		this.materializeLiveBashOutput(toolCallId);
		let sent = this.terminals.get(toolCallId);
		if (!sent) return;
		let data = "";
		const tail = this.liveOutput.get(toolCallId)?.tail;
		if (tail) {
			const delta = terminalOutputDelta(sent, tail);
			sent = delta.sent;
			this.terminals.set(toolCallId, sent);
			data = delta.data;
		}
		if (lastLine) data += `${sent.end > 0 && !sent.text.endsWith("\n") ? "\n" : ""}${lastLine}\n`;
		if (data === "") return;
		this.send({
			sessionUpdate: "tool_call_update",
			toolCallId,
			status: "in_progress",
			_meta: { terminal_output: { terminal_id: toolCallId, data } },
		});
	}

	/** Ends a command's terminal: the rest of its output, why it stopped when it did not finish, and its exit code. */
	private endTerminal(toolCallId: string, result: unknown, isError: boolean): void {
		this.materializeLiveBashOutput(toolCallId);
		const exitCode = bashExitCode(result, isError);
		let reason: string | undefined;
		if (exitCode === null) {
			// Timed out, aborted, or blocked: the result's text says why, after the output if there was any.
			const text = resultText(result).trim();
			const hadOutput = (this.liveOutput.get(toolCallId)?.tail?.totalBytes ?? 0) > 0;
			reason = hadOutput ? text.slice(text.lastIndexOf("\n\n") + 1).trim() : text;
		}
		this.sendTerminalOutput(toolCallId, reason);
		this.liveOutput.delete(toolCallId);
		this.terminals.delete(toolCallId);
		this.send({
			sessionUpdate: "tool_call_update",
			toolCallId,
			status: isError ? "failed" : "completed",
			_meta: { terminal_exit: { terminal_id: toolCallId, exit_code: exitCode } },
		});
	}

	// =========================================================================
	// Extension UI
	// =========================================================================

	/** A permission request about the running tool call, or about a dialog of its own when no tool runs. */
	private async askPermission(
		title: string,
		message: string | undefined,
		options: PermissionOption[],
		opts: ExtensionUIDialogOptions | undefined,
	): Promise<string | undefined> {
		if (opts?.signal?.aborted || this.promptSignal?.aborted) return undefined;
		const running = [...this.runningTools.keys()].at(-1);
		const toolCallId = running ?? `dialog_${randomUUID()}`;
		const content = message ? { content: [textContent(message)] } : {};
		const toolCall = running
			? { toolCallId, title, ...content }
			: { toolCallId, title, kind: "other" as const, status: "pending" as const, ...content };
		const params = { sessionId: this.id, toolCall, options };
		const response = await settleWithin(
			(signal) =>
				this.agent.connection.request<RequestPermissionResponse>("session/request_permission", params, signal),
			opts,
			this.promptSignal,
		);
		const selected = response && response.outcome.outcome === "selected" ? response.outcome.optionId : undefined;
		// Clients keep what a permission request changes on the tool call: give a running tool its own title and output
		// back, and end a dialog's own entry.
		const tool = running ? this.runningTools.get(running) : undefined;
		if (tool) {
			const live = this.liveOutput.get(toolCallId)?.text;
			const output = this.terminals.has(toolCallId)
				? [terminalContent(toolCallId)]
				: live
					? [textContent(fenced(live))]
					: [];
			this.send({
				sessionUpdate: "tool_call_update",
				toolCallId,
				title: toolCallInfo(tool.name, tool.args, this.cwd).title,
				...(message ? { content: output } : {}),
			});
		} else if (!running) {
			this.send({
				sessionUpdate: "tool_call_update",
				toolCallId,
				status: selected === undefined ? "failed" : "completed",
			});
		}
		return selected;
	}

	private async askText(
		title: string,
		field: { description?: string; default?: string },
		opts: ExtensionUIDialogOptions | undefined,
	): Promise<string | undefined> {
		if (!this.agent.capabilities.elicitation?.form || opts?.signal?.aborted || this.promptSignal?.aborted)
			return undefined;
		const running = [...this.runningTools.keys()].at(-1);
		const params = {
			sessionId: this.id,
			...(running ? { toolCallId: running } : {}),
			mode: "form",
			message: title,
			requestedSchema: {
				type: "object",
				properties: { value: { type: "string", title, ...field } },
				required: ["value"],
			},
		};
		const response = await settleWithin(
			(signal) => this.agent.connection.request<CreateElicitationResponse>("elicitation/create", params, signal),
			opts,
			this.promptSignal,
		);
		const value = response?.action === "accept" ? response.content?.value : undefined;
		return typeof value === "string" ? value : undefined;
	}

	private createUIContext(): ExtensionUIHost {
		return clientUIContext({
			select: async (title, options, opts) => {
				const permissionOptions: PermissionOption[] = options.map((option, index) => ({
					optionId: String(index),
					name: option,
					kind: /^(no|cancel|reject|deny|decline|abort|skip)\b/i.test(option) ? "reject_once" : "allow_once",
				}));
				const selected = await this.askPermission(title, undefined, permissionOptions, opts);
				return selected === undefined ? undefined : options[Number(selected)];
			},
			confirm: async (title, message, opts) =>
				(await this.askPermission(
					title,
					message,
					[
						{ optionId: "yes", name: "Yes", kind: "allow_once" },
						{ optionId: "no", name: "No", kind: "reject_once" },
					],
					opts,
				)) === "yes",
			input: (title, placeholder, opts) =>
				this.askText(title, placeholder ? { description: placeholder } : {}, opts),
			editor: (title, prefill) => this.askText(title, prefill ? { default: prefill } : {}, undefined),
			notify: (message, type) => this.notice(type ?? "info", message),
		});
	}
}

function textContent(text: string): ToolCallContent {
	return { type: "content", content: { type: "text", text } };
}

/** A command's terminal, which has the tool call's id. */
function terminalContent(toolCallId: string): ToolCallContent {
	return { type: "terminal", terminalId: toolCallId };
}

/** How to set up a model, which ACP mode cannot do itself. */
function setupHelp(): string {
	return [
		`Run \`${COMMAND_NAME}\` in a terminal and use /login, or give the agent a provider's API key in its environment`,
		`(\`env\` in the editor's agent settings). See:\n  ${join(getDocsPath(), "providers.md")}`,
	].join(" ");
}

/** What `/session` shows in the terminal, as text: the session's file, messages, tokens, and cost. */
function sessionInfoText(session: AgentSession): string {
	const stats = session.getSessionStats();
	const { input, output, cacheRead, cacheWrite, total } = stats.tokens;
	const lines = ["Session info", ""];
	if (session.sessionName) lines.push(`Name: ${session.sessionName}`);
	lines.push(`File: ${stats.sessionFile ?? "not saved yet"}`, `ID: ${stats.sessionId}`, "");
	lines.push(
		`Messages: ${stats.totalMessages} (user ${stats.userMessages}, assistant ${stats.assistantMessages})`,
		`Tools: ${stats.toolCalls} calls, ${stats.toolResults} results`,
		"",
	);
	const cached = cacheRead > 0 || cacheWrite > 0 ? ` (cached ${cacheRead.toLocaleString("en-US")})` : "";
	lines.push(
		`Input tokens: ${(input + cacheRead + cacheWrite).toLocaleString("en-US")}${cached}`,
		`Output tokens: ${output.toLocaleString("en-US")}`,
		`Total tokens: ${total.toLocaleString("en-US")}`,
	);
	if (stats.cost > 0) lines.push(`Cost: $${stats.cost.toFixed(3)}`);
	return lines.join("\n");
}

/**
 * The file `/export` writes in the session's directory when given no path. The id comes from the session file's header,
 * which is not checked when a session is loaded: only letters, digits, ".", "_" and "-" of it are kept, so the name stays
 * one file name in that directory.
 */
export function exportFileName(sessionId: string): string {
	return `pi-session-${sessionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128)}.html`;
}

/** A path argument, without the quotes around it. */
function unquote(text: string): string {
	const trimmed = text.trim();
	const quote = trimmed[0];
	return (quote === '"' || quote === "'") && trimmed.endsWith(quote) && trimmed.length > 1
		? trimmed.slice(1, -1)
		: trimmed;
}

function modelKey(model: Pick<Model<Api>, "provider" | "id">): string {
	return `${model.provider}/${model.id}`;
}

function requireString(params: Record<string, unknown>, key: string): string {
	const value = params[key];
	if (typeof value !== "string" || value === "")
		throw new JsonRpcError(AcpErrorCode.InvalidParams, `${key} is required`);
	return value;
}

/** The session's working directory, which must be an existing absolute path. */
function requireDirectory(params: Record<string, unknown>): string {
	const cwd = requireString(params, "cwd");
	let isDirectory = false;
	try {
		isDirectory = isAbsolute(cwd) && statSync(cwd).isDirectory();
	} catch {
		// Reported below.
	}
	if (!isDirectory)
		throw new JsonRpcError(AcpErrorCode.InvalidParams, `cwd is not an absolute path of a directory: ${cwd}`);
	return cwd;
}

function mcpServersOf(params: Record<string, unknown>): McpServer[] {
	return Array.isArray(params.mcpServers) ? (params.mcpServers as unknown[]).filter(isMcpServer) : [];
}

function isMcpServer(value: unknown): value is McpServer {
	if (!isRecord(value) || typeof value.name !== "string") return false;
	if (value.type === "http" || value.type === "sse")
		return typeof value.url === "string" && Array.isArray(value.headers);
	return typeof value.command === "string" && Array.isArray(value.args);
}

function sessionInfo(info: PiSessionInfo): SessionInfo {
	const title = info.name || info.firstMessage.replace(/\s+/g, " ").trim().slice(0, 100) || null;
	return { sessionId: info.id, cwd: info.cwd, title, updatedAt: info.modified.toISOString() };
}

/** Deletes a file with the `trash` command when it is there, else for good (as the terminal's session selector does). */
async function deleteSessionFile(path: string): Promise<void> {
	const trash = spawnSync("trash", path.startsWith("-") ? ["--", path] : [path], { encoding: "utf-8" });
	if (trash.status === 0 || !existsSync(path)) return;
	try {
		await unlink(path);
	} catch (error) {
		throw new JsonRpcError(AcpErrorCode.InternalError, `Could not delete the session: ${errorText(error)}`);
	}
}
