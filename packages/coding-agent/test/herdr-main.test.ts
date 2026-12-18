import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";

const HERDR_PI_FILE = `// installed by herdr
// managed by herdr; reinstalling or updating the integration overwrites this file.
// add custom hooks/plugins beside this file instead of editing it.
// HERDR_INTEGRATION_ID=pi
// HERDR_INTEGRATION_VERSION=9
// @ts-nocheck
export default function () {}
`;

class ProcessExitError extends Error {
	readonly code: number | undefined;

	constructor(code?: number | string | null) {
		super(`process.exit(${code})`);
		this.code = typeof code === "number" ? code : undefined;
	}
}

interface ExecveCall {
	file: string;
	args: readonly string[];
	env: NodeJS.ProcessEnv;
}

const cleanups: Array<() => void> = [];
const originalAgentDir = process.env[ENV_AGENT_DIR];
const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const originalStdinIsTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const originalStdoutIsTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");

function restoreProperty(target: object, property: string, descriptor: PropertyDescriptor | undefined): void {
	if (descriptor) Object.defineProperty(target, property, descriptor);
	else Reflect.deleteProperty(target, property);
}

afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
	if (originalAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
	else process.env[ENV_AGENT_DIR] = originalAgentDir;
	restoreProperty(process, "platform", originalPlatform);
	restoreProperty(process.stdin, "isTTY", originalStdinIsTTY);
	restoreProperty(process.stdout, "isTTY", originalStdoutIsTTY);
	delete (globalThis as { PIBOLT_BUILD?: string }).PIBOLT_BUILD;
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	vi.resetModules();
});

function extensionsDir() {
	const dir = mkdtempSync(join(tmpdir(), "herdr-main-"));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	const herdrFile = join(dir, "herdr-agent-state.ts");
	writeFileSync(herdrFile, HERDR_PI_FILE);
	const other = join(dir, "other.ts");
	writeFileSync(other, "export default function () {}\n");
	const agentDir = join(dir, "agent");
	mkdirSync(agentDir);
	return { dir, herdrFile, other, agentDir };
}

function herdrEnv(socketPath: string): Record<string, string> {
	return { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2", HERDR_SOCKET_PATH: socketPath };
}

async function runMain(options: {
	build: string | undefined;
	args: string[];
	env?: Record<string, string>;
	platform?: NodeJS.Platform;
	beforeImport?: () => Promise<void>;
}): Promise<{ execveCalls: ExecveCall[]; stderr: string; exitCode: number | undefined }> {
	vi.resetModules();
	(globalThis as { PIBOLT_BUILD?: string }).PIBOLT_BUILD = options.build;
	for (const name of ["HERDR_ENV", "HERDR_PANE_ID", "HERDR_SOCKET_PATH", "HERDR_BIN_PATH"]) {
		vi.stubEnv(name, undefined);
	}
	for (const [name, value] of Object.entries(options.env ?? {})) vi.stubEnv(name, value);
	if (options.platform) {
		Object.defineProperty(process, "platform", { configurable: true, value: options.platform });
	}
	Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
	Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });

	const execveCalls: ExecveCall[] = [];
	const originalExecve = process.execve;
	process.execve = ((file: string, args?: readonly string[], env?: NodeJS.ProcessEnv) => {
		execveCalls.push({ file, args: args ?? [], env: env ?? {} });
	}) as typeof process.execve;
	const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(process, "exit").mockImplementation(((code?: number | string | null) => {
		throw new ProcessExitError(code);
	}) as typeof process.exit);

	await options.beforeImport?.();
	const { main } = await import("../src/main.ts");
	let thrown: unknown;
	try {
		await main(options.args);
	} catch (error) {
		thrown = error;
	} finally {
		process.execve = originalExecve;
	}
	if (!(thrown instanceof ProcessExitError)) throw thrown ?? new Error("main did not exit");
	return {
		execveCalls,
		stderr: errorSpy.mock.calls.map(([message]) => String(message)).join("\n"),
		exitCode: thrown.code,
	};
}

function conflictArgs(extra: string[], agentDir: string): string[] {
	return [...extra, "--agent-dir", agentDir, "--fork", "one", "--session", "two"];
}

describe("Pi-Bolt Herdr integration in main", () => {
	// #425 (PR #426 review): main limits the implicit Herdr Pi mode to Pi-Bolt builds inside a Herdr pane.
	test("Pi-Bolt in a Herdr pane re-execs for an explicit Herdr integration file", async () => {
		const { dir, herdrFile, agentDir } = extensionsDir();
		const result = await runMain({
			build: "0.7.5 arm64 jit-off",
			args: conflictArgs(["--no-extensions", "-e", herdrFile], agentDir),
			env: herdrEnv(join(dir, "herdr.sock")),
		});
		expect(result.exitCode).toBe(1);
		expect(result.execveCalls).toHaveLength(1);
		expect(result.execveCalls[0].args[0]).toBe("pi");
		expect(result.execveCalls[0].args).toContain(herdrFile);
		expect(result.stderr).toContain("requested by the passed integration file");
		expect(result.stderr).not.toContain("--herdr-pi");
	});

	test("no implicit re-exec outside a Herdr pane, on Pi builds, or for another extension", async () => {
		const { dir, herdrFile, other, agentDir } = extensionsDir();
		for (const run of [
			{
				build: "0.7.5 arm64 jit-off",
				args: conflictArgs(["--no-extensions", "-e", herdrFile], agentDir),
				env: {},
			},
			{
				build: undefined,
				args: conflictArgs(["--no-extensions", "-e", herdrFile], agentDir),
				env: herdrEnv(join(dir, "herdr.sock")),
			},
			{
				build: "0.7.5 arm64 jit-off",
				args: conflictArgs(["--no-extensions", "-e", other], agentDir),
				env: herdrEnv(join(dir, "herdr.sock")),
			},
		]) {
			// Each run needs fresh modules and spies: clean up after the previous one.
			vi.restoreAllMocks();
			vi.unstubAllEnvs();
			const result = await runMain(run);
			expect(result.execveCalls).toEqual([]);
			expect(result.stderr).not.toContain("passed integration file");
		}
	});

	test("the Windows warning names the passed integration file when --herdr-pi was implicit", async () => {
		const { herdrFile, agentDir } = extensionsDir();
		const result = await runMain({
			build: "0.7.5 arm64 jit-off",
			args: conflictArgs(["--no-extensions", "-e", herdrFile], agentDir),
			env: { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2", HERDR_BIN_PATH: "herdr.exe" },
			platform: "win32",
		});
		expect(result.execveCalls).toEqual([]);
		expect(result.stderr).toContain("passing Herdr's Pi integration file with -e/--extension");
		expect(result.stderr).not.toContain("--herdr-pi needs a pi.exe");
	});

	test("the Windows warning still names --herdr-pi when the option was given", async () => {
		const { agentDir } = extensionsDir();
		const result = await runMain({
			build: "0.7.5 arm64 jit-off",
			args: conflictArgs(["--no-extensions", "--herdr-pi"], agentDir),
			env: { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2", HERDR_BIN_PATH: "herdr.exe" },
			platform: "win32",
		});
		expect(result.execveCalls).toEqual([]);
		expect(result.stderr).toContain("--herdr-pi needs a pi.exe process on Windows");
		expect(result.stderr).not.toContain("passing Herdr's Pi integration file");
	});

	// PR #426 review: --help must not load extensions just because --herdr-pi was passed with --no-extensions.
	test("--help --herdr-pi --no-extensions loads no extensions for the option", async () => {
		const { dir, agentDir } = extensionsDir();
		const loadedPaths: string[][] = [];
		const result = await runMain({
			build: "0.7.5 arm64 jit-off",
			args: ["--no-extensions", "--herdr-pi", "--help", "--offline", "--agent-dir", agentDir],
			env: herdrEnv(join(dir, "herdr.sock")),
			beforeImport: async () => {
				const { DefaultResourceLoader } = await import("../src/core/resource-loader.ts");
				const originalReload = DefaultResourceLoader.prototype.reload;
				vi.spyOn(DefaultResourceLoader.prototype, "reload").mockImplementation(async function (
					this: InstanceType<typeof DefaultResourceLoader>,
					options?: Parameters<typeof originalReload>[0],
				) {
					await originalReload.call(this, options);
					loadedPaths.push(this.getExtensions().extensions.map((extension) => extension.path));
				});
			},
		});
		expect(result.exitCode).toBe(0);
		expect(loadedPaths).toEqual([]);
	});
});
