import { Stream } from "openai/core/streaming";
import { describe, expect, it } from "vitest";
import { consumeOpenAIStream } from "../src/api/openai-sse.ts";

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
});
