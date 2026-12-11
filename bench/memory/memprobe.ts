// A measuring extension for bench/memory: on SIGUSR2 it appends the JavaScript heap's figures to $PI_MEMPROBE_OUT (one JSON
// line), and writes a heap snapshot when $PI_MEMPROBE_SNAPSHOT_DIR is set and the file $PI_MEMPROBE_OUT.snap exists.
// It is loaded with `-e` into a build under measurement only; it costs ~1 MB of heap, measured against `-e empty.ts`.
import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { heapStats, memoryUsage } from "bun:jsc";

type Api = { on?: (event: string, handler: () => void) => void };

let label = 0;

function dump(): void {
	const out = process.env.PI_MEMPROBE_OUT;
	if (!out) return;
	label++;
	const t0 = performance.now();
	const stats = heapStats();
	const t1 = performance.now();
	const types = Object.entries(stats.objectTypeCounts as Record<string, number>)
		.sort((a, b) => b[1] - a[1])
		.slice(0, 40);
	const record = {
		n: label,
		process: process.memoryUsage(),
		mimalloc: memoryUsage(),
		heapSize: stats.heapSize,
		heapCapacity: stats.heapCapacity,
		extraMemorySize: stats.extraMemorySize,
		objectCount: stats.objectCount,
		protectedObjectCount: stats.protectedObjectCount,
		globalObjectCount: stats.globalObjectCount,
		types,
		heapStatsMs: t1 - t0,
	};
	appendFileSync(out, `${JSON.stringify(record)}\n`);
	const snapDir = process.env.PI_MEMPROBE_SNAPSHOT_DIR;
	if (snapDir && existsSync(`${out}.snap`)) {
		rmSync(`${out}.snap`);
		const snapshot = Bun.generateHeapSnapshot("v8");
		writeFileSync(`${snapDir}/heap-${process.pid}-${label}.heapsnapshot`, snapshot);
	}
	if (existsSync(`${out}.gc`)) {
		rmSync(`${out}.gc`);
		Bun.gc(true);
		const after = heapStats();
		appendFileSync(out, `${JSON.stringify({ n: label, afterFullGC: true, process: process.memoryUsage(), mimalloc: memoryUsage(), heapSize: after.heapSize, heapCapacity: after.heapCapacity, extraMemorySize: after.extraMemorySize, objectCount: after.objectCount })}\n`);
	}
}

export default function memprobe(_pi: Api): void {
	process.on("SIGUSR2", dump);
	if (process.env.PI_MEMPROBE_OUT) appendFileSync(process.env.PI_MEMPROBE_OUT, `${JSON.stringify({ loaded: process.pid })}\n`);
}
