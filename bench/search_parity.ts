// Whether the in-process grep and find (native-search.ts) find what ripgrep and fd find, over a search corpus
// (bench/search-corpus/*.json) and a tree: every grep call with no limit, every find call with its limit raised, compared as
// sorted sets of `path:line:text` (ripgrep's order is not fixed) and of paths. Exits 1 if any call differs.
//
// Usage: node bench/search_parity.ts TREE CORPUS.json  (Node 24 or later, which runs TypeScript; rg and fd on PATH)
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { nativeFind, nativeGrep } from "../packages/coding-agent/src/core/tools/native-search.ts";

interface Step {
	id: string;
	tool: "grep" | "find";
	args: { pattern: string; path?: string; glob?: string; ignoreCase?: boolean; literal?: boolean };
}

const [tree, corpusFile] = process.argv.slice(2);
const corpus: Step[] = JSON.parse(readFileSync(corpusFile, "utf8"));
const KEEP = 500;
let differ = 0;

for (const step of corpus) {
	const root = path.resolve(tree, step.args.path ?? ".");
	const isDirectory = statSync(root).isDirectory();
	let native: string[];
	let reference: string[];
	if (step.tool === "grep") {
		const glob = step.args.glob?.replace(/^(!?)(?:\.\/)+/, "$1");
		const found = await nativeGrep({
			root,
			isDirectory,
			pattern: step.args.pattern,
			ignoreCase: step.args.ignoreCase,
			literal: step.args.literal,
			glob,
			limit: 10_000_000,
			keepChars: KEEP,
		});
		native = found.matches.map((m) => `${path.relative(root, m.filePath)}:${m.lineNumber}:${m.lineText}`);
		const args = ["--no-config", "--json", "--line-number", "--color=never", "--hidden"];
		if (step.args.ignoreCase) args.push("--ignore-case");
		if (step.args.literal) args.push("--fixed-strings");
		if (glob) args.push("--glob", glob);
		args.push("--", step.args.pattern, isDirectory ? "." : root);
		const rg = spawnSync("rg", args, { cwd: isDirectory ? root : undefined, maxBuffer: 1 << 30, encoding: "utf8" });
		reference = [];
		for (const line of rg.stdout.split("\n")) {
			if (!line) continue;
			const event = JSON.parse(line);
			if (event.type !== "match") continue;
			const text = (event.data.lines.text ?? Buffer.from(event.data.lines.bytes, "base64").toString("utf8")).replace(/\r?\n$/, "");
			const file = event.data.path.text ?? Buffer.from(event.data.path.bytes, "base64").toString("utf8");
			const rel = isDirectory ? path.normalize(file) : path.relative(root, file);
			reference.push(`${rel}:${event.data.line_number}:${(text.endsWith("\r") ? text.slice(0, -1) : text).slice(0, KEEP)}`);
		}
	} else {
		native = await nativeFind({ root, pattern: step.args.pattern, limit: 10_000_000 });
		const pattern = step.args.pattern;
		const args = ["--color=never", "--hidden", "--glob"];
		if (pattern.includes("/")) args.push("--full-path");
		if (pattern === pattern.toLowerCase() && pattern !== pattern.toUpperCase()) args.push("--ignore-case");
		const fd = spawnSync("fd", [...args, "--", pattern, root], { maxBuffer: 1 << 30, encoding: "utf8" });
		reference = fd.stdout
			.split("\n")
			.filter(Boolean)
			.map((p) => {
				const rel = path.relative(root, p).split(path.sep).join("/");
				return p.endsWith("/") ? `${rel}/` : rel;
			});
	}
	native.sort();
	reference.sort();
	const same = native.length === reference.length && native.every((line, k) => line === reference[k]);
	if (!same) {
		differ++;
		const inNative = new Set(native);
		const inReference = new Set(reference);
		console.log(`DIFF ${step.id}: native ${native.length}, reference ${reference.length}`);
		for (const line of native.filter((l) => !inReference.has(l)).slice(0, 3)) console.log(`  only native:    ${line.slice(0, 160)}`);
		for (const line of reference.filter((l) => !inNative.has(l)).slice(0, 3)) console.log(`  only reference: ${line.slice(0, 160)}`);
	} else {
		console.log(`same ${step.id}: ${native.length}`);
	}
}
console.log(`${corpus.length - differ} of ${corpus.length} the same`);
process.exit(differ > 0 ? 1 : 0);
