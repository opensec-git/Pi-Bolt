import type { AssistantMessage, AssistantMessageEvent, StreamOptions } from "../types.ts";

export class FifoQueue<T> {
	private incoming: T[] = [];
	private outgoing: T[] = [];

	get length(): number {
		return this.incoming.length + this.outgoing.length;
	}

	enqueue(value: T): void {
		this.incoming.push(value);
	}

	dequeue(): T | undefined {
		if (this.outgoing.length === 0) {
			while (this.incoming.length > 0) {
				this.outgoing.push(this.incoming.pop()!);
			}
		}
		return this.outgoing.pop();
	}
}

// Generic event stream class for async iteration
export class EventStream<T, R = T> implements AsyncIterable<T> {
	private queue = new FifoQueue<T>();
	private waiting = new FifoQueue<(value: IteratorResult<T>) => void>();
	private wakeConsumer: (() => void) | undefined;
	private directConsumer: ((event: T) => void) | undefined;
	private sink: ((event: T) => void) | undefined;
	protected done = false;
	private finalResultPromise: Promise<R>;
	private resolveFinalResult!: (result: R) => void;
	private isComplete: (event: T) => boolean;
	private extractResult: (event: T) => R;

	constructor(isComplete: (event: T) => boolean, extractResult: (event: T) => R) {
		this.isComplete = isComplete;
		this.extractResult = extractResult;
		this.finalResultPromise = new Promise((resolve) => {
			this.resolveFinalResult = resolve;
		});
	}

	push(event: T): void {
		if (this.done) return;

		if (this.isComplete(event)) {
			this.done = true;
			this.resolveFinalResult(this.extractResult(event));
		}

		if (this.sink) {
			this.sink(event);
			return;
		}

		if (this.directConsumer) {
			this.directConsumer(event);
			if (this.done) this.releaseConsumers();
			return;
		}

		if (this.wakeConsumer) {
			this.queue.enqueue(event);
			const wake = this.wakeConsumer;
			this.wakeConsumer = undefined;
			wake();
			return;
		}

		// Deliver to waiting consumer or queue it
		const waiter = this.waiting.dequeue();
		if (waiter) {
			waiter({ value: event, done: false });
			if (this.done) this.releaseConsumers();
		} else {
			this.queue.enqueue(event);
		}
	}

	end(result?: R): void {
		this.done = true;
		if (result !== undefined) {
			this.resolveFinalResult(result);
		}
		this.releaseConsumers();
	}

	/** Lets go of whoever waits for another event: none comes after the last one. */
	private releaseConsumers(): void {
		if (this.wakeConsumer) {
			const wake = this.wakeConsumer;
			this.wakeConsumer = undefined;
			wake();
		}
		while (this.waiting.length > 0) {
			const waiter = this.waiting.dequeue()!;
			waiter({ value: undefined as any, done: true });
		}
	}

	[Symbol.asyncIterator](): AsyncIterator<T> {
		return {
			next: (): Promise<IteratorResult<T>> => {
				if (this.queue.length > 0) {
					return Promise.resolve({ value: this.queue.dequeue()!, done: false });
				}
				if (this.done) {
					return Promise.resolve({ value: undefined as any, done: true });
				}
				return new Promise<IteratorResult<T>>((resolve) => this.waiting.enqueue(resolve));
			},
		};
	}

	result(): Promise<R> {
		return this.finalResultPromise;
	}

	/**
	 * Hands every event to `sink` instead of to an iterator: the queued ones at once, in order, then each one as it is
	 * pushed. For a stream that has no consumer but the one forwarding it (lazyStream()): an iterator's `for await` takes
	 * several promise reactions per event, which a chain of forwarding streams paid for every event of a response.
	 */
	forwardTo(sink: (event: T) => void): void {
		while (this.queue.length > 0) sink(this.queue.dequeue()!);
		this.sink = sink;
	}

	/** Whether events pushed into this stream are observed synchronously as they are pushed. */
	hasDirectConsumer(): boolean {
		return this.sink !== undefined || this.directConsumer !== undefined;
	}

	/**
	 * Consumes events synchronously as they are pushed without per-event IteratorResult/Promise allocations
	 * or microtask hops, suspending only while waiting for the next push or when `onEvent` returns a Promise.
	 * Returning `false` from `onEvent` stops consumption early.
	 */
	async consume(
		onEvent: (event: T) => boolean | undefined | Promise<boolean> | Promise<undefined> | Promise<void>,
	): Promise<void> {
		let pendingAsync: PromiseLike<unknown> | undefined;
		let syncError: unknown;
		let hasSyncError = false;
		let stopped = false;

		const runSync = (event: T): void => {
			if (stopped || hasSyncError) return;
			try {
				const result = onEvent(event);
				if (result === false) {
					stopped = true;
					this.directConsumer = undefined;
					const wake = this.wakeConsumer;
					this.wakeConsumer = undefined;
					wake?.();
				} else if (result !== undefined && typeof (result as PromiseLike<unknown>).then === "function") {
					pendingAsync = result as PromiseLike<unknown>;
					this.directConsumer = undefined;
					const wake = this.wakeConsumer;
					this.wakeConsumer = undefined;
					wake?.();
				}
			} catch (err) {
				syncError = err;
				hasSyncError = true;
				this.directConsumer = undefined;
				const wake = this.wakeConsumer;
				this.wakeConsumer = undefined;
				wake?.();
			}
		};

		try {
			while (!stopped) {
				while (this.queue.length > 0 && !stopped && !hasSyncError && pendingAsync === undefined) {
					runSync(this.queue.dequeue()!);
				}
				if (hasSyncError) throw syncError;
				if (pendingAsync !== undefined) {
					const p = pendingAsync;
					pendingAsync = undefined;
					const awaited = await p;
					if (awaited === false) return;
					continue;
				}
				if (stopped || this.done) return;
				await new Promise<void>((resolve) => {
					this.wakeConsumer = resolve;
					this.directConsumer = runSync;
				});
				this.directConsumer = undefined;
			}
		} finally {
			this.directConsumer = undefined;
			this.wakeConsumer = undefined;
		}
	}
}

/** Runs `callback` when all that arrived in one piece has been read: after the promise reactions that read it. */
const afterDelivery: (callback: () => void) => void =
	typeof process === "object" && typeof process.nextTick === "function"
		? (callback) => process.nextTick(callback)
		: (callback) => setTimeout(callback, 0);

/**
 * Event stream of one assistant response. It also times the response: the final message (`done` or `error` event, or
 * the result passed to `end()`) gets `durationMs`, measured with a monotonic clock from the stream's creation, unless
 * the message already has one or its `timestamp` predates the stream. A stream that forwards a response which started
 * elsewhere, such as a deferred result fetched later, therefore leaves it untimed.
 */
export class AssistantMessageEventStream extends EventStream<AssistantMessageEvent, AssistantMessage> {
	readonly #startedAt = Date.now();
	readonly #startedAtMonotonic = performance.now();
	#finalizers?: Set<() => void>;
	/** @internal Whether streamed JSON arguments may wait until completion. */
	readonly skipToolArgumentPreviews: boolean;
	/** @internal Whether interactive bursts (text/thinking/toolcall deltas) may coalesce and throttle argument previews. */
	readonly coalesceTextDeltas: boolean;

	readonly #skipTextDeltas: boolean;
	#suppressToolcallDeltas = false;
	#lastTextAt = -Infinity;
	#pendingText: Extract<AssistantMessageEvent, { type: "text_delta" | "thinking_delta" | "toolcall_delta" }> | null =
		null;
	#textTimer?: ReturnType<typeof setTimeout>;
	readonly #onTextTimer = (): void => {
		this.#textTimer = undefined;
		this.#flushText();
	};
	#awaitsDeliveryEnd = false;
	readonly #onDeliveryEnd = (): void => {
		this.#awaitsDeliveryEnd = false;
		const pending = this.#pendingText;
		if (pending === null || this.#textTimer !== undefined) return;
		// Isolated updates go out at once. A burst can share a notification within a fraction of a TUI frame.
		const wait = (pending.type === "toolcall_delta" ? 12 : 4) - (performance.now() - this.#lastTextAt);
		if (wait <= 0) this.#flushText();
		else this.#textTimer = setTimeout(this.#onTextTimer, wait);
	};

	constructor(options?: Pick<StreamOptions, "skipToolArgumentPreviews" | "skipTextDeltas" | "coalesceTextDeltas">) {
		super(
			(event) => event.type === "done" || event.type === "error",
			(event) => {
				if (event.type === "done") {
					return event.message;
				} else if (event.type === "error") {
					return event.error;
				}
				throw new Error("Unexpected event type for final result");
			},
		);
		this.skipToolArgumentPreviews = options?.skipToolArgumentPreviews === true;
		this.#skipTextDeltas = options?.skipTextDeltas === true;
		this.coalesceTextDeltas = options?.coalesceTextDeltas === true;
	}

	/** @internal True when text and thinking delta events are dropped before dispatch. */
	get skipsTextDeltas(): boolean {
		return this.#skipTextDeltas || this.done;
	}

	/** @internal True when toolcall_delta events are dropped before dispatch. */
	get skipsToolcallDeltas(): boolean {
		return this.#suppressToolcallDeltas || this.done;
	}

	/** @internal Drop subsequent toolcall_delta events when text deltas are skipped and early tool calls are closed. */
	suppressToolcallDeltas(): void {
		if (this.#skipTextDeltas) this.#suppressToolcallDeltas = true;
	}

	override push(event: AssistantMessageEvent): void {
		if (event.type === "text_delta" || event.type === "thinking_delta" || event.type === "toolcall_delta") {
			if (
				event.type === "toolcall_delta"
					? this.#suppressToolcallDeltas || this.done
					: this.#skipTextDeltas || this.done
			)
				return;
			if (this.coalesceTextDeltas) {
				const pending = this.#pendingText;
				if (pending !== null) {
					if (event.type === pending.type && event.contentIndex === pending.contentIndex) {
						pending.delta += event.delta;
						pending.partial = event.partial;
						return;
					}
					this.#flushText();
				}
				const { type, contentIndex, delta, partial } = event;
				this.#pendingText = { type, contentIndex, delta, partial };
				// What arrived together is passed on together: one notification, and one frame that shows all of it.
				if (!this.#awaitsDeliveryEnd) {
					this.#awaitsDeliveryEnd = true;
					afterDelivery(this.#onDeliveryEnd);
				}
				return;
			}
		} else if (this.#pendingText !== null) this.#flushText();
		if (event.type === "done" || event.type === "error") {
			this.#finalize();
			this.#time(event.type === "done" ? event.message : event.error);
		}
		super.push(event);
	}

	#flushText(): void {
		const pending = this.#pendingText;
		if (pending === null) return;
		if (this.#textTimer !== undefined) {
			clearTimeout(this.#textTimer);
			this.#textTimer = undefined;
		}
		this.#pendingText = null;
		this.#lastTextAt = performance.now();
		super.push(pending);
	}

	override end(result?: AssistantMessage): void {
		if (this.#pendingText !== null) this.#flushText();
		this.#finalize();
		if (result !== undefined) this.#time(result);
		super.end(result);
	}

	/** @internal Release an open content block before a terminal event reaches consumers. */
	onFinalize(finalizer: () => void): () => void {
		this.#finalizers ??= new Set();
		const finalizers = this.#finalizers;
		finalizers.add(finalizer);
		return () => finalizers.delete(finalizer);
	}

	#finalize(): void {
		if (!this.#finalizers) return;
		for (const finalize of this.#finalizers) finalize();
		this.#finalizers = undefined;
	}

	#time(message: AssistantMessage): void {
		if (this.done || message.durationMs !== undefined || message.timestamp < this.#startedAt) return;
		message.durationMs = Math.max(0, Math.round(performance.now() - this.#startedAtMonotonic));
	}
}

/** Factory function for AssistantMessageEventStream (for use in extensions) */
export function createAssistantMessageEventStream(): AssistantMessageEventStream {
	return new AssistantMessageEventStream();
}
