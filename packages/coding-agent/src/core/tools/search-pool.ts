/**
 * Pi-Bolt: the threads the in-process grep (native-search.ts) searches a large part of a walk on, as ripgrep searches on
 * several threads. Reading and searching a file is a few microseconds of work, most of it the read; on one thread, a search
 * of Pi's own repository (9,400 files, 155 MB) took 60-75 ms on Linux where ripgrep took 15-18 ms.
 *
 * The walk stays on the main thread; its files, in path order, are cut into chunks that the workers (search-worker.ts) search
 * as native-search.ts does, each chunk on one worker, a few chunks ahead of the one the grep takes next. The grep takes the
 * chunks' results in their order, so that its matches, its limit and what it does at a slow line are those of a search of
 * the files one after another: a chunk is searched for at most the matches the grep still wanted when it was sent, and once
 * the grep has its limit, the chunks still out end at their next file. The main thread only waits meanwhile, so the screen
 * and Escape are never held up by a search. A worker is started when a search has work for it (a search that ends in its
 * first files starts none: native-search.ts searches in-process first), and the workers end after IDLE_MS without a search.
 */
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { isBunBinary } from "../../config.ts";
import { collectSoon } from "../idle-gc.ts";
import { type ChunkRequest, type ChunkResult, releaseKeptWalks } from "./native-search.ts";

/** The most search workers: past four, a search of Pi's repository on Linux was no faster (the walk is the rest). */
const MAX_WORKERS = 4;

/** Files in a chunk. */
const CHUNK_FILES = 32;

/** A worker is started for every this many chunks of a search: starting one (a realm of its own) costs more than a few. */
const CHUNKS_PER_WORKER = 4;

/** Chunks sent to a worker ahead of its results. */
const IN_FLIGHT_PER_WORKER = 2;

/**
 * How long the workers are kept without a search. A worker's thread and memory take a few seconds to go after it is ended;
 * at 30 s they were still there 35 s after a search (kernel corpus: 16 more threads, 30 MiB more than 1.4.1).
 */
const IDLE_MS = 15_000;

/** Jobs that can be cancelled at once (searches running side by side): a job's slot is `job % CANCEL_SLOTS`. */
const CANCEL_SLOTS = 512;

/** What a job's chunks have in common. */
export type ChunkTemplate = Omit<ChunkRequest, "job" | "chunk" | "files" | "limit">;

/** How many search workers this machine gets (0: none, searched in-process): one fewer than its processors, up to MAX_WORKERS. */
export const DEFAULT_SEARCH_WORKERS = Math.max(0, Math.min(MAX_WORKERS, availableParallelism() - 1));

interface Slot {
	worker: Worker;
	inFlight: number;
}

interface PendingChunk {
	slot: Slot;
	resolve: (result: ChunkResult) => void;
	reject: (error: Error) => void;
}

/** A pool of search workers, started as searches need them. */
export class SearchPool {
	/** The most workers. */
	readonly size: number;
	private readonly slots: Slot[] = [];
	private readonly cancelled = new Int32Array(new SharedArrayBuffer(4 * CANCEL_SLOTS));
	private readonly pending = new Map<number, PendingChunk>();
	private nextJob = 1;
	private running = 0;
	private idleTimer: ReturnType<typeof setTimeout> | undefined;
	private failure: Error | undefined;
	/** Whether a worker has sent a result: a pool that fails before that cannot be started here at all. */
	private worked = false;

	constructor(size: number) {
		this.size = size;
	}

	/** Whether a worker failed: the pool is closed, and searches go in-process. */
	get failed(): boolean {
		return this.failure !== undefined;
	}

	/** How many workers are running. */
	get started(): number {
		return this.slots.length;
	}

	/** Start up to `count` workers in advance so they boot while the main thread runs its initial probe. */
	warm(count: number): void {
		if (count <= 0) return;
		clearTimeout(this.idleTimer);
		this.start(count);
		if (this.running === 0 && this.slots.length > 0) {
			this.idleTimer = setTimeout(() => this.close(), IDLE_MS);
			this.idleTimer.unref?.();
		}
	}

	/**
	 * Starts workers until `count` (at most `size`) run. When one cannot be started here, the pool fails (its chunks are
	 * searched in-process) and no pool is made again.
	 */
	private start(count: number): void {
		if (this.slots.length >= Math.min(count, this.size) || this.failure) return;
		try {
			this.startWorkers(Math.min(count, this.size));
		} catch (error) {
			if (this.slots.length === 0) workersUnavailable = true;
			this.fail(error instanceof Error ? error : new Error(String(error)));
		}
	}

	private startWorkers(count: number): void {
		// A compiled executable finds its worker entries by their path in the build; a source tree or a package by URL.
		const entry = isBunBinary
			? "./src/core/tools/search-worker.ts"
			: new URL(import.meta.url.endsWith(".ts") ? "./search-worker.ts" : "./search-worker.js", import.meta.url);
		while (this.slots.length < count) {
			const worker = new Worker(entry, { workerData: { cancelled: this.cancelled.buffer } });
			const slot: Slot = { worker, inFlight: 0 };
			worker.on("message", (result: ChunkResult) => this.settle(slot, result));
			worker.on("error", (error: Error) => this.fail(error));
			worker.on("exit", () => this.fail(new Error("a search worker exited")));
			// (Referenced while a search waits on it: see search.)
			if (this.running === 0) worker.unref();
			this.slots.push(slot);
		}
	}

	/**
	 * The results of `files`' chunks, in their order, on as many workers as the files make worth starting (up to `size`; the
	 * workers already running are used in any case). `remaining` is how many matches the grep still wants when a chunk is
	 * sent; a chunk whose worker failed is searched with `inProcess`. Leaving the loop over it cancels the chunks still out.
	 */
	async *search(
		files: string[],
		template: ChunkTemplate,
		remaining: () => number,
		inProcess: (request: ChunkRequest) => Promise<ChunkResult>,
		signal: AbortSignal | undefined,
	): AsyncGenerator<ChunkResult> {
		const job = this.nextJob++;
		const chunks = Math.ceil(files.length / CHUNK_FILES);
		this.start(Math.ceil(chunks / CHUNKS_PER_WORKER));
		// (A worker that is waited on keeps the process alive; between searches the workers do not.)
		if (this.running++ === 0) {
			for (let i = 0; i < this.slots.length; i++) this.slots[i]!.worker.ref();
		}
		clearTimeout(this.idleTimer);
		const results: (Promise<ChunkResult> | undefined)[] = [];
		let sent = 0;
		let finished = false;
		try {
			for (let next = 0; next < chunks; next++) {
				for (
					const ahead = next + Math.max(1, this.slots.length) * IN_FLIGHT_PER_WORKER;
					sent < chunks && sent < ahead;
					sent++
				) {
					const request: ChunkRequest = {
						...template,
						job,
						chunk: sent,
						files: files.slice(sent * CHUNK_FILES, (sent + 1) * CHUNK_FILES),
						limit: remaining(),
					};
					const result = this.send(request).catch((err) => {
						if (finished || signal?.aborted) throw err;
						return inProcess(request);
					});
					result.catch(() => {}); // (Nobody waits for a chunk sent ahead once the search has ended.)
					results[sent] = result;
				}
				const result = await unlessAborted(results[next] as Promise<ChunkResult>, signal);
				results[next] = undefined;
				yield result;
			}
		} finally {
			finished = true;
			Atomics.store(this.cancelled, job % CANCEL_SLOTS, job);
			this.running--;
			if (this.running === 0) {
				for (let i = 0; i < this.slots.length; i++) this.slots[i]!.worker.unref();
				this.idleTimer = setTimeout(() => {
					this.close();
					// (What the searches left behind is returned while Pi is idle, where nothing else would start a collection.)
					collectSoon();
				}, IDLE_MS);
				this.idleTimer.unref?.();
			}
		}
	}

	/** Ends the workers. */
	close(): void {
		clearTimeout(this.idleTimer);
		this.worked = true; // (Closed, not failed: a pool can be made again.)
		this.fail(new Error("the search workers were closed"));
	}

	private send(request: ChunkRequest): Promise<ChunkResult> {
		if (this.failure) return Promise.reject(this.failure);
		let slot = this.slots[0]!;
		for (let i = 1; i < this.slots.length; i++) {
			const other = this.slots[i]!;
			if (other.inFlight < slot.inFlight) slot = other;
		}
		slot.inFlight++;
		const key = request.job * 1_048_576 + request.chunk;
		return new Promise((resolve, reject) => {
			this.pending.set(key, { slot, resolve, reject });
			slot.worker.postMessage(request);
		});
	}

	private settle(slot: Slot, result: ChunkResult): void {
		const key = result.job * 1_048_576 + result.chunk;
		const chunk = this.pending.get(key);
		if (!chunk) return;
		this.pending.delete(key);
		slot.inFlight--;
		this.worked = true;
		if (result.error !== undefined) chunk.reject(new Error(result.error));
		else chunk.resolve(result);
	}

	private fail(error: Error): void {
		if (this.failure) return;
		this.failure = error;
		if (!this.worked && this.pending.size > 0) workersUnavailable = true;
		for (const chunk of this.pending.values()) chunk.reject(error);
		this.pending.clear();
		for (let i = 0; i < this.slots.length; i++) void this.slots[i]!.worker.terminate();
		if (pool === this) pool = undefined;
	}
}

let pool: SearchPool | undefined;

/** The pool of at most `size` search workers (none started yet on first use); undefined for 0, or when workers cannot be started here. */
export function searchPool(size: number): SearchPool | undefined {
	if (size <= 0 || workersUnavailable) return undefined;
	if (pool && pool.size !== size) pool.close();
	pool ??= new SearchPool(size);
	return pool;
}

/** Ends the search workers and lets go of the kept walks: the memory searches keep between them (the last session ended). */
export function releaseSearchMemory(): void {
	pool?.close();
	releaseKeptWalks();
}

/** Set when a pool could not be started: there are no workers in this process. */
let workersUnavailable = false;

/** `promise`, or a rejection as soon as `signal` aborts. */
function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(new Error("Operation aborted"));
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(new Error("Operation aborted"));
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
	});
}
