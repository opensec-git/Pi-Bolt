// Regular expressions made at run time (the grep tool's, a search's): with the JIT off they are matched by Yarr's interpreter.
// Each row runs one over 1.3 MB of source-like text and prints its time and the matches it found.
const parts = ["const value = compute(alpha, beta);", "export async function readStream(input) {", "  // TODO: tidy this up", "class ParseError extends Error {}", "  return items.map((item) => item.name);", "}", "import { x } from \"./y.js\";"];
const lines: string[] = [];
for (let i = 0; i < 40000; i++) lines.push(parts[i % parts.length]! + (i % 997 === 0 ? " FIXME later" : ""));
const text = lines.join("\n");
function count(source: string, flags: string): number {
	const re = new RegExp(source, flags);
	let n = 0;
	while (re.exec(text) !== null) n++;
	return n;
}
function perLine(source: string, flags: string): number {
	const re = new RegExp(source, flags);
	let n = 0;
	for (const line of lines) if (re.test(line)) n++;
	return n;
}
function row(name: string, f: () => number) {
	let result = 0;
	const t = performance.now();
	for (let r = 0; r < 3; r++) result = f();
	console.log(`${name.padEnd(34)} ${(performance.now() - t).toFixed(1)} ms  = ${result}`);
}
for (let round = 0; round < 2; round++) {
	row("FIXME|XXX /gm over the text", () => count("FIXME|XXX", "gm"));
	row("export (async )?function", () => count("export (async )?function [a-z]+Stream", "g"));
	row("class X extends Error", () => count("class [A-Za-z]+ extends Error", "g"));
	row("\\bTODO\\b per line", () => perLine("\\bTODO\\b", ""));
	row("fixme /gi over the text", () => count("fixme", "gi"));
	row("[A-Z][a-z]+Error /g", () => count("[A-Z][a-z]+Error", "g"));
	row("\\w+\\( /g (frequent)", () => count("\\w+\\(", "g"));
	row("^\\s+return /gm", () => count("^\\s+return", "gm"));
	row("(?:TODO|FIXME) per line", () => perLine("(?:TODO|FIXME)", ""));
}
