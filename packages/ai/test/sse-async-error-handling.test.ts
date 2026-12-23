import { Stream } from "openai/core/streaming";
import { describe, expect, it } from "vitest";
import { consumeOpenAIStream, iterateOpenAIStream } from "../src/api/openai-sse.ts";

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
});
