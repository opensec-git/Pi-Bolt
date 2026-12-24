import { constants, copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname, join, parse } from "node:path";
import { pathsEqual, resolvePath } from "../utils/paths.ts";
import type { AgentSession } from "./agent-session.ts";
import type { AgentSessionRuntimeDiagnostic, AgentSessionServices } from "./agent-session-services.ts";
import type {
	ProjectTrustContext,
	ReplacedSessionContext,
	SessionShutdownEvent,
	SessionStartEvent,
} from "./extensions/index.ts";
import { emitSessionShutdownEvent } from "./extensions/runner.ts";
import type { CreateAgentSessionResult } from "./sdk.ts";
import { assertSessionCwdExists, MissingSessionCwdError } from "./session-cwd.ts";
import { getDefaultSessionDir, readSessionCwd, SessionManager } from "./session-manager.ts";
import { collectSettingsDiagnostics } from "./settings-diagnostics.ts";

/**
 * Result returned by runtime creation.
 *
 * The caller gets the created session, its cwd-bound services, and all
 * diagnostics collected during setup.
 */
export interface CreateAgentSessionRuntimeResult extends CreateAgentSessionResult {
	services: AgentSessionServices;
	diagnostics: AgentSessionRuntimeDiagnostic[];
}

/**
 * Creates a full runtime for a target cwd and session manager.
 *
 * The factory closes over process-global fixed inputs, recreates cwd-bound
 * services for the effective cwd, resolves session options against those
 * services, and finally creates the AgentSession.
 *
 * When a replacement returns a different model runtime, the previous one is
 * disposed (`ModelRuntime.dispose()`) and must not be returned again.
 */
export type CreateAgentSessionRuntimeFactory = (options: {
	cwd: string;
	agentDir: string;
	sessionManager: SessionManager;
	sessionStartEvent?: SessionStartEvent;
	projectTrustContext?: ProjectTrustContext;
}) => Promise<CreateAgentSessionRuntimeResult>;

/**
 * Thrown when /import references a JSONL file path that does not exist.
 */
export class SessionImportFileNotFoundError extends Error {
	readonly filePath: string;

	constructor(filePath: string) {
		super(`File not found: ${filePath}`);
		this.name = "SessionImportFileNotFoundError";
		this.filePath = filePath;
	}
}

/** Thrown when a file cannot be imported: the current session goes on as it was. */
export class SessionImportError extends Error {
	constructor(cause: unknown) {
		super(cause instanceof Error ? cause.message : String(cause), { cause });
		this.name = "SessionImportError";
	}
}

function extractUserMessageText(content: string | Array<{ type: string; text?: string }>): string {
	if (typeof content === "string") {
		return content;
	}

	return content
		.filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
		.map((part) => part.text)
		.join("");
}

/**
 * Owns the current AgentSession plus its cwd-bound services.
 *
 * Session replacement methods tear down the current runtime first, then create
 * and apply the next runtime. If creation fails, the error is propagated to the
 * caller. The caller is responsible for user-facing error handling.
 */
export class AgentSessionRuntime {
	private rebindSession?: (session: AgentSession) => Promise<void>;
	private beforeSessionInvalidate?: () => void;
	private _session: AgentSession;
	private _services: AgentSessionServices;
	private readonly createRuntime: CreateAgentSessionRuntimeFactory;
	private _diagnostics: AgentSessionRuntimeDiagnostic[];
	private _modelFallbackMessage?: string;
	/** `type\0message` of every diagnostic takeUnreportedDiagnostics() returned so far. */
	private readonly reportedDiagnosticKeys = new Set<string>();
	/** Credential writes still in progress on model runtimes that a session replacement retired. */
	private readonly retiredCredentialWrites = new Set<Promise<void>>();

	constructor(
		_session: AgentSession,
		_services: AgentSessionServices,
		createRuntime: CreateAgentSessionRuntimeFactory,
		_diagnostics: AgentSessionRuntimeDiagnostic[] = [],
		_modelFallbackMessage?: string,
	) {
		this._session = _session;
		this._services = _services;
		this.createRuntime = createRuntime;
		this._diagnostics = _diagnostics;
		this._modelFallbackMessage = _modelFallbackMessage;
	}

	get services(): AgentSessionServices {
		return this._services;
	}

	get session(): AgentSession {
		return this._session;
	}

	get cwd(): string {
		return this._services.cwd;
	}

	get diagnostics(): readonly AgentSessionRuntimeDiagnostic[] {
		return this._diagnostics;
	}

	get modelFallbackMessage(): string | undefined {
		return this._modelFallbackMessage;
	}

	/**
	 * Return the current runtime's diagnostics that were not reported yet, and mark them reported.
	 *
	 * The host calls this at startup, after each session replacement (/new, /resume, /fork, import),
	 * whose runtime collects its diagnostics again, and after reload(). A diagnostic with the same type
	 * and message as one returned before is left out, so an unchanged settings warning is not repeated
	 * on every replacement or reload.
	 */
	takeUnreportedDiagnostics(): AgentSessionRuntimeDiagnostic[] {
		return this._diagnostics.filter((diagnostic) => {
			const key = `${diagnostic.type}\0${diagnostic.message}`;
			if (this.reportedDiagnosticKeys.has(key)) return false;
			this.reportedDiagnosticKeys.add(key);
			return true;
		});
	}

	/**
	 * Reload the current session's settings, resources and extensions in place. Settings errors found
	 * by the reload are added to the diagnostics, for the host to report with takeUnreportedDiagnostics().
	 */
	async reload(options?: { beforeSessionStart?: () => void | Promise<void> }): Promise<void> {
		await this.session.reload(options);
		this._diagnostics = [...this._diagnostics, ...collectSettingsDiagnostics(this.session.settingsManager)];
	}

	setRebindSession(rebindSession?: (session: AgentSession) => Promise<void>): void {
		this.rebindSession = rebindSession;
	}

	/**
	 * Set a synchronous callback that runs after `session_shutdown` handlers finish
	 * but before the current session is invalidated.
	 *
	 * This is for host-owned UI teardown that must not yield to the event loop,
	 * such as detaching extension-provided TUI components before the old extension
	 * context becomes stale.
	 */
	setBeforeSessionInvalidate(beforeSessionInvalidate?: () => void): void {
		this.beforeSessionInvalidate = beforeSessionInvalidate;
	}

	private async emitBeforeSwitch(
		reason: "new" | "resume",
		targetSessionFile?: string,
	): Promise<{ cancelled: boolean }> {
		const runner = this.session.extensionRunner;
		if (!runner.hasHandlers("session_before_switch")) {
			return { cancelled: false };
		}

		const result = await runner.emit({
			type: "session_before_switch",
			reason,
			targetSessionFile,
		});
		return { cancelled: result?.cancel === true };
	}

	private async emitBeforeFork(
		entryId: string,
		options: { position: "before" | "at" },
	): Promise<{ cancelled: boolean }> {
		const runner = this.session.extensionRunner;
		if (!runner.hasHandlers("session_before_fork")) {
			return { cancelled: false };
		}

		const result = await runner.emit({
			type: "session_before_fork",
			entryId,
			...options,
		});
		return { cancelled: result?.cancel === true };
	}

	private async teardownCurrent(reason: SessionShutdownEvent["reason"], targetSessionFile?: string): Promise<void> {
		// Prevent new prompts from starting while abort/session_shutdown awaits (#12243).
		this.session.markClosing();
		// Settle any active response first so the aborted turn (including tool
		// results) is persisted to the outgoing session before it is replaced.
		await this.session.abort();
		await emitSessionShutdownEvent(this.session.extensionRunner, {
			type: "session_shutdown",
			reason,
			targetSessionFile,
		});
		this.beforeSessionInvalidate?.();
		this.session.dispose();
	}

	private apply(result: CreateAgentSessionRuntimeResult): void {
		const previousModelRuntime = this._services.modelRuntime;
		this._session = result.session;
		this._services = result.services;
		this._diagnostics = result.diagnostics;
		this._modelFallbackMessage = result.modelFallbackMessage;
		// A factory may give every session the same model runtime; only a replaced one is retired.
		if (result.services.modelRuntime !== previousModelRuntime) {
			const settling = previousModelRuntime.dispose();
			this.retiredCredentialWrites.add(settling);
			void settling.finally(() => this.retiredCredentialWrites.delete(settling));
		}
	}

	/** `session`: the one the replacement made. Another replacement may have taken its place while an extension's setup ran. */
	private async finishSessionReplacement(
		withSession?: (ctx: ReplacedSessionContext) => Promise<void>,
		session = this.session,
	): Promise<void> {
		if (this.rebindSession && session === this.session) {
			await this.rebindSession(session);
		}
		if (withSession) {
			await withSession(session.createReplacedSessionContext());
		}
	}

	async switchSession(
		sessionPath: string,
		options?: {
			cwdOverride?: string;
			withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
			projectTrustContextFactory?: (cwd: string) => ProjectTrustContext;
		},
	): Promise<{ cancelled: boolean }> {
		const beforeResult = await this.emitBeforeSwitch("resume", sessionPath);
		if (beforeResult.cancelled) {
			return beforeResult;
		}

		const previousSessionFile = this.session.sessionFile;
		const sessionDir = this.session.sessionManager.getCustomSessionDir();
		let sessionManager = SessionManager.open(sessionPath, sessionDir, options?.cwdOverride);
		assertSessionCwdExists(sessionManager, this.cwd);
		const resumedFile = sessionManager.getSessionFile();
		await this.teardownCurrent("resume", resumedFile);
		// The session in use, resumed: what it wrote while it ended (an interrupted answer, extensions' entries) belongs to it.
		if (resumedFile && previousSessionFile && pathsEqual(resumedFile, previousSessionFile)) {
			sessionManager = SessionManager.open(sessionPath, sessionDir, options?.cwdOverride);
		}
		this.apply(
			await this.createRuntime({
				cwd: sessionManager.getCwd(),
				agentDir: this.services.agentDir,
				sessionManager,
				sessionStartEvent: { type: "session_start", reason: "resume", previousSessionFile },
				projectTrustContext: options?.projectTrustContextFactory?.(sessionManager.getCwd()),
			}),
		);
		await this.finishSessionReplacement(options?.withSession);
		return { cancelled: false };
	}

	async newSession(options?: {
		parentSession?: string;
		setup?: (sessionManager: SessionManager) => Promise<void>;
		withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
	}): Promise<{ cancelled: boolean }> {
		const beforeResult = await this.emitBeforeSwitch("new");
		if (beforeResult.cancelled) {
			return beforeResult;
		}

		const previousSessionFile = this.session.sessionFile;
		const sessionDir = this.session.sessionManager.getCustomSessionDir();
		const sessionManager = this.session.sessionManager.isPersisted()
			? SessionManager.create(this.cwd, sessionDir)
			: SessionManager.inMemory(this.cwd);
		if (options?.parentSession) {
			sessionManager.newSession({ parentSession: options.parentSession });
		}

		await this.teardownCurrent("new", sessionManager.getSessionFile());
		this.apply(
			await this.createRuntime({
				cwd: this.cwd,
				agentDir: this.services.agentDir,
				sessionManager,
				sessionStartEvent: { type: "session_start", reason: "new", previousSessionFile },
			}),
		);
		const { session } = this;
		if (options?.setup) {
			await options.setup(session.sessionManager);
			session.refreshContext();
		}
		await this.finishSessionReplacement(options?.withSession, session);
		return { cancelled: false };
	}

	async fork(
		entryId: string,
		options?: { position?: "before" | "at"; withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
	): Promise<{ cancelled: boolean; selectedText?: string }> {
		const position = options?.position ?? "before";
		const beforeResult = await this.emitBeforeFork(entryId, { position });
		if (beforeResult.cancelled) {
			return { cancelled: true };
		}
		let targetLeafId: string | null;
		let selectedText: string | undefined;

		const selectedEntry = this.session.sessionManager.getEntry(entryId);
		if (!selectedEntry) {
			throw new Error("Invalid entry ID for forking");
		}

		if (position === "at") {
			targetLeafId = selectedEntry.id;
		} else {
			if (selectedEntry.type !== "message" || selectedEntry.message.role !== "user") {
				throw new Error("Invalid entry ID for forking");
			}
			targetLeafId = selectedEntry.parentId;
			selectedText = extractUserMessageText(selectedEntry.message.content);
		}

		const previousSessionFile = this.session.sessionFile;
		if (this.session.sessionManager.isPersisted()) {
			const currentSessionFile = this.session.sessionFile;
			if (!currentSessionFile) {
				throw new Error("Persisted session is missing a session file");
			}
			const sessionDir = this.session.sessionManager.getCustomSessionDir();
			if (!targetLeafId) {
				const sessionManager = SessionManager.create(this.cwd, sessionDir);
				sessionManager.newSession({ parentSession: currentSessionFile });
				await this.teardownCurrent("fork", sessionManager.getSessionFile());
				this.apply(
					await this.createRuntime({
						cwd: this.cwd,
						agentDir: this.services.agentDir,
						sessionManager,
						sessionStartEvent: { type: "session_start", reason: "fork", previousSessionFile },
					}),
				);
				await this.finishSessionReplacement(options?.withSession);
				return { cancelled: false, selectedText };
			}

			if (!existsSync(currentSessionFile)) {
				throw new Error("This session has not been saved yet. Send a message before cloning or forking it.");
			}
			// Keep the cwd the session runs in; it differs from the header's after "continue in current cwd".
			const sessionManager = SessionManager.open(currentSessionFile, sessionDir, this.cwd);
			const forkedSessionPath = sessionManager.createBranchedSession(targetLeafId);
			if (!forkedSessionPath) {
				throw new Error("Failed to create forked session");
			}
			await this.teardownCurrent("fork", sessionManager.getSessionFile());
			this.apply(
				await this.createRuntime({
					cwd: sessionManager.getCwd(),
					agentDir: this.services.agentDir,
					sessionManager,
					sessionStartEvent: { type: "session_start", reason: "fork", previousSessionFile },
				}),
			);
			await this.finishSessionReplacement(options?.withSession);
			return { cancelled: false, selectedText };
		}

		const sessionManager = this.session.sessionManager;
		await this.teardownCurrent("fork", sessionManager.getSessionFile());
		if (!targetLeafId) {
			sessionManager.newSession({ parentSession: previousSessionFile });
		} else {
			sessionManager.createBranchedSession(targetLeafId);
		}
		this.apply(
			await this.createRuntime({
				cwd: this.cwd,
				agentDir: this.services.agentDir,
				sessionManager,
				sessionStartEvent: { type: "session_start", reason: "fork", previousSessionFile },
			}),
		);
		await this.finishSessionReplacement(options?.withSession);
		return { cancelled: false, selectedText };
	}

	/**
	 * The folder an imported session is kept in: the custom session directory, else the default one of the directory it runs
	 * in, where that project's sessions are looked for.
	 */
	private importDir(source: string, cwdOverride: string | undefined): string {
		const current = this.session.sessionManager;
		const custom = current.getCustomSessionDir();
		if (custom) return custom;
		if (pathsEqual(dirname(source), current.getSessionDir())) return current.getSessionDir();
		const cwd = cwdOverride ?? readSessionCwd(source);
		return getDefaultSessionDir(cwd && existsSync(cwd) ? cwd : this.cwd);
	}

	/**
	 * Import a session JSONL file and switch runtime state to the imported session. The session continues in a copy in
	 * the session directory, or in memory when the current session is not saved (`--no-session`).
	 *
	 * @returns `{ cancelled: true }` when cancelled by `session_before_switch`, otherwise `{ cancelled: false }`.
	 * @throws {SessionImportFileNotFoundError} When the input path does not exist.
	 * @throws {MissingSessionCwdError} When the imported session cwd cannot be resolved and no override is provided.
	 * @throws {SessionImportError} When the file is no session, or cannot be read or copied.
	 */
	async importFromJsonl(inputPath: string, cwdOverride?: string): Promise<{ cancelled: boolean }> {
		const resolvedPath = resolvePath(inputPath);
		if (!existsSync(resolvedPath)) {
			throw new SessionImportFileNotFoundError(resolvedPath);
		}

		const persisted = this.session.sessionManager.isPersisted();
		let destinationPath = resolvedPath;
		if (persisted) {
			let sessionDir: string;
			try {
				sessionDir = this.importDir(resolvedPath, cwdOverride);
				if (!existsSync(sessionDir)) mkdirSync(sessionDir, { recursive: true });
			} catch (error) {
				throw new SessionImportError(error);
			}

			// (Sessions are looked for by the extension, which a download can have lost: `session.jsonl.txt`.)
			const fileName = basename(resolvedPath);
			destinationPath = join(sessionDir, fileName.endsWith(".jsonl") ? fileName : `${fileName}.jsonl`);
			if (!pathsEqual(destinationPath, resolvedPath)) {
				const { name, ext } = parse(destinationPath);
				let suffix = 1;
				while (existsSync(destinationPath)) {
					destinationPath = join(sessionDir, `${name}-${suffix++}${ext}`);
				}
			}
		}
		const beforeResult = await this.emitBeforeSwitch("resume", destinationPath);
		if (beforeResult.cancelled) {
			return beforeResult;
		}

		const previousSessionFile = this.session.sessionFile;
		const customSessionDir = this.session.sessionManager.getCustomSessionDir();
		let sessionManager: SessionManager;
		let copied = false;
		try {
			if (!pathsEqual(destinationPath, resolvedPath)) {
				copyFileSync(resolvedPath, destinationPath, constants.COPYFILE_EXCL);
				copied = true;
			}
			const imported = persisted
				? SessionManager.open(destinationPath, customSessionDir, cwdOverride)
				: SessionManager.read(destinationPath, cwdOverride);
			assertSessionCwdExists({ getCwd: () => imported.getCwd(), getSessionFile: () => destinationPath }, this.cwd);
			sessionManager = imported;
		} catch (error) {
			// The import did not happen; drop the copy so a retry with a cwd override or a fork leaves no stray file.
			if (copied) rmSync(destinationPath, { force: true });
			throw error instanceof MissingSessionCwdError ? error : new SessionImportError(error);
		}
		await this.teardownCurrent("resume", sessionManager.getSessionFile());
		// The session in use, imported: what it wrote while it ended belongs to it, as in switchSession().
		if (previousSessionFile && pathsEqual(destinationPath, previousSessionFile)) {
			sessionManager = SessionManager.open(destinationPath, customSessionDir, cwdOverride);
		}
		this.apply(
			await this.createRuntime({
				cwd: sessionManager.getCwd(),
				agentDir: this.services.agentDir,
				sessionManager,
				sessionStartEvent: { type: "session_start", reason: "resume", previousSessionFile },
			}),
		);
		await this.finishSessionReplacement();
		return { cancelled: false };
	}

	/**
	 * Dispose the session for process exit. Also waits for credential writes in progress, including
	 * those of model runtimes retired by earlier session replacements: an OAuth refresh may already
	 * have spent the old single-use refresh token, so exiting before the new one is saved would lose
	 * the login (#11692).
	 */
	async dispose(): Promise<void> {
		this.session.markClosing();
		await this.session.abort();
		await emitSessionShutdownEvent(this.session.extensionRunner, {
			type: "session_shutdown",
			reason: "quit",
		});
		this.beforeSessionInvalidate?.();
		this.session.dispose();
		await Promise.all([this.services.modelRuntime.settleCredentialWrites(), ...this.retiredCredentialWrites]);
	}
}

/**
 * Create the initial runtime from a runtime factory and initial session target.
 *
 * The same factory is stored on the returned AgentSessionRuntime and reused for
 * later /new, /resume, /fork, and import flows.
 */
export async function createAgentSessionRuntime(
	createRuntime: CreateAgentSessionRuntimeFactory,
	options: {
		cwd: string;
		agentDir: string;
		sessionManager: SessionManager;
		sessionStartEvent?: SessionStartEvent;
		/** How the factory asks about trusting the project, for a host without the terminal's prompts. */
		projectTrustContext?: ProjectTrustContext;
	},
): Promise<AgentSessionRuntime> {
	assertSessionCwdExists(options.sessionManager, options.cwd);
	const result = await createRuntime(options);
	return new AgentSessionRuntime(
		result.session,
		result.services,
		createRuntime,
		result.diagnostics,
		result.modelFallbackMessage,
	);
}

export {
	type AgentSessionRuntimeDiagnostic,
	type AgentSessionServices,
	type CreateAgentSessionFromServicesOptions,
	type CreateAgentSessionServicesOptions,
	createAgentSessionFromServices,
	createAgentSessionServices,
} from "./agent-session-services.ts";
