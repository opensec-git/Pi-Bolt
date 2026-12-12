// Sampling profile of a Pi-Bolt process, for bench/turn_cost.py --prof. Not part of Pi: bench/turn_prof_build.sh makes a
// build whose entry (dist/bun/cli.js) imports this module first.
//
// JSC's sampling profiler runs from the start. SIGUSR2 starts a measured window (what was sampled before is dropped); the next
// SIGUSR2 ends it and writes PI_PROF_OUT.<n>.json: the folded stacks of the window (root first, ";"-separated, with their
// sample counts) and its busy periods. A busy period is a run of samples whose timestamps are at most 3 sampling intervals
// apart: the main thread ran JavaScript without returning to the event loop for that long (the sampler takes no samples
// while the thread waits). Periods over 16 ms are listed with their most frequent stacks: those are the stalls.
import { samplingProfilerStackTraces, startSamplingProfiler } from "bun:jsc";
import { writeFileSync } from "node:fs";

const out = process.env.PI_PROF_OUT;
if (out) {
	startSamplingProfiler();
	let recording = false;
	let window = 0;
	let folded = new Map();
	let periods = [];
	let current = undefined;
	let interval = 0.001;

	const frameName = (f) => {
		const name = f.name || "(anonymous)";
		return f.line > 0 && f.line < 4294967295 ? `${name}:${f.line}` : name;
	};

	const drain = () => {
		const result = samplingProfilerStackTraces();
		interval = result.interval || interval;
		if (!recording) return;
		for (const trace of result.traces) {
			const stack = [];
			for (let i = trace.frames.length - 1; i >= 0; i--) stack.push(frameName(trace.frames[i]));
			const key = stack.join(";");
			folded.set(key, (folded.get(key) ?? 0) + 1);
			const t = trace.timestamp;
			if (current && t - current.end <= 3 * interval) {
				current.end = t;
				current.samples++;
				current.stacks.set(key, (current.stacks.get(key) ?? 0) + 1);
			} else {
				if (current) periods.push(current);
				current = { start: t, end: t, samples: 1, stacks: new Map([[key, 1]]) };
			}
		}
	};

	const timer = setInterval(drain, 250);
	timer.unref();

	process.on("SIGUSR2", () => {
		drain();
		if (!recording) {
			recording = true;
			folded = new Map();
			periods = [];
			current = undefined;
			return;
		}
		recording = false;
		if (current) periods.push(current);
		window++;
		const durations = periods.map((p) => (p.end - p.start) * 1000 + interval * 1000);
		const stalls = periods
			.filter((p) => (p.end - p.start) * 1000 + interval * 1000 > 16)
			.map((p) => ({
				ms: Math.round(((p.end - p.start) * 1000 + interval * 1000) * 10) / 10,
				samples: p.samples,
				top: [...p.stacks].sort((a, b) => b[1] - a[1]).slice(0, 4),
			}));
		writeFileSync(
			`${out}.${window}.json`,
			JSON.stringify({ interval, folded: [...folded], busy_ms: durations, stalls }),
		);
	});
}
