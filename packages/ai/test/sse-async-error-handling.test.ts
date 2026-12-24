import { Stream } from "openai/core/streaming";
import { describe, expect, it } from "vitest";
import { stream as streamResponses } from "../src/api/openai-responses.ts";
import { consumeOpenAIStream, iterateOpenAIStream } from "../src/api/openai-sse.ts";
import type { AssistantMessage, Model } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

function sseResponse(chunks: string[]): Response {
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) {
				controller.enqueue(encoder.encode(chunk));
			}
			controller.close();
		},
	});
	return new Response(body, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

describe("SSE async consumer error ordering", () => {
	it("settles a pending async chunk promise before propagating a later error event in the same TCP read", async () => {
		const controller = new AbortController();
		const stream = new Stream<unknown>(async function* () {}, controller);
		const response = sseResponse([
			'data: {"id":"1","choices":[{"delta":{"content":"hi"}}]}\n\n' +
				'event: error\ndata: {"error":{"message":"boom"}}\n\n',
		]);

		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => {
			unhandled.push(reason);
		};
		process.on("unhandledRejection", onUnhandled);
		try {
			await expect(
				consumeOpenAIStream(stream, response, () => {
					return new Promise<void>((_, reject) => {
						setTimeout(() => reject(new Error("async hook failed")), 5);
					});
				}),
			).rejects.toThrow("async hook failed");
			await new Promise((r) => setTimeout(r, 25));
			expect(unhandled).toEqual([]);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});

	it("does not swallow a rejected async chunk promise when [DONE] arrives in the same TCP read", async () => {
		const controller = new AbortController();
		const stream = new Stream<unknown>(async function* () {}, controller);
		const response = sseResponse([
			'data: {"id":"1","choices":[{"delta":{"content":"hi"}}]}\n\n' + "data: [DONE]\n\n",
		]);

		await expect(
			consumeOpenAIStream(stream, response, () => {
				return Promise.reject(new Error("last chunk hook boom"));
			}),
		).rejects.toThrow("last chunk hook boom");
	});

	it("passes on an abort error of the consumer's own while the request goes on", async () => {
		const stream = () => new Stream<unknown>(async function* () {}, new AbortController());
		const own = () => new DOMException("the observer's own request was aborted", "AbortError");
		const chunks = ['data: {"id":"1","choices":[{"delta":{"content":"hi"}}]}\n\n'];
		await expect(
			consumeOpenAIStream(stream(), sseResponse(chunks), () => {
				throw own();
			}),
		).rejects.toThrow("the observer's own request was aborted");
		await expect(consumeOpenAIStream(stream(), sseResponse(chunks), () => Promise.reject(own()))).rejects.toThrow(
			"the observer's own request was aborted",
		);
	});

	it("reports a body that breaks off with an abort error nobody asked for", async () => {
		const broken = () =>
			new Response(
				new ReadableStream<Uint8Array>({
					pull(controller) {
						controller.error(new DOMException("connection aborted", "AbortError"));
					},
				}),
			);
		const read = async () => {
			for await (const _ of iterateOpenAIStream(
				new Stream(async function* () {}, new AbortController()),
				broken(),
			)) {
				// Nothing arrives.
			}
		};
		await expect(read()).rejects.toThrow("connection aborted");
		await expect(
			consumeOpenAIStream(new Stream(async function* () {}, new AbortController()), broken(), () => {}),
		).rejects.toThrow("connection aborted");
	});

	it.each([true, false])(
		"keeps a complete Responses reply whose connection breaks off after it (direct consumer: %s)",
		async (direct) => {
			const events = [
				{
					type: "response.output_item.done",
					output_index: 0,
					item: {
						type: "message",
						id: "msg_1",
						role: "assistant",
						status: "completed",
						content: [{ type: "output_text", text: "Hello", annotations: [] }],
					},
				},
				{ type: "response.completed", response: { id: "resp_1", status: "completed", output: [] } },
			];
			let reads = 0;
			const model: Model<"openai-responses"> = {
				id: "test-model",
				name: "Test model",
				api: "openai-responses",
				provider: "openai",
				baseUrl: "https://provider.example/v1",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 100000,
				maxTokens: 1000,
			};
			const stream = streamResponses(
				model,
				normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 1 }] }),
				{
					apiKey: "key",
					fetch: async () =>
						new Response(
							new ReadableStream<Uint8Array>(
								{
									pull(controller) {
										const event = events[reads++];
										if (event) {
											const text = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
											controller.enqueue(new TextEncoder().encode(text));
										} else controller.error(new Error("connection reset"));
									},
								},
								{ highWaterMark: 0 },
							),
							{ headers: { "content-type": "text/event-stream" } },
						),
				},
			);
			const consuming = direct ? stream.consume(() => undefined) : undefined;
			const message: AssistantMessage = await stream.result();
			await consuming;
			expect(message.stopReason, message.errorMessage).toBe("stop");
			expect(message.content).toMatchObject([{ type: "text", text: "Hello" }]);
		},
	);
});
