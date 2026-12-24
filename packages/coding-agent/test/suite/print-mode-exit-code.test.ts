import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSessionRuntime } from "../../src/core/agent-session-runtime.ts";
import { runPrintMode } from "../../src/modes/print-mode.ts";
import { createHarness, type Harness, type HarnessOptions } from "./harness.ts";

const stdout = vi.hoisted(() => ({ lines: [] as string[] }));

vi.mock("../../src/core/output-guard.js", () => ({
	flushRawStdout: vi.fn(async () => {}),
	waitForRawStdoutBackpressure: vi.fn(async () => {}),
	writeRawStdout: (line: string) => {
		stdout.lines.push(line);
	},
}));

const OVERFLOW_ERROR = "prompt is too long: 250000 tokens > 200000 maximum";

/** The parts of AgentSessionRuntime print mode uses, around a harness session. */
function runtimeFor(harness: Harness): AgentSessionRuntime {
	return {
		session: harness.session,
		setRebindSession: () => {},
		takeUnreportedDiagnostics: () => [],
		dispose: async () => {},
	} as unknown as AgentSessionRuntime;
}

function jsonEvents(): Array<{ type: string; reason?: string; errorMessage?: string }> {
	return stdout.lines
		.flatMap((line) => line.split("\n"))
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line));
}

// #379: print and JSON modes exit 1 when the run's final outcome is a failure, including a failed overflow recovery.
describe("print mode exit code", () => {
	const harnesses: Harness[] = [];
	let stderr: string[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
		stdout.lines = [];
		stderr = [];
		vi.restoreAllMocks();
	});

	async function setup(options: HarnessOptions = {}): Promise<Harness> {
		const harness = await createHarness({
			...options,
			settings: { retry: { enabled: false }, ...options.settings },
		});
		harnesses.push(harness);
		vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
			stderr.push(args.map(String).join(" "));
		});
		return harness;
	}

	/** A harness whose overflow recovery can compact a single large prompt and retry it. */
	function recoverableOverflowOptions(): HarnessOptions {
		return {
			models: [{ id: "faux-1", contextWindow: 1000, maxTokens: 100 }],
			settings: { compaction: { keepRecentTokens: 1, reserveTokens: 0 } },
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async (event) => ({
						compaction: {
							summary: "overflow compacted",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
							details: {},
						},
					}));
				},
			],
		};
	}

	for (const mode of ["text", "json"] as const) {
		// Upstream #11238: print mode disposed the session before the prompt had started.
		it(`runs the prompt an extension command sends in ${mode} mode`, async () => {
			const harness = await setup({
				extensionFactories: [
					(pi) => {
						pi.registerCommand("sayhi", { handler: async () => pi.sendUserMessage("say hi") });
						pi.registerCommand("notice", {
							handler: async () =>
								pi.sendMessage(
									{ customType: "notice", content: "say bye", display: true },
									{ triggerTurn: true },
								),
						});
						pi.on("input", async () => {
							await new Promise((resolve) => setTimeout(resolve, 5));
						});
					},
				],
			});
			harness.setResponses([fauxAssistantMessage("hi"), fauxAssistantMessage("bye")]);

			expect(await runPrintMode(runtimeFor(harness), { mode, initialMessage: "/sayhi" })).toBe(0);
			expect(stdout.lines.join("")).toContain("hi");
			expect(await runPrintMode(runtimeFor(harness), { mode, initialMessage: "/notice" })).toBe(0);
			expect(stdout.lines.join("")).toContain("bye");
			expect(harness.getPendingResponseCount()).toBe(0);
		});

		it(`exits 0 in ${mode} mode when the final turn succeeds`, async () => {
			const harness = await setup();
			harness.setResponses([fauxAssistantMessage("done")]);

			expect(await runPrintMode(runtimeFor(harness), { mode, initialMessage: "hi" })).toBe(0);
			if (mode === "text") expect(stdout.lines).toEqual(["done\n"]);
		});

		it(`exits 1 in ${mode} mode when the final turn fails`, async () => {
			const harness = await setup();
			harness.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "provider failure" })]);

			expect(await runPrintMode(runtimeFor(harness), { mode, initialMessage: "hi" })).toBe(1);
			if (mode === "text") expect(stderr).toEqual(["provider failure"]);
		});

		it(`exits 1 in ${mode} mode when the final response is truncated`, async () => {
			const harness = await setup({ settings: { compaction: { enabled: false } } });
			harness.setResponses([fauxAssistantMessage("partial", { stopReason: "length" })]);

			expect(await runPrintMode(runtimeFor(harness), { mode, initialMessage: "hi" })).toBe(1);
		});

		it(`exits 0 in ${mode} mode when only an earlier prompt failed`, async () => {
			const harness = await setup();
			harness.setResponses([
				fauxAssistantMessage("", { stopReason: "error", errorMessage: "provider failure" }),
				fauxAssistantMessage("done"),
			]);

			expect(await runPrintMode(runtimeFor(harness), { mode, initialMessage: "one", messages: ["two"] })).toBe(0);
		});

		it(`exits 1 in ${mode} mode when context overflow recovery fails`, async () => {
			const harness = await setup();
			harness.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: OVERFLOW_ERROR })]);

			expect(await runPrintMode(runtimeFor(harness), { mode, initialMessage: "hi" })).toBe(1);
			// Recovery removed the failed reply before it gave up: the session ends on the prompt.
			expect(harness.session.state.messages.at(-1)?.role).toBe("user");
			if (mode === "text") {
				expect(stdout.lines).toEqual([]);
				expect(stderr).toEqual([expect.stringMatching(/^Context overflow recovery failed: /)]);
			} else {
				expect(
					jsonEvents()
						.filter((event) => event.type === "compaction_end")
						.at(-1),
				).toMatchObject({
					reason: "overflow",
					errorMessage: expect.stringMatching(/^Context overflow recovery failed: /),
				});
			}
		});

		// The outcome is the reply the last prompt produced, as it ended: not the session's last message afterwards.
		it(`exits 1 in ${mode} mode when an extension adds a message after the failed reply`, async () => {
			const harness = await setup({
				extensionFactories: [
					(pi) => {
						pi.on("agent_end", () => {
							pi.sendMessage(
								{ customType: "after-reply", content: "noted", display: false },
								{ triggerTurn: false },
							);
						});
					},
				],
			});
			harness.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "provider failure" })]);

			expect(await runPrintMode(runtimeFor(harness), { mode, initialMessage: "hi" })).toBe(1);
			if (mode === "text") expect(stderr).toEqual(["provider failure"]);
		});

		it(`exits 0 in ${mode} mode when the last prompt is a command that runs no turn`, async () => {
			const harness = await setup({
				extensionFactories: [
					(pi) => {
						pi.registerCommand("noop", { description: "No turn", handler: async () => {} });
					},
				],
			});
			harness.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "provider failure" })]);

			expect(await runPrintMode(runtimeFor(harness), { mode, initialMessage: "hi", messages: ["/noop"] })).toBe(0);
		});

		it(`exits 0 in ${mode} mode when context overflow recovery succeeds`, async () => {
			const harness = await setup(recoverableOverflowOptions());
			harness.setResponses([
				fauxAssistantMessage("", { stopReason: "error", errorMessage: OVERFLOW_ERROR }),
				fauxAssistantMessage("completed response"),
			]);

			expect(await runPrintMode(runtimeFor(harness), { mode, initialMessage: "x".repeat(5000) })).toBe(0);
			expect(harness.eventsOfType("compaction_end").at(-1)).toMatchObject({ reason: "overflow", willRetry: true });
			if (mode === "text") expect(stdout.lines).toEqual(["completed response\n"]);
		});
	}

	it("prints nothing for a command that runs no turn in a session with an older reply", async () => {
		const harness = await setup({
			extensionFactories: [(pi) => pi.registerCommand("noop", { description: "No turn", handler: async () => {} })],
		});
		harness.setResponses([fauxAssistantMessage("older reply")]);
		expect(await runPrintMode(runtimeFor(harness), { mode: "text", initialMessage: "hi" })).toBe(0);
		expect(stdout.lines).toEqual(["older reply\n"]);
		stdout.lines = [];

		expect(await runPrintMode(runtimeFor(harness), { mode: "text", initialMessage: "/noop" })).toBe(0);
		expect(stdout.lines).toEqual([]);

		// The answer of an earlier prompt of the same run is still its output.
		harness.setResponses([fauxAssistantMessage("new reply")]);
		const options = { mode: "text" as const, initialMessage: "again", messages: ["/noop"] };
		expect(await runPrintMode(runtimeFor(harness), options)).toBe(0);
		expect(stdout.lines).toEqual(["new reply\n"]);
	});

	it("prints nothing for a command that opens another session with a reply", async () => {
		const other = await setup();
		other.setResponses([fauxAssistantMessage("reply of the other session")]);
		await other.session.prompt("hi");
		const runtime = {
			...runtimeFor(other),
			session: other.session,
			rebind: async () => {},
			setRebindSession(rebind: () => Promise<void>) {
				this.rebind = rebind;
			},
		};
		const harness = await setup({
			extensionFactories: [
				(pi) =>
					pi.registerCommand("open", {
						description: "Open the other session",
						handler: async () => {
							runtime.session = other.session;
							await runtime.rebind();
						},
					}),
			],
		});
		runtime.session = harness.session;
		const host = runtime as unknown as AgentSessionRuntime;
		expect(await runPrintMode(host, { mode: "text", initialMessage: "/open" })).toBe(0);
		expect(stdout.lines).toEqual([]);
	});

	it("exits 0 when a successful reply that overflowed could not be compacted afterwards", async () => {
		const harness = await setup({
			models: [{ id: "faux-1", contextWindow: 1000, maxTokens: 100 }],
			settings: { compaction: { keepRecentTokens: 1, reserveTokens: 0 } },
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async () => {
						throw new Error("summary failed");
					});
				},
			],
		});
		vi.spyOn(
			harness.session as unknown as { _compactionRecoveryReason: () => string | undefined },
			"_compactionRecoveryReason",
		).mockReturnValue("overflow");
		harness.setResponses([fauxAssistantMessage("answer")]);

		expect(await runPrintMode(runtimeFor(harness), { mode: "text", initialMessage: "x".repeat(5000) })).toBe(0);
		expect(harness.eventsOfType("compaction_end").at(-1)).toMatchObject({
			reason: "overflow",
			result: undefined,
			errorMessage: expect.stringMatching(/^Context overflow recovery failed: /),
		});
		expect(stdout.lines).toEqual(["answer\n"]);
	});
});
