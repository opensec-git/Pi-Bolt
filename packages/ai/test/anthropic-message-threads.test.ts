import { createHash } from "node:crypto";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AnthropicOptions, stream } from "../src/api/anthropic-messages.ts";
import { cleanupSessionResources } from "../src/session-resources.ts";
import type { AssistantMessage, Message, Model, Tool, ToolResultMessage } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

const THREADS_BETA = "message-threads-2026-08-12";

interface WireMessage {
	role: string;
	content: unknown;
	output_config?: { effort?: string };
}

interface WireBody {
	model: string;
	messages: WireMessage[];
	system?: unknown;
	tools?: unknown[];
	max_tokens: number;
	thinking?: unknown;
	output_config?: unknown;
	tool_choice?: unknown;
	fallbacks?: unknown;
	thread?: { type: string; previous_message_id?: string };
}

interface CapturedRequest {
	body: WireBody;
	betas: string[];
}

interface ReplySpec {
	id?: string;
	model?: string;
	text?: string;
	thinking?: string;
	toolCalls?: Array<{ id: string; name: string; input: Record<string, unknown> }>;
	stopReason?: string;
	/** Event to emit instead of finishing normally. */
	end?: "error_event" | "no_message_stop";
}

function sse(events: Array<{ type: string } & Record<string, unknown>>): Response {
	return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

function reply(request: CapturedRequest, spec: ReplySpec = {}): Response {
	const events: Array<{ type: string } & Record<string, unknown>> = [
		{
			type: "message_start",
			message: {
				id: spec.id ?? "msg_x",
				model: spec.model ?? request.body.model,
				usage: { input_tokens: 10, output_tokens: 0 },
			},
		},
	];
	let index = 0;
	if (spec.thinking !== undefined) {
		events.push(
			{ type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } },
			{ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: spec.thinking } },
			{ type: "content_block_delta", index, delta: { type: "signature_delta", signature: "sig" } },
			{ type: "content_block_stop", index },
		);
		index++;
	}
	events.push(
		{ type: "content_block_start", index, content_block: { type: "text", text: "" } },
		{ type: "content_block_delta", index, delta: { type: "text_delta", text: spec.text ?? "answer" } },
		{ type: "content_block_stop", index },
	);
	index++;
	for (const call of spec.toolCalls ?? []) {
		events.push(
			{
				type: "content_block_start",
				index,
				content_block: { type: "tool_use", id: call.id, name: call.name, input: {} },
			},
			{
				type: "content_block_delta",
				index,
				delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) },
			},
			{ type: "content_block_stop", index },
		);
		index++;
	}
	if (spec.end === "error_event") {
		return new Response(
			`${events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("")}event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })}\n\n`,
			{ headers: { "content-type": "text/event-stream" } },
		);
	}
	const stopReason = spec.stopReason ?? (spec.toolCalls ? "tool_use" : "end_turn");
	events.push({ type: "message_delta", delta: { stop_reason: stopReason }, usage: { output_tokens: 1 } });
	if (spec.end !== "no_message_stop") events.push({ type: "message_stop" });
	return sse(events);
}

function errorResponse(
	status: number,
	message: string,
	errorCode?: string,
	headers?: Record<string, string>,
): Response {
	const type = status === 404 ? "not_found_error" : status === 429 ? "rate_limit_error" : "invalid_request_error";
	return Response.json(
		{ type: "error", error: { type, message, ...(errorCode ? { details: { error_code: errorCode } } : {}) } },
		{ status, headers },
	);
}

type Responder = (request: CapturedRequest) => Response;

let sessionCounter = 0;

/** The fields Anthropic requires to stay the same within a thread (observed live). */
function fingerprint({ body, betas }: CapturedRequest): string {
	const { model, thinking, output_config, tool_choice, fallbacks } = body;
	return JSON.stringify([model, thinking, output_config, tool_choice, fallbacks !== undefined, betas]);
}

/**
 * Fake Anthropic endpoint: records request bodies and beta lists, and answers from a queue or with a
 * plain reply. Like the real server, it rejects a `continue` whose fixed fields differ from the thread's.
 */
function harness() {
	const requests: CapturedRequest[] = [];
	const queue: Responder[] = [];
	const threadFingerprints = new Map<string, string>();
	const sessionId = `thread-test-${++sessionCounter}`;
	const fetch: NonNullable<AnthropicOptions["fetch"]> = async (_input, init) => {
		const body = JSON.parse(init?.body as string) as WireBody;
		const beta = new Headers(init?.headers).get("anthropic-beta");
		const request = { body, betas: beta ? beta.split(",") : [] };
		requests.push(request);
		const next = queue.shift();
		if (next) return next(request);
		const id = `msg_${requests.length}`;
		const previous = body.thread?.previous_message_id;
		const expected = previous === undefined ? fingerprint(request) : threadFingerprints.get(previous);
		if (expected !== fingerprint(request)) {
			return errorResponse(400, "fixed field changed", "thread_fingerprint_mismatch");
		}
		if (body.thread) threadFingerprints.set(id, expected);
		return reply(request, { id });
	};
	const options: AnthropicOptions = { apiKey: "test-key", fetch, sessionId, maxRetries: 0 };
	return { requests, queue, fetch, sessionId, options };
}

const baseModel: Model<"anthropic-messages"> = {
	id: "claude-test",
	name: "Test Claude",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://api.anthropic.com",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200000,
	maxTokens: 100,
};

function tool(name: string): Tool {
	return { name, description: `Tool ${name}`, parameters: Type.Object({ value: Type.String() }) };
}

function user(text: string): Message {
	return { role: "user", content: text, timestamp: 1 };
}

function toolResult(id: string, name: string): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: id,
		toolName: name,
		content: [{ type: "text", text: "result" }],
		isError: false,
		timestamp: 1,
	};
}

interface TurnInput {
	model?: Model<"anthropic-messages">;
	systemPrompt?: string;
	tools?: Tool[];
	options?: AnthropicOptions;
}

async function turn(
	h: ReturnType<typeof harness>,
	messages: Message[],
	input: TurnInput = {},
): Promise<AssistantMessage> {
	const context = normalizeContext({
		systemPrompt: input.systemPrompt ?? "You are a test assistant.",
		tools: input.tools ?? [tool("lookup")],
		messages,
	});
	return stream(input.model ?? baseModel, context, { ...h.options, ...input.options }).result();
}

/** Runs one turn and appends the reply to the conversation. */
async function say(
	h: ReturnType<typeof harness>,
	messages: Message[],
	input: TurnInput = {},
): Promise<AssistantMessage> {
	const result = await turn(h, messages, input);
	messages.push(result);
	return result;
}

function threadOf(request: CapturedRequest | undefined) {
	return request?.body.thread;
}

afterEach(() => {
	cleanupSessionResources();
});

describe("Anthropic message threads", () => {
	it("rechecks saved text after edits, reordering, settings changes and editable hooks", async () => {
		const run = async (immutableMessages: boolean) => {
			const h = harness();
			const messages = Array.from({ length: 319 }, (_, i) => user(`saved ${i}`));
			for (let i = 0; i < 9; i++) {
				if (i === 2) messages[13] = user("saved 13");
				if (i === 8) messages[0] = user("edited first message");
				if (i === 3) messages[50] = user("changed");
				if (i === 4) [messages[15], messages[16]] = [messages[16], messages[15]];
				messages.push(user(`next ${i}`));
				await say(h, messages, {
					systemPrompt: i < 5 ? "First setting" : "Second setting",
					options: { immutableMessages, onPayload: i === 6 ? (payload) => payload : undefined },
				});
			}
			return h.requests.map((r) => r.body);
		};
		const cached = await run(true);
		expect(cached.map((body) => body.thread?.type)).toEqual([
			"create",
			"continue",
			"continue",
			"create",
			"create",
			"create",
			"continue",
			"continue",
			"create",
		]);
		expect(cached).toEqual(await run(false));
	});

	it("verifies the same thread when switching between immutable conversion and editable payload hooks", async () => {
		const h = harness();
		const messages = [user("saved"), user("prompt")];
		const lengths: number[] = [];
		for (const hook of [false, false, true, false, true]) {
			await say(h, messages, {
				options: { immutableMessages: true, onPayload: hook ? (value) => value : undefined },
			});
			lengths.push(h.requests.at(-1)!.body.messages.length);
			messages.push(user("again"));
		}
		expect(h.requests.map((r) => threadOf(r)?.type)).toEqual([
			"create",
			"continue",
			"continue",
			"continue",
			"continue",
		]);
		expect(lengths).toEqual([2, 1, 1, 1, 1]);
	});

	it("starts a new thread when a response hook edited the payload that was already sent", async () => {
		const h = harness();
		const messages = [user("first")];
		const shared = { role: "user", content: "sent" };
		const options: AnthropicOptions = {
			onPayload(payload) {
				const body = payload as WireBody;
				return { ...body, messages: [shared, ...body.messages.slice(1)] };
			},
			onResponse() {
				shared.content = "edited";
			},
		};
		await say(h, messages, { options });
		messages.push(user("second"));
		await say(h, messages, { options });
		expect(h.requests.map((r) => threadOf(r)?.type)).toEqual(["create", "create"]);
		expect(h.requests.map((r) => r.body.messages[0].content)).toEqual(["sent", "edited"]);
	});

	it("records the history accepted by a retried request", async () => {
		const h = harness();
		const messages = [user("first")];
		const shared = { role: "user", content: "first attempt" };
		const options: AnthropicOptions = {
			maxRetries: 1,
			onPayload(payload) {
				const body = payload as WireBody;
				return { ...body, messages: [shared, ...body.messages.slice(1)] };
			},
		};
		h.queue.push(() => {
			shared.content = "retry";
			return errorResponse(429, "retry", undefined, { "retry-after-ms": "1" });
		});
		await say(h, messages, { options });
		messages.push(user("second"));
		await say(h, messages, { options });
		expect(h.requests.map((r) => threadOf(r)?.type)).toEqual(["create", "create", "continue"]);
		expect(h.requests[1].body.messages[0].content).toBe("retry");
	});

	it("creates a thread, then continues it with only the new messages", async () => {
		const h = harness();
		const messages = [user("first")];
		await say(h, messages);
		messages.push(user("second"));
		const result = await say(h, messages);

		expect(result.stopReason).toBe("stop");
		const [create, next] = h.requests;
		expect(create.body.thread).toEqual({ type: "create" });
		expect(create.body.system).toBeDefined();
		expect(create.body.tools).toBeDefined();
		expect(next.body.thread).toEqual({ type: "continue", previous_message_id: "msg_1" });
		expect(next.body).not.toHaveProperty("system");
		expect(next.body).not.toHaveProperty("tools");
		// The first user message had string content turned into a cached block on request 1,
		// and plain string content on request 2; the cache marker moved to the new message.
		expect(create.body.messages[0].content).toEqual([
			{ type: "text", text: "first", cache_control: { type: "ephemeral" } },
		]);
		expect(next.body.messages).toEqual([
			{ role: "user", content: [{ type: "text", text: "second", cache_control: { type: "ephemeral" } }] },
		]);
		expect(create.betas).toContain(THREADS_BETA);
		expect(next.betas).toEqual(create.betas);
	});

	it("continues after a reply that ends in tool calls, without placeholder results in the prefix", async () => {
		const h = harness();
		h.queue.push((request) =>
			reply(request, { id: "msg_tool", toolCalls: [{ id: "toolu_1", name: "lookup", input: { value: "x" } }] }),
		);
		const messages = [user("look it up")];
		const first = await say(h, messages);
		expect(first.stopReason).toBe("toolUse");
		messages.push(toolResult("toolu_1", "lookup"));
		await say(h, messages);

		const next = h.requests[1];
		expect(next.body.thread).toEqual({ type: "continue", previous_message_id: "msg_tool" });
		expect(next.body.messages).toHaveLength(1);
		expect(next.body.messages[0]).toMatchObject({
			role: "user",
			content: [{ type: "tool_result", tool_use_id: "toolu_1" }],
		});
	});

	it.each([
		[{ cache_control: "before" }, { cache_control: "after" }],
		[{ content: "before" }, { content: [{ type: "text", text: "before" }] }],
	])("starts a new thread for a changed tool argument named like message metadata", async (before, after) => {
		const h = harness();
		h.queue.push((request) =>
			reply(request, { id: "tool-reply", toolCalls: [{ id: "call", name: "lookup", input: before }] }),
		);
		const messages = [user("inspect")];
		const first = await say(h, messages);
		messages[1] = {
			...first,
			content: first.content.map((block) => (block.type === "toolCall" ? { ...block, arguments: after } : block)),
		};
		messages.push(toolResult("call", "lookup"));
		await say(h, messages);
		expect(threadOf(h.requests[1])).toEqual({ type: "create" });
		expect(h.requests[1].body.messages[1].content).toContainEqual({
			type: "tool_use",
			id: "call",
			name: "lookup",
			input: after,
		});
	});

	it.each([false, true])(
		"continues a thread across immutable-mode changes after starting with %s",
		async (initial) => {
			const h = harness();
			const messages = Array.from({ length: 320 }, (_, i) => user(`saved ${i} ${"x".repeat(500)}`));
			for (const [i, immutableMessages] of [initial, !initial, initial, !initial, initial, !initial].entries()) {
				messages.push(user("again"));
				await say(h, messages, { systemPrompt: i < 3 ? "First" : "Second", options: { immutableMessages } });
			}
			expect(h.requests.map((r) => r.body.thread?.type)).toEqual([
				"create",
				"continue",
				"continue",
				"create",
				"continue",
				"continue",
			]);
			for (const request of h.requests.filter((r) => r.body.thread?.type === "continue")) {
				expect(request.body.messages).toHaveLength(1);
			}
		},
	);

	it.each([
		[
			"an accessor",
			(read: () => string) => Object.defineProperty([""], 0, { get: read, enumerable: true, configurable: true }),
		],
		["its own toJSON", (read: () => string) => Object.assign([""], { toJSON: () => [read()] })],
	])("reads the current JSON of a tool argument's array with %s", async (_name, makePaths) => {
		const seed = harness();
		seed.queue.push((request) =>
			reply(request, { id: "initial-call", toolCalls: [{ id: "call", name: "lookup", input: { path: "a" } }] }),
		);
		const messages = [user("inspect")];
		const assistant = await say(seed, messages);
		let path = "first";
		const paths = makePaths(() => path);
		messages[1] = {
			...assistant,
			content: assistant.content.map((block) =>
				block.type === "toolCall" ? { ...block, arguments: { paths } } : block,
			),
		};
		messages.push(toolResult("call", "lookup"));
		const h = harness();
		for (const next of ["first", "first", "second"]) {
			path = next;
			messages.push(user("again"));
			await say(h, messages, { options: { immutableMessages: true } });
		}
		expect(h.requests.map((r) => r.body.thread?.type)).toEqual(["create", "continue", "create"]);
	});

	it("reads a tool argument's current JSON before deciding which history to send", async () => {
		const seed = harness();
		seed.queue.push((request) =>
			reply(request, { id: "initial-call", toolCalls: [{ id: "call", name: "lookup", input: { path: "a" } }] }),
		);
		const messages = [user("inspect")];
		const assistant = await say(seed, messages);
		let path = "first";
		messages[1] = {
			...assistant,
			content: assistant.content.map((block) =>
				block.type === "toolCall"
					? {
							...block,
							arguments: {
								get path() {
									return path;
								},
							},
						}
					: block,
			),
		};
		messages.push(toolResult("call", "lookup"));
		const h = harness();
		for (const next of ["first", "first", "second"]) {
			path = next;
			messages.push(user("again"));
			await say(h, messages, { options: { immutableMessages: true } });
		}
		expect(h.requests.map((r) => r.body.thread?.type)).toEqual(["create", "continue", "create"]);
		expect(h.requests[2].body.messages[1].content).toContainEqual({
			type: "tool_use",
			id: "call",
			name: "lookup",
			input: { path: "second" },
		});
	});

	it("keeps tool-result requests identical when cached file or image content is replaced", async () => {
		async function replay(immutableMessages: boolean) {
			const seed = harness();
			seed.queue.push((request) =>
				reply(request, { id: "tool-reply", toolCalls: [{ id: "call", name: "lookup", input: { path: "a" } }] }),
			);
			const messages = [user("inspect")];
			const options = { immutableMessages };
			await say(seed, messages, { options });
			const h = harness();
			const resultIndex = messages.length;
			const result = toolResult("call", "lookup");
			const image = { type: "image" as const, mimeType: "image/png", data: "YQ==" };
			messages.push({ ...result, content: [{ type: "text", text: "a".repeat(500) }, image] });
			for (let i = 0; i < 5; i++) {
				if (i === 3 || i === 4) {
					messages[resultIndex] = {
						...result,
						content: [
							{ type: "text", text: "b".repeat(500) },
							{ ...image, data: i === 3 ? "YQ==" : "Yg==" },
						],
					};
				}
				messages.push(user("again"));
				await say(h, messages, { options, model: { ...baseModel, input: ["text", "image"] } });
			}
			return h.requests.map((request) => request.body);
		}
		const cached = await replay(true);
		expect(cached.map((body) => body.thread?.type)).toEqual(["create", "continue", "continue", "create", "create"]);
		expect(cached).toEqual(await replay(false));
	});

	it("continues across a moving cache marker on a large text block", async () => {
		const h = harness();
		const messages = [user("x".repeat(2048))];
		await say(h, messages);
		messages.push(user("second"));
		await say(h, messages);
		expect(threadOf(h.requests[1])).toEqual({ type: "continue", previous_message_id: "msg_1" });
	});

	it.each([
		[
			"literal fingerprint marker",
			"x".repeat(2048),
			"\0h" + createHash("sha256").update("x".repeat(2048)).digest("hex"),
		],
		["medium text marker", "x".repeat(384), `\0h${createHash("sha256").update("x".repeat(384)).digest("hex")}`],
		["medium unpaired surrogate", `${"x".repeat(383)}\ud800`, `${"x".repeat(383)}\ud801`],
		["unpaired surrogate", "x".repeat(2047) + "\ud800", "x".repeat(2047) + "\ud801"],
	])("detects a changed %s in extension-provided history", async (_name, before, after) => {
		const h = harness();
		const messages = [user("first")];
		let text = before;
		const options: AnthropicOptions = {
			onPayload(payload) {
				const body = payload as WireBody;
				return { ...body, messages: [{ role: "user", content: text }, ...body.messages.slice(1)] };
			},
		};
		await say(h, messages, { options });
		text = after;
		messages.push(user("second"));
		await say(h, messages, { options });
		expect(threadOf(h.requests[1])).toEqual({ type: "create" });
		expect(h.requests[1].body.messages[0].content).toBe(after);
	});

	it("continues when the effort level changes between turns", async () => {
		const model: Model<"anthropic-messages"> = {
			...baseModel,
			reasoning: true,
			compat: { forceAdaptiveThinking: true, supportsMidConvoEffort: true },
		};
		const h = harness();
		h.queue.push((request) => reply(request, { id: "msg_a", thinking: "thought" }));
		const messages = [user("first")];
		await say(h, messages, { model, options: { thinkingEnabled: true, effort: "high" } });
		messages.push(user("second"));
		await say(h, messages, { model, options: { thinkingEnabled: true, effort: "low" } });

		expect(h.requests[0].body.messages.map((message) => message.output_config?.effort ?? message.role)).toEqual([
			"user",
			"high",
		]);
		const next = h.requests[1];
		expect(next.body.thread).toEqual({ type: "continue", previous_message_id: "msg_a" });
		expect(next.body.messages.map((message) => message.output_config?.effort ?? message.role)).toEqual([
			"user",
			"low",
		]);
	});

	it("continues when a system message with a native tool change follows the reply", async () => {
		const model: Model<"anthropic-messages"> = {
			...baseModel,
			compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true },
		};
		const h = harness();
		const messages: Message[] = [user("first")];
		await say(h, messages, { model });
		messages.push({ role: "system", content: "Update", toolsAdded: [tool("other")], timestamp: 2 }, user("second"));
		await say(h, messages, { model });

		const next = h.requests[1];
		expect(next.body.thread?.type).toBe("continue");
		expect(next.body.messages.map((message) => message.role)).toEqual(["user", "system"]);
		expect(JSON.stringify(next.body.messages[1].content)).toContain("tool_addition");
	});

	it.each<[string, TurnInput, TurnInput]>([
		["system prompt", {}, { systemPrompt: "Different prompt." }],
		["tools", {}, { tools: [tool("lookup"), tool("other")] }],
		["model", {}, { model: { ...baseModel, id: "claude-other" } }],
		["tool choice", {}, { options: { toolChoice: "any" } }],
		["cache retention", {}, { options: { cacheRetention: "long" } }],
		[
			"thinking level",
			{ model: { ...baseModel, reasoning: true }, options: { thinkingEnabled: true, thinkingBudgetTokens: 1024 } },
			{ model: { ...baseModel, reasoning: true }, options: { thinkingEnabled: true, thinkingBudgetTokens: 2048 } },
		],
	])("creates a new thread when the %s changes", async (_name, before, after) => {
		const h = harness();
		const messages = [user("first")];
		await say(h, messages, before);
		messages.push(user("second"));
		await say(h, messages, after);
		expect(threadOf(h.requests[1])).toEqual({ type: "create" });
		expect(h.requests[1].body.messages).toHaveLength(3);
	});

	it("creates a new thread when the request has no messages beyond the stored prefix", async () => {
		const h = harness();
		const messages = [user("first")];
		await say(h, messages);
		await turn(h, messages);
		expect(threadOf(h.requests[1])).toEqual({ type: "create" });
	});

	it("checks the history when the runtime has no native hash module", async () => {
		const builtin = vi.spyOn(process, "getBuiltinModule").mockReturnValue(undefined);
		try {
			const h = harness();
			const messages = [user("first")];
			await say(h, messages);
			messages.push(user("second"));
			await say(h, messages);
			messages[0] = user("edited first message");
			messages.push(user("third"));
			await say(h, messages);
			expect(h.requests.map((request) => threadOf(request)?.type)).toEqual(["create", "continue", "create"]);
		} finally {
			builtin.mockRestore();
		}
	});

	it.each([
		["thread_not_found", 404],
		["thread_already_continued", 400],
		["thread_continue_in_flight", 400],
		["thread_fingerprint_mismatch", 400],
	])("starts a new thread with the full request after %s", async (errorCode, status) => {
		const h = harness();
		const messages = [user("first")];
		await say(h, messages);
		messages.push(user("second"));
		h.queue.push(() => errorResponse(status, "thread rejected", errorCode));
		const onPayload = vi.fn();
		const result = await say(h, messages, { options: { onPayload } });

		expect(result.stopReason).toBe("stop");
		expect(onPayload).toHaveBeenCalledTimes(1);
		expect(h.requests).toHaveLength(3);
		const [, rejected, resend] = h.requests;
		expect(rejected.body.thread?.type).toBe("continue");
		expect(resend.body.thread).toEqual({ type: "create" });
		expect(resend.body.messages).toHaveLength(3);
		expect(resend.body.system).toBeDefined();
		expect(resend.betas).toEqual(rejected.betas);
		expect(result.diagnostics).toHaveLength(1);
		expect(result.diagnostics![0]).toMatchObject({
			type: "anthropic_thread_fallback",
			details: { reason: errorCode },
		});

		messages.push(user("third"));
		await say(h, messages);
		expect(threadOf(h.requests[3])).toEqual({ type: "continue", previous_message_id: "msg_3" });
	});

	it.each([
		["thread_unsupported_request", "thread_unsupported_request", "rejected"],
		["a 400 without error code about the thread field", undefined, "thread: Extra inputs are not permitted"],
	])("turns threads off for the session after %s on continue", async (_name, errorCode, message) => {
		const h = harness();
		const messages = [user("first")];
		await say(h, messages);
		messages.push(user("second"));
		h.queue.push(() => errorResponse(400, message, errorCode));
		const result = await say(h, messages);

		expect(result.stopReason).toBe("stop");
		expect(result.diagnostics?.[0]).toMatchObject({
			type: "anthropic_thread_fallback",
			details: { reason: errorCode ?? "400" },
		});
		messages.push(user("third"));
		await say(h, messages);
		const later = h.requests[3];
		expect(later.body).not.toHaveProperty("thread");
		// The resend was accepted with the threads beta, so the beta list stays the same.
		expect(later.betas).toEqual(h.requests[0].betas);
	});

	it("shows the error when the resend fails too and keeps threads on", async () => {
		const h = harness();
		const messages = [user("first")];
		await say(h, messages);
		messages.push(user("second"));
		h.queue.push(
			() => errorResponse(400, "thread: Extra inputs are not permitted"),
			() => errorResponse(400, "Real problem"),
		);
		const failed = await turn(h, messages);
		expect(failed.stopReason).toBe("error");
		expect(failed.errorMessage).toContain("Real problem");
		expect(h.requests).toHaveLength(3);

		await turn(h, messages);
		expect(threadOf(h.requests[3])).toEqual({ type: "create" });
	});

	it.each([
		[400, "prompt is too long: 250000 tokens > 200000 maximum"],
		[404, "model: claude-test"],
	])("passes a %s that is not about the thread on without resending", async (status, message) => {
		const h = harness();
		const messages = [user("first")];
		await say(h, messages);
		messages.push(user("second"));
		h.queue.push(() => errorResponse(status, message));
		const failed = await turn(h, messages);
		expect(failed.stopReason).toBe("error");
		expect(failed.errorMessage).toContain(message);
		expect(h.requests).toHaveLength(2);
		expect(failed.diagnostics).toBeUndefined();

		// Threads stay on: after a fix such as compaction, the next request starts a new thread.
		await turn(h, messages);
		expect(threadOf(h.requests[2])).toEqual({ type: "create" });
	});

	// Pi-Bolt sends "prefer" tools to Anthropic without strict (earendil-works/pi#10074), so a thread never meets a strict
	// grammar rejection to leave to a fallback (upstream's test of that fallback is replaced by this one).
	it("sends a prefer tool without strict when it starts a thread", async () => {
		const model: Model<"anthropic-messages"> = { ...baseModel, compat: { supportsStrictTools: true } };
		const preferTool: Tool = { ...tool("lookup"), constrainedSampling: { type: "json_schema", strict: "prefer" } };
		const h = harness();
		const result = await turn(h, [user("first")], { model, tools: [preferTool] });
		expect(result.stopReason).toBe("stop");
		expect(h.requests).toHaveLength(1);
		expect(threadOf(h.requests[0]!)?.type).toBe("create");
		expect((h.requests[0]!.body.tools?.[0] as { strict?: boolean }).strict).toBeUndefined();
	});

	it("starts a new thread when a retried continue finds the thread in flight", async () => {
		const h = harness();
		const messages = [user("first")];
		await say(h, messages);
		messages.push(user("second"));
		h.queue.push(
			() => errorResponse(503, "overloaded", undefined, { "retry-after-ms": "0" }),
			() => errorResponse(400, "in flight", "thread_continue_in_flight"),
		);
		const result = await say(h, messages, { options: { maxRetries: 1 } });
		expect(result.stopReason).toBe("stop");
		expect(h.requests.map((request) => threadOf(request)?.type)).toEqual([
			"create",
			"continue",
			"continue",
			"create",
		]);
	});

	it.each<[string, string | null]>([
		["without the threads beta", "fine-grained-tool-streaming-2025-05-14"],
		["set to null", null],
	])("fails once, then turns threads off, with an explicit anthropic-beta header %s", async (_name, header) => {
		const h = harness();
		const respond: Responder = (request) =>
			request.body.thread && !request.betas.includes(THREADS_BETA)
				? errorResponse(400, "thread: Extra inputs are not permitted")
				: reply(request, { id: `msg_${h.requests.length}` });
		h.queue.push(respond, respond, respond);
		const options: AnthropicOptions = { headers: { "anthropic-beta": header } };
		const messages = [user("first")];
		const result = await say(h, messages, { options });
		expect(result.stopReason).toBe("stop");
		messages.push(user("second"));
		await say(h, messages, { options });
		expect(h.requests.map((request) => threadOf(request)?.type)).toEqual(["create", undefined, undefined]);
	});

	it.each<[string, ReplySpec | "abort"]>([
		["an aborted reply", "abort"],
		["a stream error", { end: "error_event" }],
		["a stream that ends early", { end: "no_message_stop" }],
		["a refusal", { stopReason: "refusal" }],
		["a fallback model reply", { model: "claude-fallback" }],
	])("does not record %s", async (_name, spec) => {
		const h = harness();
		const controller = new AbortController();
		if (spec !== "abort") h.queue.push((request) => reply(request, { id: "msg_bad", ...spec }));
		const messages = [user("first")];
		const first = await turn(h, messages, {
			options:
				spec === "abort"
					? {
							signal: controller.signal,
							onProviderStreamEvent: (event) => {
								if ((event as { type: string }).type === "message_start") controller.abort();
							},
						}
					: {},
		});
		messages.push(first, user("second"));
		await turn(h, messages);
		expect(threadOf(h.requests[1])).toEqual({ type: "create" });
	});

	it("does not use threads with cacheRetention none", async () => {
		const h = harness();
		const messages = [user("first")];
		await say(h, messages, { options: { cacheRetention: "none" } });
		expect(h.requests[0].body).not.toHaveProperty("thread");
		expect(h.requests[0].betas).not.toContain(THREADS_BETA);
	});

	// #11987
	it("uses threads for any provider on api.anthropic.com, not for other endpoints", async () => {
		const alias = harness();
		const aliasModel = { ...baseModel, provider: "anthropic-1-api" };
		const aliasMessages = [user("first")];
		await say(alias, aliasMessages, { model: aliasModel });
		aliasMessages.push(user("second"));
		await say(alias, aliasMessages, { model: aliasModel });
		expect(threadOf(alias.requests[0])).toEqual({ type: "create" });
		expect(threadOf(alias.requests[1])).toEqual({ type: "continue", previous_message_id: "msg_1" });

		const gateway = harness();
		await say(gateway, [user("first")], { model: { ...baseModel, baseUrl: "https://gateway.example.com" } });
		expect(gateway.requests[0].body).not.toHaveProperty("thread");
		expect(gateway.requests[0].betas).not.toContain(THREADS_BETA);
	});

	it("matches Claude Code tool names across turns with OAuth", async () => {
		const h = harness();
		h.queue.push((request) =>
			reply(request, { id: "msg_oauth", toolCalls: [{ id: "toolu_1", name: "Read", input: { value: "x" } }] }),
		);
		const options: AnthropicOptions = { apiKey: "sk-ant-oat-test" };
		const messages = [user("read it")];
		const first = await say(h, messages, { tools: [tool("read")], options });
		expect(first.content.find((block) => block.type === "toolCall")).toMatchObject({ name: "read" });
		messages.push(toolResult("toolu_1", "read"));
		await say(h, messages, { tools: [tool("read")], options });
		expect(threadOf(h.requests[1])).toEqual({ type: "continue", previous_message_id: "msg_oauth" });
	});

	it("sends cache warming replays without a thread and keeps the conversation's thread", async () => {
		const h = harness();
		const messages = [user("first")];
		await say(h, messages);
		await turn(h, messages.slice(0, 1), { options: { maxTokens: 1, disableContinuation: true } });
		messages.push(user("second"));
		await say(h, messages);

		const [real, warm, next] = h.requests;
		expect(warm.body).not.toHaveProperty("thread");
		expect(warm.body.max_tokens).toBe(1);
		expect(warm.body.messages).toEqual(real.body.messages);
		expect(warm.betas).toEqual(real.betas);
		expect(next.body.thread).toEqual({ type: "continue", previous_message_id: "msg_1" });
	});
});
