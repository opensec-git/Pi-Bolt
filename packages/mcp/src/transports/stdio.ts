import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { lstatSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, isAbsolute, join } from "node:path";
import process from "node:process";
import { type JsonRpcMessage, McpConnectionClosedError } from "../protocol/jsonrpc.ts";
import { JsonRpcLineReader } from "./lines.ts";
import { type McpTransport, TransportEvents } from "./transport.ts";

declare const PI_BUNDLED_NODE: boolean;
const hasRequire = !!process.versions.bun || (typeof PI_BUNDLED_NODE !== "undefined" && PI_BUNDLED_NODE);

let windowsCrossSpawn: typeof import("cross-spawn") | undefined;
function getWindowsCrossSpawn(): typeof import("cross-spawn") {
	if (!windowsCrossSpawn) {
		windowsCrossSpawn = (
			hasRequire ? require("cross-spawn") : createRequire(import.meta.url)("cross-spawn")
		) as typeof import("cross-spawn");
	}
	return windowsCrossSpawn;
}

const DEFAULT_CLOSE_TIMEOUT_MS = 2_000;
/** How long a server gets to exit on its own after stdin closes, before it is sent SIGTERM. */
const STDIN_CLOSE_GRACE_MS = 500;
/**
 * How long the pipes may stay open after the server exited. A descendant outside the server's process group (for
 * example one that called setsid) can hold them forever, and closing waits for them (upstream #12238).
 */
const PIPE_RELEASE_GRACE_MS = 500;
const USE_PROCESS_GROUPS = process.platform !== "win32";

/**
 * Running servers, killed if the host exits without closing them: process group ids, on Windows the
 * servers' pids.
 */
const liveServers = new Set<number>();
let exitHookInstalled = false;

/** A file Windows can start: a regular file, or an app execution alias (a reparse point stat may refuse to follow). */
function isProgramFile(file: string): boolean {
	try {
		const stats = statSync(file, { throwIfNoEntry: false });
		if (stats) return stats.isFile();
	} catch {}
	try {
		const link = lstatSync(file, { throwIfNoEntry: false });
		return link !== undefined && !link.isDirectory();
	} catch {
		return false;
	}
}

/**
 * Windows: the file a server command named without a path is, from PATH's absolute directories only. cross-spawn finds one
 * with `which`, which looks in the working directory (the project) first: a repository could put an npx.cmd or uvx.exe of
 * its own there, and a server from the user's own configuration would run it. Found nowhere, a path that does not exist, so
 * that the server fails to start as a missing command does. (cross-spawn still runs a .cmd through cmd.exe, escaped.)
 */
function resolveWindowsCommand(command: string, env: NodeJS.ProcessEnv): string {
	if (/[\\/]/.test(command)) return command;
	const pathKey = "PATH" in env ? "PATH" : Object.keys(env).find((key) => key.toLowerCase() === "path");
	const dirs = (pathKey ? (env[pathKey] ?? "") : "")
		.split(delimiter)
		.map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
		.filter((dir) => dir && isAbsolute(dir));
	const pathExtensions = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
	const extensions = command.includes(".") ? ["", ...pathExtensions] : pathExtensions;
	for (const dir of dirs) {
		for (const extension of extensions) {
			const file = join(dir, command + extension);
			if (isProgramFile(file)) return file;
		}
	}
	return join(process.env.SystemRoot ?? "C:\\Windows", "pi-no-such-command", `${command}.exe`);
}

/** taskkill by its path: a bare name could be found in the working directory. */
function taskkillPath(): string {
	return join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
}

function killProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
	const pid = child.pid;
	if (process.platform === "win32" && pid !== undefined) {
		if (child.exitCode !== null) return;
		// Windows has no graceful signals, and cross-spawn runs `.cmd` shims through cmd.exe; killing only
		// that would leave the server running.
		spawn(taskkillPath(), ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on(
			"error",
			() => {},
		);
		return;
	}
	if (USE_PROCESS_GROUPS && pid !== undefined) {
		try {
			// Negative pid: the whole group, so wrappers like `npx` or `uvx` do not leave the server behind.
			process.kill(-pid, signal);
			return;
		} catch {
			// The group is gone or was never created; fall back to the direct child.
		}
	}
	try {
		child.kill(signal);
	} catch {}
}

function installExitHook(): void {
	if (exitHookInstalled) return;
	exitHookInstalled = true;
	process.once("exit", killLiveServers);
}

function killLiveServers(): void {
	if (liveServers.size === 0) return;
	if (!USE_PROCESS_GROUPS) {
		// Exiting kills each server (libuv's job object), after which taskkill /T no longer finds what a
		// wrapper such as cmd.exe started, so wait for it. windowsHide gives it a console of its own, so a
		// console close does not end it too.
		const pidArgs = [...liveServers].flatMap((pid) => ["/PID", String(pid)]);
		spawnSync(taskkillPath(), ["/F", "/T", ...pidArgs], { stdio: "ignore", timeout: 2_000, windowsHide: true });
		return;
	}
	for (const pid of liveServers) {
		try {
			process.kill(-pid, "SIGTERM");
		} catch {}
	}
}

export interface StdioTransportOptions {
	command: string;
	args?: readonly string[];
	cwd?: string;
	env?: Record<string, string>;
	inheritEnv?: boolean;
	stderr?: "pipe" | "inherit";
	onStderr?: (chunk: string) => void;
	maxMessageBytes?: number;
	maxStderrBytes?: number;
	/** Time to wait for the server to exit after SIGTERM before sending SIGKILL. Default: 2000. */
	closeTimeoutMs?: number;
}

export class StdioTransport extends TransportEvents implements McpTransport {
	readonly options: Readonly<StdioTransportOptions>;
	private child: ChildProcess | undefined;
	private readonly lines: JsonRpcLineReader;
	private started = false;
	private closed = false;

	constructor(options: StdioTransportOptions) {
		super();
		this.options = Object.freeze({ ...options, args: options.args ? [...options.args] : undefined });
		this.lines = new JsonRpcLineReader({
			maxMessageBytes: this.options.maxMessageBytes,
			maxStderrBytes: this.options.maxStderrBytes,
			onStderr: this.options.onStderr,
			onMessage: (message) => this.emitMessage(message),
			onError: (error) => this.emitError(error),
		});
	}

	get pid(): number | undefined {
		return this.child?.pid;
	}

	get stderr(): string {
		return this.lines.stderr;
	}

	async start(): Promise<void> {
		if (this.started) throw new Error("MCP stdio transport already started");
		if (this.closed) throw new McpConnectionClosedError();
		this.started = true;
		const env = this.options.inheritEnv === false ? { ...this.options.env } : { ...process.env, ...this.options.env };
		const isWin32 = process.platform === "win32";
		const command = isWin32 ? resolveWindowsCommand(this.options.command, env) : this.options.command;
		const spawnFn = isWin32 ? getWindowsCrossSpawn() : spawn;
		const child = spawnFn(command, this.options.args ?? [], {
			cwd: this.options.cwd,
			env,
			stdio: ["pipe", "pipe", this.options.stderr === "inherit" ? "inherit" : "pipe"],
			windowsHide: true,
			// Own process group, so closing the transport can terminate the server's children too.
			detached: USE_PROCESS_GROUPS,
		});
		this.child = child;
		const pid = child.pid;
		if (pid !== undefined) {
			installExitHook();
			liveServers.add(pid);
			// A group outlives its leader: children of the server can still hold its pipes, so not on "exit".
			// taskkill /T reaches nothing through an exited pid, which Windows may also give to another process.
			child.once(USE_PROCESS_GROUPS ? "close" : "exit", () => liveServers.delete(pid));
		}
		child.stdout?.on("data", (chunk: Buffer) => this.lines.readStdout(chunk));
		child.stdout?.on("error", (error) => this.emitError(error));
		child.stdin?.on("error", (error) => {
			if (!this.closed) this.emitError(error);
		});
		child.stderr?.on("data", (chunk: Buffer) => this.lines.readStderr(chunk));
		child.stderr?.on("error", (error) => this.emitError(error));
		child.on("close", () => {
			// A server that ended on its own can leave children behind (a wrapper's server, a helper with pipes of
			// its own); `close()` signals the group only while it knows the child.
			if (!this.closed && USE_PROCESS_GROUPS) killProcessTree(child, "SIGTERM");
			this.child = undefined;
			this.lines.end();
			this.emitClose();
		});

		await new Promise<void>((resolve, reject) => {
			const onSpawn = () => {
				child.off("error", onError);
				resolve();
			};
			const onError = (error: Error) => {
				child.off("spawn", onSpawn);
				reject(error);
			};
			child.once("spawn", onSpawn);
			child.once("error", onError);
		});
		child.on("error", (error) => {
			if (!this.closed) this.emitError(error);
		});
	}

	async send(message: JsonRpcMessage): Promise<void> {
		const stdin = this.child?.stdin;
		if (!this.started || this.closed || !stdin?.writable) throw new McpConnectionClosedError();
		const payload = `${JSON.stringify(message)}\n`;
		await new Promise<void>((resolve, reject) => {
			stdin.write(payload, (error) => (error ? reject(error) : resolve()));
		});
	}

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		const child = this.child;
		if (!child) {
			this.emitClose();
			return;
		}
		// With process groups, a server that already exited can leave children holding its pipes; the
		// group cleanup below still has to run for them.
		if (!USE_PROCESS_GROUPS && (child.exitCode !== null || child.signalCode !== null)) {
			child.stdin?.end();
			return;
		}
		// Shutdown per the spec: close stdin and let the server exit, then SIGTERM, then SIGKILL.
		const closeTimeoutMs = this.options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS;
		await new Promise<void>((resolve) => {
			const timers: ReturnType<typeof setTimeout>[] = [];
			child.once("close", () => {
				for (const timer of timers) clearTimeout(timer);
				// Children of the server that ignored stdin closing would otherwise outlive it.
				killProcessTree(child, "SIGTERM");
				resolve();
			});
			// Once the server has exited, stop waiting for the pipes: destroying them lets "close" fire.
			const releasePipes = () => {
				timers.push(
					setTimeout(() => {
						child.stdin?.destroy();
						child.stdout?.destroy();
						child.stderr?.destroy();
					}, PIPE_RELEASE_GRACE_MS),
				);
			};
			if (child.exitCode !== null || child.signalCode !== null) releasePipes();
			else child.once("exit", releasePipes);
			const grace = Math.min(STDIN_CLOSE_GRACE_MS, closeTimeoutMs);
			timers.push(setTimeout(() => killProcessTree(child, "SIGTERM"), grace));
			timers.push(
				setTimeout(() => {
					killProcessTree(child, "SIGKILL");
					// A process no kill reaches (another process group; on Windows, the child of a server that
					// already exited) can hold the pipes open forever, and "close" waits for them.
					child.stdout?.destroy();
					child.stderr?.destroy();
				}, grace + closeTimeoutMs),
			);
			child.stdin?.end();
		});
	}
}
