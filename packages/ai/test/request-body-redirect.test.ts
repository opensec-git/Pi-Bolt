import { afterAll, describe, expect, it, vi } from "vitest";
import { stream } from "../src/api/openai-completions.ts";
import type { Model } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

// A Bun 1.5 without composite Blob parts streams large bodies. Its version is read when the module loads, and a function
// named "fetch" that prints as native code is taken for the runtime's own.
const runtime = vi.hoisted(() => {
	const scope = globalThis as { Bun?: unknown };
	const before = { Bun: scope.Bun, fetch: globalThis.fetch };
	const bodies: unknown[] = [];
	const answer = async (_input: unknown, init?: RequestInit) => {
		bodies.push(init?.body);
		// What Bun does with a redirect that repeats the request.
		if (init?.body instanceof ReadableStream) {
			throw new TypeError("Request body is a ReadableStream and cannot be replayed for this redirect");
		}
		const chunk = { id: "1", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] };
		return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
			headers: { "content-type": "text/event-stream" },
		});
	};
	scope.Bun = { version: "1.5.1" };
	globalThis.fetch = Object.defineProperty(answer.bind(undefined), "name", {
		value: "fetch",
	}) as unknown as typeof globalThis.fetch;
	return { scope, before, bodies };
});

afterAll(() => {
	if (runtime.before.Bun === undefined) delete runtime.scope.Bun;
	else runtime.scope.Bun = runtime.before.Bun;
	globalThis.fetch = runtime.before.fetch;
});

describe("a large request behind a redirect", () => {
	it("is sent again in one piece, and so are the ones after it", async () => {
		const model: Model<"openai-completions"> = {
			id: "test-model",
			name: "Test model",
			api: "openai-completions",
			provider: "test",
			baseUrl: "https://provider.example/v1",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 1000,
		};
		const content = "x".repeat(300 * 1024);
		const send = () =>
			stream(model, normalizeContext({ messages: [{ role: "user", content, timestamp: 1 }] }), {
				apiKey: "key",
				maxRetries: 0,
			}).result();
		// Two at once: both were streamed when the redirect came.
		for (const reply of await Promise.all([send(), send()])) {
			expect(reply.stopReason, reply.errorMessage).toBe("stop");
		}
		expect(runtime.bodies.map((body) => body instanceof ReadableStream)).toEqual([true, true, false, false]);
		const sent = JSON.parse(new TextDecoder().decode(runtime.bodies[2] as Uint8Array)) as {
			messages: { content: unknown }[];
		};
		expect(sent.messages[0]?.content).toBe(content);

		expect((await send()).stopReason).toBe("stop");
		expect(runtime.bodies.map((body) => body instanceof ReadableStream)).toEqual([true, true, false, false, false]);
	});
});
