import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { RUNTIME_FETCH_WRAPPER } from "@earendil-works/pi-ai/utils/request-body";
import type * as Undici from "undici";
import { isBundledNode, isBunRuntime } from "../config.ts";

export const DEFAULT_HTTP_IDLE_TIMEOUT_MS = 300_000;
// Node's 250ms default can terminate valid connection attempts on high-latency routes.
const DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS = 2_000;

export const HTTP_IDLE_TIMEOUT_CHOICES = [
	{ label: "30 sec", timeoutMs: 30_000 },
	{ label: "1 min", timeoutMs: 60_000 },
	{ label: "2 min", timeoutMs: 120_000 },
	{ label: "5 min", timeoutMs: 300_000 },
	{ label: "disabled", timeoutMs: 0 },
] as const;

const originalGlobalFetch = globalThis.fetch;
let undiciModule: typeof Undici | undefined;

/**
 * Undici, loaded on first use: Bun never needs it (see configureHttpDispatcher), and loading it there costs startup
 * time and memory. esbuild bundles the literal require() into the Node bundle; elsewhere it resolves from node_modules.
 */
function undici(): typeof Undici {
	if (isBunRuntime) {
		throw new Error("undici is not used on Bun");
	}
	undiciModule ??= (isBundledNode ? require("undici") : createRequire(import.meta.url)("undici")) as typeof Undici;
	return undiciModule;
}
let installedGlobalFetch: typeof globalThis.fetch | undefined;

export function parseHttpIdleTimeoutMs(value: unknown): number | undefined {
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed.toLowerCase() === "disabled") {
			return 0;
		}
		if (trimmed.length === 0) {
			return undefined;
		}
		return parseHttpIdleTimeoutMs(Number(trimmed));
	}

	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
		return undefined;
	}
	return Math.floor(value);
}

export function formatHttpIdleTimeoutMs(timeoutMs: number): string {
	const choice = HTTP_IDLE_TIMEOUT_CHOICES.find((item) => item.timeoutMs === timeoutMs);
	if (choice) {
		return choice.label;
	}
	return `${timeoutMs / 1000} sec`;
}

export function applyHttpProxySettings(httpProxy: string | undefined): void {
	const proxy = httpProxy?.trim();
	if (!proxy) return;
	process.env.HTTP_PROXY ??= proxy;
	process.env.HTTPS_PROXY ??= proxy;
}

const ignoreUndiciDispatcherError = (_error: unknown): void => {};

// Undici can emit an internal Client "error" while terminating a mid-stream
// fetch body. The body stream still rejects through reader.read(); this listener
// only prevents EventEmitter's unhandled "error" special case from crashing pi.
function withUndiciErrorListener<T extends Undici.Dispatcher>(dispatcher: T): T {
	if (dispatcher instanceof EventEmitter) {
		EventEmitter.prototype.on.call(dispatcher, "error", ignoreUndiciDispatcherError);
	}
	return dispatcher;
}

function createUndiciClient(origin: string | URL, options: object): Undici.Dispatcher {
	return withUndiciErrorListener(new (undici().Client)(origin, options as Undici.Client.Options));
}

function createUndiciOriginDispatcher(origin: string | URL, options: object): Undici.Dispatcher {
	const dispatcherOptions = options as Undici.Pool.Options;
	if (dispatcherOptions.connections === 1) {
		return createUndiciClient(origin, dispatcherOptions);
	}
	return withUndiciErrorListener(
		new (undici().Pool)(origin, {
			...dispatcherOptions,
			factory: createUndiciClient,
		}),
	);
}

/** Bun's fetch options: `timeout: false` turns off its own idle timer for the request. */
interface BunRequestInit extends RequestInit {
	timeout?: boolean;
	/** See setStreamDeliveryInterval(). */
	deliveryInterval?: number;
}

// Statuses whose response cannot be constructed with a body.
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 103, 204, 205, 304]);

function idleTimeoutError(timeoutMs: number): DOMException {
	return new DOMException(`No data from the server for ${timeoutMs / 1000} s (HTTP idle timeout)`, "TimeoutError");
}

/**
 * Shared idle-timeout sweep for long body timeouts (>= 2 s), avoiding per-chunk setTimeout/clearTimeout
 * churn when 50-100 streaming subagents read thousands of SSE chunks per second.
 */
interface ActiveBodyRead {
	/** Infinity while nobody waits for the server. */
	deadline: number;
	registered: boolean;
	onTimeout: () => void;
}
const activeBodyReads = new Set<ActiveBodyRead>();
let bodyReadSweepTimer: ReturnType<typeof setInterval> | undefined;
const BODY_READ_SWEEP_MS = 500;
const SHARED_SWEEP_MIN_TIMEOUT_MS = 2_000;

function registerBodyRead(entry: ActiveBodyRead): void {
	entry.registered = true;
	activeBodyReads.add(entry);
	if (bodyReadSweepTimer === undefined) {
		bodyReadSweepTimer = setInterval(() => {
			const now = performance.now();
			for (const item of activeBodyReads) {
				if (now >= item.deadline) {
					unregisterBodyRead(item);
					item.onTimeout();
				} else if (item.deadline === Number.POSITIVE_INFINITY) {
					// Between two reads, or a response nobody reads on: held here, its connection would never be freed. The
					// next read registers it again.
					unregisterBodyRead(item);
				}
			}
		}, BODY_READ_SWEEP_MS);
		bodyReadSweepTimer.unref?.();
	}
}

function unregisterBodyRead(entry: ActiveBodyRead): void {
	if (!entry.registered) return;
	entry.registered = false;
	activeBodyReads.delete(entry);
	if (activeBodyReads.size === 0 && bodyReadSweepTimer !== undefined) {
		clearInterval(bodyReadSweepTimer);
		bodyReadSweepTimer = undefined;
	}
}

/**
 * Body of `response` that fails with a TimeoutError, and aborts the request through `controller`, when a read waits
 * longer than `timeoutMs` for the server. Time the consumer spends between reads does not count.
 */
function withBodyIdleTimeout(response: Response, controller: AbortController, timeoutMs: number): Response {
	const reader = (response.body as ReadableStream<Uint8Array>).getReader();
	let timedOut: DOMException | undefined;
	const useSharedSweep = timeoutMs >= SHARED_SWEEP_MIN_TIMEOUT_MS;
	const sharedEntry: ActiveBodyRead | undefined = useSharedSweep
		? {
				deadline: Number.POSITIVE_INFINITY,
				registered: false,
				onTimeout: () => {
					timedOut = idleTimeoutError(timeoutMs);
					controller.abort(timedOut);
				},
			}
		: undefined;
	const cleanupShared = () => {
		if (sharedEntry !== undefined) unregisterBodyRead(sharedEntry);
	};
	// No read ahead (the queue size below): the server's time counts only while the consumer waits for it.
	const body = new ReadableStream<Uint8Array>(
		{
			async pull(streamController) {
				let timer: ReturnType<typeof setTimeout> | undefined;
				if (sharedEntry !== undefined) {
					sharedEntry.deadline = performance.now() + timeoutMs;
					if (!sharedEntry.registered) registerBodyRead(sharedEntry);
				} else {
					timer = setTimeout(() => {
						timedOut = idleTimeoutError(timeoutMs);
						controller.abort(timedOut);
					}, timeoutMs);
				}
				let result: Awaited<ReturnType<typeof reader.read>>;
				try {
					result = await reader.read();
				} catch (error) {
					cleanupShared();
					throw timedOut ?? error;
				} finally {
					if (sharedEntry !== undefined) sharedEntry.deadline = Number.POSITIVE_INFINITY;
					else clearTimeout(timer);
				}
				if (timedOut) {
					cleanupShared();
					throw timedOut;
				}
				if (result.done) {
					cleanupShared();
					streamController.close();
				} else {
					streamController.enqueue(result.value);
				}
			},
			cancel(reason) {
				cleanupShared();
				return reader.cancel(reason);
			},
		},
		{ highWaterMark: 0 },
	);
	const wrapped = new Response(body, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	});
	Object.defineProperties(wrapped, {
		url: { value: response.url },
		redirected: { value: response.redirected },
	});
	return wrapped;
}

/** The longest delay setTimeout() holds (about 24.8 days); a longer one fires after 1 ms. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** `init` for a copy with `...`, which leaves out what an object of a caller's class has from its class. */
function ownFields(init: RequestInit | undefined): RequestInit | undefined {
	const prototype: unknown = init && Object.getPrototypeOf(init);
	if (init === undefined || prototype === Object.prototype || prototype === null) return init;
	const fields: Record<string, unknown> = { ...init };
	const given = init as unknown as Record<string, unknown>;
	for (const name of REQUEST_FIELDS) {
		if (given[name] !== undefined) fields[name] = given[name];
	}
	return fields as RequestInit;
}

// (By name: the types of Node and of Bun do not list the same ones.)
const REQUEST_FIELDS: readonly string[] = [
	"method",
	"headers",
	"body",
	"signal",
	"redirect",
	"keepalive",
	"cache",
	"credentials",
	"integrity",
	"mode",
	"referrer",
	"referrerPolicy",
];

/**
 * Bun's fetch with the HTTP idle timeout applied as undici's headersTimeout and bodyTimeout apply it on Node: no
 * response headers within `timeoutMs`, or a body read that waits longer than `timeoutMs`, fails the request; 0 waits
 * forever, and so does a timeout longer than a timer holds. Bun's own idle timer is turned off for the request: it does
 * not read this setting (5 minutes, or BUN_CONFIG_HTTP_IDLE_TIMEOUT), so "disabled" or a longer timeout still failed
 * after about 6 minutes (#206).
 */
export function createBunIdleTimeoutFetch(
	bunFetch: typeof globalThis.fetch,
	timeoutMs: number,
): typeof globalThis.fetch {
	const idleTimeoutFetch = async (
		input: Parameters<typeof globalThis.fetch>[0],
		init?: RequestInit,
	): Promise<Response> => {
		// (A Request's fields are not its own properties: spread, it would lose them all.)
		if (init instanceof Request) return idleTimeoutFetch(new Request(input, init));
		// A caller's own `timeout` option wins.
		const bunInit: BunRequestInit = { timeout: false, ...ownFields(init) };
		if (timeoutMs === 0 || timeoutMs > MAX_TIMER_MS) return bunFetch(input, bunInit);
		// What the runtime holds back for the interval must not look like a silent server.
		if (bunInit.deliveryInterval !== undefined && timeoutMs <= 2 * bunInit.deliveryInterval) {
			delete bunInit.deliveryInterval;
		}
		const controller = new AbortController();
		const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
		bunInit.signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
		const timer = setTimeout(() => controller.abort(idleTimeoutError(timeoutMs)), timeoutMs);
		let response: Response;
		try {
			response = await bunFetch(input, bunInit);
		} finally {
			clearTimeout(timer);
		}
		if (!response.body || NULL_BODY_STATUSES.has(response.status)) return response;
		return withBodyIdleTimeout(response, controller, timeoutMs);
	};
	// The request body reaches `bunFetch` unchanged, so pi-ai still sends it as the bytes it keeps between requests
	// when `bunFetch` is the runtime's own.
	Object.defineProperty(idleTimeoutFetch, RUNTIME_FETCH_WRAPPER, { value: bunFetch });
	// Keep Bun's fetch.preconnect (see connection-warmer.ts).
	const preconnect = (bunFetch as { preconnect?: unknown }).preconnect;
	if (typeof preconnect === "function") Object.assign(idleTimeoutFetch, { preconnect: preconnect.bind(bunFetch) });
	return idleTimeoutFetch as typeof globalThis.fetch;
}

/**
 * How often a model's answer reaches JavaScript while it streams, in milliseconds (0: with each packet). Each delivery wakes
 * the main thread, which costs far more than reading the few words in it, and nothing shows them before the next frame.
 * The runtime delivers the first parts of an answer, those that come slower than this, and its end as they arrive.
 */
let streamDeliveryIntervalMs = 0;

export function setStreamDeliveryInterval(intervalMs: number): void {
	streamDeliveryIntervalMs = intervalMs;
}

/** `init` with the delivery interval, for a request that sends something: a model's answer, not a download. */
function withDeliveryInterval(init: RequestInit | undefined): RequestInit | undefined {
	if (streamDeliveryIntervalMs === 0 || init?.method?.toUpperCase() !== "POST") return init;
	// (The fields of a Request, or of an object of a caller's class, are not its own: spread, it would lose them.)
	const prototype: unknown = Object.getPrototypeOf(init);
	if (prototype !== Object.prototype && prototype !== null) return init;
	return { deliveryInterval: streamDeliveryIntervalMs, ...init } as RequestInit;
}

/**
 * The proxy for https requests when the environment names one only for http; undefined otherwise. Node's fetch (undici's
 * EnvHttpProxyAgent) sends https requests through HTTP_PROXY when HTTPS_PROXY is not set; Bun's connects directly.
 */
let httpsProxyFallback: string | undefined;

function readHttpsProxyFallback(env: NodeJS.ProcessEnv): string | undefined {
	if ((env.https_proxy ?? env.HTTPS_PROXY) || env.all_proxy || env.ALL_PROXY) return undefined;
	const proxy = (env.http_proxy ?? env.HTTP_PROXY)?.trim();
	if (!proxy) return undefined;
	// (`proxy.corp:8080`: an http proxy, as Bun reads the variables itself. As an option it refuses one without a scheme.)
	const url = proxy.includes("://") ? proxy : `http://${proxy}`;
	// Bun has no other kind of proxy (`socks5://`): given one, every request would fail.
	return /^https?:/i.test(url) && URL.canParse(url) ? url : undefined;
}

/** The error codes of a connection the server closed (pi-ai's utils/retry.ts retries a request that failed so). */
const CONNECTION_CLOSED_CODES: ReadonlySet<unknown> = new Set([
	"ECONNRESET",
	"EPIPE",
	"ECONNABORTED",
	"ConnectionClosed",
]);

function extractErrorCode(error: unknown): unknown {
	if (typeof error !== "object" || error === null) return undefined;
	const rec = error as { code?: unknown; cause?: unknown };
	if (rec.code !== undefined) return rec.code;
	if (typeof rec.cause === "object" && rec.cause !== null) {
		return (rec.cause as { code?: unknown }).code;
	}
	return undefined;
}

/** `scheme://host:port` of a request: the connections Bun keeps for reuse are per origin. */
function originOf(input: Parameters<typeof globalThis.fetch>[0]): string {
	const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
	const pathStart = url.indexOf("/", url.indexOf("//") + 2);
	return pathStart === -1 ? url : url.slice(0, pathStart);
}

/**
 * Whether the request can be sent again as it is: its body is not a stream (a stream is read once), and it could go out on
 * a kept connection.
 */
function canResend(input: Parameters<typeof globalThis.fetch>[0], init: RequestInit | undefined): boolean {
	if (init?.keepalive === false) return false;
	if (input instanceof Request && input.body !== null) return false;
	return !(init?.body instanceof ReadableStream);
}

/**
 * Bun's fetch, sending a request once more when it failed only because the server closed a kept-alive connection as the
 * request was sent on it.
 *
 * Problem: a server closes a connection it keeps alive when it has been idle for a while (or right after a response). A
 * request sent on it just then fails with ECONNRESET (or EPIPE) before any answer; the server never read it. Node's fetch
 * (undici) sends it again on a new connection; Bun's does not, so the request failed, and Pi's own retry (after 2 s, shown
 * as an error) or the user had to send it again. Building requests faster made the race more likely.
 *
 * Solution: such a request is sent once more, at once, as browsers do: only when it failed with one of those codes before
 * a response arrived (`fetch` gave no Response: a failure after the headers is never retried), when it may have gone out
 * on a kept connection (the same origin answered an earlier request: a new connection that fails is not retried), when it
 * was not aborted, and when its body can be sent again. Bun does not tell a request sent on a kept connection from one on a
 * new connection, nor a failure before any byte of the answer from one in the middle of its status line; the origin rule
 * stands for the first, and the second (a server that fails while it starts to answer) is retried by Pi's own retry too.
 */
export function createBunResendingFetch(bunFetch: typeof globalThis.fetch): typeof globalThis.fetch {
	// Origins that answered a request: a later request to one may go out on a connection kept from it.
	const answered = new Set<string>();
	const resendingFetch = async (
		input: Parameters<typeof globalThis.fetch>[0],
		init?: RequestInit,
	): Promise<Response> => {
		init = withDeliveryInterval(init);
		const origin = originOf(input);
		if (httpsProxyFallback !== undefined && origin.startsWith("https:")) {
			// (A Request's fields are not its own properties: spread, it would lose them all.)
			if (init instanceof Request) {
				input = new Request(input, init);
				init = undefined;
			}
			// Bun leaves the hosts of NO_PROXY out itself. A caller's own `proxy` option wins.
			init = { proxy: httpsProxyFallback, ...ownFields(init) } as RequestInit;
		}
		const mayReuse = answered.has(origin);
		let retries = 0;
		for (;;) {
			try {
				const response = await bunFetch(input, init);
				// (A data: URL has no connection, and its "origin" is all of its data.)
				if (!mayReuse && /^https?:/i.test(origin)) answered.add(origin);
				return response;
			} catch (error) {
				const code = extractErrorCode(error);
				const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
				if (
					retries >= 1 ||
					!mayReuse ||
					!CONNECTION_CLOSED_CODES.has(code) ||
					signal?.aborted ||
					!canResend(input, init)
				) {
					throw error;
				}
				retries++;
			}
		}
	};
	// The request body reaches `bunFetch` unchanged (see createBunIdleTimeoutFetch).
	Object.defineProperty(resendingFetch, RUNTIME_FETCH_WRAPPER, { value: bunFetch });
	const preconnect = (bunFetch as { preconnect?: unknown }).preconnect;
	// (Not beside `httpsProxyFallback`: it would connect to the provider directly, a connection no request takes.)
	if (typeof preconnect === "function" && httpsProxyFallback === undefined) {
		Object.assign(resendingFetch, { preconnect: preconnect.bind(bunFetch) });
	}
	return resendingFetch as typeof globalThis.fetch;
}

/**
 * Bun's fetch does not use undici dispatchers (its "undici" module is a stand-in whose global dispatcher nothing
 * reads), so the idle timeout is applied by wrapping the global fetch. Bun's own idle timer already is 5 minutes, the
 * default, so with the default it is not wrapped for the timeout. The global fetch sends a request again when a kept
 * connection was closed under it (createBunResendingFetch).
 */
function configureBunFetch(timeoutMs: number): void {
	const current = globalThis.fetch;
	if (current !== originalGlobalFetch && current !== installedGlobalFetch) return;
	httpsProxyFallback = readHttpsProxyFallback(process.env);
	const timed =
		timeoutMs === DEFAULT_HTTP_IDLE_TIMEOUT_MS
			? originalGlobalFetch
			: createBunIdleTimeoutFetch(originalGlobalFetch, timeoutMs);
	installedGlobalFetch = createBunResendingFetch(timed);
	globalThis.fetch = installedGlobalFetch;
}

export function configureHttpDispatcher(timeoutMs: number = DEFAULT_HTTP_IDLE_TIMEOUT_MS): void {
	const normalizedTimeoutMs = parseHttpIdleTimeoutMs(timeoutMs);
	if (normalizedTimeoutMs === undefined) {
		throw new Error(`Invalid HTTP idle timeout: ${String(timeoutMs)}`);
	}
	if (isBunRuntime) {
		configureBunFetch(normalizedTimeoutMs);
		return;
	}
	const dispatcher = withUndiciErrorListener(
		new (undici().EnvHttpProxyAgent)({
			allowH2: false,
			// Keep HTTP origins on CONNECT tunnels as they were before Undici 8.7.
			proxyTunnel: true,
			keepAliveTimeout: 60_000,
			keepAliveMaxTimeout: 120_000,
			bodyTimeout: normalizedTimeoutMs,
			connect: {
				autoSelectFamilyAttemptTimeout: DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS,
			},
			headersTimeout: normalizedTimeoutMs,
			clientFactory: createUndiciClient,
			factory: createUndiciOriginDispatcher,
		}),
	);
	undici().setGlobalDispatcher(dispatcher);
	// Keep fetch and the dispatcher on the same undici implementation. Node 26.0's
	// bundled fetch can otherwise consume compressed responses through npm undici's
	// dispatcher without decompressing them, causing response.json() failures.
	// If a caller replaced fetch after module load, preserve that deliberate override.
	const shouldInstallGlobals =
		installedGlobalFetch === undefined
			? globalThis.fetch === originalGlobalFetch
			: globalThis.fetch === installedGlobalFetch;
	if (shouldInstallGlobals) {
		undici().install?.();
		installedGlobalFetch = globalThis.fetch;
	}
}
