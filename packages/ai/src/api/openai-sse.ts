import type OpenAI from "openai";
import { APIError } from "openai/core/error";
import { Stream } from "openai/core/streaming";
import {
	createSseDecoder,
	forEachSseEventFields,
	forEachSseText,
	isWholeSseData,
	type ServerSentEvent,
} from "../utils/sse.ts";

function isAbortError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		(("name" in error && error.name === "AbortError") ||
			("message" in error && String(error.message).includes("FetchRequestCanceledException")))
	);
}

const LOG_LEVELS: Record<string, number> = { off: 0, error: 200, warn: 300, info: 400, debug: 500 };

/** Logs an error as the SDK does: through the client's logger when its level lets errors through, else to the console. */
function logError(client: Pick<OpenAI, "logger" | "logLevel"> | undefined, message: string): void {
	if (!client) {
		console.error(message);
		return;
	}
	const level = LOG_LEVELS[client.logLevel ?? "off"];
	if (client.logger && level !== undefined && level >= LOG_LEVELS.error) {
		client.logger.error(message);
	}
}

function parseEventData(data: string, client: Pick<OpenAI, "logger" | "logLevel"> | undefined): unknown {
	try {
		return JSON.parse(data);
	} catch {
		logError(client, "Could not parse message into JSON:");
		logError(client, "From chunk:");
		throw new SyntaxError("Error reading response: malformed server-sent event JSON.");
	}
}

/**
 * Callback-driven consumer of a streamed OpenAI SDK response (`create(...).withResponse()` with `stream: true`).
 * Processes all SSE events in each chunk synchronously without async-generator yield or per-event Promise allocations;
 * only suspends if `onChunk` returns a Promise. `rawData` is the JSON text of the chunk, for events without a name: only those
 * are offered to `tryFastRawData`. `replyEnded`: whether the events so far hold the whole reply; a connection that breaks off
 * after that is no error.
 */
export async function consumeOpenAIStream<T>(
	stream: AsyncIterable<T>,
	response: Response,
	onChunk: (chunk: T, rawData?: string) => void | Promise<void>,
	client?: Pick<OpenAI, "logger" | "logLevel">,
	tryFastRawData?: (rawData: string) => boolean,
	replyEnded?: () => boolean,
): Promise<void> {
	if (!(stream instanceof Stream) || !response.body) {
		for await (const item of stream) {
			const pending = onChunk(item);
			if (pending !== undefined) await pending;
		}
		return;
	}

	const controller = stream.controller;
	const signal = controller.signal;
	const reader = response.body.getReader();
	const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
	const state = createSseDecoder({ stripLineBom: true, captureRaw: false });
	let closed = false;
	let failed = false;
	let done = false;
	let receivedCompletionSentinel = false;
	let cancellation: Promise<void> | undefined;
	const cancel = (): Promise<void> | undefined => {
		if (closed || cancellation) return cancellation;
		cancellation = reader.cancel();
		cancellation.catch(() => undefined);
		return cancellation;
	};
	const onAbort = () => queueMicrotask(() => void cancel());
	signal.addEventListener("abort", onAbort, { once: true });
	if (signal.aborted) onAbort();

	let pendingPromise: Promise<void> | undefined;
	const deferredEvents: Array<string | null> = [];
	const deferredData: string[] = [];

	const processFields = (event: string | null, rawData: string): boolean | undefined => {
		if (signal.aborted) return false;
		if (rawData === "[DONE]") {
			receivedCompletionSentinel = true;
			return false;
		}
		if (event === null && tryFastRawData !== undefined && tryFastRawData(rawData)) {
			return undefined;
		}
		const parsed = parseEventData(rawData, client) as { error?: unknown } | null;
		let item: T;
		if (event === null || !event.startsWith("thread.")) {
			if (event === "error") {
				throw new APIError(undefined, (parsed?.error ?? parsed) as object, undefined, response.headers);
			}
			if (parsed?.error) {
				throw new APIError(undefined, parsed.error as object, undefined, response.headers);
			}
			item = parsed as T;
		} else {
			item = { event, data: parsed } as T;
		}
		const res = onChunk(item, event === null ? rawData : undefined);
		if (res !== undefined) {
			pendingPromise = res;
		}
		return undefined;
	};

	const handleFields = (event: string | null, rawData: string): boolean | undefined => {
		if (signal.aborted) return false;
		if (pendingPromise !== undefined) {
			deferredEvents.push(event);
			deferredData.push(rawData);
			return undefined;
		}
		return processFields(event, rawData);
	};

	const drainDeferred = async (): Promise<void> => {
		try {
			while (pendingPromise !== undefined) {
				const p = pendingPromise;
				pendingPromise = undefined;
				await p;
				if (deferredData.length === 0) break;
				const events = deferredEvents.splice(0, deferredEvents.length);
				const data = deferredData.splice(0, deferredData.length);
				for (let i = 0; i < data.length; i++) {
					if (signal.aborted) return;
					const stop = processFields(events[i]!, data[i]!);
					if (pendingPromise !== undefined) {
						const next = pendingPromise;
						pendingPromise = undefined;
						await next;
					}
					if (stop === false) return;
				}
			}
		} finally {
			deferredEvents.length = 0;
			deferredData.length = 0;
		}
	};

	try {
		while (true) {
			if (signal.aborted) break;
			let result: Awaited<ReturnType<typeof reader.read>>;
			try {
				result = await reader.read();
			} catch (error) {
				if (signal.aborted && (isAbortError(error) || error === signal.reason)) break;
				if (!replyEnded?.()) throw error;
				// The connection broke off after the reply: there is nothing left to read.
				receivedCompletionSentinel = true;
				break;
			}
			if (signal.aborted) break;
			if (result.done) {
				closed = true;
				break;
			}
			forEachSseEventFields(state, decoder.decode(result.value, { stream: true }), false, handleFields);
			if (pendingPromise !== undefined) await drainDeferred();
			if (receivedCompletionSentinel) break;
		}
		if (!receivedCompletionSentinel && !signal.aborted) {
			// An event the connection closed inside of is left out: whether the reply had ended decides, as between two events.
			forEachSseEventFields(state, decoder.decode(), true, (event, data) =>
				isWholeSseData(data) ? handleFields(event, data) : undefined,
			);
			if (pendingPromise !== undefined) await drainDeferred();
		}
		done = true;
	} catch (error) {
		failed = true;
		if (
			receivedCompletionSentinel ||
			(signal.aborted && (error === signal.reason || (!(error instanceof APIError) && isAbortError(error))))
		) {
			return;
		}
		throw error;
	} finally {
		signal.removeEventListener("abort", onAbort);
		try {
			if (!done && !receivedCompletionSentinel) controller.abort();
			if (!closed) {
				const pending = cancel();
				if (pending && !failed && !signal.aborted) await pending.catch(() => undefined);
			}
		} finally {
			reader.releaseLock();
		}
	}
}

/**
 * The events of a streamed OpenAI SDK response (`create(...).withResponse()` with `stream: true`), read from the response
 * body with forEachSseText() in a single async generator instead of stacked generators or the SDK's byte-by-byte Stream.
 */
export async function* iterateOpenAIStream<T>(
	stream: AsyncIterable<T>,
	response: Response,
	client?: Pick<OpenAI, "logger" | "logLevel">,
	replyEnded?: () => boolean,
): AsyncGenerator<T> {
	if (!(stream instanceof Stream) || !response.body) {
		yield* stream;
		return;
	}

	const controller = stream.controller;
	const signal = controller.signal;
	const reader = response.body.getReader();
	// The byte order mark is removed from every line (stripLineBom), so the decoder must keep it.
	const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
	const state = createSseDecoder({ stripLineBom: true, captureRaw: false });
	let closed = false;
	let failed = false;
	let done = false;
	let receivedCompletionSentinel = false;
	let cancellation: Promise<void> | undefined;
	const cancel = (): Promise<void> | undefined => {
		if (closed || cancellation) return cancellation;
		cancellation = reader.cancel();
		cancellation.catch(() => undefined);
		return cancellation;
	};
	const onAbort = () => queueMicrotask(() => void cancel());
	signal.addEventListener("abort", onAbort, { once: true });
	if (signal.aborted) onAbort();

	const batch: ServerSentEvent[] = [];
	const pushEvent = (event: ServerSentEvent): boolean | undefined => {
		batch.push(event);
		return undefined;
	};

	try {
		while (true) {
			if (signal.aborted) break;
			let result: Awaited<ReturnType<typeof reader.read>>;
			try {
				result = await reader.read();
			} catch (error) {
				if (signal.aborted && (isAbortError(error) || error === signal.reason)) break;
				if (!replyEnded?.()) throw error;
				// The connection broke off after the reply: there is nothing left to read.
				receivedCompletionSentinel = true;
				break;
			}
			if (signal.aborted) break;
			if (result.done) {
				closed = true;
				break;
			}
			batch.length = 0;
			forEachSseText(state, decoder.decode(result.value, { stream: true }), false, pushEvent);
			for (let i = 0; i < batch.length; i++) {
				if (signal.aborted) break;
				const sse = batch[i]!;
				if (sse.data === "[DONE]") {
					receivedCompletionSentinel = true;
					break;
				}
				if (i > 0) {
					try {
						const data = parseEventData(sse.data, client) as { error?: unknown } | null;
						if (sse.event === null || !sse.event.startsWith("thread.")) {
							if (sse.event === "error") {
								throw new APIError(undefined, (data?.error ?? data) as object, undefined, response.headers);
							}
							if (data?.error) {
								throw new APIError(undefined, data.error as object, undefined, response.headers);
							}
							yield data as T;
						} else {
							yield { event: sse.event, data } as T;
						}
					} catch (error) {
						await Promise.resolve();
						throw error;
					}
					continue;
				}
				const data = parseEventData(sse.data, client) as { error?: unknown } | null;
				if (sse.event === null || !sse.event.startsWith("thread.")) {
					if (sse.event === "error") {
						throw new APIError(undefined, (data?.error ?? data) as object, undefined, response.headers);
					}
					if (data?.error) {
						throw new APIError(undefined, data.error as object, undefined, response.headers);
					}
					yield data as T;
				} else {
					yield { event: sse.event, data } as T;
				}
			}
			if (receivedCompletionSentinel) break;
		}
		if (!receivedCompletionSentinel && !signal.aborted) {
			batch.length = 0;
			// An event the connection closed inside of is left out, as in consumeOpenAIStream().
			forEachSseText(state, decoder.decode(), true, (event) =>
				isWholeSseData(event.data) ? pushEvent(event) : undefined,
			);
			for (let i = 0; i < batch.length; i++) {
				if (signal.aborted) break;
				const sse = batch[i]!;
				if (sse.data === "[DONE]") {
					receivedCompletionSentinel = true;
					break;
				}
				if (i > 0) {
					try {
						const data = parseEventData(sse.data, client) as { error?: unknown } | null;
						if (sse.event === null || !sse.event.startsWith("thread.")) {
							if (sse.event === "error") {
								throw new APIError(undefined, (data?.error ?? data) as object, undefined, response.headers);
							}
							if (data?.error) {
								throw new APIError(undefined, data.error as object, undefined, response.headers);
							}
							yield data as T;
						} else {
							yield { event: sse.event, data } as T;
						}
					} catch (error) {
						await Promise.resolve();
						throw error;
					}
					continue;
				}
				const data = parseEventData(sse.data, client) as { error?: unknown } | null;
				if (sse.event === null || !sse.event.startsWith("thread.")) {
					if (sse.event === "error") {
						throw new APIError(undefined, (data?.error ?? data) as object, undefined, response.headers);
					}
					if (data?.error) {
						throw new APIError(undefined, data.error as object, undefined, response.headers);
					}
					yield data as T;
				} else {
					yield { event: sse.event, data } as T;
				}
			}
		}
		done = true;
	} catch (error) {
		failed = true;
		if (
			receivedCompletionSentinel ||
			(signal.aborted && (error === signal.reason || (!(error instanceof APIError) && isAbortError(error))))
		) {
			return;
		}
		throw error;
	} finally {
		signal.removeEventListener("abort", onAbort);
		try {
			if (!done && !receivedCompletionSentinel) controller.abort();
			if (!closed) {
				const pending = cancel();
				if (pending && !failed && !signal.aborted) await pending.catch(() => undefined);
			}
		} finally {
			reader.releaseLock();
		}
	}
}
