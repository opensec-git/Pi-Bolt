import { startSamplingProfiler, samplingProfilerStackTraces } from "bun:jsc";
import { writeFileSync } from "node:fs";
const out = process.env.PM_PROF;
if (out) {
	startSamplingProfiler();
	process.on("exit", () => {
		const t = samplingProfilerStackTraces();
		const rows = t.traces.map((s) => [s.timestamp, s.frames.map((f) => `${f.name}@${(f.sourceURL ?? "").split("/").pop()}:${f.line}#${f.category}`)]);
		writeFileSync(out, JSON.stringify({ interval: t.interval, rows }) + "\n", { flag: "a" });
	});
}
