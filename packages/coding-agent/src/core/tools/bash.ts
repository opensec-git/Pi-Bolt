import { constants } from "node:fs";
import { access as fsAccess } from "node:fs/promises";
import { constants as osConstants } from "node:os";
import { spawn } from "child_process";
import type { Static } from "typebox";
import { waitForChildProcess } from "../../utils/child-process.ts";
import {
	cacheShellConfig,
	getDirectGitBash,
	getMsysBash,
	getShellConfig,
	getShellEnv,
	killProcessTree,
	MSYS_SHELL_GROUP_VARIABLE,
	msysShellSpawn,
	SHELL_COMMAND_ENV_VAR,
	type ShellConfig,
	trackDetachedChildPid,
	untrackDetachedChildPid,
} from "../../utils/shell.ts";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { incompleteUtf8Bytes, OutputAccumulator, type OutputSnapshot } from "./output-accumulator.ts";
import { BASH_UPDATE_THROTTLE_MS, createShellRenderers } from "./renderers/bash.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { bashOutputSchema, bashSchema } from "./tool-schemas.generated.ts";
import {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	formatSize,
	type TruncationResult,
	truncationDetails,
} from "./truncate.ts";

const MAX_TIMEOUT_MS = 2_147_483_647;
/** Output limit of `structuredContent.output`, which programmatic callers such as codemode scripts receive. */
const STRUCTURED_OUTPUT_MAX_BYTES = 1024 * 1024;
const MAX_TIMEOUT_SECONDS = MAX_TIMEOUT_MS / 1000;

function resolveTimeoutMs(timeout: number | undefined): number | undefined {
	if (timeout === undefined) return undefined;
	if (!Number.isFinite(timeout) || timeout <= 0) {
		throw new Error("Invalid timeout: must be a finite number of seconds");
	}

	const timeoutMs = timeout * 1000;
	if (timeoutMs > MAX_TIMEOUT_MS) {
		throw new Error(`Invalid timeout: maximum is ${MAX_TIMEOUT_SECONDS} seconds`);
	}
	return timeoutMs;
}

export const bashToolSystemPromptContribution = {
	snippet: "Execute bash commands (ls, grep, find, etc.)",
	guidelines: ["You can inspect PI_* environment variables for current model and session details."],
} as const;

export type BashToolInput = Static<typeof bashSchema>;

/** Result for programmatic callers such as codemode scripts (see bashOutputSchema in tool-schemas.ts). */
export type BashToolOutput = Static<typeof bashOutputSchema>;

export interface BashToolDetails {
	truncation?: TruncationResult;
	fullOutputPath?: string;
	/** Why the full output could not be saved to a temp file, when it could not. */
	fullOutputError?: string;
}

/**
 * Pluggable operations for the bash tool.
 * Override these to delegate command execution to remote systems (for example SSH).
 */
export interface BashOperations {
	/**
	 * Execute a command and stream output.
	 * @param command The command to execute
	 * @param cwd Working directory
	 * @param options Execution options
	 * @returns Promise resolving to the exit code. Report signal terminations as 128 + signal number;
	 * a null exit code is treated as a failed command.
	 */
	exec: (
		command: string,
		cwd: string,
		options: {
			onData: (data: Buffer) => void;
			/** When streamed output is backed up, resolves once the consumer can accept more. */
			waitForOutputDrain?: () => Promise<void> | undefined;
			signal?: AbortSignal;
			timeout?: number;
			env?: NodeJS.ProcessEnv;
		},
	) => Promise<{ exitCode: number | null }>;
}

/**
 * Timeout of the local shell backend. Its message keeps the `timeout:<seconds>` form custom operations throw.
 * `shellExit` is set when the shell itself exited before the deadline, so the tool was only still waiting
 * because background processes kept writing to the inherited stdout/stderr pipes (#11613).
 */
class ShellTimeoutError extends Error {
	readonly shellExit: { exitCode: number; afterSeconds: number } | undefined;

	constructor(timeout: number | undefined, shellExit: { exitCode: number; afterSeconds: number } | undefined) {
		super(`timeout:${timeout}`);
		this.shellExit = shellExit;
	}
}

const EXIT_STDIO_GRACE_MS = 100;

/**
 * Passes the chunks of one stream on, each ending with a whole UTF-8 character: the start of a character cut by the end
 * of a chunk waits for the stream's next one. stdout and stderr are read into one output, where a chunk of the other
 * stream would otherwise land inside the character.
 */
class WholeCharacterChunks {
	private rest: Buffer | undefined;
	private readonly onData: (data: Buffer) => void;

	constructor(onData: (data: Buffer) => void) {
		this.onData = onData;
	}

	write(chunk: Buffer): void {
		const data = this.rest ? Buffer.concat([this.rest, chunk]) : chunk;
		this.rest = undefined;
		const incomplete = incompleteUtf8Bytes(data);
		if (incomplete === 0) {
			this.onData(data);
			return;
		}
		const end = data.length - incomplete;
		this.rest = Buffer.from(data.subarray(end));
		if (end > 0) this.onData(data.subarray(0, end));
	}

	/** Pass on what is left of a stream that ended inside a character. */
	end(): void {
		const rest = this.rest;
		this.rest = undefined;
		if (rest) this.onData(rest);
	}
}

interface BunSubprocessLike {
	pid: number;
	stdout: ReadableStream<Uint8Array>;
	stderr: ReadableStream<Uint8Array>;
	exited: Promise<number>;
	exitCode: number | null;
	signalCode: string | null;
}

type BunSpawnFn = (
	cmd: string[],
	options: {
		cwd: string;
		env: NodeJS.ProcessEnv;
		stdio: ["ignore", "pipe", "pipe"];
		detached: boolean;
	},
) => BunSubprocessLike;

function getBunSpawn(): BunSpawnFn | undefined {
	const bun = (globalThis as { Bun?: { spawn?: BunSpawnFn } }).Bun;
	return typeof bun?.spawn === "function" ? bun.spawn : undefined;
}

async function ensureCwdExists(cwd: string, shellName: string): Promise<void> {
	try {
		await fsAccess(cwd, constants.F_OK);
	} catch {
		throw new Error(`Working directory does not exist: ${cwd}\nCannot execute ${shellName} commands.`);
	}
}

async function execUnixWithBunSpawn(
	bunSpawn: BunSpawnFn,
	shellName: string,
	shellExe: string,
	shellArgs: string[],
	cwd: string,
	shellEnv: NodeJS.ProcessEnv,
	{
		onData,
		waitForOutputDrain,
		signal,
		timeout,
		timeoutMs,
	}: {
		onData: (data: Buffer) => void;
		waitForOutputDrain?: () => Promise<void> | undefined;
		signal?: AbortSignal;
		timeout?: number;
		timeoutMs: number | undefined;
	},
): Promise<{ exitCode: number | null }> {
	let proc: BunSubprocessLike;
	try {
		proc = bunSpawn([shellExe, ...shellArgs], {
			cwd,
			env: shellEnv,
			stdio: ["ignore", "pipe", "pipe"],
			detached: true,
		});
	} catch (err) {
		await ensureCwdExists(cwd, shellName);
		throw err;
	}

	// The shell runs once spawn() returns: its run time and the deadline count from here, not from after the setup below.
	const startedAt = performance.now();
	if (proc.pid) trackDetachedChildPid(proc.pid);
	let shellExitedAfterMs: number | undefined;
	let timedOut = false;
	let exited = false;
	let exitedBeforeDeadlineAfterMs: number | undefined;
	let timeoutHandle: NodeJS.Timeout | undefined;
	const onAbort = () => {
		if (proc.pid) killProcessTree(proc.pid, exited);
	};
	const stdoutChunks = new WholeCharacterChunks(onData);
	const stderrChunks = new WholeCharacterChunks(onData);

	try {
		if (timeoutMs !== undefined) {
			timeoutHandle = setTimeout(
				() => {
					timedOut = true;
					exitedBeforeDeadlineAfterMs = shellExitedAfterMs;
					if (proc.pid) killProcessTree(proc.pid, exited);
				},
				timeoutMs - (performance.now() - startedAt),
			);
		}
		if (signal) {
			if (signal.aborted) onAbort();
			else signal.addEventListener("abort", onAbort, { once: true });
		}

		const stdoutReader = proc.stdout.getReader();
		const stderrReader = proc.stderr.getReader();
		let exitCode: number | null = null;
		let openStreams = 2;
		let settled = false;
		let postExitTimer: NodeJS.Timeout | undefined;
		let resolveExited!: () => void;
		const exitedSignal = new Promise<void>((resolve) => {
			resolveExited = resolve;
		});

		const done = new Promise<number | null>((resolve, reject) => {
			const finalize = (code: number | null) => {
				if (settled) return;
				settled = true;
				if (postExitTimer) {
					clearTimeout(postExitTimer);
					postExitTimer = undefined;
				}
				void stdoutReader.cancel().catch(() => {});
				void stderrReader.cancel().catch(() => {});
				resolve(code);
			};

			const armIdleTimer = () => {
				if (postExitTimer) clearTimeout(postExitTimer);
				postExitTimer = setTimeout(() => finalize(exitCode), EXIT_STDIO_GRACE_MS);
			};

			const pump = async (reader: ReadableStreamDefaultReader<Uint8Array>, chunks: WholeCharacterChunks) => {
				try {
					while (!settled) {
						const { done: streamDone, value } = await reader.read();
						if (streamDone) break;
						if (value && value.byteLength > 0) {
							chunks.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
							if (exited && !settled && !timedOut && !signal?.aborted) {
								armIdleTimer();
							}
							if (waitForOutputDrain && !exited && !signal?.aborted) {
								const drain = waitForOutputDrain();
								if (drain) await Promise.race([drain, exitedSignal]);
							}
						}
					}
				} catch {
					// Stream cancelled or closed on finalize.
				} finally {
					openStreams--;
					if (openStreams === 0 && exited) {
						finalize(exitCode);
					}
				}
			};

			void pump(stdoutReader, stdoutChunks);
			void pump(stderrReader, stderrChunks);

			proc.exited.then(
				(code) => {
					exited = true;
					exitCode = code;
					shellExitedAfterMs = performance.now() - startedAt;
					resolveExited();
					if (openStreams === 0 || timedOut || signal?.aborted) {
						finalize(exitCode);
					} else {
						armIdleTimer();
					}
				},
				(err) => {
					resolveExited();
					if (!settled) {
						settled = true;
						if (postExitTimer) clearTimeout(postExitTimer);
						void stdoutReader.cancel().catch(() => {});
						void stderrReader.cancel().catch(() => {});
						reject(err);
					}
				},
			);
		});

		let finalCode: number | null;
		try {
			finalCode = await done;
		} catch (err) {
			await ensureCwdExists(cwd, shellName);
			throw err;
		}
		stdoutChunks.end();
		stderrChunks.end();
		if (signal?.aborted) {
			throw new Error("aborted");
		}
		const signalCode = proc.signalCode as NodeJS.Signals | null;
		const resolvedExitCode = finalCode ?? (signalCode ? 128 + (osConstants.signals[signalCode] ?? 0) : 1);
		if (timedOut) {
			throw new ShellTimeoutError(
				timeout,
				exitedBeforeDeadlineAfterMs !== undefined
					? { exitCode: resolvedExitCode, afterSeconds: Math.round(exitedBeforeDeadlineAfterMs / 100) / 10 }
					: undefined,
			);
		}
		return { exitCode: resolvedExitCode };
	} finally {
		if (proc.pid) untrackDetachedChildPid(proc.pid);
		if (timeoutHandle) clearTimeout(timeoutHandle);
		if (signal) signal.removeEventListener("abort", onAbort);
	}
}

/** Shared process execution used by the built-in shell tools. */
export function createLocalShellOperations(shellName: string, resolveShellConfig: () => ShellConfig): BashOperations {
	return {
		exec: async (command, cwd, { onData, waitForOutputDrain, signal, timeout, env }) => {
			const timeoutMs = resolveTimeoutMs(timeout);
			if (signal?.aborted) {
				throw new Error("aborted");
			}
			const shellConfig = resolveShellConfig();
			const transport = shellConfig.commandTransport ?? "argv";
			const commandFromStdin = transport === "stdin";

			if (process.platform !== "win32" && transport === "argv") {
				const bunSpawn = getBunSpawn();
				if (bunSpawn) {
					const shellEnv = env ?? getShellEnv();
					const shellArgs = [...shellConfig.args, command];
					return execUnixWithBunSpawn(bunSpawn, shellName, shellConfig.shell, shellArgs, cwd, shellEnv, {
						onData,
						waitForOutputDrain,
						signal,
						timeout,
						timeoutMs,
					});
				}
			}

			// Windows, Git Bash (or MSYS2, Cygwin): a variable of this command's own that its processes inherit, by which
			// stopping it finds them all (getMsysBash, killProcessTree).
			const msysBash = getMsysBash(shellConfig.shell);
			const msys = msysBash ? { bash: msysBash, group: crypto.randomUUID() } : undefined;
			// Windows, Git for Windows: its bash itself, without the launcher in front (see getDirectGitBash).
			const direct = commandFromStdin ? undefined : getDirectGitBash(shellConfig.shell);
			const shellExe = direct?.bash ?? shellConfig.shell;
			const shellEnv = direct ? direct.environment(env ?? getShellEnv()) : (env ?? getShellEnv());
			// Windows bash builds get the command in SHELL_COMMAND_ENV_VAR: their runtime cuts a long argument
			// (see WINDOWS_ENV_COMMAND_RUNNER in utils/shell.ts).
			const shellArgs = transport === "argv" ? [...shellConfig.args, command] : shellConfig.args;
			const msysSpawn = commandFromStdin ? undefined : msysShellSpawn(shellExe, shellArgs);
			const child = spawn(shellExe, msysSpawn?.args ?? shellArgs, {
				cwd,
				detached: process.platform !== "win32",
				env:
					msys || transport === "env"
						? {
								...shellEnv,
								...(msys && { [MSYS_SHELL_GROUP_VARIABLE]: msys.group }),
								...(transport === "env" && { [SHELL_COMMAND_ENV_VAR]: command }),
							}
						: shellEnv,
				stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "pipe"],
				windowsHide: true,
				...(msysSpawn && { windowsVerbatimArguments: true, argv0: msysSpawn.argv0 }),
			});
			// The shell runs once spawn() returns: its run time and the deadline count from here, not from after the
			// setup below, and not the work of spawn() itself.
			const startedAt = performance.now();
			if (commandFromStdin) {
				child.stdin?.on("error", () => {});
				child.stdin?.end(command);
			}
			if (child.pid) trackDetachedChildPid(child.pid, msys);
			let shellExitedAfterMs: number | undefined;
			let outputPaused = false;
			const resumeOutput = () => {
				if (!outputPaused) return;
				outputPaused = false;
				child.stdout?.resume();
				child.stderr?.resume();
			};
			child.once("exit", () => {
				shellExitedAfterMs = performance.now() - startedAt;
				// Drain the final pipe bytes before waitForChildProcess's post-exit grace period ends.
				resumeOutput();
			});
			let timedOut = false;
			let exitedBeforeDeadlineAfterMs: number | undefined;
			let timeoutHandle: NodeJS.Timeout | undefined;
			const onAbort = () => {
				if (child.pid) killProcessTree(child.pid);
			};

			try {
				// Set timeout if provided.
				if (timeoutMs !== undefined) {
					timeoutHandle = setTimeout(
						() => {
							timedOut = true;
							exitedBeforeDeadlineAfterMs = shellExitedAfterMs;
							// Also when the shell already exited: on Unix the group kill still reaches background
							// processes holding the pipes. Windows cannot find them once the shell pid is gone.
							if (child.pid) killProcessTree(child.pid);
						},
						timeoutMs - (performance.now() - startedAt),
					);
				}
				// Stream stdout and stderr.
				const handleData = waitForOutputDrain
					? (data: Buffer) => {
							onData(data);
							if (outputPaused || shellExitedAfterMs !== undefined || signal?.aborted) return;
							const drain = waitForOutputDrain();
							if (!drain) return;
							outputPaused = true;
							child.stdout?.pause();
							child.stderr?.pause();
							void drain.then(resumeOutput, resumeOutput);
						}
					: onData;
				const stdoutChunks = new WholeCharacterChunks(handleData);
				const stderrChunks = new WholeCharacterChunks(handleData);
				child.stdout?.on("data", (data: Buffer) => stdoutChunks.write(data));
				child.stderr?.on("data", (data: Buffer) => stderrChunks.write(data));
				// Handle abort signal by killing the entire process tree.
				if (signal) {
					if (signal.aborted) onAbort();
					else signal.addEventListener("abort", onAbort, { once: true });
				}
				// Handle shell spawn errors and wait for the process to terminate without hanging
				// on inherited stdio handles held by detached descendants.
				let exitCode: number | null;
				try {
					exitCode = await waitForChildProcess(child, () => timedOut || signal?.aborted === true);
				} catch (err) {
					await ensureCwdExists(cwd, shellName);
					throw err;
				}
				stdoutChunks.end();
				stderrChunks.end();
				if (signal?.aborted) {
					throw new Error("aborted");
				}
				// A signal-killed shell has no exit code. Use the standard shell convention so
				// callers do not mistake the termination for a successful command.
				const signalCode = child.signalCode;
				const resolvedExitCode = exitCode ?? (signalCode ? 128 + (osConstants.signals[signalCode] ?? 0) : 1);
				if (timedOut) {
					throw new ShellTimeoutError(
						timeout,
						exitedBeforeDeadlineAfterMs !== undefined
							? { exitCode: resolvedExitCode, afterSeconds: Math.round(exitedBeforeDeadlineAfterMs / 100) / 10 }
							: undefined,
					);
				}
				return { exitCode: resolvedExitCode };
			} finally {
				if (child.pid) untrackDetachedChildPid(child.pid);
				if (timeoutHandle) clearTimeout(timeoutHandle);
				if (signal) signal.removeEventListener("abort", onAbort);
			}
		},
	};
}

/**
 * Create bash operations using pi's built-in local shell execution backend.
 *
 * This is useful for extensions that intercept user_bash and still want pi's
 * standard local shell behavior while wrapping or rewriting commands.
 */
export function createLocalBashOperations(options?: { shellPath?: string }): BashOperations {
	return createLocalShellOperations(
		"bash",
		cacheShellConfig(() => getShellConfig(options?.shellPath)),
	);
}

export interface BashSpawnContext {
	command: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
}

export type BashSpawnHook = (context: BashSpawnContext) => BashSpawnContext;

function resolveSpawnContext(
	command: string,
	cwd: string,
	spawnHook: BashSpawnHook | undefined,
	exposeSessionEnvironment: boolean,
	ctx: ExtensionContext | undefined,
): BashSpawnContext {
	const env = getShellEnv();
	delete env.PI_SESSION_ID;
	delete env.PI_SESSION_FILE;
	delete env.PI_PROVIDER;
	delete env.PI_MODEL;
	delete env.PI_REASONING_LEVEL;
	if (exposeSessionEnvironment && ctx) {
		const model = ctx.model;
		env.PI_SESSION_ID = ctx.sessionManager.getSessionId();
		const sessionFile = ctx.sessionManager.getSessionFile();
		if (sessionFile) env.PI_SESSION_FILE = sessionFile;
		if (model) {
			env.PI_PROVIDER = model.provider;
			env.PI_MODEL = model.id;
		}
		if (ctx.thinkingLevel) env.PI_REASONING_LEVEL = ctx.thinkingLevel;
	}
	const baseContext: BashSpawnContext = { command, cwd, env };
	return spawnHook ? spawnHook(baseContext) : baseContext;
}

export interface BashToolOptions {
	/** Custom operations for command execution. Default: local shell */
	operations?: BashOperations;
	/** Command prefix prepended to every command (for example shell setup commands) */
	commandPrefix?: string;
	/** Optional explicit shell path from settings */
	shellPath?: string;
	/** Expose current Pi session metadata as PI_* environment variables. Default: true */
	exposeSessionEnvironment?: boolean;
	/** Hook to adjust command, cwd, or env before execution */
	spawnHook?: BashSpawnHook;
}

export type BashRenderState = {
	startedAt: number | undefined;
	endedAt: number | undefined;
	interval: NodeJS.Timeout | undefined;
};

export interface ShellToolConfig {
	name: string;
	label: string;
	shellName: string;
	prompt: string;
	promptSnippet: string;
	promptGuidelines?: readonly string[];
	tempFilePrefix: string;
}

export function createShellToolDefinition(
	cwd: string,
	config: ShellToolConfig,
	options?: BashToolOptions,
): ToolDefinition<typeof bashSchema, BashToolDetails | undefined, BashRenderState> {
	const ops = options?.operations ?? createLocalBashOperations({ shellPath: options?.shellPath });
	const commandPrefix = options?.commandPrefix;
	const exposeSessionEnvironment = options?.exposeSessionEnvironment ?? true;
	const spawnHook = options?.spawnHook;
	return {
		name: config.name,
		label: config.label,
		description: `Execute a ${config.shellName} command in the current working directory. Returns stdout and stderr. Output is truncated to last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds.`,
		promptSnippet: config.promptSnippet,
		promptGuidelines: exposeSessionEnvironment && config.promptGuidelines ? [...config.promptGuidelines] : undefined,
		parameters: bashSchema,
		outputSchema: bashOutputSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		// A command can change any file, so calls before it finish first and calls after it see its effects
		// (upstream #11950).
		executionMode: "sequential",
		async execute(
			_toolCallId,
			{ command, timeout }: { command: string; timeout?: number },
			signal?: AbortSignal,
			sendUpdate?,
			ctx?: ExtensionContext,
		) {
			// An update that fails must not end the reading of the command's output, which is inside the same call: the
			// command goes on without updates, and its result has all of the output.
			let updatesFailed = false;
			const onUpdate =
				sendUpdate &&
				((update: Parameters<NonNullable<typeof sendUpdate>>[0]) => {
					if (updatesFailed) return;
					try {
						sendUpdate(update);
					} catch {
						updatesFailed = true;
					}
				});
			const resolvedCommand = commandPrefix ? `${commandPrefix}\n${command}` : command;
			const spawnContext = resolveSpawnContext(
				resolvedCommand,
				ctx?.cwd || cwd,
				spawnHook,
				exposeSessionEnvironment,
				ctx,
			);
			const output = new OutputAccumulator({ tempFilePrefix: config.tempFilePrefix });
			let acceptingOutput = true;
			let updateTimer: NodeJS.Timeout | undefined;
			let updateDirty = false;
			let lastUpdateAt = 0;

			const emitOutputUpdate = () => {
				if (!onUpdate || !updateDirty) return;
				updateDirty = false;
				lastUpdateAt = Date.now();
				const snapshot = output.snapshot({ persistIfTruncated: true });
				onUpdate({
					content: [{ type: "text", text: snapshot.content || "" }],
					details: {
						truncation: snapshot.truncation.truncated ? truncationDetails(snapshot.truncation) : undefined,
						...outputFileDetails(snapshot),
					},
				});
			};

			const clearUpdateTimer = () => {
				if (updateTimer) {
					clearTimeout(updateTimer);
					updateTimer = undefined;
				}
			};

			const scheduleOutputUpdate = () => {
				if (!onUpdate) return;
				updateDirty = true;
				if (updateTimer !== undefined) return;
				const delay = BASH_UPDATE_THROTTLE_MS - (Date.now() - lastUpdateAt);
				if (delay <= 0) {
					emitOutputUpdate();
					return;
				}
				updateTimer = setTimeout(() => {
					updateTimer = undefined;
					emitOutputUpdate();
				}, delay);
			};

			if (onUpdate) {
				onUpdate({ content: [], details: undefined });
			}

			const handleData = (data: Buffer) => {
				if (!acceptingOutput) return;
				output.append(data);
				scheduleOutputUpdate();
			};

			const finishOutput = async () => {
				acceptingOutput = false;
				output.finish();
				clearUpdateTimer();
				// The file's result is only final after closing: closing it can still fail.
				output.closeTempFile();
				const snapshot = output.snapshot({ persistIfTruncated: true });
				if (onUpdate && updateDirty) {
					updateDirty = false;
					lastUpdateAt = Date.now();
					onUpdate({
						content: [{ type: "text", text: snapshot.content || "" }],
						details: {
							truncation: snapshot.truncation.truncated ? truncationDetails(snapshot.truncation) : undefined,
							...outputFileDetails(snapshot),
						},
					});
				}
				return snapshot;
			};

			const formatOutput = (snapshot: OutputSnapshot, emptyText = "(no output)") => {
				const truncation = snapshot.truncation;
				let text = snapshot.content || emptyText;
				let details: BashToolDetails | undefined;
				if (truncation.truncated) {
					details = { truncation: truncationDetails(truncation), ...outputFileDetails(snapshot) };
					const file = snapshot.fullOutputFile;
					const fullOutput =
						file?.kind === "failed"
							? `Could not save the full output: ${file.error}`
							: `Full output: ${file?.path}`;
					const startLine = truncation.totalLines - truncation.outputLines + 1;
					const endLine = truncation.totalLines;
					if (truncation.lastLinePartial) {
						// (The line's length is known while it is open, and when it is all of the output.)
						const lineBytes = truncation.totalLines === 1 ? truncation.totalBytes : output.getLastLineBytes();
						const shownSize = formatSize(truncation.outputBytes);
						const lineSize = lineBytes >= truncation.outputBytes ? formatSize(lineBytes) : `over ${shownSize}`;
						text += `\n\n[Showing last ${shownSize} of line ${startLine} (line is ${lineSize}). ${fullOutput}]`;
					} else if (truncation.truncatedBy === "lines") {
						text += `\n\n[Showing lines ${startLine}-${endLine} of ${truncation.totalLines}. ${fullOutput}]`;
					} else {
						text += `\n\n[Showing lines ${startLine}-${endLine} of ${truncation.totalLines} (${formatSize(DEFAULT_MAX_BYTES)} limit). ${fullOutput}]`;
					}
				}
				return { text, details };
			};

			const appendStatus = (text: string, status: string) => `${text ? `${text}\n\n` : ""}${status}`;
			const startedAt = performance.now();

			try {
				let exitCode: number | null;
				try {
					const result = await ops.exec(spawnContext.command, spawnContext.cwd, {
						onData: handleData,
						signal,
						timeout,
						env: spawnContext.env,
					});
					exitCode = result.exitCode;
				} catch (err) {
					const snapshot = await finishOutput();
					const { text } = formatOutput(snapshot, "");
					if (err instanceof Error && err.message === "aborted") {
						throw new Error(appendStatus(text, "Command aborted"));
					}
					if (err instanceof Error && err.message.startsWith("timeout:")) {
						const timeoutSecs = err.message.split(":")[1];
						let status = `Command timed out after ${timeoutSecs} seconds`;
						if (err instanceof ShellTimeoutError && err.shellExit) {
							// Both facts matter: the command's real result, and that its background processes
							// were still writing output when the timeout hit (#11613).
							status += `. The shell exited with code ${err.shellExit.exitCode} after ${err.shellExit.afterSeconds} seconds, but background processes it started kept writing output until the timeout.`;
						}
						throw new Error(appendStatus(text, status));
					}
					throw err;
				}

				const snapshot = await finishOutput();
				const { text: outputText, details } = formatOutput(snapshot);
				if (exitCode === null) {
					throw new Error(appendStatus(outputText, "Command terminated without an exit code"));
				}
				const wallTimeSeconds = Math.round((performance.now() - startedAt) / 100) / 10;
				const fullOutput =
					!snapshot.truncation.truncated && !snapshot.fullOutputFile
						? { content: snapshot.content, truncated: false }
						: await output.readFullOutput(STRUCTURED_OUTPUT_MAX_BYTES);
				const structuredContent: BashToolOutput = {
					output: fullOutput.content,
					truncated: fullOutput.truncated,
					...(fullOutput.truncated && snapshot.fullOutputFile?.kind === "saved"
						? { full_output_path: snapshot.fullOutputFile.path }
						: {}),
					...(fullOutput.truncated && snapshot.fullOutputFile?.kind === "failed"
						? { full_output_error: snapshot.fullOutputFile.error }
						: {}),
					exit_code: exitCode,
					wall_time_seconds: wallTimeSeconds,
				};
				if (exitCode !== 0) {
					return {
						content: [{ type: "text", text: appendStatus(outputText, `Command exited with code ${exitCode}`) }],
						details,
						structuredContent,
						isError: true,
					};
				}
				return { content: [{ type: "text", text: outputText }], details, structuredContent };
			} finally {
				clearUpdateTimer();
			}
		},
		...createShellRenderers(config.prompt),
	};
}

/** Where a snapshot's full output went: its file, or why it could not be saved. */
function outputFileDetails(snapshot: OutputSnapshot): Pick<BashToolDetails, "fullOutputPath" | "fullOutputError"> {
	const file = snapshot.fullOutputFile;
	if (file === undefined) return {};
	return file.kind === "saved" ? { fullOutputPath: file.path } : { fullOutputError: file.error };
}

const bashToolConfig: ShellToolConfig = {
	name: "bash",
	label: "bash",
	shellName: "bash",
	prompt: "$",
	promptSnippet: bashToolSystemPromptContribution.snippet,
	promptGuidelines: bashToolSystemPromptContribution.guidelines,
	tempFilePrefix: "pi-bash",
};

export function createBashToolDefinition(
	cwd: string,
	options?: BashToolOptions,
): ToolDefinition<typeof bashSchema, BashToolDetails | undefined, BashRenderState> {
	return createShellToolDefinition(cwd, bashToolConfig, options);
}

export function createBashTool(cwd: string, options?: BashToolOptions): TypeBoxAgentTool<typeof bashSchema> {
	const definition = createBashToolDefinition(cwd, options);
	const tool = wrapToolDefinition(definition);
	Object.assign(tool, {
		promptSnippet: definition.promptSnippet,
		promptGuidelines: definition.promptGuidelines,
	});
	return tool;
}
