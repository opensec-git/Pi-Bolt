import { type ClientIdentity, PI_ATTRIBUTION } from "@earendil-works/pi-ai";
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	getCurrentSystemMessage,
	getModel,
	toToolDeclaration,
	type UserMessage,
} from "@earendil-works/pi-ai/compat";
import { num, obj, str } from "@earendil-works/pi-schema";
import { describe, expect, it } from "vitest";
import {
	Agent,
	type AgentEvent,
	type AgentTool,
	type AgentToolUpdateCallback,
	type StreamFn,
	setDefaultStreamFn,
} from "../src/index.ts";

function createUserMessage(text: string): UserMessage {
	return { role: "user", content: text, timestamp: Date.now() };
}

function createAssistantMessage(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-responses",
		provider: "openai",
		model: "mock",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

type ToolCallContent = Extract<AssistantMessage["content"][number], { type: "toolCall" }>;

function createTool(name: string): AgentTool {
	return {
		name,
		label: name,
		description: `${name} tool`,
		parameters: obj({}),
		execute: async () => ({ content: [{ type: "text", text: name }], details: {} }),
	};
}

function createAssistantToolUseMessage(content: ToolCallContent[]): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-responses",
		provider: "openai",
		model: "mock",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse",
		timestamp: Date.now(),
	};
}

const unusedStreamFunction: StreamFn = () => {
	throw new Error("Unexpected stream call");
};

function createDeferred(): {
	promise: Promise<void>;
	resolve: () => void;
} {
	let resolve = () => {};
	const promise = new Promise<void>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

describe("Agent", () => {
	it("keeps the messages it was given when the caller uses its array again", async () => {
		const requests: unknown[][] = [];
		const agent = new Agent({
			streamFn: (_model, context) => {
				requests.push(context.messages.map((message) => message.content));
				const stream = createAssistantMessageEventStream();
				stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
				return stream;
			},
		});
		const batch = [createUserMessage("submitted")];

		const run = agent.prompt(batch);
		batch[0] = createUserMessage("next draft");
		await run;

		expect(requests).toEqual([["submitted"]]);
		expect(agent.state.messages[0]).toMatchObject({ content: "submitted" });
	});

	it("names the model a failed request went to", async () => {
		const selected = getModel("openai", "gpt-4o");
		const routed = getModel("anthropic", "claude-sonnet-4-6");
		let redirect = true;
		const agent = new Agent({
			initialState: { model: selected },
			prepareRequest: () => {
				if (!redirect) throw new Error("not prepared");
				return { model: routed };
			},
			streamFn: () => {
				throw new Error("connection failed");
			},
		});

		await agent.prompt("one");
		expect(agent.state.messages.at(-1)).toMatchObject({
			errorMessage: "connection failed",
			api: routed.api,
			provider: routed.provider,
			model: routed.id,
		});

		// No request was made: the selected model.
		redirect = false;
		await agent.prompt("two");
		expect(agent.state.messages.at(-1)).toMatchObject({ errorMessage: "not prepared", model: selected.id });
	});

	it("runs queued messages after a transcript that ends with a user message", async () => {
		const requests: unknown[][] = [];
		const agent = new Agent({
			initialState: { messages: [createUserMessage("unanswered")] },
			streamFn: (_model, context) => {
				requests.push(context.messages.filter((m) => m.role === "user").map((message) => message.content));
				const stream = createAssistantMessageEventStream();
				stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
				return stream;
			},
		});

		expect(await agent.runQueuedMessages()).toBe(false);
		agent.followUp(createUserMessage("queued"));
		expect(await agent.runQueuedMessages()).toBe(true);

		expect(requests).toEqual([["unanswered", "queued"]]);
		expect(agent.hasQueuedMessages()).toBe(false);
	});

	it("uses the configured default when a legacy caller omits streamFn", async () => {
		let calls = 0;
		setDefaultStreamFn(() => {
			calls++;
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() => {
				const message = createAssistantMessage("fallback");
				stream.push({ type: "done", reason: "stop", message });
			});
			return stream;
		});

		try {
			const agent = Reflect.construct(Agent, [{}]) as Agent;
			await agent.prompt("Hello");
			expect(calls).toBe(1);
		} finally {
			setDefaultStreamFn(undefined);
		}
	});

	it("should create an agent instance with default state", () => {
		const agent = new Agent({ streamFn: unusedStreamFunction });

		expect(agent.state).toBeDefined();
		expect(agent.state.model).toBeDefined();
		expect(agent.state.thinkingLevel).toBe("off");
		expect(agent.state.tools).toEqual([]);
		expect(agent.state.messages).toEqual([]);
		expect(agent.state.isStreaming).toBe(false);
		expect(agent.state.streamingMessage).toBe(undefined);
		expect(agent.state.pendingToolCalls).toEqual(new Set());
		expect(agent.state.errorMessage).toBeUndefined();
	});

	it("should create an agent instance with custom initial state", () => {
		const customModel = getModel("openai", "gpt-4o-mini");
		const agent = new Agent({
			streamFn: unusedStreamFunction,
			initialState: {
				systemPrompt: "You are a helpful assistant.",
				model: customModel,
				thinkingLevel: "low",
			},
		});

		expect(agent.state.messages).toEqual([{ role: "system", content: "You are a helpful assistant.", timestamp: 0 }]);
		expect(agent.state.model).toBe(customModel);
		expect(agent.state.thinkingLevel).toBe("low");
	});

	it("converts initial prompt and tools into transcript state", () => {
		const tool: AgentTool = {
			name: "echo",
			label: "Echo",
			description: "Echo input",
			parameters: obj({}),
			execute: async () => ({ content: [{ type: "text", text: "echo" }], details: {} }),
		};
		const agent = new Agent({
			initialState: { systemPrompt: "You are helpful.", tools: [tool] },
			streamFn: unusedStreamFunction,
		});

		const initial = agent.state.messages[0];
		expect(initial?.role).toBe("system");
		if (initial?.role !== "system") throw new Error("expected initial system message");
		expect(initial.content).toBe("You are helpful.");
		expect(initial.toolsAdded?.map((value) => value.name)).toEqual(["echo"]);
	});

	it("declares tool loadout changes to the model before the next request", async () => {
		const first = createTool("first");
		const second = createTool("second");
		const requests: string[][] = [];
		const agent = new Agent({
			initialState: { systemPrompt: "You are helpful.", tools: [first] },
			streamFn: (_model, context) => {
				requests.push(
					context.messages.flatMap((message) =>
						message.role === "system"
							? [
									`+${(message.toolsAdded ?? []).map((tool) => tool.name).join(",")}`,
									`-${(message.toolsRemoved ?? []).map((tool) => tool.name).join(",")}`,
								]
							: [],
					),
				);
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("done") });
				});
				return stream;
			},
		});

		await agent.prompt("one");
		agent.state.tools = [second];
		await agent.prompt("two");
		await agent.prompt("three");

		expect(requests).toEqual([
			["+first", "-"],
			["+first", "-", "+second", "-first"],
			["+first", "-", "+second", "-first"],
		]);
		const update = agent.state.messages.find((message) => message.role === "system" && message.toolsRemoved);
		expect(update).toEqual({
			role: "system",
			content: "",
			toolsAdded: [{ name: "second", description: "second tool", parameters: obj({}) }],
			toolsRemoved: [{ name: "first" }],
			timestamp: expect.any(Number),
		});
		const initial = agent.state.messages[0];
		if (initial?.role !== "system") throw new Error("expected initial system message");
		expect(initial.toolsAdded?.[0]).not.toHaveProperty("execute");
	});

	it("declares a tool again when a declared field of the same tool object changes", async () => {
		const tool = createTool("echo");
		const declarations: string[] = [];
		const agent = new Agent({
			initialState: { systemPrompt: "You are helpful.", tools: [tool] },
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("done") });
				});
				return stream;
			},
		});
		const record = () => {
			declarations.push(
				agent.state.messages
					.filter((message) => message.role === "system")
					.map(
						(message) =>
							`+${(message.toolsAdded ?? []).map((added) => `${added.name}:${added.description}:${JSON.stringify(added.parameters)}`).join(",")}` +
							` -${(message.toolsRemoved ?? []).map((removed) => removed.name).join(",")}`,
					)
					.join(" | "),
			);
		};

		await agent.prompt("unchanged");
		record();
		await agent.prompt("unchanged again");
		record();
		tool.description = "changed in place";
		await agent.prompt("description");
		record();
		tool.parameters = obj({});
		await agent.prompt("equal parameters in a new object");
		record();
		tool.parameters = obj({ value: str() });
		await agent.prompt("different parameters");
		record();
		(tool.parameters as { properties: Record<string, unknown> }).properties.extra = num();
		await agent.prompt("parameters changed in place");
		record();

		const initial = '+echo:echo tool:{"type":"object","properties":{},"additionalProperties":false} -';
		const described = '+echo:changed in place:{"type":"object","properties":{},"additionalProperties":false} -echo';
		const reshaped =
			'+echo:changed in place:{"type":"object","properties":{"value":{"type":"string"}},"required":["value"],"additionalProperties":false} -echo';
		const extended =
			'+echo:changed in place:{"type":"object","properties":{"value":{"type":"string"},"extra":{"type":"number"}},"required":["value"],"additionalProperties":false} -echo';
		expect(declarations).toEqual([
			initial,
			initial,
			`${initial} | ${described}`,
			`${initial} | ${described}`,
			`${initial} | ${described} | ${reshaped}`,
			`${initial} | ${described} | ${reshaped} | ${extended}`,
		]);
	});

	it("declares a tool again when its constrained sampling is set or cleared", async () => {
		const tool = createTool("echo");
		const agent = new Agent({
			initialState: { systemPrompt: "You are helpful.", tools: [tool] },
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("done") });
				});
				return stream;
			},
		});
		const declared = () =>
			agent.state.messages
				.filter((message) => message.role === "system")
				.map((message) =>
					(message.toolsAdded ?? []).map((added) => JSON.stringify(added.constrainedSampling ?? null)).join(","),
				);

		await agent.prompt("absent");
		await agent.prompt("absent again");
		expect(declared()).toEqual(["null"]);
		tool.constrainedSampling = { type: "json_schema", strict: "prefer" };
		await agent.prompt("set");
		await agent.prompt("set again");
		expect(declared()).toEqual(["null", '{"type":"json_schema","strict":"prefer"}']);
		tool.constrainedSampling = undefined;
		await agent.prompt("cleared");
		expect(declared()).toEqual(["null", '{"type":"json_schema","strict":"prefer"}', "null"]);
	});

	it("merges tool changes into a pending system message", async () => {
		const tool: AgentTool = {
			name: "echo",
			label: "Echo",
			description: "Echo input",
			parameters: obj({}),
			execute: async () => ({ content: [{ type: "text", text: "echo" }], details: {} }),
		};
		const agent = new Agent({
			initialState: { systemPrompt: "You are helpful." },
			streamFn: (_model, context) => {
				expect(context.messages.filter((message) => message.role === "system")).toHaveLength(2);
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("done") });
				});
				return stream;
			},
		});

		agent.state.tools = [tool];
		await agent.prompt([
			{ role: "system", content: "", sections: { skills: "<skills>x</skills>" }, timestamp: 1 },
			{ role: "user", content: "hi", timestamp: 2 },
		]);

		expect(agent.state.messages[1]).toEqual({
			role: "system",
			content: "",
			sections: { skills: "<skills>x</skills>" },
			toolsAdded: [{ name: "echo", description: "Echo input", parameters: obj({}) }],
			timestamp: 1,
		});
	});

	it("rewrites pending tool declarations to match the executable set", async () => {
		const agent = new Agent({
			initialState: { systemPrompt: "You are helpful.", tools: [createTool("first")] },
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("done") });
				});
				return stream;
			},
		});

		// The pending message claims to add `second` and remove `first`, but the executable
		// set still has `first` and lacks `second`: the executable set wins.
		await agent.prompt([
			{
				role: "system",
				content: "",
				sections: { note: "<note>x</note>" },
				toolsAdded: [toToolDeclaration(createTool("second"))],
				toolsRemoved: [{ name: "first" }],
				timestamp: 1,
			},
			{ role: "user", content: "hi", timestamp: 2 },
		]);

		expect(agent.state.messages[1]).toEqual({
			role: "system",
			content: "",
			sections: { note: "<note>x</note>" },
			timestamp: 1,
		});
		expect(getCurrentSystemMessage(agent.state.messages)?.toolsAdded?.map((tool) => tool.name)).toEqual(["first"]);
	});

	it("restores the transcript baseline when reset", () => {
		const tool: AgentTool = {
			name: "echo",
			label: "Echo",
			description: "Echo input",
			parameters: obj({}),
			execute: async () => ({ content: [{ type: "text", text: "echo" }], details: {} }),
		};
		const agent = new Agent({
			initialState: {
				systemPrompt: "You are helpful.",
				tools: [tool],
				messages: [{ role: "user", content: "old", timestamp: 1 }],
			},
			streamFn: unusedStreamFunction,
		});

		agent.reset();

		expect(agent.state.messages).toHaveLength(1);
		const initial = agent.state.messages[0];
		expect(initial?.role).toBe("system");
		if (initial?.role !== "system") throw new Error("expected initial system message");
		expect(initial.content).toBe("You are helpful.");
		expect(initial.toolsAdded?.map((value) => value.name)).toEqual(["echo"]);
	});

	it("should subscribe to events", () => {
		const agent = new Agent({ streamFn: unusedStreamFunction });

		let eventCount = 0;
		const unsubscribe = agent.subscribe((_event) => {
			eventCount++;
		});

		// No initial event on subscribe
		expect(eventCount).toBe(0);

		// State mutators don't emit events
		agent.state.thinkingLevel = "low";
		expect(eventCount).toBe(0);
		expect(agent.state.thinkingLevel).toBe("low");

		// Unsubscribe should work
		unsubscribe();
		agent.state.thinkingLevel = "high";
		expect(eventCount).toBe(0); // Should not increase
	});

	it("emits full lifecycle events for thrown run failures", async () => {
		const agent = new Agent({
			streamFn: () => {
				throw new Error("provider exploded");
			},
		});
		const events: string[] = [];
		agent.subscribe((event) => {
			events.push(event.type);
		});

		await agent.prompt("hello");

		expect(events).toEqual([
			"agent_start",
			"turn_start",
			"message_start",
			"message_end",
			"message_start",
			"message_end",
			"turn_end",
			"agent_end",
		]);
		const lastMessage = agent.state.messages[agent.state.messages.length - 1];
		expect(lastMessage?.role).toBe("assistant");
		if (lastMessage?.role !== "assistant") throw new Error("Expected assistant message");
		expect(lastMessage.stopReason).toBe("error");
		expect(lastMessage.errorMessage).toBe("provider exploded");
		expect(agent.state.errorMessage).toBe("provider exploded");
	});

	it.each(["sync", "async"])("keeps agent_end final when a listener fails (%s)", async (mode) => {
		const agent = new Agent({
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
				return stream;
			},
		});
		const events: string[] = [];
		const listeners: string[] = [];
		agent.subscribe((event) => {
			events.push(event.type);
			if (event.type !== "agent_end") return;
			listeners.push("first");
			const error = new Error("final listener failed");
			if (mode === "async") return Promise.reject(error);
			throw error;
		});
		agent.subscribe(async (event) => {
			if (event.type === "agent_end") listeners.push("second");
		});

		await expect(agent.prompt("hello")).rejects.toThrow("final listener failed");
		await agent.waitForIdle();
		expect(listeners).toEqual(["first", "second"]);
		expect(events.indexOf("agent_end")).toBe(events.length - 1);
		expect(agent.state.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
		expect(agent.state.messages.at(-1)).toMatchObject({ stopReason: "stop" });
		expect(agent.state.isStreaming).toBe(false);
	});

	it("should await async subscribers before prompt resolves", async () => {
		const barrier = createDeferred();
		const agent = new Agent({
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
				});
				return stream;
			},
		});

		let listenerFinished = false;
		agent.subscribe(async (event) => {
			if (event.type === "agent_end") {
				await barrier.promise;
				listenerFinished = true;
			}
		});

		let promptResolved = false;
		const promptPromise = agent.prompt("hello").then(() => {
			promptResolved = true;
		});

		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(promptResolved).toBe(false);
		expect(listenerFinished).toBe(false);
		expect(agent.state.isStreaming).toBe(true);

		barrier.resolve();
		await promptPromise;

		expect(listenerFinished).toBe(true);
		expect(promptResolved).toBe(true);
		expect(agent.state.isStreaming).toBe(false);
	});

	it("waitForIdle should wait for async subscribers", async () => {
		const barrier = createDeferred();
		const agent = new Agent({
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
				});
				return stream;
			},
		});

		agent.subscribe(async (event) => {
			if (event.type === "message_end" && event.message.role === "assistant") {
				await barrier.promise;
			}
		});

		const promptPromise = agent.prompt("hello");
		let idleResolved = false;
		const idlePromise = agent.waitForIdle().then(() => {
			idleResolved = true;
		});

		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(idleResolved).toBe(false);
		expect(agent.state.isStreaming).toBe(true);

		barrier.resolve();
		await Promise.all([promptPromise, idlePromise]);

		expect(idleResolved).toBe(true);
		expect(agent.state.isStreaming).toBe(false);
	});

	it("calls listeners in order, holding later listeners until an earlier one's promise settles", async () => {
		const streamedText = ["a", "b", "c"];
		const agent = new Agent({
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					let text = "";
					stream.push({ type: "start", partial: createAssistantMessage("") });
					for (const delta of streamedText) {
						text += delta;
						stream.push({ type: "text_delta", contentIndex: 0, delta, partial: createAssistantMessage(text) });
					}
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage(text) });
				});
				return stream;
			},
		});

		const calls: string[] = [];
		const gate = createDeferred();
		agent.subscribe((event) => {
			if (event.type === "message_update") calls.push(`sync:${event.assistantMessageEvent.type}`);
		});
		agent.subscribe((event) => {
			if (event.type !== "message_update" || event.assistantMessageEvent.type !== "text_delta") return;
			calls.push(`async:${event.assistantMessageEvent.delta}`);
			if (event.assistantMessageEvent.delta === "b") return gate.promise;
		});
		agent.subscribe((event) => {
			if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
				calls.push(`last:${event.assistantMessageEvent.delta}`);
			}
		});

		const promptPromise = agent.prompt("hello");
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(calls).toEqual(["sync:text_delta", "async:a", "last:a", "sync:text_delta", "async:b"]);

		gate.resolve();
		await promptPromise;
		expect(calls).toEqual([
			"sync:text_delta",
			"async:a",
			"last:a",
			"sync:text_delta",
			"async:b",
			"last:b",
			"sync:text_delta",
			"async:c",
			"last:c",
		]);
	});

	it("calls a listener that an earlier listener subscribes for the same event", async () => {
		const agent = new Agent({
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
				});
				return stream;
			},
		});
		const seen: string[] = [];
		agent.subscribe((event) => {
			if (event.type === "agent_start") {
				agent.subscribe((later) => {
					seen.push(later.type);
				});
			}
		});

		await agent.prompt("hello");
		expect(seen[0]).toBe("agent_start");
		expect(seen.at(-1)).toBe("agent_end");
	});

	it("ends the run with an error when a synchronous listener throws, as when an async one rejects", async () => {
		for (const failing of [
			() => {
				throw new Error("listener failed");
			},
			async () => {
				throw new Error("listener failed");
			},
		]) {
			const agent = new Agent({
				streamFn: () => {
					const stream = createAssistantMessageEventStream();
					queueMicrotask(() => {
						stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
					});
					return stream;
				},
			});
			const events: string[] = [];
			let thrown = false;
			agent.subscribe((event) => {
				events.push(event.type);
				if (event.type === "turn_start" && !thrown) {
					thrown = true;
					return failing();
				}
			});

			await agent.prompt("hello");
			const lastMessage = agent.state.messages.at(-1);
			if (lastMessage?.role !== "assistant") throw new Error("Expected assistant message");
			expect(lastMessage.stopReason).toBe("error");
			expect(lastMessage.errorMessage).toBe("listener failed");
			expect(events).toEqual(["agent_start", "turn_start", "message_start", "message_end", "turn_end", "agent_end"]);
		}
	});

	it.each(["agent_start", "turn_start", "turn_end"] as const)(
		"keeps turn boundaries paired for every listener when one fails on %s",
		async (phase) => {
			const agent = new Agent({
				streamFn: () => {
					const stream = createAssistantMessageEventStream();
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
					return stream;
				},
			});
			const events: string[] = [];
			let failed = false;
			agent.subscribe((event) => {
				if (event.type === phase && !failed) {
					failed = true;
					throw new Error("boundary failed");
				}
			});
			agent.subscribe((event) => {
				if (event.type !== "message_start" && event.type !== "message_end") events.push(event.type);
			});
			await agent.prompt("hello");
			const turn = ["turn_start", "turn_end"];
			expect(events).toEqual(["agent_start", ...turn, ...(phase === "turn_end" ? turn : []), "agent_end"]);
			expect(agent.state.errorMessage).toBe("boundary failed");
		},
	);

	it("finishes the turn if a listener also fails on the error response", async () => {
		const agent = new Agent({ streamFn: unusedStreamFunction });
		const events: string[] = [];
		agent.subscribe((event) => {
			if (event.type === "message_end") throw new Error("cannot save");
		});
		agent.subscribe((event) => {
			events.push(event.type);
		});
		await expect(agent.prompt("hello")).rejects.toThrow("cannot save");
		expect(events.slice(-2)).toEqual(["turn_end", "agent_end"]);
		expect(agent.state.isStreaming).toBe(false);
	});

	it("keeps the reply a provider gives to the cancel out of a run whose listener failed", async () => {
		const agent = new Agent({
			streamFn: (_model, _context, options) => {
				const stream = createAssistantMessageEventStream();
				const partial = createAssistantMessage("part");
				options?.signal?.addEventListener("abort", () => {
					stream.push({ type: "error", reason: "aborted", error: { ...partial, stopReason: "aborted" } });
				});
				queueMicrotask(() => {
					stream.push({ type: "start", partial });
					stream.push({ type: "text_start", contentIndex: 0, partial });
					// (Later, when the loop waits for it: it is delivered from inside push().)
					setImmediate(() => stream.push({ type: "text_delta", contentIndex: 0, delta: "part", partial }));
				});
				return stream;
			},
		});
		agent.subscribe((event) => {
			if (event.type !== "message_update" || event.assistantMessageEvent.type !== "text_delta") return;
			throw new Error("listener failed");
		});
		await agent.prompt("hello");
		const replies = agent.state.messages.filter((message) => message.role === "assistant");
		expect(replies.map((message) => message.errorMessage)).toEqual(["listener failed"]);
	});

	it("ends a run whose listener failed only after its other parallel tools", async () => {
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const slow: AgentTool = {
			...createTool("slow"),
			execute: async () => {
				await gate;
				return { content: [{ type: "text", text: "slow" }], details: {} };
			},
		};
		const agent = new Agent({
			initialState: { tools: [createTool("fast"), slow] },
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					const message = createAssistantToolUseMessage([
						{ type: "toolCall", id: "call-fast", name: "fast", arguments: {} },
						{ type: "toolCall", id: "call-slow", name: "slow", arguments: {} },
					]);
					stream.push({ type: "done", reason: "toolUse", message });
				});
				return stream;
			},
		});
		const events: string[] = [];
		agent.subscribe((event) => {
			events.push(event.type === "tool_execution_end" ? `${event.type}:${event.toolCallId}` : event.type);
			if (event.type === "tool_execution_end" && event.toolCallId === "call-fast") {
				setImmediate(release);
				throw new Error("listener failed");
			}
		});

		await agent.prompt("hello");
		await gate;
		await new Promise((resolve) => setImmediate(resolve));
		expect(events).toContain("tool_execution_end:call-slow");
		expect(events.at(-1)).toBe("agent_end");
		expect(agent.state.errorMessage).toBe("listener failed");
	});

	it("lists a tool call as pending until the last call of its ID has ended", async () => {
		const gate = createDeferred();
		const slow: AgentTool = {
			...createTool("slow"),
			execute: async () => {
				await gate.promise;
				return { content: [{ type: "text", text: "slow" }], details: {} };
			},
		};
		const agent = new Agent({
			initialState: { tools: [createTool("fast"), slow] },
			finishTurn: () => ({ action: "end" }),
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				const message = createAssistantToolUseMessage([
					{ type: "toolCall", id: "call-1", name: "fast", arguments: {} },
					{ type: "toolCall", id: "call-1", name: "slow", arguments: {} },
				]);
				stream.push({ type: "done", reason: "toolUse", message });
				return stream;
			},
		});
		const pending: [string, boolean][] = [];
		agent.subscribe((event) => {
			if (event.type !== "tool_execution_end") return;
			pending.push([event.toolName, agent.state.pendingToolCalls.has("call-1")]);
			gate.resolve();
		});

		await agent.prompt("hello");
		expect(pending).toEqual([
			["fast", true],
			["slow", false],
		]);
	});

	it.each([
		["a synchronous listener", false, false],
		["an async listener", true, false],
		["a listener after the user's cancel", false, true],
	])("cancels the other parallel tools at once when %s fails", async (_name, isAsync, userCancels) => {
		const endless: AgentTool = {
			...createTool("endless"),
			execute: (_id, _args, signal) =>
				new Promise((_resolve, reject) => {
					const stop = () => reject(new Error("tool cancelled"));
					if (signal?.aborted) stop();
					else signal?.addEventListener("abort", stop, { once: true });
				}),
		};
		const agent = new Agent({
			initialState: { tools: [createTool("fast"), endless] },
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					const message = createAssistantToolUseMessage([
						{ type: "toolCall", id: "call-fast", name: "fast", arguments: {} },
						{ type: "toolCall", id: "call-endless", name: "endless", arguments: {} },
					]);
					stream.push({ type: "done", reason: "toolUse", message });
				});
				return stream;
			},
		});
		const ended: string[] = [];
		agent.subscribe((event) => {
			if (event.type !== "tool_execution_end") return;
			ended.push(event.toolCallId);
			if (event.toolCallId !== "call-fast") return;
			if (userCancels) agent.abort();
			if (isAsync) return Promise.resolve().then(() => Promise.reject(new Error("listener failed")));
			throw new Error("listener failed");
		});

		await agent.prompt("hello");
		expect(ended).toEqual(["call-fast", "call-endless"]);
		expect(agent.state.messages.at(-1)).toMatchObject({
			stopReason: userCancels ? "aborted" : "error",
			errorMessage: "listener failed",
		});
	});

	it("goes on when a listener fails on a tool's progress update", async () => {
		const tool: AgentTool = {
			...createTool("progress"),
			execute: async (_id, _args, signal, onUpdate) => {
				onUpdate?.({ content: [{ type: "text", text: "half" }], details: {} });
				return { content: [{ type: "text", text: String(signal?.aborted) }], details: {} };
			},
		};
		let requests = 0;
		const agent = new Agent({
			initialState: { tools: [tool] },
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				const first = requests++ === 0;
				queueMicrotask(() => {
					const message = first
						? createAssistantToolUseMessage([{ type: "toolCall", id: "call", name: "progress", arguments: {} }])
						: createAssistantMessage("done");
					stream.push({ type: "done", reason: first ? "toolUse" : "stop", message });
				});
				return stream;
			},
		});
		agent.subscribe((event) => {
			if (event.type === "tool_execution_update") throw new Error("listener failed");
		});

		await agent.prompt("hello");
		expect(requests).toBe(2);
		expect(agent.state.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "stop" });
		expect(agent.state.messages.find((message) => message.role === "toolResult")).toMatchObject({
			content: [{ type: "text", text: "false" }],
		});
	});

	it("cancels the request of a run that ends because a listener failed", async () => {
		let requestSignal: AbortSignal | undefined;
		const agent = new Agent({
			streamFn: (_model, _context, options) => {
				requestSignal = options?.signal;
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					// The reply starts and goes on: nothing ends it.
					stream.push({ type: "start", partial: createAssistantMessage("") });
				});
				return stream;
			},
		});
		const signals: boolean[] = [];
		agent.subscribe((event, signal) => {
			if (event.type === "agent_end") signals.push(signal.aborted);
			if (event.type === "message_start" && event.message.role === "assistant" && signals.length === 0) {
				signals.push(signal.aborted);
				throw new Error("listener failed");
			}
		});

		await agent.prompt("hello");
		expect(agent.state.errorMessage).toBe("listener failed");
		expect(requestSignal?.aborted).toBe(true);
		expect(signals).toEqual([false, true]);
		// The run failed, it was not cancelled by the user.
		expect(agent.state.messages.at(-1)).toMatchObject({ stopReason: "error", errorMessage: "listener failed" });
	});

	it("should pass the active abort signal to subscribers", async () => {
		let receivedSignal: AbortSignal | undefined;
		const agent = new Agent({
			streamFn: (_model, _context, options) => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "start", partial: createAssistantMessage("") });
					const checkAbort = () => {
						if (options?.signal?.aborted) {
							stream.push({ type: "error", reason: "aborted", error: createAssistantMessage("Aborted") });
						} else {
							setTimeout(checkAbort, 5);
						}
					};
					checkAbort();
				});
				return stream;
			},
		});

		agent.subscribe((event, signal) => {
			if (event.type === "agent_start") {
				receivedSignal = signal;
			}
		});

		const promptPromise = agent.prompt("hello");
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(receivedSignal).toBeDefined();
		expect(receivedSignal?.aborted).toBe(false);

		agent.abort();
		await promptPromise;

		expect(receivedSignal?.aborted).toBe(true);
	});

	it("should ignore tool updates after the tool execution settles", async () => {
		const toolSchema = obj({});
		let delayedUpdate: AgentToolUpdateCallback<{ status: string }> | undefined;
		const events: AgentEvent[] = [];
		const unhandledRejections: unknown[] = [];
		const onUnhandledRejection = (error: unknown) => {
			unhandledRejections.push(error);
		};
		const tool: AgentTool<typeof toolSchema, { status: string }> = {
			name: "delayed_tool",
			label: "Delayed Tool",
			description: "Captures progress callbacks",
			parameters: toolSchema,
			async execute(_toolCallId, _params, _signal, onUpdate) {
				delayedUpdate = onUpdate;
				onUpdate?.({
					content: [{ type: "text", text: "running" }],
					details: { status: "running" },
				});
				return {
					content: [{ type: "text", text: "ok" }],
					details: { status: "done" },
					terminate: true,
				};
			},
		};
		const agent = new Agent({
			initialState: { tools: [tool] },
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({
						type: "done",
						reason: "toolUse",
						message: createAssistantToolUseMessage([
							{ type: "toolCall", id: "call-1", name: "delayed_tool", arguments: {} },
						]),
					});
				});
				return stream;
			},
		});
		agent.subscribe((event) => {
			events.push(event);
		});

		process.on("unhandledRejection", onUnhandledRejection);
		try {
			await agent.prompt("run tool");
			const eventCountAfterPrompt = events.length;

			delayedUpdate?.({
				content: [{ type: "text", text: "late" }],
				details: { status: "late" },
			});
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(events.filter((event) => event.type === "tool_execution_update")).toHaveLength(1);
			expect(events).toHaveLength(eventCountAfterPrompt);
			expect(unhandledRejections).toEqual([]);
		} finally {
			process.off("unhandledRejection", onUnhandledRejection);
		}
	});

	it("should ignore a settled parallel tool update while another tool is still running", async () => {
		const toolSchema = obj({});
		const slowStarted = createDeferred();
		const settledToolEnded = createDeferred();
		const releaseSlow = createDeferred();
		let settledToolUpdate: AgentToolUpdateCallback<{ status: string }> | undefined;
		const events: AgentEvent[] = [];
		const settledTool: AgentTool<typeof toolSchema, { status: string }> = {
			name: "settled_tool",
			label: "Settled Tool",
			description: "Captures progress callbacks",
			parameters: toolSchema,
			async execute(_toolCallId, _params, _signal, onUpdate) {
				settledToolUpdate = onUpdate;
				return {
					content: [{ type: "text", text: "done" }],
					details: { status: "done" },
					terminate: true,
				};
			},
		};
		const slowTool: AgentTool<typeof toolSchema, { status: string }> = {
			name: "slow_tool",
			label: "Slow Tool",
			description: "Keeps the agent run active",
			parameters: toolSchema,
			async execute() {
				slowStarted.resolve();
				await releaseSlow.promise;
				return {
					content: [{ type: "text", text: "done" }],
					details: { status: "done" },
					terminate: true,
				};
			},
		};
		const agent = new Agent({
			initialState: { tools: [settledTool, slowTool] },
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({
						type: "done",
						reason: "toolUse",
						message: createAssistantToolUseMessage([
							{ type: "toolCall", id: "call-1", name: "settled_tool", arguments: {} },
							{ type: "toolCall", id: "call-2", name: "slow_tool", arguments: {} },
						]),
					});
				});
				return stream;
			},
		});
		agent.subscribe((event) => {
			events.push(event);
			if (event.type === "tool_execution_end" && event.toolCallId === "call-1") {
				settledToolEnded.resolve();
			}
		});

		const promptPromise = agent.prompt("run tools");
		await Promise.all([slowStarted.promise, settledToolEnded.promise]);
		const eventCountBeforeLateUpdate = events.length;

		settledToolUpdate?.({
			content: [{ type: "text", text: "late" }],
			details: { status: "late" },
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(events).toHaveLength(eventCountBeforeLateUpdate);

		releaseSlow.resolve();
		await promptPromise;
		expect(events.filter((event) => event.type === "tool_execution_update")).toHaveLength(0);
	});

	it("should update state with mutators", () => {
		const agent = new Agent({ streamFn: unusedStreamFunction });

		// Test setModel
		const newModel = getModel("google", "gemini-2.5-flash");
		agent.state.model = newModel;
		expect(agent.state.model).toBe(newModel);

		// Test setThinkingLevel
		agent.state.thinkingLevel = "high";
		expect(agent.state.thinkingLevel).toBe("high");

		// Test setTools
		const tools = [{ name: "test", description: "test tool" } as any];
		agent.state.tools = tools;
		expect(agent.state.tools).toEqual(tools);
		expect(agent.state.tools).not.toBe(tools); // Should be a copy

		// Test replaceMessages
		const messages = [{ role: "user" as const, content: "Hello", timestamp: Date.now() }];
		agent.state.messages = messages;
		expect(agent.state.messages).toEqual(messages);
		expect(agent.state.messages).not.toBe(messages); // Should be a copy

		// Test appendMessage
		const newMessage = { role: "assistant" as const, content: [{ type: "text" as const, text: "Hi" }] };
		agent.state.messages.push(newMessage as any);
		expect(agent.state.messages).toHaveLength(2);
		expect(agent.state.messages[1]).toBe(newMessage);

		// Test clearMessages
		agent.state.messages = [];
		expect(agent.state.messages).toEqual([]);
	});

	it("should support steering message queue", async () => {
		const agent = new Agent({ streamFn: unusedStreamFunction });

		const message = { role: "user" as const, content: "Steering message", timestamp: Date.now() };
		agent.steer(message);

		// The message is queued but not yet in state.messages
		expect(agent.state.messages).not.toContainEqual(message);
	});

	it("should support follow-up message queue", async () => {
		const agent = new Agent({ streamFn: unusedStreamFunction });

		const message = { role: "user" as const, content: "Follow-up message", timestamp: Date.now() };
		agent.followUp(message);

		// The message is queued but not yet in state.messages
		expect(agent.state.messages).not.toContainEqual(message);
	});

	it("should handle abort controller", () => {
		const agent = new Agent({ streamFn: unusedStreamFunction });

		// Should not throw even if nothing is running
		expect(() => agent.abort()).not.toThrow();
	});

	it("should reject reset while processing without corrupting the transcript", async () => {
		const streamStarted = createDeferred();
		const releaseResponse = createDeferred();
		const agent = new Agent({
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(async () => {
					stream.push({ type: "start", partial: createAssistantMessage("") });
					streamStarted.resolve();
					await releaseResponse.promise;
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("Done") });
				});
				return stream;
			},
		});

		const promptPromise = agent.prompt("Hello");
		await streamStarted.promise;

		try {
			expect(agent.state.isStreaming).toBe(true);
			expect(agent.state.messages.map((message) => message.role)).toEqual(["user"]);
			expect(() => agent.reset()).toThrow("Agent is already processing. Wait for completion before resetting.");
			expect(agent.state.isStreaming).toBe(true);
			expect(agent.state.messages.map((message) => message.role)).toEqual(["user"]);
		} finally {
			releaseResponse.resolve();
			await promptPromise;
		}

		expect(agent.state.isStreaming).toBe(false);
		expect(agent.state.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
	});

	it("should throw when prompt() called while streaming", async () => {
		let abortSignal: AbortSignal | undefined;
		const agent = new Agent({
			// Use a stream function that responds to abort
			streamFn: (_model, _context, options) => {
				abortSignal = options?.signal;
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "start", partial: createAssistantMessage("") });
					// Check abort signal periodically
					const checkAbort = () => {
						if (abortSignal?.aborted) {
							stream.push({ type: "error", reason: "aborted", error: createAssistantMessage("Aborted") });
						} else {
							setTimeout(checkAbort, 5);
						}
					};
					checkAbort();
				});
				return stream;
			},
		});

		// Start first prompt (don't await, it will block until abort)
		const firstPrompt = agent.prompt("First message");

		// Wait a tick for isStreaming to be set
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(agent.state.isStreaming).toBe(true);

		// Second prompt should reject
		await expect(agent.prompt("Second message")).rejects.toThrow(
			"Agent is already processing a prompt. Use steer() or followUp() to queue messages, or wait for completion.",
		);

		// Cleanup - abort to stop the stream
		agent.abort();
		await firstPrompt.catch(() => {}); // Ignore abort error
	});

	it("should throw when continue() called while streaming", async () => {
		let abortSignal: AbortSignal | undefined;
		const agent = new Agent({
			streamFn: (_model, _context, options) => {
				abortSignal = options?.signal;
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "start", partial: createAssistantMessage("") });
					const checkAbort = () => {
						if (abortSignal?.aborted) {
							stream.push({ type: "error", reason: "aborted", error: createAssistantMessage("Aborted") });
						} else {
							setTimeout(checkAbort, 5);
						}
					};
					checkAbort();
				});
				return stream;
			},
		});

		// Start first prompt
		const firstPrompt = agent.prompt("First message");
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(agent.state.isStreaming).toBe(true);

		// continue() should reject
		await expect(agent.continue()).rejects.toThrow(
			"Agent is already processing. Wait for completion before continuing.",
		);

		// Cleanup
		agent.abort();
		await firstPrompt.catch(() => {});
	});

	it("continue() should process queued follow-up messages after an assistant turn", async () => {
		const agent = new Agent({
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("Processed") });
				});
				return stream;
			},
		});

		agent.state.messages = [
			{
				role: "user",
				content: [{ type: "text", text: "Initial" }],
				timestamp: Date.now() - 10,
			},
			createAssistantMessage("Initial response"),
		];

		agent.followUp({
			role: "user",
			content: [{ type: "text", text: "Queued follow-up" }],
			timestamp: Date.now(),
		});

		await expect(agent.continue()).resolves.toBeUndefined();

		const hasQueuedFollowUp = agent.state.messages.some((message) => {
			if (message.role !== "user") return false;
			if (typeof message.content === "string") return message.content === "Queued follow-up";
			return message.content.some((part) => part.type === "text" && part.text === "Queued follow-up");
		});

		expect(hasQueuedFollowUp).toBe(true);
		expect(agent.state.messages[agent.state.messages.length - 1].role).toBe("assistant");
	});

	it.each([
		{ mode: "one-at-a-time" as const, expectedRequests: 2 },
		{ mode: "all" as const, expectedRequests: 1 },
	])("continue() keeps $mode steering semantics for assistant-tail fallback", async ({ mode, expectedRequests }) => {
		const requests: string[][] = [];
		const agent = new Agent({
			steeringMode: mode,
			streamFn: (_model, context) => {
				requests.push(
					context.messages.flatMap((message) =>
						message.role === "user" && typeof message.content === "string" ? [message.content] : [],
					),
				);
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("Processed") });
				});
				return stream;
			},
		});
		agent.state.messages = [createUserMessage("Initial"), createAssistantMessage("Initial response")];
		agent.steer(createUserMessage("Steering 1"));
		agent.steer(createUserMessage("Steering 2"));

		await expect(agent.continue()).resolves.toBeUndefined();

		expect(requests).toHaveLength(expectedRequests);
		expect(requests[0]).toContain("Steering 1");
		if (mode === "one-at-a-time") {
			expect(requests[0]).not.toContain("Steering 2");
			expect(requests[1]).toContain("Steering 2");
		} else {
			expect(requests[0]).toContain("Steering 2");
		}
	});

	it("keeps a steering message when the preparation of the next turn fails", async () => {
		let requests = 0;
		const agent = new Agent({
			initialState: { tools: [createTool("echo")] },
			prepareNextTurn: async () => {
				agent.steer(createUserMessage("second"));
				throw new Error("no space left");
			},
			streamFn: () => {
				requests++;
				agent.steer(createUserMessage("first"));
				const stream = createAssistantMessageEventStream();
				const message = createAssistantToolUseMessage([
					{ type: "toolCall", id: "call_1", name: "echo", arguments: {} },
				]);
				stream.push({ type: "done", reason: "toolUse", message });
				return stream;
			},
		});
		const turns: string[] = [];
		const completed: string[] = [];
		const summaries: string[][] = [];
		agent.subscribe((event) => {
			if (event.type === "turn_start" || event.type === "turn_end") turns.push(event.type);
			if (event.type === "message_end") completed.push(event.message.role);
			if (event.type === "agent_end") summaries.push(event.messages.map((message) => message.role));
		});
		await agent.prompt("go");
		expect(requests).toBe(1);
		expect(turns).toEqual(["turn_start", "turn_end", "turn_start", "turn_end"]);
		expect(summaries).toEqual([completed]);
		expect(agent.state.errorMessage).toBe("no space left");
		const texts = agent.state.messages.flatMap((message) => (message.role === "user" ? [message.content] : []));
		expect(texts).toEqual([[{ type: "text", text: "go" }], "first"]);
		// Queued later: still in the queue.
		expect(agent.hasQueuedMessages()).toBe(true);
	});

	it("keeps legacy prepareNextTurn signal callback behavior", async () => {
		const schema = obj({});
		const tool: AgentTool<typeof schema> = {
			name: "noop",
			label: "Noop",
			description: "Noop tool",
			parameters: schema,
			execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
		};
		let requestCount = 0;
		let sawAbortSignal = false;
		const agent = new Agent({
			initialState: { tools: [tool] },
			prepareNextTurn: async (signal) => {
				sawAbortSignal = signal instanceof AbortSignal;
				return undefined;
			},
			streamFn: () => {
				requestCount++;
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					if (requestCount === 1) {
						const message = createAssistantToolUseMessage([
							{ type: "toolCall", id: "tool-1", name: "noop", arguments: {} },
						]);
						stream.push({ type: "done", reason: "toolUse", message });
						return;
					}
					const message = createAssistantMessage("done");
					stream.push({ type: "done", reason: "stop", message });
				});
				return stream;
			},
		});

		await agent.prompt("start");

		expect(requestCount).toBe(2);
		expect(sawAbortSignal).toBe(true);
	});

	it("forwards finishTurn through AgentOptions with the active abort signal", async () => {
		const schema = obj({});
		const tool: AgentTool<typeof schema> = {
			name: "noop",
			label: "Noop",
			description: "Noop tool",
			parameters: schema,
			execute: async () => ({ content: [{ type: "text", text: "tool complete" }], details: {} }),
		};
		let requestCount = 0;
		let sawAbortSignal = false;
		let callbackContextRoles: string[] = [];
		const agent = new Agent({
			initialState: { tools: [tool] },
			finishTurn: (context, signal) => {
				sawAbortSignal = signal instanceof AbortSignal;
				callbackContextRoles = context.context.messages.map((message) => message.role);
				return { action: "end" };
			},
			streamFn: () => {
				requestCount++;
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					if (requestCount === 1) {
						const message = createAssistantToolUseMessage([
							{ type: "toolCall", id: "tool-1", name: "noop", arguments: {} },
						]);
						stream.push({ type: "done", reason: "toolUse", message });
						return;
					}
					const message = createAssistantMessage("should not run");
					stream.push({ type: "done", reason: "stop", message });
				});
				return stream;
			},
		});

		await agent.prompt("start");

		expect(requestCount).toBe(1);
		expect(sawAbortSignal).toBe(true);
		expect(callbackContextRoles).toEqual(["system", "user", "assistant", "toolResult"]);
	});

	it.each([
		{ name: "empty", messages: [] },
		{ name: "system-only", messages: [{ role: "system" as const, content: "system only", timestamp: 1 }] },
	])("rejects a queued continuation from $name context without draining queues", async ({ messages }) => {
		const agent = new Agent({ initialState: { messages }, streamFn: unusedStreamFunction });
		const steering = createUserMessage("steering");
		const followUp = createUserMessage("follow-up");
		agent.steer(steering);
		agent.followUp(followUp);

		await expect(agent.continue()).rejects.toThrow("No messages to continue from");
		expect(agent.peekQueuedMessages()).toEqual([steering]);
		agent.clearSteeringQueue();
		expect(agent.peekQueuedMessages()).toEqual([followUp]);
	});

	it.each([
		{
			name: "user",
			messages: [createUserMessage("existing user")],
		},
		{
			name: "toolResult",
			messages: [
				createUserMessage("existing user"),
				createAssistantToolUseMessage([{ type: "toolCall", id: "call-1", name: "noop", arguments: {} }]),
				{
					role: "toolResult" as const,
					toolCallId: "call-1",
					toolName: "noop",
					content: [{ type: "text" as const, text: "done" }],
					isError: false,
					timestamp: 1,
				},
			],
		},
	])("defers follow-up input on the first continuation request from a $name tail", async ({ messages }) => {
		const requests: string[][] = [];
		const agent = new Agent({
			initialState: { messages },
			streamFn: (_model, context) => {
				requests.push(
					context.messages.flatMap((message) =>
						message.role === "user" && typeof message.content === "string" ? [message.content] : [],
					),
				);
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() =>
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("done") }),
				);
				return stream;
			},
		});
		agent.followUp(createUserMessage("follow-up"));

		await agent.continue();

		expect(requests).toHaveLength(2);
		expect(requests[0]).not.toContain("follow-up");
		expect(requests[1]).toContain("follow-up");
	});

	it.each([
		{ mode: "one-at-a-time" as const, expectedRequests: 2 },
		{ mode: "all" as const, expectedRequests: 1 },
	])("polls $mode steering at continuation startup", async ({ mode, expectedRequests }) => {
		const requests: string[][] = [];
		const agent = new Agent({
			initialState: { messages: [createUserMessage("existing")] },
			steeringMode: mode,
			streamFn: (_model, context) => {
				requests.push(
					context.messages.flatMap((message) =>
						message.role === "user" && typeof message.content === "string" ? [message.content] : [],
					),
				);
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() =>
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("done") }),
				);
				return stream;
			},
		});
		agent.steer(createUserMessage("first"));
		agent.steer(createUserMessage("second"));

		await agent.continue();

		expect(requests).toHaveLength(expectedRequests);
		expect(requests[0]).toContain("first");
		if (mode === "one-at-a-time") {
			expect(requests[0]).not.toContain("second");
			expect(requests[1]).toContain("second");
		} else {
			expect(requests[0]).toContain("second");
		}
	});

	it("keeps steering ahead of follow-up from a non-assistant continuation tail", async () => {
		const requests: string[][] = [];
		const agent = new Agent({
			initialState: { messages: [createUserMessage("existing")] },
			streamFn: (_model, context) => {
				requests.push(
					context.messages.flatMap((message) =>
						message.role === "user" && typeof message.content === "string" ? [message.content] : [],
					),
				);
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() =>
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("done") }),
				);
				return stream;
			},
		});
		agent.steer(createUserMessage("steering"));
		agent.followUp(createUserMessage("follow-up"));

		await agent.continue();

		expect(requests).toHaveLength(2);
		expect(requests[0]).toContain("steering");
		expect(requests[0]).not.toContain("follow-up");
		expect(requests[1]).toContain("follow-up");
	});

	it.each(["error", "aborted"] as const)(
		"keeps queues on a %s response even when finishTurn requests continuation",
		async (stopReason) => {
			const queuedDuringResponse = createUserMessage("steering");
			const followUp = createUserMessage("follow-up");
			const agent = new Agent({
				finishTurn: () => ({ action: "continue" }),
				streamFn: () => {
					const stream = createAssistantMessageEventStream();
					queueMicrotask(() => {
						stream.push({
							type: "error",
							reason: stopReason,
							error: {
								...createAssistantMessage(stopReason),
								stopReason,
								errorMessage: stopReason,
							},
						});
					});
					return stream;
				},
			});
			agent.followUp(followUp);
			agent.subscribe((event) => {
				if (event.type === "message_end" && event.message.role === "assistant") {
					agent.steer(queuedDuringResponse);
				}
			});

			await agent.prompt("start");

			expect(agent.peekQueuedMessages()).toEqual([queuedDuringResponse]);
			agent.clearSteeringQueue();
			expect(agent.peekQueuedMessages()).toEqual([followUp]);
		},
	);

	it("keeps queues when finishTurn ends the run", async () => {
		const queuedDuringResponse = createUserMessage("steering");
		const followUp = createUserMessage("follow-up");
		const agent = new Agent({
			finishTurn: () => ({ action: "end" }),
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() =>
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("done") }),
				);
				return stream;
			},
		});
		agent.followUp(followUp);
		agent.subscribe((event) => {
			if (event.type === "message_end" && event.message.role === "assistant") {
				agent.steer(queuedDuringResponse);
			}
		});

		await agent.prompt("start");

		expect(agent.peekQueuedMessages()).toEqual([queuedDuringResponse]);
		agent.clearSteeringQueue();
		expect(agent.peekQueuedMessages()).toEqual([followUp]);
	});

	it("previews the next selected queued messages without consuming them", () => {
		const agent = new Agent({
			steeringMode: "one-at-a-time",
			followUpMode: "all",
			streamFn: () => createAssistantMessageEventStream(),
		});
		const first = createUserMessage("first steering");
		const second = createUserMessage("second steering");
		const followUp = createUserMessage("follow-up");
		agent.steer(first);
		agent.steer(second);
		agent.followUp(followUp);

		expect(agent.peekQueuedMessages()).toEqual([first]);
		expect(agent.peekQueuedMessages()).toEqual([first]);
		agent.clearSteeringQueue();
		expect(agent.peekQueuedMessages()).toEqual([followUp]);
	});

	it("forwards provider stream event observers through AgentOptions", async () => {
		const providerEvents: unknown[] = [];
		const agent = new Agent({
			onProviderStreamEvent: (data) => {
				providerEvents.push(data);
			},
			streamFn: (model, _context, options) => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(async () => {
					await options?.onProviderStreamEvent?.({ request_cost: 0.01 }, model);
					const message = createAssistantMessage("ok");
					stream.push({ type: "done", reason: "stop", message });
				});
				return stream;
			},
		});

		await agent.prompt("hello");

		expect(providerEvents).toEqual([{ request_cost: 0.01 }]);
	});

	it("forwards sessionId to streamFunction options", async () => {
		let receivedSessionId: string | undefined;
		const agent = new Agent({
			sessionId: "session-abc",
			streamFn: (_model, _context, options) => {
				receivedSessionId = options?.sessionId;
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					const message = createAssistantMessage("ok");
					stream.push({ type: "done", reason: "stop", message });
				});
				return stream;
			},
		});

		await agent.prompt("hello");
		expect(receivedSessionId).toBe("session-abc");

		// Test setter
		agent.sessionId = "session-def";
		expect(agent.sessionId).toBe("session-def");

		await agent.prompt("hello again");
		expect(receivedSessionId).toBe("session-def");
	});

	it("attributes requests to pi by default and merges a configured identity over it", async () => {
		const received: (ClientIdentity | undefined)[] = [];
		const agent = new Agent({
			streamFn: (_model, _context, options) => {
				received.push(options?.identity);
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
				});
				return stream;
			},
		});

		await agent.prompt("hello");
		const acme = { name: "acme", url: "https://acme.example" };
		agent.identity = { userAgent: "short", attribution: acme };
		await agent.prompt("hello again");
		agent.identity = { userAgent: "short" };
		await agent.prompt("and again");

		expect(received).toEqual([
			{ attribution: PI_ATTRIBUTION, client: "pi-agent-core" },
			{ attribution: acme, client: "pi-agent-core", userAgent: "short" },
			{ attribution: PI_ATTRIBUTION, client: "pi-agent-core", userAgent: "short" },
		]);
	});

	it("delivers all events to the second listener when the first listener is async", async () => {
		const agent = new Agent({
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					const partial = createAssistantMessage("Hello");
					stream.push({ type: "start", partial });
					stream.push({ type: "done", reason: "stop", message: partial });
				});
				return stream;
			},
		});

		const firstEvents: string[] = [];
		const secondEvents: string[] = [];
		agent.subscribe(async (event) => {
			await Promise.resolve();
			firstEvents.push(event.type);
		});
		agent.subscribe((event) => {
			secondEvents.push(event.type);
		});

		await agent.prompt("hi");

		expect(firstEvents.length).toBeGreaterThan(0);
		expect(secondEvents).toEqual(firstEvents);
	});
});
