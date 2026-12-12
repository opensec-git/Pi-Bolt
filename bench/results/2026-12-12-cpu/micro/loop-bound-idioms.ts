// Idioms for a scan whose bound or start is not `0 .. s.length`, compiled ahead of time.
const lines: string[] = [];
for (let k = 0; k < 2000; k++) {
	lines.push(`\x1b[38;2;100;100;100m${"word ".repeat(k % 15)}\x1b[0m plain text here ${k} \x1b[1mbold\x1b[22m and more text`.split("").join(""));
}
function inCondition(str: string): number {
	let count = 0;
	for (let i = 0; i < str.length; i++) if (str.charCodeAt(i) > 0x40) count++;
	return count;
}
function cachedOr0Code(str: string): number {
	let count = 0;
	const n = str.length;
	for (let i = 0; i < n; i++) if ((str.charCodeAt(i) | 0) > 0x40) count++;
	return count;
}
function fromParamOr0Code(str: string, from: number): number {
	let count = 0;
	for (let i = from; i < str.length; i++) if ((str.charCodeAt(i) | 0) > 0x40) count++;
	return count;
}
function fromParamGuard(str: string, from: number): number {
	let count = 0;
	if (!(from >= 0)) return 0;
	for (let i = from | 0; i < str.length; i++) if (str.charCodeAt(i) > 0x40) count++;
	return count;
}
function fromParamOffset(str: string, from: number): number {
	let count = 0;
	const n = str.length - from;
	for (let k = 0; k < str.length - from; k++) if (str.charCodeAt(from + k) > 0x40) count++;
	return count + n * 0;
}
function cachedIncl(str: string): number {
	let count = 0;
	const n = str.length;
	for (let i = 0; i < n && i < str.length; i++) if (str.charCodeAt(i) > 0x40) count++;
	return count;
}
function time(name: string, body: () => number) {
	const t = performance.now();
	const total = body();
	console.log(name.padEnd(30), (performance.now() - t).toFixed(1).padStart(7), "ms", total);
}
for (let k = 0; k < 2; k++) {
	time("0..s.length", () => { let t = 0; for (let r = 0; r < 200; r++) for (const l of lines) t += inCondition(l); return t; });
	time("n = s.length; charCodeAt|0", () => { let t = 0; for (let r = 0; r < 200; r++) for (const l of lines) t += cachedOr0Code(l); return t; });
	time("from param; charCodeAt|0", () => { let t = 0; for (let r = 0; r < 200; r++) for (const l of lines) t += fromParamOr0Code(l, 0); return t; });
	time("from param; guard >= 0", () => { let t = 0; for (let r = 0; r < 200; r++) for (const l of lines) t += fromParamGuard(l, 0); return t; });
	time("from param; offset k", () => { let t = 0; for (let r = 0; r < 200; r++) for (const l of lines) t += fromParamOffset(l, 0); return t; });
	time("n cached && i < s.length", () => { let t = 0; for (let r = 0; r < 200; r++) for (const l of lines) t += cachedIncl(l); return t; });
}
