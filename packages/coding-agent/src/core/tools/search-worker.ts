/**
 * Pi-Bolt: a search worker, one of the threads the in-process grep searches a large part of a walk on (search-pool.ts). It
 * searches the chunks of files it is sent one after another, as native-search.ts searches them in-process, and sends back
 * what it found in each. A chunk of a job the grep no longer wants (its limit reached, or aborted) ends at its next file.
 */
import { parentPort, workerData } from "node:worker_threads";
import { type ChunkRequest, searchChunk } from "./native-search.ts";

/** Slot `job % length` holds the last job cancelled there (search-pool.ts). */
const cancelled = new Int32Array(workerData.cancelled as SharedArrayBuffer);

let queue: Promise<void> = Promise.resolve();
parentPort?.on("message", (request: ChunkRequest) => {
	queue = queue.then(async () => {
		const slot = request.job % cancelled.length;
		const result = await searchChunk(request, () => Atomics.load(cancelled, slot) === request.job);
		parentPort?.postMessage(result);
	});
});
