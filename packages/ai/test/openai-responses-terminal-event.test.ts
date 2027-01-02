import type { ResponseStreamEvent } from "openai/resources/responses/responses.js";
import { describe, expect, it, vi } from "vitest";
import { stream as streamOpenAIResponses } from "../src/api/openai-responses.ts";
import { processResponsesStream } from "../src/api/openai-responses-shared.ts";
import type { Api, AssistantMessage, AssistantMessageEvent, Model } from "../src/types.ts";
import { AssistantMessageEventStream } from "../src/utils/event-stream.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

vi.mock("openai", () => {
	async function* createMockResponsesStream(): AsyncIterable<ResponseStreamEvent> {
		yield {
			type: "response.created",
			sequence_number: 0,
			response: { id: "resp_wrapper_early_eof" },
		} as ResponseStreamEvent;
		yield {
			type: "response.output_item.added",
			sequence_number: 1,
			output_index: 0,
			item: { type: "reasoning", id: "rs_wrapper_early_eof", summary: [] },
		} as ResponseStreamEvent;
		yield {
			type: "response.reasoning_text.delta",
			sequence_number: 2,
			output_index: 0,
			content_index: 0,
			item_id: "rs_wrapper_early_eof",
			delta: "partial reasoning before the wrapper stream ends",
		} as ResponseStreamEvent;
	}

	class FakeOpenAI {
		responses = {
			create: () => {
				const responseStream = createMockResponsesStream();
				const promise = Promise.resolve(responseStream) as Promise<AsyncIterable<ResponseStreamEvent>> & {
					withResponse: () => Promise<{
						data: AsyncIterable<ResponseStreamEvent>;
						response: { status: number; headers: Headers };
					}>;
				};
				promise.withResponse = async () => ({
					data: responseStream,
					response: { status: 200, headers: new Headers() },
				});
				return promise;
			},
		};
	}

	return { default: FakeOpenAI };
});

function createModel(): Model<"openai-responses"> {
	return {
		id: "gpt-5-mini",
		name: "GPT-5 Mini",
		api: "openai-responses",
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 400000,
		maxTokens: 128000,
	};
}

function createOutput(model: Model<"openai-responses">): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

async function* createEarlyEofEvents(): AsyncIterable<ResponseStreamEvent> {
	yield {
		type: "response.created",
		sequence_number: 0,
		response: { id: "resp_early_eof" },
	} as ResponseStreamEvent;
	yield {
		type: "response.output_item.added",
		sequence_number: 1,
		output_index: 0,
		item: { type: "reasoning", id: "rs_early_eof", summary: [] },
	} as ResponseStreamEvent;
	yield {
		type: "response.reasoning_text.delta",
		sequence_number: 2,
		output_index: 0,
		content_index: 0,
		item_id: "rs_early_eof",
		delta: "partial reasoning before the stream ends",
	} as ResponseStreamEvent;
}

async function* createCompletedEvents(): AsyncIterable<ResponseStreamEvent> {
	yield {
		type: "response.completed",
		sequence_number: 0,
		response: {
			id: "resp_completed",
			status: "completed",
			usage: {
				input_tokens: 20,
				output_tokens: 7,
				total_tokens: 27,
				input_tokens_details: { cached_tokens: 2, cache_write_tokens: 3 },
			},
		},
	} as unknown as ResponseStreamEvent;
}

async function* createIncompleteEvents(reason = "max_output_tokens"): AsyncIterable<ResponseStreamEvent> {
	yield {
		type: "response.incomplete",
		sequence_number: 0,
		response: {
			id: "resp_incomplete",
			status: "incomplete",
			incomplete_details: { reason },
			usage: {
				input_tokens: 30,
				output_tokens: 12,
				total_tokens: 42,
				input_tokens_details: { cached_tokens: 5 },
			},
		},
	} as ResponseStreamEvent;
}

async function* createFailedEvents(): AsyncIterable<ResponseStreamEvent> {
	yield {
		type: "response.failed",
		sequence_number: 0,
		response: {
			id: "resp_failed",
			status: "failed",
			error: { code: "server_error", message: "boom" },
		},
	} as ResponseStreamEvent;
}

async function* createPhasedMessageEvents(
	phases: readonly ["commentary" | "final_answer", "commentary" | "final_answer"],
	terminalStatus: "completed" | "incomplete" = "completed",
): AsyncIterable<ResponseStreamEvent> {
	yield {
		type: "response.output_item.added",
		sequence_number: 0,
		output_index: 0,
		item: {
			type: "message",
			id: "msg_phase",
			role: "assistant",
			status: "in_progress",
			content: [],
			phase: phases[0],
		},
	} as ResponseStreamEvent;
	yield {
		type: "response.output_item.done",
		sequence_number: 1,
		output_index: 0,
		item: {
			type: "message",
			id: "msg_phase",
			role: "assistant",
			status: "completed",
			content: [{ type: "output_text", text: "answer", annotations: [] }],
			phase: phases[1],
		},
	} as ResponseStreamEvent;
	if (terminalStatus === "incomplete") {
		yield {
			type: "response.incomplete",
			sequence_number: 2,
			response: {
				id: "resp_phase",
				status: "incomplete",
				incomplete_details: { reason: "max_output_tokens" },
			},
		} as ResponseStreamEvent;
		return;
	}
	yield {
		type: "response.completed",
		sequence_number: 2,
		response: { id: "resp_phase", status: "completed" },
	} as ResponseStreamEvent;
}

async function* createUnfinishedToolCallEvents(): AsyncIterable<ResponseStreamEvent> {
	yield {
		type: "response.output_item.added",
		sequence_number: 0,
		output_index: 0,
		item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "bash", arguments: "" },
	} as ResponseStreamEvent;
	yield {
		type: "response.function_call_arguments.delta",
		sequence_number: 1,
		output_index: 0,
		item_id: "fc_1",
		delta: '{"command":"rm -rf /tmp/build',
	} as ResponseStreamEvent;
	yield {
		type: "response.completed",
		sequence_number: 2,
		response: { id: "resp_unfinished", status: "completed" },
	} as ResponseStreamEvent;
}

// llama.cpp omits output_index from every event and sends both done events after all deltas.
async function* createToolCallsWithoutOutputIndexEvents(): AsyncIterable<ResponseStreamEvent> {
	const call = (n: string) => ({ type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: "bash" });
	const events = [
		{ type: "response.output_item.added", item: { ...call("a"), arguments: "" } },
		{ type: "response.function_call_arguments.delta", item_id: "fc_a", delta: '{"command":"echo a"}' },
		{ type: "response.output_item.added", item: { ...call("b"), arguments: "" } },
		{ type: "response.function_call_arguments.delta", item_id: "fc_b", delta: '{"command":"echo b"}' },
		{ type: "response.output_item.done", item: { ...call("a"), arguments: '{"command":"echo a"}' } },
		{ type: "response.output_item.done", item: { ...call("b"), arguments: '{"command":"echo b"}' } },
		{ type: "response.completed", response: { id: "resp_no_output_index", status: "completed" } },
	];
	for (const event of events) yield event as unknown as ResponseStreamEvent;
}

describe("OpenAI Responses terminal event handling", () => {
	// Upstream #13705. A proxy can send an empty item even when the terminal message is complete.
	it.each(["msg", "unrelated"])("only recovers text for the same completed message (%s)", async (id) => {
		const model = createModel();
		const output = createOutput(model);
		const stream = new AssistantMessageEventStream();
		const message = (id: string, text: string) => ({
			type: "message",
			id,
			role: "assistant",
			content: [{ type: "output_text", text }],
		});
		async function* events(): AsyncIterable<ResponseStreamEvent> {
			yield { type: "response.output_item.added", output_index: 0, item: message("msg", "") } as ResponseStreamEvent;
			yield {
				type: "response.output_text.delta",
				output_index: 0,
				item_id: "msg",
				delta: "partial",
			} as ResponseStreamEvent;
			yield { type: "response.output_item.done", output_index: 0, item: message("msg", "") } as ResponseStreamEvent;
			yield {
				type: "response.completed",
				response: { status: "completed", output: [message(id, "final")] },
			} as ResponseStreamEvent;
		}
		await processResponsesStream(events(), output, stream, model);
		const text = id === "msg" ? "final" : "";
		expect(output.content[0]).toMatchObject({ type: "text", text });
		stream.end();
		const ends = [];
		for await (const event of stream) if (event.type === "text_end") ends.push(event.content);
		expect(ends).toEqual([text]);
	});

	it("rejects streams that end before a terminal response event", async () => {
		const model = createModel();
		const output = createOutput(model);
		const stream = new AssistantMessageEventStream();

		await expect(processResponsesStream(createEarlyEofEvents(), output, stream, model)).rejects.toThrow(
			"OpenAI Responses stream ended before a terminal response event",
		);
	});

	it("rejects completed streams whose tool call never received output_item.done", async () => {
		const model = createModel();

		await expect(
			processResponsesStream(
				createUnfinishedToolCallEvents(),
				createOutput(model),
				new AssistantMessageEventStream(),
				model,
			),
		).rejects.toThrow("OpenAI Responses stream completed with an unfinished tool call: bash (call_1|fc_1)");
	});

	// https://github.com/earendil-works/pi/issues/9974
	it("rejects parallel tool calls without output_index instead of running mixed-up calls", async () => {
		const model = createModel();

		await expect(
			processResponsesStream(
				createToolCallsWithoutOutputIndexEvents(),
				createOutput(model),
				new AssistantMessageEventStream(),
				model,
			),
		).rejects.toThrow("OpenAI Responses stream completed with an unfinished tool call: bash (call_a|fc_a)");
	});

	async function outputOf(events: Record<string, unknown>[]): Promise<AssistantMessage> {
		const model = createModel();
		const output = createOutput(model);
		await processResponsesStream(
			(async function* () {
				for (const event of events) yield event as unknown as ResponseStreamEvent;
			})(),
			output,
			new AssistantMessageEventStream(),
			model,
		);
		return output;
	}
	const call = (id: string, args: string) => ({
		type: "function_call",
		id: `fc_${id}`,
		call_id: `call_${id}`,
		name: "bash",
		arguments: args,
	});
	const added = (item: object, output_index = 0) => ({ type: "response.output_item.added", output_index, item });
	const done = (item: object, output_index = 0) => ({ type: "response.output_item.done", output_index, item });
	const completed = { type: "response.completed", response: { id: "resp_1", status: "completed" } };

	it("takes a tool call whose output_item.done is repeated once", async () => {
		const a = call("a", '{"command":"echo a"}');
		const custom = { type: "custom_tool_call", id: "ct_1", call_id: "call_c", name: "patch", input: "text" };
		const output = await outputOf([
			added({ ...a, arguments: "" }),
			done(a),
			done(a),
			done(custom, 1),
			done(custom, 1),
			// Another call, although a server gave it the same ids.
			done(call("a", '{"command":"echo b"}'), 2),
			completed,
		]);
		expect(output.content.map((block) => block.type === "toolCall" && block.arguments)).toEqual([
			{ command: "echo a" },
			{ input: "text" },
			{ command: "echo b" },
		]);
		expect(output.stopReason).toBe("toolUse");
	});

	it("rejects a tool call that is opened after the terminal event and never ends", async () => {
		await expect(
			outputOf([
				completed,
				added(call("a", "")),
				{ type: "response.function_call_arguments.delta", output_index: 0, delta: '{"command":"echo' },
			]),
		).rejects.toThrow("unfinished tool call: bash (call_a|fc_a)");
	});

	it("keeps the output limit as the stop reason when a final answer item follows it", async () => {
		const output = await outputOf([
			done(call("a", '{"command":"echo a"}')),
			{
				type: "response.incomplete",
				response: { id: "resp_1", status: "incomplete", incomplete_details: { reason: "max_output_tokens" } },
			},
			done({ type: "message", id: "msg_1", role: "assistant", phase: "final_answer", content: [] }, 1),
		]);
		expect(output.stopReason).toBe("length");
	});

	it("still takes the end of a tool call that comes after the terminal event", async () => {
		const a = call("a", '{"command":"echo a"}');
		const output = await outputOf([added({ ...a, arguments: "" }), completed, done(a)]);
		expect(output.stopReason).toBe("toolUse");
		expect(output.content).toMatchObject([{ type: "toolCall", arguments: { command: "echo a" } }]);
	});

	it("forwards parsed provider stream events in order", async () => {
		const model = createModel();
		const context = normalizeContext({
			systemPrompt: "",
			messages: [{ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 }],
			tools: [],
		});
		const providerEvents: unknown[] = [];
		const eventModels: Model<Api>[] = [];
		const stream = streamOpenAIResponses(model, context, {
			apiKey: "test",
			onProviderStreamEvent: async (event, eventModel) => {
				await Promise.resolve();
				providerEvents.push(event);
				eventModels.push(eventModel);
			},
		});

		await stream.result();

		expect(providerEvents).toHaveLength(3);
		expect(providerEvents.map((event) => (event as ResponseStreamEvent).type)).toEqual([
			"response.created",
			"response.output_item.added",
			"response.reasoning_text.delta",
		]);
		expect(eventModels).toEqual([model, model, model]);
	});

	it("emits an error final result when the wrapper stream ends before a terminal response event", async () => {
		const model = createModel();
		const context = normalizeContext({
			systemPrompt: "",
			messages: [{ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 }],
			tools: [],
		});
		const stream = streamOpenAIResponses(model, context, { apiKey: "test" });
		const events: AssistantMessageEvent[] = [];
		let initialStopReason: AssistantMessage["stopReason"] | undefined;

		for await (const event of stream) {
			if (event.type === "start") initialStopReason = event.partial.stopReason;
			events.push(event);
		}

		const result = await stream.result();
		const lastEvent = events.at(-1);
		expect(initialStopReason).toBe("pending");
		expect(lastEvent?.type).toBe("error");
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("OpenAI Responses stream ended before a terminal response event");
	});

	it.each([
		{ phases: ["commentary", "commentary"], expected: ["pending", "pending"] },
		{ phases: ["final_answer", "final_answer"], expected: ["stop", "stop"] },
		{ phases: ["commentary", "final_answer"], expected: ["pending", "stop"] },
	] as const)("tracks message phases $phases", async ({ phases, expected }) => {
		const model = createModel();
		const output = createOutput(model);
		const stream = new AssistantMessageEventStream();
		const observedStopReasons: AssistantMessage["stopReason"][] = [];
		const push = stream.push.bind(stream);
		stream.push = (event) => {
			if ("partial" in event) observedStopReasons.push(event.partial.stopReason);
			push(event);
		};

		await processResponsesStream(createPhasedMessageEvents(phases), output, stream, model);

		expect(observedStopReasons).toEqual(expected);
		expect(output.stopReason).toBe("stop");
	});

	it("replaces a provisional final-answer stop with an incomplete terminal reason", async () => {
		const model = createModel();
		const output = createOutput(model);
		const stream = new AssistantMessageEventStream();
		const observedStopReasons: AssistantMessage["stopReason"][] = [];
		const push = stream.push.bind(stream);
		stream.push = (event) => {
			if ("partial" in event) observedStopReasons.push(event.partial.stopReason);
			push(event);
		};

		await processResponsesStream(
			createPhasedMessageEvents(["final_answer", "final_answer"], "incomplete"),
			output,
			stream,
			model,
		);

		expect(observedStopReasons).toEqual(["stop", "stop"]);
		expect(output.stopReason).toBe("length");
	});

	it("finalizes completed terminal events as stop", async () => {
		const model = createModel();
		const output = createOutput(model);
		const stream = new AssistantMessageEventStream();

		await processResponsesStream(createCompletedEvents(), output, stream, model);

		expect(output.responseId).toBe("resp_completed");
		expect(output.stopReason).toBe("stop");
		expect(output.rawStopReason).toBe("completed");
		expect(output.usage).toMatchObject({
			input: 15,
			output: 7,
			cacheRead: 2,
			cacheWrite: 3,
			totalTokens: 27,
		});
	});

	it("finalizes incomplete terminal events as length stops", async () => {
		const model = createModel();
		const output = createOutput(model);
		const stream = new AssistantMessageEventStream();

		await processResponsesStream(createIncompleteEvents(), output, stream, model);

		expect(output.responseId).toBe("resp_incomplete");
		expect(output.stopReason).toBe("length");
		expect(output.rawStopReason).toBe("incomplete.max_output_tokens");
		expect(output.usage).toMatchObject({
			input: 25,
			output: 12,
			cacheRead: 5,
			cacheWrite: 0,
			totalTokens: 42,
		});
	});

	it("finalizes content-filtered incomplete responses as non-retryable errors", async () => {
		const model = createModel();
		const output = createOutput(model);
		const stream = new AssistantMessageEventStream();

		await processResponsesStream(createIncompleteEvents("content_filter"), output, stream, model);

		expect(output.stopReason).toBe("error");
		expect(output.rawStopReason).toBe("incomplete.content_filter");
		expect(output.errorMessage).toBe("Response incomplete: content_filter");
	});

	it("preserves unknown provider incomplete reasons as non-retryable errors", async () => {
		const model = createModel();
		const output = createOutput(model);
		const stream = new AssistantMessageEventStream();

		await processResponsesStream(createIncompleteEvents("max_time_limit"), output, stream, model);

		expect(output.stopReason).toBe("error");
		expect(output.rawStopReason).toBe("incomplete.max_time_limit");
		expect(output.errorMessage).toBe("Response incomplete: max_time_limit");
	});

	it("rejects failed terminal events with the provider error", async () => {
		const model = createModel();
		const output = createOutput(model);
		const stream = new AssistantMessageEventStream();

		await expect(processResponsesStream(createFailedEvents(), output, stream, model)).rejects.toThrow(
			"server_error: boom",
		);
		expect(output.rawStopReason).toBe("failed");
	});
});
