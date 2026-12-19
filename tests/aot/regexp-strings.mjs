// String#replace with RegExps, RegExp#source and the arrays RegExp matches make: their fast paths against the generic ones.
// Output must equal stock Bun's.

const out = [];
const show = (label, v) => out.push(`${label}: ${JSON.stringify(v)}`);
const statics = () => [RegExp.lastMatch, RegExp.leftContext, RegExp.rightContext, RegExp.input];

const wide = "\u3000\u00a0 x\u2028y \ufeff";
const subjects = ["", " ", "   ", "abc", " abc", "abc ", "  a b  c  ", "\t\n a \r\n", wide, "\u00e9 caf\u00e9 ", "x".repeat(300) + " ", " " + "\u4e00".repeat(200)];

// ^\s+|\s+$ and ^\s*|\s*$, global: trimmed directly, and RegExp's statics as the generic loop leaves them.
for (const re of [/^\s+|\s+$/g, /^\s*|\s*$/g, /\s+$|^\s+/g, /^\s+|\s+$/gm, /^\s+|\s+$/, /^\s+|\s+$/gu, /^ +| +$/g]) {
	for (const s of subjects) {
		"seed".match(/e+/);
		const r = s.replace(re, "");
		show(`${re} ${JSON.stringify(s.slice(0, 12))}`, [r.length, r.slice(0, 20), ...statics().map((x) => (x.length > 20 ? x.length : x))]);
	}
}
// Same, on a substring of a longer string and on a rope.
{
	const base = "  head  " + "body ".repeat(40) + "  tail  ";
	for (let i = 0; i < 6; i++) {
		const part = base.slice(i * 3, base.length - i * 5);
		show(`substring ${i}`, [part.replace(/^\s+|\s+$/g, "").length, part.replace(/\s+/g, " ").length, part.replace(/o/g, "").length]);
		const rope = part + " " + String(i) + "  ";
		show(`rope ${i}`, [rope.replace(/^\s*|\s*$/g, "").length, rope.replace(/(\w+)/g, "<$1>").length, rope.replace(/d/, "D").slice(0, 30)]);
	}
}

// One-character atoms removed: 8-bit and 16-bit subjects, the character at the ends, runs of it, none of it.
for (const [re, s] of [
	[/-/g, "a-b--c---"],
	[/-/g, "-x-"],
	[/-/g, "abc"],
	[/,/g, ",".repeat(1000)],
	[/\u4e00/g, "a\u4e00b\u4e00\u4e00c"],
	[/a/g, "\u4e00a".repeat(50)],
	[/x/gi, "XxXaxX"],
	[/\./g, "1.2.3.4"],
	[/\n/g, "line\nline\n\nend\n"],
]) {
	"seed".match(/e+/);
	const r = s.replace(re, "");
	show(`remove ${re}`, [r.length, r.slice(0, 20), RegExp.lastMatch, RegExp.leftContext.length]);
}

// RegExp#source: escaped once, the same every time it is read, for patterns that need escaping and ones that do not.
for (const src of ["abc", "a/b", "a\nb", "\\/", "[/]", "a\u2028b", "/", "", "(?:)", "\u4e00/\u4e01", "x".repeat(500)]) {
	const re = new RegExp(src, "g");
	const a = re.source;
	const b = re.source;
	show(`source ${JSON.stringify(src.slice(0, 10))}`, [a.slice(0, 20), a.length, a === b, String(re).length]);
}
{
	let n = 0;
	for (let i = 0; i < 2000; i++) n += new RegExp(`\\b(foo${i % 50}|bar)\\s+`, i % 2 ? "g" : "i").source.length;
	show("source loop", n);
}

// The arrays matches make: index, input, groups and indices, element values, and their properties' order.
const matchCases = [
	[/(a)(b)?(c)/, "xxacx"],
	[/(?<year>\d{4})-(?<month>\d{2})/, "on 2026-12 and"],
	[/(?<year>\d{4})-(?<month>\d{2})/d, "on 2026-12 and"],
	[/(a)|(b)/d, "b"],
	[/no/, "yes"],
	[/x*/, ""],
	[/(\u4e00+)(.)/u, "\u4e00\u4e00z"],
	[/./g, "abc"],
];
for (const [re, s] of matchCases) {
	re.lastIndex = 0;
	const m = re.exec(s);
	show(`exec ${re}`, m && { a: [...m], index: m.index, input: m.input, keys: Object.keys(m), groups: m.groups && { ...m.groups }, indices: m.indices && [...m.indices].map((x) => x && [...x]), igroups: m.indices && m.indices.groups && { ...m.indices.groups } });
	const all = s.match(re);
	show(`match ${re}`, all && [...all]);
	show(`matchAll ${re}`, re.global ? [...s.matchAll(re)].map((x) => [x[0], x.index]) : null);
}
{
	let total = 0;
	const re = /(\w+)@(\w+)\.(\w+)/;
	for (let i = 0; i < 5000; i++) {
		const m = re.exec(`mail user${i}@host${i % 7}.org now`);
		total += m.index + m[1].length + m[2].length + m[3].length + m.input.length;
	}
	show("exec loop", total);
}

// Arrays copied with spread and Array.from, from arrays of each kind.
{
	const kinds = [[1, 2, 3], [1.5, 2.5], ["a", "b", { c: 1 }], [1, , 3], new Array(5), Array.from({ length: 50 }, (_, i) => (i % 3 ? i : String(i)))];
	for (const a of kinds) {
		const b = [...a];
		show(`spread ${a.length}`, [b.length, b.map((x) => (x === undefined ? "u" : typeof x)).join(""), JSON.stringify(b).length, 1 in b]);
	}
}

// padStart, and the RegExp constructor from a string and from a RegExp.
show("pad", ["5".padStart(3, "0"), "abc".padStart(10, "12"), "\u4e00".padStart(4, "-"), "x".padEnd(5, "ab")]);
show("ctor", [new RegExp(/a+/g, "i").flags, String(new RegExp("a+", "y")), new RegExp("\\d").test("7"), RegExp("x", "g").global]);

// Last: an indexed accessor on Array.prototype makes the realm "have a bad time"; matches are then made another way.
Object.defineProperty(Array.prototype, 100, { get() { return "proto"; }, configurable: true });
for (const [re, s] of matchCases) {
	re.lastIndex = 0;
	const m = re.exec(s);
	show(`bad time ${re}`, m && { a: [...m], index: m.index, input: m.input, groups: m.groups && { ...m.groups }, indices: m.indices && [...m.indices].map((x) => x && [...x]), at100: m[100] });
}
show("bad time empty", (() => { const m = /(x)?/.exec(""); return [m.length, m.index, m[1], m[100]]; })());

console.log(out.join("\n"));
