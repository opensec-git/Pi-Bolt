// A sampling profile of the main thread, by JavaScript function, for comparing a build compiled ahead of time with the same
// program run by the JIT. Imported first by dist/bun/cli.js in a profiling build (prof-build.sh); does nothing unless
// AOTGAP_PROF_DIR is set. Every second it takes the samples JSC's sampling profiler has collected (which clears them) and
// writes per-function counts to AOTGAP_PROF_DIR/prof-PID.json: self (the function on top, host functions counted as
// themselves), selfJS (the first frame of a JavaScript function: a built-in function's time is its caller's), physical (the first frame not inlined into another: the machine code that
// ran), total (anywhere on the stack, once per sample), the tiers seen and, by the first JavaScript frame, where the thread
// was (where: its own code, a stub at an offset, the interpreter, or other code at an address; prof_where.py names them). A
// function is named by its name and start.
import { samplingProfilerStackTraces, startSamplingProfiler } from "bun:jsc";
import { readFileSync, writeFileSync } from "node:fs";

// AOTGAP_CPU_DIR instead: no sampling, only the main thread's CPU time, as cpu-PID.json (for what the profiler's own work
// does not inflate).
const cpuDir = process.env.AOTGAP_CPU_DIR;
const threadCpuMs = () => {
	try {
		const fields = readFileSync(`/proc/self/task/${process.pid}/stat`, "utf8").split(") ")[1].split(" ");
		return ((Number(fields[11]) + Number(fields[12])) * 1000) / 100;
	} catch {
		return undefined;
	}
};
if (cpuDir) {
	const write = () => writeFileSync(`${cpuDir}/cpu-${process.pid}.json`, JSON.stringify({ mainThreadCpuMs: threadCpuMs(), argv: process.argv.slice(2) }));
	setInterval(write, 1000).unref();
	process.on("exit", write);
}
const dir = process.env.AOTGAP_PROF_DIR;
if (dir) {
	startSamplingProfiler(undefined, Number(process.env.AOTGAP_PROF_US || 250));
	const self = new Map();
	const selfJS = new Map();
	const total = new Map();
	const tiers = new Map();
	const pairs = new Map();
	const physical = new Map();
	const where = new Map();
	let samples = 0;
	const started = performance.now();
	const notJS = new Set(["Host", "RegExp", "C/C++", "Unknown Frame"]);
	// The main thread's CPU time (Linux), to tell how much of it the samples cover: a walk of the stack that fails is dropped.
	const mainThreadCpuMs = threadCpuMs;
	const cpuAtStart = mainThreadCpuMs();
	const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);
	const drain = () => {
		let data;
		try {
			data = samplingProfilerStackTraces();
		} catch {
			return;
		}
		// The function's start: the same in a build compiled ahead of time and in its bytecode, which the JIT runs.
		const keyOf = (f) => `${f.name || "(anonymous)"}\t${f.functionLine ?? f.line}:${f.functionColumn ?? f.column}`;
		for (const t of data.traces) {
			const frames = t.frames;
			if (!frames.length) continue;
			if (frames.some((f) => f.name === "drain")) continue;
			samples++;
			bump(self, keyOf(frames[0]));
			// (A built-in function counts as part of its JavaScript caller: the two builds give its frame different categories.)
			const js = frames.find((f) => !notJS.has(f.category) && f.functionLine >= 0);
			if (js) {
				const k = keyOf(js);
				bump(selfJS, k);
				bump(tiers, `${k}\t${js.category}`);
				// What the thread was running: the function's own code, a stub (by offset), the interpreter, or other code (by address).
				const top = t.top === "stub" ? `stub:${t.topOffset}` : t.top === "other" ? `pc:${t.topPC.toString(16)}` : t.top || "?";
				bump(where, `${k}\t${top}`);
				if (frames[0] !== js) bump(pairs, `${k}\t>${frames[0].name}`);
				// The function whose machine code was running: the JIT's frames inlined into another carry an inliner.
				const machine = frames.find((f) => !notJS.has(f.category) && f.functionLine >= 0 && !f.inliner);
				if (machine) bump(physical, keyOf(machine));
			}
			const seen = new Set();
			for (const f of frames) {
				const k = keyOf(f);
				if (seen.has(k)) continue;
				seen.add(k);
				bump(total, k);
			}
		}
		const obj = (m) => Object.fromEntries([...m].sort((a, b) => b[1] - a[1]));
		writeFileSync(
			`${dir}/prof-${process.pid}.json`,
			JSON.stringify({ samples, mainThreadCpuMs: cpuAtStart === undefined ? undefined : mainThreadCpuMs() - cpuAtStart, intervalUs: data.interval * 1e6, wallMs: performance.now() - started, argv: process.argv.slice(2), self: obj(self), selfJS: obj(selfJS), physical: obj(physical), total: obj(total), tiers: obj(tiers), where: obj(where), hostUnder: obj(pairs) }),
		);
	};
	setInterval(drain, 1000).unref();
	process.on("exit", drain);
}
