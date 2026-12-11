// Which loop bounds the AOT compiler proves to be int32: a string scan with the bound read in different ways.
const lines: string[] = [];
for (let k = 0; k < 2000; k++) {
	lines.push(`\x1b[38;2;100;100;100m${"word ".repeat(k % 15)}\x1b[0m plain text here ${k} \x1b[1mbold\x1b[22m and more text`.split("").join(""));
}
function inCondition(str: string): number {
	let count = 0;
	for (let i = 0; i < str.length; i++) if (str.charCodeAt(i) > 0x40) count++;
	return count;
}
function cached(str: string): number {
	let count = 0;
	const n = str.length;
	for (let i = 0; i < n; i++) if (str.charCodeAt(i) > 0x40) count++;
	return count;
}
function cachedOr0(str: string): number {
	let count = 0;
	const n = str.length | 0;
	for (let i = 0; i < n; i++) if (str.charCodeAt(i) > 0x40) count++;
	return count;
}
function cachedTypeof(str: string): number {
	if (typeof str !== "string") return 0;
	let count = 0;
	const n = str.length;
	for (let i = 0; i < n; i++) if (str.charCodeAt(i) > 0x40) count++;
	return count;
}
function boundParam(str: string, end: number): number {
	let count = 0;
	for (let i = 0; i < end; i++) if (str.charCodeAt(i) > 0x40) count++;
	return count;
}
function whileFrom(str: string, from: number): number {
	let count = 0;
	let i = from;
	while (i < str.length) {
		if (str.charCodeAt(i) > 0x40) count++;
		i++;
	}
	return count;
}
function time(name: string, body: () => number) {
	const t = performance.now();
	const total = body();
	console.log(name.padEnd(24), (performance.now() - t).toFixed(1).padStart(7), "ms", total);
}
for (let k = 0; k < 2; k++) {
	time("bound in condition", () => { let t = 0; for (let r = 0; r < 200; r++) for (const l of lines) t += inCondition(l); return t; });
	time("const n = s.length", () => { let t = 0; for (let r = 0; r < 200; r++) for (const l of lines) t += cached(l); return t; });
	time("const n = s.length | 0", () => { let t = 0; for (let r = 0; r < 200; r++) for (const l of lines) t += cachedOr0(l); return t; });
	time("typeof check, cached", () => { let t = 0; for (let r = 0; r < 200; r++) for (const l of lines) t += cachedTypeof(l); return t; });
	time("bound as parameter", () => { let t = 0; for (let r = 0; r < 200; r++) for (const l of lines) t += boundParam(l, l.length); return t; });
	time("while from parameter", () => { let t = 0; for (let r = 0; r < 200; r++) for (const l of lines) t += whileFrom(l, 0); return t; });
}
