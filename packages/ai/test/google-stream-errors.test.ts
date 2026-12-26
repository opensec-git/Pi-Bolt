import { getEventListeners } from "node:events";
import type { GenerateContentParameters } from "@google/genai";
import { describe, expect, it } from "vitest";
import { streamSimple as streamGoogleGenerativeAI } from "../src/api/google-generative-ai.ts";
import { streamSimple as streamGoogleVertex } from "../src/api/google-vertex.ts";
import type { Api, FetchFunction, Model, SimpleStreamOptions } from "../src/types.ts";
import { isRetryableAssistantError } from "../src/utils/retry.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

const context = normalizeContext({
	messages: [{ role: "user", content: "hello", timestamp: 1 }],
});

function createModel<TApi extends Api>(api: TApi): Model<TApi> {
	return {
		id: "test-model",
		name: "Test Model",
		api,
		provider: "test-provider",
		baseUrl: "https://upstream.test/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 10_000,
		maxTokens: 1_000,
	};
}

function createFetch(body: string): FetchFunction {
	return async () =>
		new Response(body, {
			status: 200,
			headers: { "content-type": "text/event-stream" },
		});
}

const safetyRatings = [
	{
		category: "HARM_CATEGORY_SEXUALLY_EXPLICIT",
		probability: "HIGH",
	},
];

const adapters = [
	{
		name: "Google Generative AI",
		feedback: { blockReason: "PROHIBITED_CONTENT", safetyRatings },
		expectedBlockError:
			"Google prompt blocked: PROHIBITED_CONTENT. Safety rating: HARM_CATEGORY_SEXUALLY_EXPLICIT (HIGH)",
		expectedEmptyError: "Google stream ended without a finish reason after receiving 0 chunks",
		createStream: (fetch: FetchFunction, options?: SimpleStreamOptions) =>
			streamGoogleGenerativeAI(createModel("google-generative-ai"), context, {
				apiKey: "test-key",
				fetch,
				...options,
			}),
	},
	{
		name: "Google Vertex",
		feedback: { blockReason: "PROHIBITED_CONTENT", blockReasonMessage: "Blocked by policy", safetyRatings },
		expectedBlockError:
			"Google Vertex prompt blocked: PROHIBITED_CONTENT. Blocked by policy. Safety rating: HARM_CATEGORY_SEXUALLY_EXPLICIT (HIGH)",
		expectedEmptyError: "Google Vertex stream ended without a finish reason after receiving 0 chunks",
		createStream: (fetch: FetchFunction, options?: SimpleStreamOptions) =>
			streamGoogleVertex(createModel("google-vertex"), context, { apiKey: "test-key", fetch, ...options }),
	},
];

describe("Google stream errors", () => {
	// Regression for #12330.
	it.each(adapters)(
		"distinguishes a blocked prompt from an empty $name stream",
		async ({ feedback, expectedBlockError, expectedEmptyError, createStream }) => {
			const blocked = await createStream(
				createFetch(`data: ${JSON.stringify({ promptFeedback: feedback })}\n\n`),
			).result();
			const empty = await createStream(createFetch("")).result();

			expect(blocked.stopReason).toBe("error");
			expect(blocked.errorMessage).toBe(expectedBlockError);
			expect(isRetryableAssistantError(blocked)).toBe(false);
			expect(empty.stopReason).toBe("error");
			expect(empty.errorMessage).toBe(expectedEmptyError);
			expect(isRetryableAssistantError(empty)).toBe(true);
		},
	);

	it.each(adapters)("fails when the $name response headers do not arrive in time", async ({ createStream }) => {
		const fetch: FetchFunction = (_url, init) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
			});

		const message = await createStream(fetch, { timeoutMs: 5 }).result();

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toBe("Google response headers timed out after 5ms");
		expect(isRetryableAssistantError(message)).toBe(true);
	});

	it.each(adapters)("does not end a $name stream that is longer than the timeout", async ({ createStream }) => {
		const timeoutMs = 20;
		const chunk = { candidates: [{ content: { role: "model", parts: [{ text: "Hello" }] }, finishReason: "STOP" }] };
		let signal: AbortSignal | null | undefined;
		const fetch: FetchFunction = async (_url, init) => {
			signal = init?.signal;
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					// The answer comes after a timer that was started later than the timeout and runs longer.
					setTimeout(() => {
						if (signal?.aborted) return controller.error(signal.reason);
						controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
						controller.close();
					}, timeoutMs * 2);
				},
			});
			return new Response(body, { headers: { "content-type": "text/event-stream" } });
		};

		const message = await createStream(fetch, { timeoutMs }).result();

		expect(message.stopReason).toBe("stop");
		expect(message.content).toMatchObject([{ type: "text", text: "Hello" }]);
	});

	it.each(adapters)("stops a $name stream when the caller aborts, also with a timeout", async ({ createStream }) => {
		const caller = new AbortController();
		const fetch: FetchFunction = async (_url, init) => {
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
				},
				pull() {
					caller.abort();
				},
			});
			return new Response(body, { headers: { "content-type": "text/event-stream" } });
		};

		const message = await createStream(fetch, { timeoutMs: 60_000, signal: caller.signal }).result();

		expect(message.stopReason).toBe("aborted");
	});

	it.each(adapters)("stops the $name transport if a stream observer throws", async ({ createStream }) => {
		const caller = new AbortController();
		let stopped = false;
		const fetch: FetchFunction = async (_url, init) => {
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					init?.signal?.addEventListener("abort", () => {
						stopped = true;
						controller.error(init.signal?.reason);
					});
					controller.enqueue(new TextEncoder().encode('data: {"responseId":"first"}\n\n'));
				},
				cancel() {
					stopped = true;
				},
			});
			return new Response(body, { headers: { "content-type": "text/event-stream" } });
		};

		const message = await createStream(fetch, {
			signal: caller.signal,
			onProviderStreamEvent() {
				throw new Error("Observer failed");
			},
		}).result();

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("Observer failed");
		expect(stopped).toBe(true);
		expect(caller.signal.aborted).toBe(false);
		expect(getEventListeners(caller.signal, "abort")).toHaveLength(0);
	});

	it.each(adapters)("releases the caller's abort listener after a $name response", async ({ createStream }) => {
		const caller = new AbortController();
		const fetch = createFetch('data: {"candidates":[{"finishReason":"STOP"}]}\n\n');
		const message = await createStream(fetch, { signal: caller.signal }).result();

		expect(message.stopReason).toBe("stop");
		expect(getEventListeners(caller.signal, "abort")).toHaveLength(0);
	});

	it.each(adapters)("skips buffered $name calls when the observer aborts", async ({ createStream }) => {
		const caller = new AbortController();
		const frames = [{ text: "first" }, { functionCall: { name: "read", args: { path: "a" } } }];
		const fetch = createFetch(
			frames.map((part) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [part] } }] })}\n\n`).join(""),
		);
		let seen = 0;
		const message = await createStream(fetch, {
			signal: caller.signal,
			async onProviderStreamEvent() {
				seen++;
				await Promise.resolve();
				caller.abort();
			},
		}).result();

		expect(message.stopReason).toBe("aborted");
		expect(seen).toBe(1);
		expect(message.content).toEqual([]);
	});

	it.each(adapters)("does not send a $name payload cancelled while the hook replaces it", async ({ createStream }) => {
		const caller = new AbortController();
		let sent = false;
		const fetch: FetchFunction = async () => {
			sent = true;
			return new Response("");
		};
		const message = await createStream(fetch, {
			signal: caller.signal,
			onPayload(payload) {
				const { model, contents } = payload as GenerateContentParameters;
				caller.abort();
				return { model, contents };
			},
		}).result();

		expect(message.stopReason).toBe("aborted");
		expect(sent).toBe(false);
	});
});
