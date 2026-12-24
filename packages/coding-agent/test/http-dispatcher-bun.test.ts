import http from "node:http";
import net, { type AddressInfo } from "node:net";
import type { Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { RUNTIME_FETCH_WRAPPER } from "@earendil-works/pi-ai/utils/request-body";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import * as undici from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type * as Config from "../src/config.ts";
import {
	configureHttpDispatcher,
	createBunIdleTimeoutFetch,
	createBunResendingFetch,
	setStreamDeliveryInterval,
} from "../src/core/http-dispatcher.ts";

vi.mock("../src/config.ts", async (importOriginal) => ({
	...(await importOriginal<typeof Config>()),
	isBunRuntime: true,
}));

// Stands in for Bun's fetch: http-dispatcher.ts takes the global fetch as Bun's own when it loads. A bound function
// named "fetch" prints as native code, so pi-ai's request-body.ts takes it for the runtime's own too. It answers
// requests to upstream.test (the model below) itself.
const runtimeFetch = vi.hoisted(() => {
	const nodeFetch = globalThis.fetch;
	const inits: (RequestInit | undefined)[] = [];
	const record = async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
		inits.push(init);
		if (/^https:\/\/upstream\.test\//i.test(String(input instanceof Request ? input.url : input))) {
			return new Response("{}", { status: 400 });
		}
		return nodeFetch(input, init);
	};
	const fetch = Object.defineProperty(record.bind(undefined), "name", { value: "fetch" });
	globalThis.fetch = fetch as typeof globalThis.fetch;
	return { nodeFetch, fetch, inits };
});

afterAll(() => {
	globalThis.fetch = runtimeFetch.nodeFetch;
});

// First in the file: the timer that watches the reads is one for the whole process, and other tests start it too.
describe("Bun idle timeout fetch, a response that is dropped", () => {
	it("lets go of a response that is not read to its end", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
		try {
			const fetch = createBunIdleTimeoutFetch(
				(async () =>
					new Response(
						new ReadableStream<Uint8Array>({ pull: (controller) => controller.enqueue(new Uint8Array(4)) }),
					)) as typeof globalThis.fetch,
				30_000,
			);
			const read = (await fetch("https://upstream.test/part")).body?.getReader();
			expect((await read?.read())?.value).toHaveLength(4);
			await vi.advanceTimersByTimeAsync(1_000);
			// Nothing waits for the server, so nothing watches it or holds the response.
			expect(vi.getTimerCount()).toBe(0);
			// It can still be read on.
			expect((await read?.read())?.value).toHaveLength(4);
			await read?.cancel();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("http dispatcher on Bun", () => {
	afterEach(() => {
		configureHttpDispatcher();
		runtimeFetch.inits.length = 0;
	});

	it("asks for a model's answer in parts at most every interval, and leaves other requests alone", async () => {
		configureHttpDispatcher();
		setStreamDeliveryInterval(34);
		try {
			await globalThis.fetch("https://upstream.test/v1/messages", { method: "POST", body: "{}" });
			expect(runtimeFetch.inits.at(-1)).toMatchObject({ method: "POST", body: "{}", deliveryInterval: 34 });
			await globalThis.fetch("https://upstream.test/v1/models");
			expect(runtimeFetch.inits.at(-1)).toBeUndefined();
			// (Options whose fields are not their own would lose them in a copy.)
			class PostOptions {
				get method() {
					return "POST";
				}
				get body() {
					return "{}";
				}
			}
			const options = new PostOptions();
			await globalThis.fetch("https://upstream.test/v1/messages", options);
			expect(runtimeFetch.inits.at(-1)).toBe(options);
		} finally {
			setStreamDeliveryInterval(0);
		}
		const init = { method: "POST", body: "{}" };
		await globalThis.fetch("https://upstream.test/v1/messages", init);
		expect(runtimeFetch.inits.at(-1)).toBe(init);
	});

	it("sends https requests through HTTP_PROXY when no other proxy is set, as on Node", async () => {
		const names = ["http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"];
		const send = async (url: string, init?: RequestInit) => {
			configureHttpDispatcher();
			await globalThis.fetch(url, init);
			return runtimeFetch.inits.at(-1);
		};
		const url = "https://upstream.test/v1/messages";
		const init = { method: "POST", body: "{}" };
		try {
			for (const name of names) vi.stubEnv(name, undefined);
			expect(await send(url, init)).toBe(init);
			vi.stubEnv("HTTP_PROXY", "http://proxy.test:8080");
			expect(await send(url, init)).toEqual({ ...init, proxy: "http://proxy.test:8080" });
			expect(await send(url.replace("https:", "HTTPS:"), init)).toEqual({
				...init,
				proxy: "http://proxy.test:8080",
			});
			const request = new Request("https://caller.test/", init);
			expect(await send(url, request)).toEqual({ proxy: "http://proxy.test:8080" });
			// A proxy without a scheme is an http one; Bun's `proxy` option takes no other kind than http and https.
			vi.stubEnv("HTTP_PROXY", "proxy.test:8080");
			expect(await send(url, init)).toEqual({ ...init, proxy: "http://proxy.test:8080" });
			for (const unusable of ["socks5://proxy.test:1080", "http://"]) {
				vi.stubEnv("HTTP_PROXY", unusable);
				expect(await send(url, init)).toBe(init);
			}
			// Bun reads these itself.
			vi.stubEnv("HTTPS_PROXY", "http://secure-proxy.test:8080");
			expect(await send(url, init)).toBe(init);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("has no preconnect when https requests go through HTTP_PROXY: Bun's would connect directly", () => {
		for (const name of ["http_proxy", "https_proxy", "all_proxy", "HTTPS_PROXY", "ALL_PROXY"]) {
			vi.stubEnv(name, undefined);
		}
		const bunFetch = Object.assign(async () => new Response(), { preconnect: () => {} });
		vi.stubEnv("HTTP_PROXY", undefined);
		configureHttpDispatcher();
		expect(createBunResendingFetch(bunFetch)).toHaveProperty("preconnect");
		vi.stubEnv("HTTP_PROXY", "http://proxy.test:8080");
		configureHttpDispatcher();
		expect(createBunResendingFetch(bunFetch)).not.toHaveProperty("preconnect");
	});

	it("passes a Request given as the options on as it is", async () => {
		const request = new Request("https://caller.test/v1/messages", { method: "POST", body: "{}" });
		configureHttpDispatcher();
		setStreamDeliveryInterval(34);
		try {
			await globalThis.fetch("https://upstream.test/v1/messages", request);
			expect(runtimeFetch.inits.at(-1)).toBe(request);
		} finally {
			setStreamDeliveryInterval(0);
		}
		const sent: Array<[unknown, RequestInit | undefined]> = [];
		const fetch = createBunIdleTimeoutFetch(
			(async (input: unknown, init?: RequestInit) => {
				sent.push([input, init]);
				return new Response("ok");
			}) as typeof globalThis.fetch,
			0,
		);
		await fetch("https://upstream.test/v1/messages", request);
		const input = sent[0]![0] as Request;
		expect([input.url, input.method, await input.text()]).toEqual([
			"https://upstream.test/v1/messages",
			"POST",
			"{}",
		]);
	});

	it("asks for every part at once when the idle timeout is about as short as the interval", async () => {
		setStreamDeliveryInterval(31);
		try {
			for (const [timeoutMs, interval] of [
				[20, undefined],
				[1_000, 31],
			] as const) {
				configureHttpDispatcher(timeoutMs);
				await globalThis.fetch("https://upstream.test/v1/messages", { method: "POST", body: "{}" });
				const init = expect(runtimeFetch.inits.at(-1));
				if (interval === undefined) init.not.toHaveProperty("deliveryInterval");
				else init.toHaveProperty("deliveryInterval", interval);
			}
		} finally {
			setStreamDeliveryInterval(0);
		}
	});

	it("keeps the options an object of a caller's class has from its class", async () => {
		class PostOptions {
			get method() {
				return "POST";
			}
			get body() {
				return "{}";
			}
			headers = { "x-own": "1" };
		}
		configureHttpDispatcher(0);
		await globalThis.fetch("https://upstream.test/v1/messages", new PostOptions());
		expect(runtimeFetch.inits.at(-1)).toMatchObject({ method: "POST", body: "{}", headers: { "x-own": "1" } });
	});

	it("leaves the global dispatcher alone and Bun's own timer on with the default timeout", async () => {
		const dispatcher = undici.getGlobalDispatcher();
		configureHttpDispatcher();
		expect(undici.getGlobalDispatcher()).toBe(dispatcher);
		// (Only the wrapper that sends a request again on a closed kept connection: createBunResendingFetch.)
		expect((globalThis.fetch as { [RUNTIME_FETCH_WRAPPER]?: unknown })[RUNTIME_FETCH_WRAPPER]).toBe(
			runtimeFetch.fetch,
		);
		await globalThis.fetch("data:,x");
		expect(runtimeFetch.inits.at(-1)).toBeUndefined();
	});

	it("still rejects an invalid timeout", () => {
		expect(() => configureHttpDispatcher(-1)).toThrow("Invalid HTTP idle timeout: -1");
	});

	// #206: Bun's own 5-minute idle timer ignored httpIdleTimeoutMs, so "disabled" still failed with
	// "The operation timed out." when a slow local model sent nothing for about 6 minutes.
	it("turns off Bun's own idle timer when the timeout is disabled or changed, and restores the default", async () => {
		configureHttpDispatcher(0);
		expect(globalThis.fetch).not.toBe(runtimeFetch.fetch);
		await globalThis.fetch("data:,x");
		expect(runtimeFetch.inits.at(-1)).toMatchObject({ timeout: false });

		configureHttpDispatcher(60_000);
		await globalThis.fetch("data:,x");
		expect(runtimeFetch.inits.at(-1)).toMatchObject({ timeout: false });

		configureHttpDispatcher();
		await globalThis.fetch("data:,x");
		expect(runtimeFetch.inits.at(-1)).toBeUndefined();
	});

	// The wrapper must not cost pi-ai the request body bytes it keeps between requests (#202).
	it("still lets pi-ai send the request body as cached bytes through the wrapper", async () => {
		configureHttpDispatcher(60_000);
		expect(globalThis.fetch).not.toBe(runtimeFetch.fetch);
		const model: Model<"openai-completions"> = {
			id: "test-model",
			name: "Test Model",
			api: "openai-completions",
			provider: "test-provider",
			baseUrl: "https://upstream.test/v1",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 100_000,
			maxTokens: 1_000,
		};
		const context = normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 0 }] });
		await streamSimple(model, context, { apiKey: "k", maxRetries: 0, sessionId: "s" }).result();
		const body = runtimeFetch.inits.at(-1)?.body;
		expect(body).toBeInstanceOf(Blob);
		expect(JSON.parse(await (body as Blob).text())).toMatchObject({ model: "test-model", stream: true });
	});

	it("keeps a fetch another module installed", () => {
		const replaced = async () => new Response("replaced");
		globalThis.fetch = replaced as typeof globalThis.fetch;
		try {
			configureHttpDispatcher(0);
			expect(globalThis.fetch).toBe(replaced);
		} finally {
			globalThis.fetch = runtimeFetch.fetch;
		}
	});
});

// #206: the idle timeout Bun's fetch gets instead of its own timer.
describe("Bun idle timeout fetch", () => {
	const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
	let server: http.Server;
	let baseUrl: string;

	beforeAll(async () => {
		server = http.createServer(async (request, response) => {
			const [, headerDelay = "0", gap = "0"] = request.url?.split("/") ?? [];
			await sleep(Number(headerDelay));
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write("data: 1\n\n");
			await sleep(Number(gap));
			response.end("data: 2\n\n");
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});

	afterAll(async () => {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});

	it("waits for slow headers and a slow stream when disabled", async () => {
		const fetch = createBunIdleTimeoutFetch(runtimeFetch.nodeFetch, 0);
		const response = await fetch(`${baseUrl}/300/300`);
		expect(await response.text()).toBe("data: 1\n\ndata: 2\n\n");
	});

	it("waits for slow headers and a slow stream when the timeout is longer than a timer holds", async () => {
		// 35 days: setTimeout() would fire such a timer after 1 ms.
		const fetch = createBunIdleTimeoutFetch(runtimeFetch.nodeFetch, 3_000_000_000);
		const response = await fetch(`${baseUrl}/50/50`);
		expect(await response.text()).toBe("data: 1\n\ndata: 2\n\n");
	});

	it("waits for headers and a stream that are slower than Bun's timer but within the timeout", async () => {
		const fetch = createBunIdleTimeoutFetch(runtimeFetch.nodeFetch, 1_000);
		const response = await fetch(`${baseUrl}/300/300`);
		expect(response.status).toBe(200);
		expect(response.url).toBe(`${baseUrl}/300/300`);
		expect(await response.text()).toBe("data: 1\n\ndata: 2\n\n");
	});

	it("fails when the headers take longer than the timeout", async () => {
		const fetch = createBunIdleTimeoutFetch(runtimeFetch.nodeFetch, 100);
		await expect(fetch(`${baseUrl}/1000/0`)).rejects.toMatchObject({
			name: "TimeoutError",
			message: "No data from the server for 0.1 s (HTTP idle timeout)",
		});
	});

	it("fails when the stream stalls longer than the timeout", async () => {
		const fetch = createBunIdleTimeoutFetch(runtimeFetch.nodeFetch, 100);
		const response = await fetch(`${baseUrl}/0/1000`);
		const reader = (response.body as ReadableStream<Uint8Array>).getReader();
		expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: 1\n\n");
		await expect(reader.read()).rejects.toMatchObject({ name: "TimeoutError" });
	});

	it("does not count the time the reader spends between reads", async () => {
		const fetch = createBunIdleTimeoutFetch(runtimeFetch.nodeFetch, 200);
		const response = await fetch(`${baseUrl}/0/0`);
		await sleep(400);
		expect(await response.text()).toBe("data: 1\n\ndata: 2\n\n");
	});

	it("does not count a pause of the reader in which the server sent nothing", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			let send = (_text: string) => {};
			const upstream = new ReadableStream<Uint8Array>({
				start(controller) {
					send = (text) => controller.enqueue(new TextEncoder().encode(text));
				},
			});
			const fetch = createBunIdleTimeoutFetch((async () => new Response(upstream)) as typeof globalThis.fetch, 200);
			const response = await fetch("https://upstream.test/pause");
			const reader = (response.body as ReadableStream<Uint8Array>).getReader();
			send("1");
			expect(new TextDecoder().decode((await reader.read()).value)).toBe("1");
			await vi.advanceTimersByTimeAsync(1_000);
			send("2");
			expect(new TextDecoder().decode((await reader.read()).value)).toBe("2");
		} finally {
			vi.useRealTimers();
		}
	});

	it("still ends the request when the caller aborts", async () => {
		const fetch = createBunIdleTimeoutFetch(runtimeFetch.nodeFetch, 0);
		const controller = new AbortController();
		const request = fetch(`${baseUrl}/1000/0`, { signal: controller.signal });
		controller.abort();
		await expect(request).rejects.toMatchObject({ name: "AbortError" });
	});
});

/**
 * Bun's fetch on a kept-alive connection: a request sent on it as the server closes it fails with ECONNRESET, and Bun does
 * not send it again. This stands in for Bun's fetch: node:http with kept connections, which fails so too (Node's own
 * fetch, undici, sends the request again itself).
 */
function keptConnectionFetch(agent: http.Agent): typeof globalThis.fetch {
	return (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) =>
		new Promise<Response>((resolve, reject) => {
			const request = http.request(String(input), { method: init?.method ?? "GET", agent }, (response) => {
				const body = new ReadableStream<Uint8Array>({
					start(controller) {
						response.on("data", (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
						response.on("end", () => controller.close());
						response.on("error", (error) => controller.error(error));
						response.on("aborted", () =>
							controller.error(Object.assign(new Error("aborted"), { code: "ECONNRESET" })),
						);
					},
				});
				resolve(new Response(body, { status: response.statusCode }));
			});
			request.on("error", reject);
			request.end(typeof init?.body === "string" ? init.body : undefined);
		})) as typeof globalThis.fetch;
}

describe("Bun fetch on a kept connection the server closed", () => {
	let server: net.Server;
	let baseUrl: string;
	let connections = 0;
	const agents: http.Agent[] = [];
	const agent = () => {
		const made = new http.Agent({ keepAlive: true, maxSockets: 1 });
		agents.push(made);
		return made;
	};

	// Answers the first request of a connection; the next one on it is reset unanswered (/reset), or gets its headers and
	// half its body before the reset (/half), or is answered after the server closes (/close: answer, then close).
	beforeAll(async () => {
		server = net.createServer((socket) => {
			connections++;
			let requests = 0;
			let buffered = "";
			socket.on("error", () => {});
			socket.on("data", (data) => {
				buffered += data.toString("latin1");
				for (let end = buffered.indexOf("\r\n\r\n"); end !== -1; end = buffered.indexOf("\r\n\r\n")) {
					const head = buffered.slice(0, end);
					buffered = buffered.slice(end + 4);
					const mode = head.split(" ")[1]?.split("/")[1];
					if (++requests === 1 || mode === "fresh") {
						if (mode === "fresh") socket.resetAndDestroy();
						else socket.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok");
						if (mode === "close") socket.end();
					} else if (mode === "half") {
						socket.write("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nhalf", () => socket.resetAndDestroy());
					} else {
						socket.resetAndDestroy();
					}
				}
			});
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});

	afterAll(async () => {
		for (const made of agents) made.destroy();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});

	it("sends a request again once when a kept connection is reset before an answer", async () => {
		const bunFetch = keptConnectionFetch(agent());
		expect(await (await bunFetch(`${baseUrl}/reset`)).text()).toBe("ok");
		await expect(bunFetch(`${baseUrl}/reset`)).rejects.toMatchObject({ code: "ECONNRESET" });

		const resending = createBunResendingFetch(keptConnectionFetch(agent()));
		const before = connections;
		expect(await (await resending(`${baseUrl}/reset`, { method: "POST", body: "{}" })).text()).toBe("ok");
		expect(await (await resending(`${baseUrl}/reset`, { method: "POST", body: "{}" })).text()).toBe("ok");
		expect(connections - before).toBe(2);
	});

	it("does not send it again after the answer started, nor when the first connection fails", async () => {
		const sent: string[] = [];
		const bunFetch = keptConnectionFetch(agent());
		const resending = createBunResendingFetch((async (
			input: Parameters<typeof globalThis.fetch>[0],
			init?: RequestInit,
		) => {
			sent.push(String(input));
			return bunFetch(input, init);
		}) as typeof globalThis.fetch);
		expect(await (await resending(`${baseUrl}/half`)).text()).toBe("ok");
		const half = await resending(`${baseUrl}/half`);
		await expect(half.text()).rejects.toThrow();
		expect(sent).toHaveLength(2);

		const fresh = createBunResendingFetch(keptConnectionFetch(agent()));
		await expect(fresh(`${baseUrl}/fresh`)).rejects.toMatchObject({ code: "ECONNRESET" });
	});

	it("does not send an aborted request or a stream body again, nor other failures", async () => {
		let calls = 0;
		const reset = Object.assign(new Error("The socket connection was closed unexpectedly"), { code: "ECONNRESET" });
		const failing = createBunResendingFetch((async (input: Parameters<typeof globalThis.fetch>[0]) => {
			calls++;
			if (String(input).endsWith("/first")) return new Response("ok");
			if (String(input).endsWith("/refused")) throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
			throw reset;
		}) as typeof globalThis.fetch);
		await failing("http://kept.test/first");
		calls = 0;
		const aborted = new AbortController();
		aborted.abort();
		await expect(failing("http://kept.test/a", { signal: aborted.signal })).rejects.toBe(reset);
		await expect(failing("http://kept.test/a", { method: "POST", body: new ReadableStream() })).rejects.toBe(reset);
		await expect(failing("http://kept.test/refused")).rejects.toMatchObject({ code: "ECONNREFUSED" });
		expect(calls).toBe(3);
		// (A request that asks for a connection of its own was not on a kept one: the server may have acted on it.)
		await expect(failing("http://kept.test/a", { method: "POST", body: "{}", keepalive: false })).rejects.toBe(reset);
		expect(calls).toBe(4);
		calls = 3;
		// (Sent again once only.)
		await expect(failing("http://kept.test/a", { method: "POST", body: "{}" })).rejects.toBe(reset);
		expect(calls).toBe(5);
	});

	it("remembers no data: URL", async () => {
		let calls = 0;
		const reset = Object.assign(new Error("closed"), { code: "ECONNRESET" });
		const fetch = createBunResendingFetch((async () => {
			if (calls++ > 0) throw reset;
			return new Response("ok");
		}) as typeof globalThis.fetch);
		await fetch("data:text/plain,hello");
		// Remembered, it would be taken for an origin with a kept connection, and sent again.
		await expect(fetch("data:text/plain,hello")).rejects.toBe(reset);
		expect(calls).toBe(2);
	});

	it("loses no request to a server that closes every connection after its answer", async () => {
		// (The race of a server closing idle connections: the next request may go out on the connection as it closes.)
		const resending = createBunResendingFetch(keptConnectionFetch(agent()));
		for (let k = 0; k < 50; k++) expect(await (await resending(`${baseUrl}/close`)).text()).toBe("ok");
	});
});
