// Whole-process sampling profile of a Pi-Bolt process. Not part of Pi: `bench/turn_prof_build.sh OUT --hook bench/prof_hook.js`
// makes a build whose entry (dist/bun/cli.js) imports this module first.
//
// With PIBOLT_PROF_OUT set, JSC's sampling profiler runs from the start and the folded stacks (root first, ";"-separated, with
// their sample counts) are written to PIBOLT_PROF_OUT.<pid>.json once a second while they change and when the process exits,
// so a process that is killed leaves the profile of all but its last second. The format is bench/turn_prof_hook.js's, read by
// bench/turn_prof_report.py.
import { samplingProfilerStackTraces, startSamplingProfiler } from "bun:jsc";
import { writeFileSync } from "node:fs";

const out = process.env.PIBOLT_PROF_OUT;
if (out) {
	startSamplingProfiler();
	const folded = new Map();
	let interval = 0.001;
	let changed = false;
	const file = `${out}.${process.pid}.json`;

	const frameName = (f) => {
		const name = f.name || "(anonymous)";
		return f.line > 0 && f.line < 4294967295 ? `${name}:${f.line}` : name;
	};

	const drain = () => {
		const result = samplingProfilerStackTraces();
		interval = result.interval || interval;
		for (const trace of result.traces) {
			let key = "";
			for (let i = trace.frames.length - 1; i >= 0; i--) key += (key ? ";" : "") + frameName(trace.frames[i]);
			folded.set(key, (folded.get(key) ?? 0) + 1);
			changed = true;
		}
	};

	const write = () => {
		drain();
		if (!changed) return;
		changed = false;
		writeFileSync(file, JSON.stringify({ interval, folded: [...folded], busy_ms: [], stalls: [] }));
	};

	const timer = setInterval(write, 1000);
	timer.unref();
	process.on("exit", write);
}
