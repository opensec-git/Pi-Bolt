/**
 * Main entry point for the coding agent CLI.
 *
 * This file handles CLI argument parsing and translates them into
 * createAgentSession() options. The SDK does the heavy lifting.
 */

import { rmSync } from "node:fs";
import { modelsAreEqual } from "@earendil-works/pi-ai";
import { setCapabilityOverrides, takeProgramResumeToken, ttiTrace } from "@earendil-works/pi-tui";
import { applyAgentDirArg } from "./cli/agent-dir-arg.ts";
import {
	type Args,
	type Mode,
	missingExtensionPaths,
	normalizeSessionName,
	parseArgs,
	printHelp,
	returnFlagWords,
} from "./cli/args.ts";
import { loadAuthCommand, loadRpcMode, loadSessionPicker, loadStartupUi } from "./cli/command-modes.lazy.ts";
import { loadDoctor } from "./cli/doctor.lazy.ts";
import { processFileArguments } from "./cli/file-processor.ts";
import { shouldRunFirstTimeSetup } from "./cli/first-time-setup.ts";
import { buildInitialMessage, type InitialMessageResult } from "./cli/initial-message.ts";
import { listModels } from "./cli/list-models.ts";
import { loadMobileUiCommand } from "./cli/mobile-ui.lazy.ts";
import { getPiBoltPackageFlagError, isPackageManagementCommand, loadPackageCommands } from "./cli/package-commands.ts";
import { createProjectTrustContext } from "./cli/project-trust.ts";
import { loadRemoteControlSettingCommand } from "./cli/remote-control-setting.lazy.ts";
import {
	allowsStartupNetwork,
	COMMAND_NAME,
	ENV_SESSION_DIR,
	expandTildePath,
	getAgentDir,
	getPackageDir,
	VERSION,
} from "./config.ts";
import { type CreateAgentSessionRuntimeFactory, createAgentSessionRuntime } from "./core/agent-session-runtime.ts";
import {
	type AgentSessionRuntimeDiagnostic,
	createAgentSessionFromServices,
	createAgentSessionServices,
} from "./core/agent-session-services.ts";
import { formatNoModelsAvailableMessage } from "./core/auth-guidance.ts";
import { exportFromFile } from "./core/export-html/index.ts";
import { type CompiledExtension, setCompiledExtensions } from "./core/extensions/compiled.ts";
import type { InlineExtension } from "./core/extensions/types.ts";
import { applyHttpProxySettings, configureHttpDispatcher, setStreamDeliveryInterval } from "./core/http-dispatcher.ts";
import {
	resolveCliModel,
	resolveModelScopeFromModels,
	resolveModelScopeWithDiagnostics,
	type ScopedModel,
} from "./core/model-resolver.ts";
import type { ModelRuntime } from "./core/model-runtime.ts";
import { restoreStdout, takeOverStdout } from "./core/output-guard.ts";
import type { ProgressEvent } from "./core/package-manager.ts";
import { type AppMode, resolveProjectTrusted } from "./core/project-trust.ts";
import { setProgramResumeFlags } from "./core/resume-command.ts";
import { type CreateAgentSessionOptions, enableCliStreamOptimization } from "./core/sdk.ts";
import {
	formatMissingSessionCwdPrompt,
	getMissingSessionCwdIssue,
	getMissingSessionCwdOptions,
	MissingSessionCwdError,
} from "./core/session-cwd.ts";
import { assertValidSessionId, SessionManager } from "./core/session-manager.ts";
import { collectSettingsDiagnostics, deduplicateDiagnostics } from "./core/settings-diagnostics.ts";
import { SettingsManager } from "./core/settings-manager.ts";
import { printTimings, resetTimings, time } from "./core/timings.ts";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "./core/trust-manager.ts";
import { loadAcpMode } from "./extensions/acp/mode.lazy.ts";
import { quietOtherHerdrReporters } from "./extensions/herdr/index.ts";
import { startHerdrPi } from "./extensions/herdr/pi-name.ts";
import { builtInExtensions } from "./extensions/index.ts";
import { loadMcpCommand } from "./extensions/mcp/cli.lazy.ts";
import { loadMcpMode } from "./extensions/mcp-server/mode.lazy.ts";
import { runMigrations, showDeprecationWarnings } from "./migrations.ts";
import { writeDiagnosticsToStderr } from "./modes/diagnostics-stderr.ts";
import { loadInteractiveMode } from "./modes/interactive/interactive-mode.lazy.ts";
import {
	initTheme,
	initThemeOnFirstUse,
	setThemeJsonValidator,
	stopThemeWatcher,
} from "./modes/interactive/theme/theme.ts";
import { validateThemeJson } from "./modes/interactive/theme/theme-schema.ts";
import { runPrintMode } from "./modes/print-mode.ts";
import { PIBOLT, piBoltVersionLine } from "./pi-bolt.ts";
import { loadRemoteControl } from "./remote-control/remote-control.lazy.ts";
import { chalk } from "./utils/lazy-packages.ts";
import { isLocalPath, normalizePath, resolvePath } from "./utils/paths.ts";
import { formatStdinIgnoredNotice, getStdinFirstDataTimeoutMs, readPipedStdin } from "./utils/piped-stdin.ts";
import { createInterface } from "./utils/readline.ts";
import { cleanupWindowsSelfUpdateQuarantine } from "./utils/windows-self-update.ts";

const EXTENSION_LOAD_FAILURE_HINT = `Hint: Start without extensions using "${COMMAND_NAME} -ne".`;

function isTruthyEnvFlag(value: string | undefined): boolean {
	if (!value) return false;
	return value === "1" || value.toLowerCase() === "true" || value.toLowerCase() === "yes";
}

function resolveAppMode(parsed: Args, stdinIsTTY: boolean, stdoutIsTTY: boolean): AppMode {
	// ACP and MCP run headless as RPC does (stdin and stdout carry the protocol); they differ only in the loop that serves it.
	if (parsed.mode === "rpc" || parsed.mode === "acp" || parsed.mode === "mcp") {
		return "rpc";
	}
	if (parsed.mode === "json") {
		return "json";
	}
	if (parsed.print || !stdinIsTTY || !stdoutIsTTY) {
		return "print";
	}
	return "interactive";
}

function toPrintOutputMode(appMode: AppMode): Exclude<Mode, "rpc" | "acp" | "mcp"> {
	return appMode === "json" ? "json" : "text";
}

function isPlainRuntimeMetadataCommand(parsed: Args): boolean {
	return !parsed.print && parsed.mode === undefined && (parsed.help === true || parsed.listModels !== undefined);
}

async function prepareInitialMessage(parsed: Args, stdinContent?: string): Promise<InitialMessageResult> {
	if (parsed.fileArgs.length === 0) {
		return buildInitialMessage({ parsed, stdinContent });
	}

	// AgentSession resizes these after extension hooks select the request model.
	const { text, images } = await processFileArguments(parsed.fileArgs, { autoResizeImages: false });
	return buildInitialMessage({
		parsed,
		fileText: text,
		fileImages: images,
		stdinContent,
	});
}

/** Result from resolving a session argument */
type ResolvedSession =
	| { type: "path"; path: string } // Direct file path
	| { type: "local"; path: string } // Found in current project
	| { type: "global"; path: string; cwd: string } // Found in different project
	| { type: "not_found"; arg: string }; // Not found anywhere

/**
 * Resolve a session argument to a file path.
 * If it looks like a path, use as-is. Otherwise try to match as session ID prefix.
 */
function findLocalSessionByExactId(
	sessionId: string,
	cwd: string,
	sessionDir?: string,
): { type: "local"; path: string } | undefined {
	const path = SessionManager.findById(cwd, sessionId, sessionDir);
	return path ? { type: "local", path } : undefined;
}

async function resolveSessionPath(sessionArg: string, cwd: string, sessionDir?: string): Promise<ResolvedSession> {
	// If it looks like a file path, resolve it before handing it to the session manager.
	if (sessionArg.includes("/") || sessionArg.includes("\\") || sessionArg.endsWith(".jsonl")) {
		return { type: "path", path: resolvePath(sessionArg, cwd) };
	}

	// Exact local IDs take precedence. Ambiguous prefixes use the same activity ordering as the session picker.
	const localPath = SessionManager.findById(cwd, sessionArg, sessionDir, "unique-prefix");
	if (localPath) {
		return { type: "local", path: localPath };
	}

	const [localMatch] = await SessionManager.list(cwd, sessionDir, undefined, undefined, sessionArg);

	if (localMatch) {
		return { type: "local", path: localMatch.path };
	}

	// Try global search across all projects
	const allSessions = await SessionManager.listAll(sessionDir, undefined, undefined, sessionArg);
	const globalMatch = allSessions.find((s) => s.id === sessionArg) ?? allSessions[0];

	if (globalMatch) {
		return { type: "global", path: globalMatch.path, cwd: globalMatch.cwd };
	}

	// Not found anywhere
	return { type: "not_found", arg: sessionArg };
}

/** Prompt user for yes/no confirmation */
async function promptConfirm(message: string): Promise<boolean> {
	return new Promise((resolve) => {
		const rl = createInterface({
			input: process.stdin,
			output: process.stdout,
		});
		rl.question(`${message} [y/N] `, (answer) => {
			rl.close();
			resolve(answer.toLowerCase() === "y" || answer.toLowerCase() === "yes");
		});
	});
}

function validateForkFlags(parsed: Args): void {
	if (!parsed.fork) return;

	const conflictingFlags = [
		parsed.session ? "--session" : undefined,
		parsed.continue ? "--continue" : undefined,
		parsed.resume ? "--resume" : undefined,
		parsed.noSession ? "--no-session" : undefined,
	].filter((flag): flag is string => flag !== undefined);

	if (conflictingFlags.length > 0) {
		console.error(chalk.red(`Error: --fork cannot be combined with ${conflictingFlags.join(", ")}`));
		process.exit(1);
	}
}

function validateSessionIdFlags(parsed: Args): void {
	if (parsed.sessionId === undefined) return;

	const conflictingFlags = [
		parsed.session ? "--session" : undefined,
		parsed.continue ? "--continue" : undefined,
		parsed.resume ? "--resume" : undefined,
	].filter((flag): flag is string => flag !== undefined);

	if (conflictingFlags.length > 0) {
		console.error(chalk.red(`Error: --session-id cannot be combined with ${conflictingFlags.join(", ")}`));
		process.exit(1);
	}

	try {
		assertValidSessionId(parsed.sessionId);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(chalk.red(`Error: ${message}`));
		process.exit(1);
	}
}

function openSessionOrExit(path: string, sessionDir?: string): SessionManager {
	try {
		return SessionManager.open(path, sessionDir);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(chalk.red(`Error: ${message}`));
		process.exit(1);
	}
}

/** The file of a fork made at startup. main() removes it when the run does not start. */
let startupForkFile: string | undefined;

function forkSessionOrExit(sourcePath: string, cwd: string, sessionDir?: string, sessionId?: string): SessionManager {
	try {
		const fork = SessionManager.forkFrom(sourcePath, cwd, sessionDir, { id: sessionId });
		startupForkFile = fork.getSessionFile();
		return fork;
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(chalk.red(`Error: ${message}`));
		process.exit(1);
	}
}

export async function createSessionManager(
	parsed: Args,
	cwd: string,
	sessionDir: string | undefined,
	settingsManager: SettingsManager,
): Promise<SessionManager> {
	if (parsed.noSession || parsed.help || parsed.listModels !== undefined) {
		return SessionManager.inMemory(cwd, parsed.sessionId !== undefined ? { id: parsed.sessionId } : undefined);
	}

	if (parsed.fork) {
		if (parsed.sessionId) {
			const existingTarget = findLocalSessionByExactId(parsed.sessionId, cwd, sessionDir);
			if (existingTarget) {
				console.error(chalk.red(`Session already exists with id '${parsed.sessionId}'`));
				process.exit(1);
			}
		}

		const resolved = await resolveSessionPath(parsed.fork, cwd, sessionDir);

		switch (resolved.type) {
			case "path":
			case "local":
			case "global":
				return forkSessionOrExit(resolved.path, cwd, sessionDir, parsed.sessionId);

			case "not_found":
				console.error(chalk.red(`No session found matching '${resolved.arg}'`));
				process.exit(1);
		}
	}

	if (parsed.session) {
		const resolved = await resolveSessionPath(parsed.session, cwd, sessionDir);

		switch (resolved.type) {
			case "path":
			case "local":
				return openSessionOrExit(resolved.path, sessionDir);

			case "global": {
				console.log(chalk.yellow(`Session found in different project: ${resolved.cwd}`));
				const shouldFork = await promptConfirm("Fork this session into current directory?");
				if (!shouldFork) {
					console.log(chalk.dim("Aborted."));
					process.exit(0);
				}
				return forkSessionOrExit(resolved.path, cwd, sessionDir);
			}

			case "not_found":
				console.error(chalk.red(`No session found matching '${resolved.arg}'`));
				process.exit(1);
		}
	}

	if (parsed.resume) {
		try {
			const { selectSession } = await loadSessionPicker();
			const selectedPath = await selectSession(
				(onProgress, signal) => SessionManager.list(cwd, sessionDir, onProgress, signal),
				(onProgress, signal) => SessionManager.listAll(sessionDir, onProgress, signal),
				settingsManager,
			);
			if (!selectedPath) {
				console.log(chalk.dim("No session selected"));
				process.exit(0);
			}
			return SessionManager.open(selectedPath, sessionDir);
		} finally {
			stopThemeWatcher();
		}
	}

	if (parsed.continue) {
		return SessionManager.continueRecent(cwd, sessionDir);
	}

	if (parsed.sessionId) {
		const existingSession = findLocalSessionByExactId(parsed.sessionId, cwd, sessionDir);
		if (existingSession) {
			return SessionManager.open(existingSession.path, sessionDir);
		}
		console.error(
			chalk.yellow(
				`Warning: No project session found with id '${parsed.sessionId}'; creating a new session with that id.`,
			),
		);
	}

	return SessionManager.create(cwd, sessionDir, { id: parsed.sessionId });
}

function buildSessionOptions(
	parsed: Args,
	scopedModels: ScopedModel[],
	hasExistingSession: boolean,
	modelRuntime: ModelRuntime,
	settingsManager: SettingsManager,
): {
	options: CreateAgentSessionOptions;
	cliThinkingFromModel: boolean;
	diagnostics: AgentSessionRuntimeDiagnostic[];
} {
	const options: CreateAgentSessionOptions = {};
	const diagnostics: AgentSessionRuntimeDiagnostic[] = [];
	let cliThinkingFromModel = false;

	// Model from CLI
	// - supports --provider <name> --model <pattern>
	// - supports --model <provider>/<pattern>
	if (parsed.provider && !parsed.model) {
		diagnostics.push({
			type: "error",
			message: `--provider requires --model (for example: --provider ${parsed.provider} --model <pattern>)`,
		});
	}
	if (parsed.model) {
		const resolved = resolveCliModel({
			cliProvider: parsed.provider,
			cliModel: parsed.model,
			cliThinking: parsed.thinking,
			inlineApiKey: Boolean(parsed.apiKey),
			modelRuntime,
		});
		if (resolved.warning) {
			diagnostics.push({ type: "warning", message: resolved.warning });
		}
		if (resolved.error) {
			diagnostics.push({ type: "error", message: resolved.error });
		}
		if (resolved.model) {
			options.model = resolved.model;
			// Allow "--model <pattern>:<thinking>" as a shorthand.
			// Explicit --thinking still takes precedence (applied later).
			if (!parsed.thinking && resolved.thinkingLevel) {
				options.thinkingLevel = resolved.thinkingLevel;
				cliThinkingFromModel = true;
			}
		}
	}

	if (!options.model && scopedModels.length > 0 && !hasExistingSession) {
		// Check if saved default is in scoped models - use it if so, otherwise first scoped model
		const savedProvider = settingsManager.getDefaultProvider();
		const savedModelId = settingsManager.getDefaultModel();
		const savedModel = savedProvider && savedModelId ? modelRuntime.getModel(savedProvider, savedModelId) : undefined;
		const savedInScope = savedModel ? scopedModels.find((sm) => modelsAreEqual(sm.model, savedModel)) : undefined;

		if (savedInScope) {
			options.model = savedInScope.model;
			// Use thinking level from scoped model config if explicitly set
			if (!parsed.thinking && savedInScope.thinkingLevel) {
				options.thinkingLevel = savedInScope.thinkingLevel;
			}
		} else {
			options.model = scopedModels[0].model;
			// Use thinking level from first scoped model if explicitly set
			if (!parsed.thinking && scopedModels[0].thinkingLevel) {
				options.thinkingLevel = scopedModels[0].thinkingLevel;
			}
		}
	}

	// Thinking level from CLI (takes precedence over scoped model thinking levels set above)
	if (parsed.thinking) {
		options.thinkingLevel = parsed.thinking;
	}

	// Scoped models for Ctrl+P cycling
	// Keep thinking level undefined when not explicitly set in the model pattern.
	// Undefined means "inherit current session thinking level" during cycling.
	if (scopedModels.length > 0) {
		options.scopedModels = scopedModels.map((sm) => ({
			model: sm.model,
			thinkingLevel: sm.thinkingLevel,
		}));
	}

	// API key from CLI - set as a non-persistent runtime override
	// (handled by caller before createAgentSession)

	// Tools
	if (parsed.noTools) {
		options.noTools = "all";
	} else if (parsed.noBuiltinTools) {
		options.noTools = "builtin";
	}
	if (parsed.tools) {
		options.tools = [...parsed.tools];
	}
	if (parsed.excludeTools) {
		options.excludeTools = [...parsed.excludeTools];
	}

	return { options, cliThinkingFromModel, diagnostics };
}

function resolveCliPaths(cwd: string, paths: string[] | undefined): string[] | undefined {
	return paths?.map((value) => (isLocalPath(value) ? resolvePath(value, cwd) : value));
}

export interface MainOptions {
	extensionFactories?: InlineExtension[];
	/** Pi-Bolt: the extensions `pi-bolt compile` built into this executable (core/extensions/compiled.ts). */
	compiledExtensions?: CompiledExtension[];
}

export async function main(cliArgs: string[], options?: MainOptions) {
	// First, before anything reads the agent dir, and before subcommands are recognized so the flag works with them.
	// Modules have already loaded at this point: a value they cached from getAgentDir() at load ignores the flag.
	const agentDirArg = applyAgentDirArg(cliArgs);
	if (agentDirArg.kind === "error") {
		console.error(chalk.red(`Error: ${agentDirArg.message}`));
		process.exit(1);
	}
	const args = agentDirArg.args;
	const packageFlagError = getPiBoltPackageFlagError(args);
	if (packageFlagError) {
		console.error(chalk.red(packageFlagError));
		process.exitCode = 1;
		return;
	}
	ttiTrace("main.entered");
	resetTimings();
	// Pi-Bolt reports to Herdr itself (extensions/herdr); keep pi-herdr's report of the same pane out of its way.
	if (PIBOLT) quietOtherHerdrReporters();
	// Taken in every mode, before anything starts a child process: pi reports its own resume command, and
	// shells, editors and extension processes it starts must not replace it or register commands that later
	// run with the user's rights (OSC 7577).
	const programResumeToken = takeProgramResumeToken();
	// Commands and startup selectors can load user-authored themes before runtime creation.
	setThemeJsonValidator(validateThemeJson);
	const extensionFactories = [...builtInExtensions, ...(options?.extensionFactories ?? [])];
	if (options?.compiledExtensions) setCompiledExtensions(options.compiledExtensions);
	// (Parsed only when the word is there: it can also be a message after `--` or another option's value.)
	const offlineMode =
		(args.includes("--offline") && parseArgs(args).offline === true) || isTruthyEnvFlag(process.env.PI_OFFLINE);
	if (offlineMode) {
		process.env.PI_OFFLINE = "1";
		process.env.PI_SKIP_VERSION_CHECK = "1";
	} else if (process.env.PI_OFFLINE !== undefined && allowsStartupNetwork()) {
		// Some of what reads it takes any value as on.
		delete process.env.PI_OFFLINE;
	}

	if (args[0] === "auth") {
		const { runAuthCommand } = await loadAuthCommand();
		await runAuthCommand(args);
		return;
	}

	if (process.platform === "win32") {
		cleanupWindowsSelfUpdateQuarantine(getPackageDir());
	}
	if (process.env.PI_MANAGED_INSTALL_ROOT?.trim()) (await loadPackageCommands()).cleanupManagedInstall();

	let cwd: string;
	try {
		cwd = process.cwd();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		console.error(
			chalk.red(
				"Error: The current working directory no longer exists. Change to an existing directory and try again.",
			),
		);
		process.exit(1);
	}
	const agentDir = getAgentDir();
	let bootstrapSettingsManager: SettingsManager | undefined;
	const getBootstrapSettings = (): SettingsManager => {
		if (bootstrapSettingsManager === undefined) {
			if (PIBOLT) {
				// Keep API connections alive across multi-second tool calls even when invoked directly without a launcher.
				process.env.BUN_CONFIG_HTTP_KEEPALIVE_TIMEOUT ??= "60";
				process.env.BUN_CONFIG_MAX_HTTP_REQUESTS ??= "512";
			}
			bootstrapSettingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
			applyHttpProxySettings(bootstrapSettingsManager.getGlobalHttpProxy());
			configureHttpDispatcher();
		}
		return bootstrapSettingsManager;
	};

	if (isPackageManagementCommand(args[0]) || (PIBOLT && args[0] === "compile")) {
		getBootstrapSettings();
		await (await loadPackageCommands()).handlePackageCommand(args, { extensionFactories });
		const exitCode = process.exitCode ?? 0;
		if (process.platform === "win32" && exitCode === 0 && args[0] === "update") {
			// We normally prefer process.exit(0) for package commands so bad extensions cannot keep
			// one-shot commands alive. On Windows, Node can assert after fetch() if process.exit(0)
			// runs during teardown; let successful `pi update` drain naturally instead.
			// https://github.com/nodejs/node/issues/56645
			return;
		}
		process.exit(exitCode);
		return;
	}

	if (args[0] === "config") {
		getBootstrapSettings();
		await (await loadPackageCommands()).handleConfigCommand(args, { extensionFactories });
		return;
	}

	// `pi-bolt doctor` (Pi-Bolt only): a report for an issue. It exits: the extensions it loaded may keep timers running.
	if (PIBOLT && args[0] === "doctor") {
		getBootstrapSettings();
		const { runDoctor } = await loadDoctor();
		process.exit(await runDoctor(args.slice(1), { cwd, agentDir, extensionFactories }));
	}

	if (args[0] === "mobile-ui") {
		getBootstrapSettings();
		const { runMobileUiCommand } = await loadMobileUiCommand();
		process.exit(await runMobileUiCommand(args.slice(1)));
	}

	if (args[0] === "mcp") {
		getBootstrapSettings();
		const { runMcpCommand } = await loadMcpCommand();
		process.exitCode = await runMcpCommand(args.slice(1), { cwd, agentDir });
		return;
	}

	if (args[0] === "remote-control") {
		getBootstrapSettings();
		const { runRemoteControlSettingCommand } = await loadRemoteControlSettingCommand();
		process.exit(await runRemoteControlSettingCommand(args.slice(1), { agentDir, cwd }));
	}

	// `service run` is the background service itself (it needs the runtime factory below); the rest manage it.
	const serviceHost = args[0] === "service" && args[1] === "run";
	if (args[0] === "service" && !serviceHost) {
		getBootstrapSettings();
		const { runServiceCommand } = await loadRemoteControl();
		process.exit(await runServiceCommand(args.slice(1), { agentDir }));
	}

	const parsed = parseArgs(serviceHost ? args.slice(2) : args);
	if (parsed.diagnostics.length > 0) {
		for (const d of parsed.diagnostics) {
			const color = d.type === "error" ? chalk.red : chalk.yellow;
			console.error(color(`${d.type === "error" ? "Error" : "Warning"}: ${d.message}`));
		}
		if (parsed.diagnostics.some((d) => d.type === "error")) {
			process.exit(1);
		}
	}
	time("parseArgs");
	ttiTrace("args.parsed");

	if (parsed.version) {
		// `-e` is accepted in every mode, and `--version` returns before anything loads, so a path that does not exist
		// would otherwise print a version and exit 0. Only local paths are checked here; a `builtin:` name or a package
		// source is the loader's to reject. (Also with -ne: it turns off discovery, and explicit -e paths still load.)
		const missing = missingExtensionPaths(parsed.extensions);
		if (missing.length > 0) {
			for (const path of missing) {
				console.error(
					chalk.red(`Error: Failed to load extension "${path}": Extension path does not exist: ${path}`),
				);
			}
			console.error(chalk.yellow(EXTENSION_LOAD_FAILURE_HINT));
			process.exit(1);
		}
		console.log(PIBOLT ? piBoltVersionLine(PIBOLT, VERSION) : VERSION);
		process.exit(0);
	}

	const bootstrapSettings = getBootstrapSettings();

	if (parsed.export) {
		let result: string;
		try {
			const outputPath = parsed.messages.length > 0 ? parsed.messages[0] : undefined;
			result = await exportFromFile(parsed.export, outputPath);
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : "Failed to export session";
			console.error(chalk.red(`Error: ${message}`));
			process.exit(1);
		}
		console.log(`Exported to: ${result}`);
		process.exit(0);
	}

	// The resume commands (OSC 7577, Herdr) repeat the restriction and resource flags as typed.
	setProgramResumeFlags(parsed.resumeFlags);
	// The service runs headless as RPC does, whether or not it was started from a terminal.
	let appMode: AppMode = serviceHost ? "rpc" : resolveAppMode(parsed, process.stdin.isTTY, process.stdout.isTTY);
	// `pi-bolt --herdr-pi` reports as Herdr's official Pi integration, which needs the process to be named `pi`: an
	// interactive run in a Herdr pane re-execs itself under that name here, before the TUI (and its session) starts.
	if (PIBOLT && parsed.herdrPi) {
		const herdrPi = startHerdrPi(args, appMode === "interactive");
		if (herdrPi === "not-pi-exe") {
			console.error(
				chalk.yellow("Warning: --herdr-pi needs a pi.exe process on Windows; reporting as pi-bolt instead"),
			);
		} else if (herdrPi === "re-exec-failed") {
			console.error(chalk.yellow("Warning: could not start --herdr-pi; reporting as pi-bolt"));
		}
	}
	const shouldTakeOverStdout = appMode !== "interactive" && !isPlainRuntimeMetadataCommand(parsed);
	if (shouldTakeOverStdout) {
		takeOverStdout();
	}

	if ((parsed.mode === "rpc" || parsed.mode === "acp" || parsed.mode === "mcp") && parsed.fileArgs.length > 0) {
		console.error(chalk.red(`Error: @file arguments are not supported in ${parsed.mode.toUpperCase()} mode`));
		process.exit(1);
	}

	validateForkFlags(parsed);
	validateSessionIdFlags(parsed);

	// Run migrations (pass cwd for project-local migrations)
	const { migratedAuthProviders: migratedProviders, deprecationWarnings } = runMigrations(cwd);
	time("runMigrations");

	// The startup settings (session directory, theme, first-time setup) take a project's own settings only once it is trusted,
	// as the runtime's do: a repository's .pi/settings.json could otherwise point sessionDir anywhere before any trust decision
	// (on Windows a \\host\share, which Windows connects to at once, with the user's credentials), and the session would be
	// written there even if the user then declined to trust it. A project trusted during this run uses its sessionDir from the
	// next one.
	// (As the runtime decides it, short of asking: the saved decision, else the global defaultProjectTrust "always".)
	const startupCwdHasTrustRequiringResources =
		parsed.projectTrustOverride === undefined ? hasTrustRequiringProjectResources(cwd) : undefined;
	const startupTrustDecision = startupCwdHasTrustRequiringResources
		? new ProjectTrustStore(agentDir).get(cwd)
		: undefined;
	let untrustedSettingsManager: SettingsManager | undefined;
	let startupProjectTrusted: boolean;
	if (parsed.projectTrustOverride !== undefined) {
		startupProjectTrusted = parsed.projectTrustOverride;
	} else if (!startupCwdHasTrustRequiringResources || startupTrustDecision === true) {
		startupProjectTrusted = true;
	} else if (startupTrustDecision === null) {
		untrustedSettingsManager = bootstrapSettings;
		startupProjectTrusted = untrustedSettingsManager.getDefaultProjectTrust() === "always";
	} else {
		startupProjectTrusted = false;
	}
	let startupSettingsManager: SettingsManager;
	if (!startupProjectTrusted) {
		startupSettingsManager = untrustedSettingsManager ?? bootstrapSettings;
	} else {
		bootstrapSettings.setProjectTrusted(true);
		startupSettingsManager = bootstrapSettings;
	}
	const startupSettingsDiagnostics = collectSettingsDiagnostics(startupSettingsManager);
	ttiTrace("settings.loaded");

	if (
		parsed.help &&
		parsed.noExtensions &&
		!parsed.extensions?.length &&
		!options?.extensionFactories?.length &&
		!options?.compiledExtensions?.length
	) {
		writeDiagnosticsToStderr(startupSettingsDiagnostics);
		printHelp([]);
		process.exit(0);
	}

	// Experimental first-time setup: analytics opt-in.
	// Runs before any runtime services are created so the chosen settings apply everywhere.
	if (appMode === "interactive" && !parsed.help && parsed.listModels === undefined && shouldRunFirstTimeSetup()) {
		const { showFirstTimeSetup } = await loadStartupUi();
		await showFirstTimeSetup(startupSettingsManager);
		time("firstTimeSetup");
	}

	if (appMode === "interactive" && parsed.useTheme !== undefined) {
		startupSettingsManager.applyOverrides({ theme: parsed.useTheme });
	}

	// Decide the final runtime cwd before creating cwd-bound runtime services.
	// --session and --resume may select a session from another project, so project-local
	// settings, resources, provider registrations, and models must be resolved only after
	// the target session cwd is known. The startup-cwd settings manager is used only for
	// sessionDir lookup during session selection.
	const envSessionDir = process.env[ENV_SESSION_DIR];
	const explicitSessionDir =
		(parsed.sessionDir ? normalizePath(parsed.sessionDir) : undefined) ??
		(envSessionDir ? expandTildePath(envSessionDir) : undefined);
	const sessionDir = explicitSessionDir ?? startupSettingsManager.getSessionDir();
	let sessionManager = await createSessionManager(parsed, cwd, sessionDir, startupSettingsManager);
	const missingSessionCwdIssue = getMissingSessionCwdIssue(sessionManager, cwd);
	if (missingSessionCwdIssue) {
		if (appMode === "interactive") {
			const sessionFile = missingSessionCwdIssue.sessionFile!;
			const { showStartupSelector } = await loadStartupUi();
			const choice = await showStartupSelector(
				startupSettingsManager,
				formatMissingSessionCwdPrompt(missingSessionCwdIssue),
				getMissingSessionCwdOptions(missingSessionCwdIssue),
			);
			switch (choice) {
				case "continue":
					sessionManager = SessionManager.open(sessionFile, sessionDir, cwd);
					break;
				// Fork like `--session <id>` from another project, so the choice sticks without rewriting history (#11060).
				case "fork":
					sessionManager = forkSessionOrExit(sessionFile, cwd, sessionDir);
					break;
				case undefined:
					process.exit(0);
			}
		} else {
			console.error(chalk.red(new MissingSessionCwdError(missingSessionCwdIssue).message));
			process.exit(1);
		}
	}
	if (parsed.name !== undefined) {
		const name = normalizeSessionName(parsed.name);
		if (name === undefined) {
			console.error(chalk.red("Error: --name requires a non-empty value"));
			process.exit(1);
		}
		sessionManager.appendSessionInfo(name);
	}
	time("createSessionManager");
	ttiTrace("session.ready");

	const trustStore = new ProjectTrustStore(agentDir);
	const sessionCwd = sessionManager.getCwd();
	// The session's directory is checked once at startup, here or for the initial runtime, whichever asks first: the check walks
	// every ancestor directory, and both ask about the same one a moment apart. Later runtimes (a reload, another session) check
	// again.
	let sessionCwdHasTrustRequiringResources: boolean | undefined =
		sessionCwd === cwd ? startupCwdHasTrustRequiringResources : undefined;
	const hasTrustRequiringResourcesAtStartup = (dir: string): boolean => {
		if (dir !== sessionCwd) return hasTrustRequiringProjectResources(dir);
		if (sessionCwdHasTrustRequiringResources === undefined) {
			sessionCwdHasTrustRequiringResources = hasTrustRequiringProjectResources(dir);
		}
		return sessionCwdHasTrustRequiringResources;
	};
	const autoTrustOnReloadCwd =
		parsed.projectTrustOverride === undefined && !hasTrustRequiringResourcesAtStartup(sessionCwd)
			? sessionCwd
			: undefined;
	const trustPromptMode: AppMode = parsed.help || parsed.listModels !== undefined ? "print" : appMode;
	const projectTrustByCwd = new Map<string, boolean>();

	const resolvedExtensionPaths = resolveCliPaths(cwd, parsed.extensions);
	const resolvedSkillPaths = resolveCliPaths(cwd, parsed.skills);
	const resolvedPromptTemplatePaths = resolveCliPaths(cwd, parsed.promptTemplates);
	const resolvedThemePaths = resolveCliPaths(cwd, parsed.themes);
	// Loaded only for `--acp` and `--mcp`: other modes never load their code.
	const acp = parsed.mode === "acp" ? await loadAcpMode() : undefined;
	const mcp = parsed.mode === "mcp" ? await loadMcpMode() : undefined;
	const service = serviceHost ? await loadRemoteControl() : undefined;
	const runtimeExtensionFactories = acp ? [...extensionFactories, acp.acpExtension] : extensionFactories;
	// Only the runtime this process starts with uses the startup check. ACP and MCP create every runtime later, on the
	// client's request, and without a session_start event; the directory may have changed by then (a pull, a branch switch),
	// so each of their runtimes checks again.
	let startupRuntimePending = !acp && !mcp && !service;
	// Interactive mode installs and refreshes packages again on /reload, /new, /resume and /fork while the TUI
	// draws on the terminal, where git and npm output would corrupt its screen (#11264). Their output is
	// captured, and until the TUI starts each install is announced on stderr instead.
	const packageCommandOutput = appMode === "interactive" ? "capture" : "inherit";
	let announcePackageInstalls = packageCommandOutput === "capture";
	const onPackageProgress = (event: ProgressEvent) => {
		if (announcePackageInstalls && event.type === "start" && event.message) {
			console.error(chalk.dim(event.message));
		}
	};
	const startupCwd = cwd;
	const createRuntime: CreateAgentSessionRuntimeFactory = async ({
		cwd,
		agentDir,
		sessionManager,
		sessionStartEvent,
		projectTrustContext,
	}) => {
		const isInitialRuntime = sessionStartEvent === undefined;
		const projectTrustDiagnostics: AgentSessionRuntimeDiagnostic[] = [];
		const cachedProjectTrust = projectTrustByCwd.get(cwd);
		const usesStartupCheck = isInitialRuntime && startupRuntimePending;
		startupRuntimePending = false;
		const hasTrustRequiringResources = usesStartupCheck
			? hasTrustRequiringResourcesAtStartup(cwd)
			: hasTrustRequiringProjectResources(cwd);
		const shouldResolveProjectTrust =
			parsed.projectTrustOverride === undefined && cachedProjectTrust === undefined && hasTrustRequiringResources;
		const projectTrusted = shouldResolveProjectTrust
			? false
			: (cachedProjectTrust ?? parsed.projectTrustOverride ?? trustStore.get(cwd) ?? !hasTrustRequiringResources);
		const runtimeSettingsManager =
			isInitialRuntime &&
			cwd === startupCwd &&
			projectTrusted === startupProjectTrusted &&
			parsed.useTheme === undefined
				? startupSettingsManager
				: SettingsManager.create(cwd, agentDir, { projectTrusted });
		const services = await createAgentSessionServices({
			cwd,
			agentDir,
			settingsManager: runtimeSettingsManager,
			modelRuntimeSignal: AbortSignal.timeout(15_000),
			extensionFlagValues: parsed.unknownFlags,
			resourceLoaderReloadOptions: shouldResolveProjectTrust
				? {
						resolveProjectTrust: async ({ extensionsResult }) => {
							const trusted = await resolveProjectTrusted({
								cwd,
								trustStore,
								trustOverride: parsed.projectTrustOverride,
								defaultProjectTrust: startupSettingsManager.getDefaultProjectTrust(),
								extensionsResult,
								projectTrustContext:
									projectTrustContext ??
									createProjectTrustContext({
										cwd,
										mode: isInitialRuntime ? trustPromptMode : appMode,
										settingsManager: startupSettingsManager,
										hasUI: isInitialRuntime && trustPromptMode === "interactive",
									}),
								onExtensionError: (message) => projectTrustDiagnostics.push({ type: "warning", message }),
							});
							projectTrustByCwd.set(cwd, trusted);
							return trusted;
						},
					}
				: undefined,
			resourceLoaderOptions: {
				packageCommandOutput,
				onPackageProgress,
				additionalExtensionPaths: resolvedExtensionPaths,
				additionalSkillPaths: resolvedSkillPaths,
				additionalPromptTemplatePaths: resolvedPromptTemplatePaths,
				additionalThemePaths: resolvedThemePaths,
				noExtensions: parsed.noExtensions,
				disabledBuiltinExtensions: parsed.noMcp ? ["mcp"] : undefined,
				noSkills: parsed.noSkills,
				noPromptTemplates: parsed.noPromptTemplates,
				// Headless print/json/rpc modes do not render themes (rpc-mode returns [] from getAllThemes()).
				noThemes:
					parsed.noThemes ||
					(!resolvedThemePaths?.length && (appMode === "rpc" || appMode === "print" || appMode === "json")),
				noContextFiles: parsed.noContextFiles,
				systemPrompt: parsed.systemPrompt,
				appendSystemPrompt: parsed.appendSystemPrompt,
				extensionFactories: runtimeExtensionFactories,
			},
		});
		const { settingsManager, modelRuntime, resourceLoader } = services;
		const diagnostics: AgentSessionRuntimeDiagnostic[] = [
			...projectTrustDiagnostics,
			...services.diagnostics,
			...collectSettingsDiagnostics(settingsManager),
			...resourceLoader.getExtensions().errors.map(({ path, error }) => ({
				type: "error" as const,
				// The loader already prefixes its own failures; repeating it reads as two separate problems.
				message: `Failed to load extension "${path}": ${error.replace(/^Failed to load extension:\s*/, "")}`,
			})),
			...(resourceLoader.getExtensions().warnings ?? []).map(({ path, warning }) => ({
				type: "warning" as const,
				message: `Extension package "${path}": ${warning}`,
			})),
		];

		const modelPatterns = parsed.models ?? settingsManager.getEnabledModels();
		const resolveScope = async () =>
			modelPatterns && modelPatterns.length > 0
				? await resolveModelScopeWithDiagnostics(modelPatterns, modelRuntime, {
						signal: AbortSignal.timeout(15_000),
					})
				: { scopedModels: [], diagnostics: [] };
		let scope = await resolveScope();
		// Before a provider is configured, --api-key is for the one whose models --models names, as with --model.
		if (parsed.apiKey && parsed.models && !parsed.model && scope.scopedModels.length === 0) {
			const named = resolveModelScopeFromModels(parsed.models, modelRuntime.getModelChoices().models).scopedModels;
			const provider = named[0]?.model.provider;
			if (provider !== undefined && named.every(({ model }) => model.provider === provider)) {
				await modelRuntime.setRuntimeApiKey(provider, parsed.apiKey);
				scope = await resolveScope();
			}
		}
		const { scopedModels, diagnostics: modelScopeDiagnostics } = scope;
		// Returned as diagnostics instead of printed: this factory runs again on /new, /resume and /fork,
		// while the interactive TUI draws on the terminal (#11264).
		diagnostics.push(...modelScopeDiagnostics);
		const {
			options: sessionOptions,
			cliThinkingFromModel,
			diagnostics: sessionOptionDiagnostics,
		} = buildSessionOptions(
			parsed,
			scopedModels,
			sessionManager.peekSessionProjection().messages.length > 0,
			modelRuntime,
			settingsManager,
		);
		diagnostics.push(...sessionOptionDiagnostics);

		if (parsed.apiKey) {
			if (!sessionOptions.model) {
				diagnostics.push({
					type: "error",
					message: "--api-key requires a model to be specified via --model, --provider/--model, or --models",
				});
			} else {
				await modelRuntime.setRuntimeApiKey(sessionOptions.model.provider, parsed.apiKey);
			}
		}

		// Process-wide, so only for the runtime started here: ACP, MCP and the service create one per session, and a session
		// opened later must not change the connections of those already open.
		if (usesStartupCheck) {
			setCapabilityOverrides(settingsManager.getTerminalCapabilityOverrides());
			applyHttpProxySettings(settingsManager.getGlobalHttpProxy());
			configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs());
		}

		// These commands need extension flags or the catalog, not a session or its account default.
		if (parsed.help || parsed.listModels !== undefined) {
			writeDiagnosticsToStderr(deduplicateDiagnostics([...startupSettingsDiagnostics, ...diagnostics]));
			if (parsed.help) {
				const flags = resourceLoader
					.getExtensions()
					.extensions.flatMap((extension) => Array.from(extension.flags.values()));
				printHelp(flags);
			} else {
				const pattern = typeof parsed.listModels === "string" ? parsed.listModels : undefined;
				await listModels(modelRuntime, pattern, AbortSignal.timeout(15_000));
			}
			process.exit(0);
		}

		const created = await createAgentSessionFromServices({
			services,
			sessionManager,
			sessionStartEvent,
			model: sessionOptions.model,
			thinkingLevel: sessionOptions.thinkingLevel,
			scopedModels: sessionOptions.scopedModels,
			tools: sessionOptions.tools,
			excludeTools: sessionOptions.excludeTools,
			noTools: sessionOptions.noTools,
			customTools: sessionOptions.customTools,
		});
		const hasNonBuiltinInlineExtensions =
			options?.extensionFactories?.some((ext) => typeof ext === "function" || ext.builtin !== true) ?? false;
		const hasLoadedCompiledExtensions = options?.compiledExtensions?.some((ext) => ext.loaded === true) ?? false;
		if (!hasNonBuiltinInlineExtensions && !hasLoadedCompiledExtensions) {
			const streamMode =
				parsed.mode === "mcp" ? "mcp" : parsed.mode === "acp" ? "acp" : parsed.mode === "rpc" ? "rpc" : appMode;
			enableCliStreamOptimization(created.session, streamMode);
		}
		ttiTrace("session.created");
		const cliThinkingOverride = parsed.thinking !== undefined || cliThinkingFromModel;
		if (created.session.model && cliThinkingOverride) {
			created.session.setThinkingLevel(created.session.thinkingLevel);
		}
		// "Could not restore model x/y. Using a/b." is set again on /resume and /fork. As a diagnostic, every
		// mode reports it at startup and after each replacement. Without any model, the message is login
		// guidance instead: interactive mode shows it at startup, the other modes exit with it below.
		if (created.modelFallbackMessage && created.session.model) {
			diagnostics.push({ type: "warning", message: created.modelFallbackMessage });
		}

		return {
			...created,
			services,
			diagnostics,
		};
	};
	time("createRuntime");
	// Their sessions are in several projects and share the process's connections: the user's own setting is for all of them.
	if (acp || mcp || service) configureHttpDispatcher(startupSettingsManager.getGlobalHttpIdleTimeoutMs());
	if (acp) {
		// ACP hands extensions a UI context whose `theme` is the shared live theme, and the terminal modes only
		// set it later, after their own startup. Without this the first extension to draw in ACP throws
		// "Theme not initialized" instead of rendering, which upstream pi-acp does not do.
		initTheme(startupSettingsManager.getTheme());
		// The editor chooses each session's directory, so ACP creates its runtimes itself, one per session.
		await acp.runAcpMode({ createRuntime, agentDir, sessionDir: explicitSessionDir, offline: offlineMode });
		return;
	}
	if (mcp) {
		// Each call names its session and directory, so MCP creates its runtimes itself, one per session.
		await mcp.runMcpMode({ createRuntime, agentDir, sessionDir: explicitSessionDir, offline: offlineMode, cwd });
		return;
	}
	if (service) {
		// Phones choose the sessions and their projects, so the service creates its runtimes itself.
		await service.runServiceHost({ createRuntime, agentDir, sessionDir: explicitSessionDir, offline: offlineMode });
		return;
	}
	// A start that fails, such as on a model that does not exist, leaves no fork behind: its ID can be used again.
	const discardFork = () => {
		if (startupForkFile) rmSync(startupForkFile, { force: true });
	};
	if (startupForkFile) process.once("exit", discardFork);
	const runtime = await createAgentSessionRuntime(createRuntime, {
		cwd: sessionManager.getCwd(),
		agentDir,
		sessionManager,
	});
	time("createAgentSessionRuntime");
	const { services, session, modelFallbackMessage } = runtime;
	const { settingsManager, modelRuntime } = services;
	if (parsed.flagWords) {
		const { extensions } = services.resourceLoader.getExtensions();
		returnFlagWords(
			parsed,
			(name) => extensions.findLast((ext) => ext.flags.has(name))?.flags.get(name)?.type === "boolean",
		);
	}

	// Taking them marks them reported, so the modes do not report them again after a session replacement.
	const startupDiagnostics = deduplicateDiagnostics([
		...startupSettingsDiagnostics,
		...runtime.takeUnreportedDiagnostics(),
	]);
	const hasRuntimeErrors = runtime.diagnostics.some((diagnostic) => diagnostic.type === "error");

	// Read piped stdin content (if any) - skip for RPC mode which uses stdin for JSON-RPC
	let stdinContent: string | undefined;
	if (appMode !== "rpc") {
		// With a prompt argument, an open pipe that never sends data must not block the run (upstream #10415).
		const stdinTimeoutMs =
			parsed.messages.length > 0 || parsed.fileArgs.length > 0 ? getStdinFirstDataTimeoutMs() : 0;
		// On stderr, which print and JSON mode use for human-readable diagnostics; stdout stays clean.
		stdinContent = await readPipedStdin(process.stdin, stdinTimeoutMs, () =>
			console.error(chalk.yellow(`Warning: ${formatStdinIgnoredNotice(stdinTimeoutMs)}`)),
		);
		if (stdinContent !== undefined && appMode === "interactive") {
			appMode = "print";
		}
	}
	time("readPipedStdin");

	const { initialMessage, initialAttachedText, initialImages } = await prepareInitialMessage(parsed, stdinContent);
	time("prepareInitialMessage");
	// InteractiveMode constructs InteractiveThemeController which initializes the theme and watcher once;
	// other modes resolve the theme only on first use.
	initThemeOnFirstUse(settingsManager.getTheme());
	time("initTheme");
	ttiTrace("theme.ready");

	// Show deprecation warnings in interactive mode
	if (appMode === "interactive" && deprecationWarnings.length > 0) {
		await showDeprecationWarnings(deprecationWarnings);
	}

	time("resolveModelScope");
	if (appMode !== "interactive" || hasRuntimeErrors) {
		writeDiagnosticsToStderr(startupDiagnostics);
	}
	if (hasRuntimeErrors) {
		if (runtime.diagnostics.some((diagnostic) => diagnostic.message.includes("Failed to load extension"))) {
			console.error(chalk.yellow(EXTENSION_LOAD_FAILURE_HINT));
		}
		process.exit(1);
	}
	time("createAgentSession");

	if (appMode !== "interactive" && !session.model) {
		console.error(chalk.red(modelFallbackMessage ?? formatNoModelsAvailableMessage()));
		process.exit(1);
	}
	process.off("exit", discardFork);

	const startupBenchmark = isTruthyEnvFlag(process.env.PI_STARTUP_BENCHMARK);
	if (startupBenchmark && appMode !== "interactive") {
		console.error(chalk.red("Error: PI_STARTUP_BENCHMARK only supports interactive mode"));
		process.exit(1);
	}

	// RPC refreshes catalogs here in the background; interactive mode starts its refresh after TUI initialization.
	if (!offlineMode && appMode === "rpc") {
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), 15_000);
		const refreshed = session.followModelRefresh();
		void modelRuntime
			.refresh({ signal: controller.signal })
			.then(refreshed)
			.catch(() => {})
			.finally(() => clearTimeout(timeout));
	}

	// The terminal draws streamed text at most every 32 ms (TUI.capStreamedFrames()), and a delivery comes up to a millisecond
	// after its interval; an editor may draw at 60 frames a second.
	setStreamDeliveryInterval(appMode === "rpc" ? 16 : 31);

	if (appMode === "rpc") {
		printTimings();
		const { runRpcMode } = await loadRpcMode();
		await runRpcMode(runtime);
	} else if (appMode === "interactive") {
		announcePackageInstalls = false;
		const { InteractiveMode } = await loadInteractiveMode();
		const interactiveMode = new InteractiveMode(runtime, {
			migratedProviders,
			startupDiagnostics,
			// A fallback to another model is already in startupDiagnostics.
			modelFallbackMessage: session.model ? undefined : modelFallbackMessage,
			autoTrustOnReloadCwd,
			initialMessage,
			initialAttachedText,
			initialImages,
			initialMessages: parsed.messages,
			verbose: parsed.verbose,
			tuiMode: parsed.tuiMode,
			initialThemeSetting: parsed.useTheme,
			programResumeToken,
			programResumeFlags: parsed.resumeFlags,
		});
		ttiTrace("interactive.created");
		if (startupBenchmark) {
			await interactiveMode.init();
			time("interactiveMode.init");
			// Give the TUI's stdin handler a brief chance to consume terminal query replies
			// (Kitty keyboard protocol, device attributes, cell size) before restoring the terminal.
			await new Promise((resolve) => setTimeout(resolve, 150));
			interactiveMode.stop();
			await runtime.dispose();
			stopThemeWatcher();
			printTimings();
			if (process.stdout.writableLength > 0) {
				await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
			}
			if (process.stderr.writableLength > 0) {
				await new Promise<void>((resolve) => process.stderr.once("drain", resolve));
			}
			return;
		}

		printTimings();
		await interactiveMode.run();
	} else {
		printTimings();
		const exitCode = await runPrintMode(runtime, {
			mode: toPrintOutputMode(appMode),
			messages: parsed.messages,
			initialMessage,
			initialAttachedText,
			initialImages,
		});
		stopThemeWatcher();
		restoreStdout();
		if (exitCode !== 0) {
			process.exitCode = exitCode;
		}
		return;
	}
}
