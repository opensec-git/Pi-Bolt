// What RPC mode does around a command: idle collection, a shutdown request, stdin that ends, a session replaced meanwhile.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionBindings } from "../src/core/agent-session.ts";
import type { AgentSessionRuntime } from "../src/core/agent-session-runtime.ts";
import type * as IdleGc from "../src/core/idle-gc.ts";
import { runRpcMode } from "../src/modes/rpc/rpc-mode.ts";

const io = vi.hoisted(() => ({
	lines: [] as Array<Record<string, unknown>>,
	onLine: undefined as ((line: string) => void) | undefined,
	onEnd: undefined as (() => void) | undefined,
	scheduled: 0,
	cancelled: 0,
}));

vi.mock("../src/core/output-guard.js", () => ({
	flushRawStdout: async () => {},
	takeOverStdout: () => {},
	waitForRawStdoutBackpressure: async () => {},
	writeRawStdout: (line: string) => {
		io.lines.push(JSON.parse(line) as Record<string, unknown>);
	},
}));

vi.mock("../src/modes/rpc/jsonl.js", () => ({
	attachJsonlLineReader: (_stream: unknown, onLine: (line: string) => void) => {
		io.onLine = onLine;
		return () => {};
	},
	serializeJsonLine: (value: unknown) => `${JSON.stringify(value)}\n`,
}));

vi.mock("../src/core/idle-gc.js", async (importOriginal) => ({
	...(await importOriginal<typeof IdleGc>()),
	runtimeFullCollection: () => () => {},
	IdleCollector: class {
		schedule() {
			io.scheduled++;
		}
		cancel() {
			io.cancelled++;
		}
		dispose() {}
	},
}));

interface Gate {
	promise: Promise<void>;
	open: () => void;
}

function gate(): Gate {
	let open = () => {};
	const promise = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { promise, open };
}

/** The parts of a session RPC mode uses here. */
function fakeSession(cwd: string, overrides: Record<string, unknown> = {}) {
	return {
		cwd,
		isStreaming: false,
		isCompacting: false,
		isIdle: true,
		bindings: undefined as ExtensionBindings | undefined,
		subscribe: () => () => {},
		agent: { subscribe: () => () => {} },
		sessionManager: { getCwd: () => cwd },
		async bindExtensions(bindings: ExtensionBindings) {
			this.bindings = bindings;
		},
		...overrides,
	};
}

type FakeSession = ReturnType<typeof fakeSession>;

async function start(session: FakeSession, host: Record<string, unknown> = {}) {
	const dispose = vi.fn(async () => {});
	const runtimeHost = {
		session,
		rebind: async () => {},
		setRebindSession(rebind: () => Promise<void>) {
			this.rebind = rebind;
		},
		takeUnreportedDiagnostics: () => [],
		dispose,
		...host,
	};
	void runRpcMode(runtimeHost as unknown as AgentSessionRuntime);
	await vi.waitFor(() => expect(io.onLine).toBeDefined());
	return { runtimeHost, dispose };
}

const send = (command: Record<string, unknown>) => io.onLine?.(JSON.stringify(command));
const response = (id: string) => io.lines.find((line) => line.type === "response" && line.id === id);

beforeEach(() => {
	io.lines = [];
	io.onLine = undefined;
	io.onEnd = undefined;
	io.scheduled = 0;
	io.cancelled = 0;
	vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
	const on = process.stdin.on.bind(process.stdin);
	vi.spyOn(process.stdin, "on").mockImplementation(((event: string, listener: () => void) => {
		if (event !== "end") return on(event, listener);
		io.onEnd = listener;
		return process.stdin;
	}) as never);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("idle collection", () => {
	it("is scheduled again after a prompt that starts no run", async () => {
		const handling = gate();
		await start(
			fakeSession("/a", {
				prompt: async (message: string, options: { preflightResult: (disposition: string) => void }) => {
					await handling.promise;
					if (message === "refused") throw new Error("no model");
					options.preflightResult("handled");
				},
			}),
		);
		send({ id: "1", type: "prompt", message: "/handled" });
		send({ id: "2", type: "prompt", message: "refused" });
		await new Promise((resolve) => setImmediate(resolve));
		expect(io.cancelled).toBe(2);
		expect(io.scheduled).toBe(0);
		handling.open();
		await vi.waitFor(() => expect(io.scheduled).toBe(1));
		expect(response("1")).toMatchObject({ success: true });
		expect(response("2")).toMatchObject({ success: false, error: "no model" });
	});
});

describe("a shutdown an extension requests", () => {
	it("happens after a command that fails", async () => {
		const session = fakeSession("/a");
		const running = gate();
		const { dispose } = await start(session, {
			newSession: async () => {
				session.bindings?.shutdownHandler?.();
				await running.promise;
				throw new Error("session_before_switch failed");
			},
		});
		send({ id: "1", type: "new_session" });
		// The check of the request itself runs while the command is active.
		await new Promise((resolve) => setImmediate(resolve));
		await new Promise((resolve) => setImmediate(resolve));
		expect(dispose).not.toHaveBeenCalled();
		running.open();
		await vi.waitFor(() => expect(process.exit).toHaveBeenCalledWith(0));
		expect(response("1")).toMatchObject({ success: false, error: "session_before_switch failed" });
		expect(dispose).toHaveBeenCalledTimes(1);
	});
});

describe("stdin that ends", () => {
	it("answers the dialogs opened afterwards with their defaults, so startup ends", async () => {
		const answers: unknown[] = [];
		const { dispose } = await start(
			fakeSession("/a", {
				bindExtensions: async ({ uiContext }: ExtensionBindings) => {
					answers.push(await uiContext?.input("First"));
					answers.push(await uiContext?.confirm("Second", "Sure?"));
					answers.push(await uiContext?.editor("Third"));
				},
			}),
		);
		await vi.waitFor(() => expect(io.lines).toHaveLength(1));
		io.onEnd?.();
		await vi.waitFor(() => expect(process.exit).toHaveBeenCalledWith(0));
		expect(answers).toEqual([undefined, false, undefined]);
		expect(dispose).toHaveBeenCalledTimes(1);
		// The client is gone: no further request was written.
		expect(io.lines).toHaveLength(1);
	});

	it("exits also when an extension asks until it gets an answer", async () => {
		let asked = 0;
		await start(
			fakeSession("/a", {
				bindExtensions: async ({ uiContext }: ExtensionBindings) => {
					void (async () => {
						// (The bound only ends the test when it fails.)
						while (asked < 100_000) {
							asked++;
							if ((await uiContext?.input("Name?")) || (await uiContext?.editor("Text?"))) return;
						}
					})();
				},
			}),
		);
		await vi.waitFor(() => expect(io.lines).toHaveLength(1));
		io.onEnd?.();
		await vi.waitFor(() => expect(process.exit).toHaveBeenCalledWith(0));
		expect(asked).toBeLessThan(100_000);
	});

	it("waits for a command that replaces the session, and its response", async () => {
		const replacing = gate();
		const { dispose } = await start(fakeSession("/a"), {
			newSession: async () => {
				await replacing.promise;
				return { cancelled: false };
			},
		});
		send({ id: "1", type: "new_session" });
		io.onEnd?.();
		await new Promise((resolve) => setImmediate(resolve));
		await new Promise((resolve) => setImmediate(resolve));
		expect(dispose).not.toHaveBeenCalled();
		replacing.open();
		await vi.waitFor(() => expect(process.exit).toHaveBeenCalledWith(0));
		expect(response("1")).toMatchObject({ success: true, data: { cancelled: false } });
		expect(dispose).toHaveBeenCalledTimes(1);
	});

	it("handles a last line that arrives with the end, and does not wait for a shell command", async () => {
		const { dispose } = await start(
			fakeSession("/a", {
				extensionRunner: { emitUserBash: () => new Promise(() => {}) },
				sessionManager: { getCwd: () => "/a", getLeafId: () => "leaf" },
			}),
			{ fork: async () => ({ cancelled: false }) },
		);
		send({ id: "1", type: "bash", command: "sleep 100" });
		io.onEnd?.();
		send({ id: "2", type: "clone" });
		await vi.waitFor(() => expect(process.exit).toHaveBeenCalledWith(0));
		expect(response("2")).toMatchObject({ success: true });
		expect(dispose).toHaveBeenCalledTimes(1);
	});
});

describe("a shell command whose session is replaced before it runs", () => {
	it.each(["backend", "result"])("does not reach the new session (an extension's %s)", async (kind) => {
		const hook = gate();
		const shellResult = { output: "from a", exitCode: 0, cancelled: false, truncated: false };
		const shell = () => ({ executeBash: vi.fn(async () => shellResult), recordBashResult: vi.fn() });
		const first = shell();
		const second = shell();
		const old = fakeSession("/a", {
			...first,
			extensionRunner: {
				emitUserBash: async () => {
					await hook.promise;
					return kind === "result" ? { result: shellResult } : { operations: {} };
				},
			},
		});
		const { runtimeHost } = await start(old, {
			async switchSession() {
				this.session = fakeSession("/b", second);
				await this.rebind();
				return { cancelled: false };
			},
		} as Record<string, unknown> & ThisType<{ session: FakeSession; rebind: () => Promise<void> }>);
		send({ id: "shell", type: "bash", command: "pwd" });
		send({ id: "switch", type: "switch_session", sessionPath: "/b.jsonl" });
		await vi.waitFor(() => expect(response("switch")).toMatchObject({ success: true }));
		expect(runtimeHost.session.cwd).toBe("/b");
		hook.open();
		await vi.waitFor(() => expect(response("shell")).toBeDefined());
		expect(response("shell")).toMatchObject(
			kind === "result"
				? { success: true, data: { output: "from a" } }
				: { success: false, error: "The session was replaced before the command ran" },
		);
		for (const calls of [first, second]) {
			expect(calls.executeBash).not.toHaveBeenCalled();
			expect(calls.recordBashResult).not.toHaveBeenCalled();
		}
	});
});

describe("settings commands", () => {
	it("refuse a value of the wrong kind, and change nothing", async () => {
		const setters = {
			setSteeringMode: vi.fn(),
			setFollowUpMode: vi.fn(),
			setAutoCompactionEnabled: vi.fn(),
			setAutoRetryEnabled: vi.fn(),
		};
		await start(fakeSession("/a", setters));
		send({ id: "1", type: "set_steering_mode", mode: "one-by-one" });
		send({ id: "2", type: "set_follow_up_mode" });
		send({ id: "3", type: "set_auto_compaction", enabled: "false" });
		send({ id: "4", type: "set_auto_retry", enabled: "false" });
		await vi.waitFor(() => expect(response("4")).toBeDefined());
		for (const id of ["1", "2"]) {
			expect(response(id)).toMatchObject({ success: false, error: 'mode must be "all" or "one-at-a-time"' });
		}
		for (const id of ["3", "4"]) {
			expect(response(id)).toMatchObject({ success: false, error: "enabled must be true or false" });
		}
		for (const setter of Object.values(setters)) expect(setter).not.toHaveBeenCalled();
		send({ id: "5", type: "set_steering_mode", mode: "all" });
		send({ id: "6", type: "set_auto_retry", enabled: false });
		await vi.waitFor(() => expect(response("6")).toMatchObject({ success: true }));
		expect(setters.setSteeringMode).toHaveBeenCalledWith("all");
		expect(setters.setAutoRetryEnabled).toHaveBeenCalledWith(false);
	});
});
