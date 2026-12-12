// One row per suspected cause of the gap between code compiled ahead of time and a warmed-up JIT. Each row runs a small kernel
// of the kind Pi's hot code has and prints its time and its result ("name  N ms  = result"): the results must be the same in
// every build (cmp.py compares them).
const lines: string[] = [];
for (let k = 0; k < 2000; k++) {
	lines.push(`\x1b[38;2;100;100;100m${"word ".repeat(k % 15)}\x1b[0m plain text here ${k} \x1b[1mbold\x1b[22m and more ünïcode`.split("").join(""));
}
const asciiLines = lines.map((l) => l.replace(/[^\x00-\x7f]/g, "u"));
function row(name: string, rounds: number, f: () => number) {
	let result = 0;
	const t = performance.now();
	for (let r = 0; r < rounds; r++) result = f();
	const ms = performance.now() - t;
	console.log(`${name.padEnd(34)} ${ms.toFixed(1)} ms  = ${result}`);
}

// 1. A string's character by index.
function indexCompare(str: string): number {
	let count = 0;
	for (let i = 0; i < str.length; i++) if (str[i]! > "@") count++;
	return count;
}
function indexEquals(str: string): number {
	let count = 0;
	for (let i = 0; i < str.length; i++) if (str[i] === " ") count++;
	return count;
}
function indexWithCall(str: string, out: string[]): number {
	// A loop with a real call: not split, so the access is lowered outside a fast copy.
	let count = 0;
	for (let i = 0; i < str.length; i++) {
		const c = str[i]!;
		if (c === "\x1b") out.push(c);
		else count++;
	}
	return count;
}
// 2. Regular expressions.
const ANSI = /\x1b\[[0-9;]*m/;
const ANSI_G = /\x1b\[[0-9;]*m/g;
const WORD = /^[a-z]+$/;
function regexTest(): number {
	let n = 0;
	for (const l of lines) if (ANSI.test(l)) n++;
	for (const l of lines) if (WORD.test(l)) n++;
	return n;
}
function regexExecAll(): number {
	let n = 0;
	for (const l of lines) {
		ANSI_G.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = ANSI_G.exec(l)) !== null) n += m[0].length;
	}
	return n;
}
const STICKY = /\x1b\[[0-9;]*m/y;
function regexSticky(): number {
	let n = 0;
	for (const l of lines) {
		for (let i = 0; i < l.length; i++) {
			if (l.charCodeAt(i) !== 0x1b) continue;
			STICKY.lastIndex = i;
			if (STICKY.test(l)) {
				n++;
				i = STICKY.lastIndex - 1;
			}
		}
	}
	return n;
}
function regexReplace(): number {
	let n = 0;
	for (const l of lines) n += l.replace(ANSI_G, "").length;
	return n;
}
function regexMatch(): number {
	let n = 0;
	for (const l of lines) n += (l.match(ANSI_G) || []).length;
	return n;
}
// 3. Index arithmetic with an offset that is a parameter.
function offsetScan(str: string, k: number): number {
	let count = 0;
	for (let i = 0; i + k < str.length; i++) if (str.charCodeAt(i + k) > 0x40) count++;
	return count;
}
// 4. String methods.
function sliceScan(): number {
	let n = 0;
	for (const l of asciiLines) {
		let at = 0;
		for (;;) {
			const j = l.indexOf(" ", at);
			if (j < 0) break;
			n += l.slice(at, j).length;
			at = j + 1;
		}
	}
	return n;
}
function startsWithScan(): number {
	let n = 0;
	for (const l of asciiLines) for (let i = 0; i < l.length; i += 7) if (l.startsWith("\x1b[", i)) n++;
	return n;
}
function substringScan(): number {
	let n = 0;
	for (const l of asciiLines) for (let i = 0; i + 4 <= l.length; i += 4) if (l.substring(i, i + 4) === "word") n++;
	return n;
}
// 5. Building strings.
function concatBuild(): number {
	let n = 0;
	for (const l of asciiLines) {
		let s = "";
		for (let i = 0; i < l.length; i += 3) s += l[i];
		n += s.length;
	}
	return n;
}
function templateBuild(): number {
	let n = 0;
	for (let i = 0; i < 40000; i++) {
		const s = `\x1b[${i % 7};${i % 13}m${asciiLines[i % 2000]!.length}\x1b[0m`;
		n += s.length;
	}
	return n;
}
function joinBuild(): number {
	let n = 0;
	for (const l of asciiLines) {
		const parts: string[] = [];
		for (let i = 0; i < l.length; i += 5) parts.push(l.slice(i, i + 5));
		n += parts.join("|").length;
	}
	return n;
}
// 6. Property access of objects of a few shapes.
type Item = { kind: string; width: number; text?: string; style?: number; extra?: boolean };
const items: Item[] = [];
for (let i = 0; i < 4000; i++) {
	if (i % 4 === 0) items.push({ kind: "a", width: i % 80 });
	else if (i % 4 === 1) items.push({ kind: "b", width: i % 80, text: "x" });
	else if (i % 4 === 2) items.push({ kind: "c", width: i % 80, text: "y", style: 1 });
	else items.push({ style: 2, kind: "d", width: i % 80, extra: true });
}
function polymorphicWidth(): number {
	let n = 0;
	for (const it of items) n += it.width;
	return n;
}
class Seg {
	text: string;
	width: number;
	constructor(text: string, width: number) {
		this.text = text;
		this.width = width;
	}
	measure(): number {
		return this.width + this.text.length;
	}
}
const segs: Seg[] = [];
for (let i = 0; i < 4000; i++) segs.push(new Seg("s".repeat(i % 9), i % 80));
function methodCalls(): number {
	let n = 0;
	for (const s of segs) n += s.measure();
	return n;
}
// 7. split and Array methods.
function splitJoin(): number {
	let n = 0;
	for (const l of asciiLines) n += l.split(" ").length;
	return n;
}

function count(f: (s: string) => number, set: string[]): number {
	let n = 0;
	for (const l of set) n += f(l);
	return n;
}
function slowIndexCompare(set: string[]): number {
	let n = 0;
	for (const l of set) for (const c of l) if (c > "@") n += c.length === 1 ? 1 : 0;
	return n;
}

for (let round = 0; round < 2; round++) {
	row("str[i] > c, split loop", 20, () => count(indexCompare, lines));
	row("str[i] === c, split loop", 20, () => count(indexEquals, lines));
	row("str[i] in a loop with a call", 20, () => {
		const out: string[] = [];
		return count((s) => indexWithCall(s, out), lines);
	});
	row("regex test", 40, regexTest);
	row("regex exec /g loop", 20, regexExecAll);
	row("regex sticky test + lastIndex", 20, regexSticky);
	row("replace(/g, '')", 20, regexReplace);
	row("match(/g)", 20, regexMatch);
	row("charCodeAt(i + k), k a parameter", 20, () => count((s) => offsetScan(s, 3), lines));
	row("indexOf + slice", 20, sliceScan);
	row("startsWith(x, i)", 20, startsWithScan);
	row("substring === x", 20, substringScan);
	row("s += str[i]", 20, concatBuild);
	row("template literal", 20, templateBuild);
	row("push + join", 20, joinBuild);
	row("4 shapes .width", 400, polymorphicWidth);
	row("class method call", 400, methodCalls);
	row("split(' ').length", 20, splitJoin);
}
if (count(indexCompare, lines) !== slowIndexCompare(lines)) {
	console.log("WRONG str[i] against for-of");
	process.exit(1);
}
