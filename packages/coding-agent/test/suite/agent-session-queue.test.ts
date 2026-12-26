import { readFileSync } from "node:fs";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI, InputEvent } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InteractiveMode } from "../../src/modes/interactive/interactive-mode.ts";
import { removePastedImages } from "../../src/utils/clipboard-image.ts";
import { createHarness, getAssistantTexts, getMessageText, getUserTexts, type Harness } from "./harness.ts";

// Image processing omits images it cannot decode, so the fixture must be a real PNG.
const TINY_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

async function createWaitingHarness(
	options: {
		tools?: AgentTool[];
		extensionFactories?: Harness["session"]["extensionRunner"] extends never
			? never
			: Array<(pi: ExtensionAPI) => void>;
	} = {},
): Promise<{
	harness: Harness;
	releaseToolExecution: () => void;
	promptPromise: Promise<void>;
	waitForToolStart: Promise<void>;
}> {
	let releaseToolExecution: (() => void) | undefined;
	const toolRelease = new Promise<void>((resolve) => {
		releaseToolExecution = resolve;
	});
	const waitTool: AgentTool = {
		name: "wait",
		label: "Wait",
		description: "Wait for release",
		parameters: Type.Object({}),
		execute: async () => {
			await toolRelease;
			return {
				content: [{ type: "text", text: "released" }],
				details: {},
			};
		},
	};
	const harness = await createHarness({
		tools: [waitTool, ...(options.tools ?? [])],
		extensionFactories: options.extensionFactories,
	});

	const waitForToolStart = new Promise<void>((resolve) => {
		const unsubscribe = harness.session.subscribe((event) => {
			if (event.type === "tool_execution_start" && event.toolName === "wait") {
				unsubscribe();
				resolve();
			}
		});
	});

	return {
		harness,
		releaseToolExecution: () => releaseToolExecution?.(),
		promptPromise: harness.session.prompt("start"),
		waitForToolStart,
	};
}

describe("AgentSession queue characterization", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) {
			harnesses.pop()?.cleanup();
		}
	});

	it("dispatches extension commands immediately when prompted while idle", async () => {
		const commandRuns: string[] = [];
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.registerCommand("testcmd", {
						description: "Test command",
						handler: async (args) => {
							commandRuns.push(args);
						},
					});
				},
			],
		});
		harnesses.push(harness);

		await harness.session.prompt("/testcmd hello world");

		expect(commandRuns).toEqual(["hello world"]);
		expect(harness.getPendingResponseCount()).toBe(0);
		expect(harness.session.messages).toEqual([]);
	});

	it("delivers extension-origin steering messages before the next LLM call", async () => {
		let extensionApi: ExtensionAPI | undefined;
		const waiting = await createWaitingHarness({
			extensionFactories: [
				(pi) => {
					extensionApi = pi;
				},
			],
		});
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
		harnesses.push(harness);

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			(context) => {
				const sawSteer = context.messages.some(
					(message) => message.role === "user" && getMessageText(message) === "steer now",
				);
				return fauxAssistantMessage(sawSteer ? "saw steer" : "missing steer");
			},
		]);

		await waitForToolStart;
		await new Promise((resolve) => setTimeout(resolve, 0));

		extensionApi?.sendUserMessage("steer now", { deliverAs: "steer" });
		releaseToolExecution();
		await promptPromise;

		expect(getUserTexts(harness)).toEqual(["start", "steer now"]);
		expect(getAssistantTexts(harness)).toContain("saw steer");
	});

	it("delivers follow-up messages only after the current run finishes", async () => {
		const waiting = await createWaitingHarness();
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
		harnesses.push(harness);
		const assistantSeenBeforeFollowUp: string[] = [];

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			(context) => {
				assistantSeenBeforeFollowUp.push(
					...context.messages
						.filter((message) => message.role === "assistant")
						.map((message) =>
							message.content
								.filter((part): part is { type: "text"; text: string } => part.type === "text")
								.map((part) => part.text)
								.join("\n"),
						),
				);
				return fauxAssistantMessage("follow-up response");
			},
		]);

		await waitForToolStart;
		await harness.session.followUp("after current run");
		releaseToolExecution();
		await promptPromise;

		expect(getUserTexts(harness)).toEqual(["start", "after current run"]);
		expect(assistantSeenBeforeFollowUp).toContain("");
		expect(getAssistantTexts(harness)).toContain("follow-up response");
	});

	// Regression test for #8718.
	it("runs direct steering and follow-up messages through input handlers", async () => {
		const inputEvents: Array<Pick<InputEvent, "text" | "source" | "streamingBehavior">> = [];
		const waiting = await createWaitingHarness({
			extensionFactories: [
				(pi) => {
					pi.on("input", (event) => {
						inputEvents.push({
							text: event.text,
							source: event.source,
							streamingBehavior: event.streamingBehavior,
						});
						if (event.text.startsWith("handle")) return { action: "handled" };
						return { action: "transform", text: `transformed: ${event.text}` };
					});
				},
			],
		});
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("steered"),
			fauxAssistantMessage("followed up"),
		]);

		await waitForToolStart;
		inputEvents.length = 0;
		try {
			await harness.session.steer("steer me", undefined, { source: "rpc" });
			await harness.session.steer("handle steer", undefined, { source: "rpc" });
			await harness.session.followUp("follow me", undefined, { source: "rpc" });
			await harness.session.followUp("handle follow", undefined, { source: "rpc" });

			expect(inputEvents).toEqual([
				{ text: "steer me", source: "rpc", streamingBehavior: "steer" },
				{ text: "handle steer", source: "rpc", streamingBehavior: "steer" },
				{ text: "follow me", source: "rpc", streamingBehavior: "followUp" },
				{ text: "handle follow", source: "rpc", streamingBehavior: "followUp" },
			]);
			expect(harness.session.getSteeringMessages()).toEqual(["transformed: steer me"]);
			expect(harness.session.getFollowUpMessages()).toEqual(["transformed: follow me"]);
		} finally {
			releaseToolExecution();
		}
		await promptPromise;
	});

	it("delivers multiple steering messages in order in one-at-a-time mode", async () => {
		const waiting = await createWaitingHarness();
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
		harnesses.push(harness);

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("handled steer 1"),
			fauxAssistantMessage("handled steer 2"),
		]);

		await waitForToolStart;
		await harness.session.steer("steer 1");
		await harness.session.steer("steer 2");
		releaseToolExecution();
		await promptPromise;

		expect(getUserTexts(harness)).toEqual(["start", "steer 1", "steer 2"]);
		expect(getAssistantTexts(harness)).toEqual(["", "handled steer 1", "handled steer 2"]);
	});

	it.each(["steer", "followUp"] as const)(
		"does not deliver a %s message a queue_update listener took back",
		async (kind) => {
			const waiting = await createWaitingHarness();
			const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
			harnesses.push(harness);
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
				fauxAssistantMessage("not asked for"),
			]);

			await waitForToolStart;
			const unsubscribe = harness.session.subscribe((event) => {
				if (event.type !== "queue_update" || event.steering.length + event.followUp.length === 0) return;
				unsubscribe();
				harness.session.clearQueue();
			});
			await harness.session[kind]("taken back");
			expect(harness.session.agent.hasQueuedMessages()).toBe(false);
			releaseToolExecution();
			await promptPromise;

			expect(getUserTexts(harness)).toEqual(["start"]);
		},
	);

	it("delivers multiple follow-up messages in order in one-at-a-time mode", async () => {
		const waiting = await createWaitingHarness();
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
		harnesses.push(harness);

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("original turn complete"),
			fauxAssistantMessage("handled follow-up 1"),
			fauxAssistantMessage("handled follow-up 2"),
		]);

		await waitForToolStart;
		await harness.session.followUp("follow-up 1");
		await harness.session.followUp("follow-up 2");
		releaseToolExecution();
		await promptPromise;

		expect(getUserTexts(harness)).toEqual(["start", "follow-up 1", "follow-up 2"]);
		expect(getAssistantTexts(harness)).toEqual([
			"",
			"original turn complete",
			"handled follow-up 1",
			"handled follow-up 2",
		]);
	});

	it("delivers all steering messages in one batch in all mode", async () => {
		const waiting = await createWaitingHarness();
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
		harnesses.push(harness);
		harness.session.setSteeringMode("all");
		let batchedUserMessages: string[] = [];

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			(context) => {
				batchedUserMessages = context.messages
					.filter((message) => message.role === "user")
					.map((message) => getMessageText(message));
				return fauxAssistantMessage("batched steer response");
			},
		]);

		await waitForToolStart;
		await harness.session.steer("steer 1");
		await harness.session.steer("steer 2");
		releaseToolExecution();
		await promptPromise;

		expect(batchedUserMessages).toEqual(["start", "steer 1", "steer 2"]);
		expect(getAssistantTexts(harness)).toEqual(["", "batched steer response"]);
	});

	it("delivers all follow-up messages in one batch in all mode", async () => {
		const waiting = await createWaitingHarness();
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
		harnesses.push(harness);
		harness.session.setFollowUpMode("all");
		let batchedUserMessages: string[] = [];

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("original turn complete"),
			(context) => {
				batchedUserMessages = context.messages
					.filter((message) => message.role === "user")
					.map((message) => getMessageText(message));
				return fauxAssistantMessage("batched follow-up response");
			},
		]);

		await waitForToolStart;
		await harness.session.followUp("follow-up 1");
		await harness.session.followUp("follow-up 2");
		releaseToolExecution();
		await promptPromise;

		expect(batchedUserMessages).toEqual(["start", "follow-up 1", "follow-up 2"]);
		expect(getAssistantTexts(harness)).toEqual(["", "original turn complete", "batched follow-up response"]);
	});

	it.each(["steer", "followUp"] as const)("does not return a %s batch already being delivered", async (kind) => {
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = await createWaitingHarness();
		harnesses.push(harness);
		const { session } = harness;
		session.setSteeringMode("all");
		session.setFollowUpMode("all");
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
			fauxAssistantMessage("followed up"),
		]);
		await waitForToolStart;
		await session[kind]("first");
		await session[kind]("second");
		let restored: ReturnType<typeof session.clearQueue> | undefined;
		session.subscribe((event) => {
			if (
				event.type === "message_start" &&
				event.message.role === "user" &&
				getMessageText(event.message) === "first"
			) {
				restored = session.clearQueue();
			}
		});
		releaseToolExecution();
		await promptPromise;

		expect(getUserTexts(harness)).toEqual(["start", "first", "second"]);
		expect(restored).toEqual({ steering: [], followUp: [] });
	});

	it("does not start a request after disposal while before_agent_start is pending", async () => {
		const entered = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("before_agent_start", async () => {
						entered.resolve();
						await resume.promise;
					});
				},
			],
		});
		harnesses.push(harness);
		const { session } = harness;
		harness.setResponses([fauxAssistantMessage("unexpected")]);
		const run = session.prompt("cancel me");
		await entered.promise;
		const idle = session.waitForIdle();
		session.dispose();
		resume.resolve();

		await expect(run).rejects.toThrow("Session has been disposed");
		await idle;
		expect(harness.getPendingResponseCount()).toBe(1);
		expect(session.messages).toEqual([]);
	});

	it("does not continue a disposed run with pending follow-up messages", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		harness.setResponses([
			async () => {
				await harness.session.followUp("later");
				harness.session.dispose();
				return fauxAssistantMessage("", { stopReason: "aborted" });
			},
			fauxAssistantMessage("unexpected"),
		]);
		await harness.session.prompt("start");

		expect(harness.getPendingResponseCount()).toBe(1);
		expect(getUserTexts(harness)).toEqual(["start"]);
	});

	it("does not send a prompt when its preflight callback disposes the session", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("unexpected")]);
		const { session } = harness;
		await expect(session.prompt("start", { preflightResult: () => session.dispose() })).rejects.toThrow(
			"Session has been disposed",
		);
		expect(harness.faux.state.callCount).toBe(0);
		expect(session.isIdle).toBe(true);
	});

	it.each(["steer", "followUp"] as const)("does not accept %s into a disposed session", async (method) => {
		const harness = await createHarness();
		harnesses.push(harness);
		const { session } = harness;
		const pending = session[method]("during disposal");
		session.dispose();

		await expect(pending).rejects.toThrow("Session has been disposed");
		await expect(session[method]("after disposal")).rejects.toThrow("Session has been disposed");
		expect(session.pendingMessageCount).toBe(0);
		expect(session.agent.hasQueuedMessages()).toBe(false);
	});

	it.each(["steer", "followUp"] as const)("delivers %s input finishing preflight as the run settles", async (kind) => {
		let late: Promise<void> | undefined;
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("agent_before_settle", () => {
						late ??= Promise.resolve().then(() => session.prompt("late", { streamingBehavior: kind }));
					});
				},
			],
		});
		harnesses.push(harness);
		const { session } = harness;
		harness.setResponses([fauxAssistantMessage("first"), fauxAssistantMessage("second")]);
		await session.prompt("go");
		await late;
		await session.waitForIdle();

		expect(session.pendingMessageCount).toBe(0);
		expect(getUserTexts(harness)).toEqual(["go", "late"]);
		expect(harness.faux.state.callCount).toBe(2);
	});

	it("defers a prompt whose input hook finishes during agent_settled without repeating the hook", async () => {
		const settling = Promise.withResolvers<void>();
		let late: Promise<void> | undefined;
		let first = true;
		const inputs: string[] = [];
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("input", async (event) => {
						inputs.push(event.text);
						if (event.text !== "late") return;
						await settling.promise;
						return { action: "transform", text: "transformed" };
					});
					pi.on("agent_settled", async () => {
						if (!first) return;
						first = false;
						settling.resolve();
						await late;
					});
				},
			],
		});
		harnesses.push(harness);
		const { session } = harness;
		harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		const events: string[] = [];
		session.subscribe((event) => {
			if (event.type === "agent_start" || event.type === "agent_settled") events.push(event.type);
			if (event.type === "agent_end") late ??= session.prompt("late", { streamingBehavior: "followUp" });
		});

		await session.prompt("go");
		expect(events).toEqual(["agent_start", "agent_settled", "agent_start", "agent_settled"]);
		expect(inputs).toEqual(["go", "late"]);
		expect(getUserTexts(harness)).toEqual(["go", "transformed"]);
	});

	it("answers a deferred RPC prompt when the session closes during agent_settled", async () => {
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("agent_settled", async () => {
						entered.resolve();
						await release.promise;
					});
				},
			],
		});
		harnesses.push(harness);
		const { session } = harness;
		harness.setResponses([fauxAssistantMessage("done")]);
		const run = session.prompt("start");
		await entered.promise;
		const dispositions: string[] = [];
		await session.prompt("later", { source: "rpc", preflightResult: (result) => dispositions.push(result) });
		session.markClosing();
		await session.abort();
		session.dispose();
		release.resolve();
		await run;

		expect(dispositions).toEqual(["handled"]);
		expect(harness.faux.state.callCount).toBe(1);
	});

	it.each(["cancelled retry", "permanent error"])(
		"settles after a %s when the user takes the last follow-up back before delivery",
		async (reason) => {
			const harness = await createHarness({ settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 0 } } });
			harnesses.push(harness);
			const { session } = harness;
			harness.setResponses([
				async () => {
					await session.followUp("withdrawn");
					return fauxAssistantMessage("", {
						stopReason: "error",
						errorMessage: reason === "cancelled retry" ? "overloaded_error" : "invalid_request",
					});
				},
				fauxAssistantMessage("unexpected"),
			]);
			session.subscribe((event) => {
				if (event.type === "auto_retry_start") session.abortRetry();
			});
			// Take the message back in the microtask between the check and the next run.
			const hasQueued = session.agent.hasQueuedMessages.bind(session.agent);
			const restored: string[] = [];
			vi.spyOn(session.agent, "hasQueuedMessages").mockImplementation(() => {
				const pending = hasQueued();
				if (pending) queueMicrotask(() => restored.push(...session.clearQueue().followUp));
				return pending;
			});

			await session.prompt("original");
			expect(restored).toEqual(["withdrawn"]);
			expect(getUserTexts(harness)).toEqual(["original"]);
			expect(harness.faux.state.callCount).toBe(1);
			expect(session.isIdle).toBe(true);
		},
	);

	it("queues custom messages with deliverAs steer while streaming", async () => {
		const waiting = await createWaitingHarness();
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
		harnesses.push(harness);
		let sawCustomMessage = false;

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			(context) => {
				sawCustomMessage = context.messages.some(
					(message) =>
						message.role === "user" &&
						typeof message.content !== "string" &&
						message.content.some((part) => part.type === "text" && part.text === "steer custom"),
				);
				return fauxAssistantMessage("done");
			},
		]);

		await waitForToolStart;
		await harness.session.sendCustomMessage(
			{ customType: "queue-test", content: "steer custom", display: true, details: { value: 1 } },
			{ deliverAs: "steer" },
		);
		releaseToolExecution();
		await promptPromise;

		expect(sawCustomMessage).toBe(true);
		expect(
			harness.session.messages.some((message) => message.role === "custom" && message.customType === "queue-test"),
		).toBe(true);
	});

	it("queues custom messages with deliverAs followUp while streaming", async () => {
		const waiting = await createWaitingHarness();
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
		harnesses.push(harness);
		let sawCustomMessage = false;

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("original turn complete"),
			(context) => {
				sawCustomMessage = context.messages.some(
					(message) =>
						message.role === "user" &&
						typeof message.content !== "string" &&
						message.content.some((part) => part.type === "text" && part.text === "follow-up custom"),
				);
				return fauxAssistantMessage("done");
			},
		]);

		await waitForToolStart;
		await harness.session.sendCustomMessage(
			{ customType: "queue-test", content: "follow-up custom", display: true, details: { value: 1 } },
			{ deliverAs: "followUp" },
		);
		releaseToolExecution();
		await promptPromise;

		expect(sawCustomMessage).toBe(true);
		expect(
			harness.session.messages.some((message) => message.role === "custom" && message.customType === "queue-test"),
		).toBe(true);
	});

	it("keeps extension messages queued when the user takes queued messages back to edit them", async () => {
		const { harness, releaseToolExecution, promptPromise, waitForToolStart } = await createWaitingHarness();
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
			fauxAssistantMessage("handled"),
		]);
		await waitForToolStart;
		await harness.session.followUp("typed by the user");
		await harness.session.sendCustomMessage(
			{ customType: "notice", content: "child done", display: true },
			{ deliverAs: "followUp", triggerTurn: true },
		);

		const editor = { getText: () => "", setText: vi.fn() };
		const ui = Object.assign(Object.create(InteractiveMode.prototype), {
			runtimeHost: { session: harness.session },
			compactionQueuedMessages: [],
			updatePendingMessagesDisplay: vi.fn(),
			editor,
			showStatus: vi.fn(),
		});
		Reflect.get(InteractiveMode.prototype, "handleDequeue").call(ui);
		expect(editor.setText).toHaveBeenCalledWith("typed by the user");
		releaseToolExecution();
		await promptPromise;

		expect(getUserTexts(harness)).toEqual(["start"]);
		expect(harness.session.messages.filter((message) => message.role === "custom")).toHaveLength(1);
		expect(getAssistantTexts(harness)).toContain("handled");
	});

	it("gives the images of queued messages back to the editor as files", async () => {
		const waiting = await createWaitingHarness();
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await waitForToolStart;
		const image = { type: "image" as const, data: TINY_PNG_BASE64, mimeType: "image/png" };
		await harness.session.steer("caption", [image]);
		await harness.session.followUp("", [image]);

		const editor = { getText: () => "", setText: vi.fn<(text: string) => void>() };
		const ui = Object.assign(Object.create(InteractiveMode.prototype), {
			runtimeHost: { session: harness.session },
			compactionQueuedMessages: [],
			updatePendingMessagesDisplay: vi.fn(),
			editor,
			showStatus: vi.fn(),
		});
		Reflect.get(InteractiveMode.prototype, "handleDequeue").call(ui);
		releaseToolExecution();
		await promptPromise;

		const [caption, ...paths] = editor.setText.mock.calls[0]![0].split(/\n+/);
		expect(caption).toBe("caption");
		expect(paths.map((path) => readFileSync(path).toString("base64"))).toEqual([TINY_PNG_BASE64, TINY_PNG_BASE64]);
		removePastedImages();
		expect(getUserTexts(harness)).toEqual(["start"]);
	});

	it("injects nextTurn custom messages into the next prompt", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		let sawCustomMessage = false;

		await harness.session.sendCustomMessage(
			{ customType: "next-turn", content: "carry this", display: true, details: {} },
			{ deliverAs: "nextTurn" },
		);

		harness.setResponses([
			(context) => {
				sawCustomMessage = context.messages.some(
					(message) =>
						message.role === "user" &&
						typeof message.content !== "string" &&
						message.content.some((part) => part.type === "text" && part.text === "carry this"),
				);
				return fauxAssistantMessage("done");
			},
		]);

		await harness.session.prompt("normal prompt");

		expect(sawCustomMessage).toBe(true);
		expect(harness.session.messages.map((message) => message.role)).toEqual([
			"system",
			"user",
			"custom",
			"assistant",
		]);
	});

	it("updates pendingMessageCount and removes queued text before message_start is emitted", async () => {
		const waiting = await createWaitingHarness();
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
		harnesses.push(harness);
		const countsAtQueuedMessageStart: number[] = [];

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);

		harness.session.subscribe((event) => {
			if (
				event.type === "message_start" &&
				event.message.role === "user" &&
				getMessageText(event.message) === "queued"
			) {
				countsAtQueuedMessageStart.push(harness.session.pendingMessageCount);
			}
		});

		await waitForToolStart;
		await harness.session.steer("queued");
		expect(harness.session.pendingMessageCount).toBe(1);
		releaseToolExecution();
		await promptPromise;

		expect(countsAtQueuedMessageStart).toEqual([0]);
		expect(harness.session.pendingMessageCount).toBe(0);
	});

	it("removes an image-only steering message after delivery", async () => {
		const waiting = await createWaitingHarness();
		const { harness, waitForToolStart, promptPromise, releaseToolExecution } = waiting;
		harnesses.push(harness);
		let sawImage = false;

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			(context) => {
				const user = [...context.messages].reverse().find((message) => message.role === "user");
				sawImage =
					user?.role === "user" &&
					typeof user.content !== "string" &&
					user.content.some((part) => part.type === "image");
				return fauxAssistantMessage("done");
			},
		]);

		await waitForToolStart;
		await harness.session.steer("", [{ type: "image", mimeType: "image/png", data: TINY_PNG_BASE64 }]);
		expect(harness.session.pendingMessageCount).toBe(1);
		releaseToolExecution();
		await promptPromise;

		expect(sawImage).toBe(true);
		expect(harness.session.agent.hasQueuedMessages()).toBe(false);
		expect(harness.session.pendingMessageCount).toBe(0);
	});

	it("throws when queueing an extension command with steer", async () => {
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.registerCommand("testcmd", {
						description: "Test command",
						handler: async () => {},
					});
				},
			],
		});
		harnesses.push(harness);

		await expect(harness.session.steer("/testcmd queued")).rejects.toThrow(
			'Extension command "/testcmd" cannot be queued. Use prompt() or execute the command when not streaming.',
		);
	});

	it("throws when queueing an extension command with followUp", async () => {
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.registerCommand("testcmd", {
						description: "Test command",
						handler: async () => {},
					});
				},
			],
		});
		harnesses.push(harness);

		await expect(harness.session.followUp("/testcmd queued")).rejects.toThrow(
			'Extension command "/testcmd" cannot be queued. Use prompt() or execute the command when not streaming.',
		);
	});

	it("delivers follow-ups queued during agent_end", async () => {
		let sent = false;
		const harness = await createHarness({
			extensionFactories: [
				(pi: ExtensionAPI) => {
					pi.on("agent_end", async () => {
						if (sent) return;
						sent = true;
						pi.sendUserMessage("conflict report", { deliverAs: "followUp" });
					});
				},
			],
		});
		harnesses.push(harness);

		harness.setResponses([fauxAssistantMessage("reply"), fauxAssistantMessage("follow-up reply")]);

		await harness.session.prompt("hello");
		await harness.session.agent.waitForIdle();

		expect(getUserTexts(harness)).toEqual(["hello", "conflict report"]);
	});

	it.each(["prompt", "followUp"] as const)(
		"does not give input that was cancelled while its handlers ran to a later run (%s)",
		async (method) => {
			const inputStarted = Promise.withResolvers<void>();
			const releaseInput = Promise.withResolvers<void>();
			const runStarted = Promise.withResolvers<void>();
			const releaseRun = Promise.withResolvers<void>();
			const harness = await createHarness({
				extensionFactories: [
					(pi) => {
						pi.on("input", async (event) => {
							if (event.text !== "cancelled") return;
							inputStarted.resolve();
							await releaseInput.promise;
						});
						pi.on("before_agent_start", async () => {
							runStarted.resolve();
							await releaseRun.promise;
						});
					},
				],
			});
			harnesses.push(harness);
			harness.setResponses([fauxAssistantMessage("answer")]);
			const { session } = harness;

			const dispositions: string[] = [];
			const cancelled =
				method === "prompt"
					? session.prompt("cancelled", {
							streamingBehavior: "followUp",
							preflightResult: (disposition) => dispositions.push(disposition),
						})
					: session.followUp("cancelled").then((disposition) => dispositions.push(disposition));
			await inputStarted.promise;
			await session.abort();
			const next = session.prompt("new");
			await runStarted.promise;
			releaseInput.resolve();
			await cancelled;
			releaseRun.resolve();
			await next;

			expect(dispositions).toEqual(["handled"]);
			expect(getUserTexts(harness)).toEqual(["new"]);
			expect(session.pendingMessageCount).toBe(0);
		},
	);

	it("lists a queued message until it is delivered when it repeats the prompt", async () => {
		const requested = Promise.withResolvers<void>();
		const answer = Promise.withResolvers<void>();
		const harness = await createHarness();
		harnesses.push(harness);
		const { session } = harness;
		harness.setResponses([
			async () => {
				requested.resolve();
				await answer.promise;
				return fauxAssistantMessage("one");
			},
			fauxAssistantMessage("two"),
		]);

		// Queued after the run began, before the prompt itself is delivered.
		const run = session.prompt("review", { preflightResult: () => void session.followUp("review") });
		await requested.promise;
		expect(session.getFollowUpMessages()).toEqual(["review"]);
		answer.resolve();
		await run;

		expect(session.pendingMessageCount).toBe(0);
		expect(getUserTexts(harness)).toEqual(["review", "review"]);
	});

	it("gives an image back with its own message when others have the same text", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		const { session } = harness;
		await session.steer("look");
		await session.followUp("look");
		await session.followUp("look", [{ type: "image", mimeType: "image/png", data: TINY_PNG_BASE64 }]);

		expect(session.clearQueue({ describeImage: () => "image.png" })).toEqual({
			steering: ["look"],
			followUp: ["look", "look\nimage.png"],
		});
	});

	it("keeps a message whose handlers were running when a compaction began", async () => {
		const inputStarted = Promise.withResolvers<void>();
		const releaseInput = Promise.withResolvers<void>();
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("input", async (event) => {
						if (event.text !== "later") return;
						inputStarted.resolve();
						await releaseInput.promise;
					});
				},
			],
		});
		harnesses.push(harness);
		const { session } = harness;

		const queued = session.followUp("later");
		await inputStarted.promise;
		// (Nothing to compact yet: it ends with an error after it stopped the session.)
		await expect(session.compact()).rejects.toThrow();
		releaseInput.resolve();

		expect(await queued).toBe("queued");
		expect(session.getFollowUpMessages()).toEqual(["later"]);
	});

	it("queues input that was sent just before an abort, while the run ends", async () => {
		const { harness, promptPromise, releaseToolExecution, waitForToolStart } = await createWaitingHarness();
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" })]);
		await waitForToolStart;

		const queued = harness.session.followUp("later");
		const aborted = harness.session.abort();
		expect(await queued).toBe("queued");
		releaseToolExecution();
		await Promise.all([aborted, promptPromise]);

		expect(harness.session.getFollowUpMessages()).toEqual(["later"]);
	});
});
