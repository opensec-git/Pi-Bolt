// Template literals and concatenations of up to a dozen parts: strings are strung together into ropes a few at a time, values that
// are not strings are converted first, in order (toString/valueOf side effects, a Symbol that throws). Prints each result; stock
// Bun prints the same.

const log = [];
const tracked = (name, value) => ({
	toString() {
		log.push(name);
		return value;
	},
});
const digest = (s) => {
	let h = 0;
	for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
	return `${s.length}:${h}`;
};

function ansi(r, g, b, text) {
	return `\x1b[38;2;${r};${g};${b}m${text}\x1b[39m`;
}
function many(a, b, c, d, e) {
	return `<${a}|${b}|${c}|${d}|${e}>`;
}
function six(a, b, c, d, e, f) {
	return `${a}${b}${c}${d}${e}${f}`;
}
function strings(a, b, c, d) {
	return `[${a}] [${b}] [${c}] [${d}] end`;
}

const values = ["", "x", "日本", "ü", 0, -0, 1.5, NaN, 2 ** 31, null, undefined, true, 10n, [1, 2], { a: 1 }, tracked("t", "T")];
for (let i = 0; i < values.length; i++) {
	const v = values[i];
	const w = values[(i * 7 + 3) % values.length];
	console.log(i, ansi(i, v, w, "text"), many(v, w, v, w, i), six(v, w, i, v, w, i), strings(String(v), String(w), "a".repeat(i), "b"));
}
console.log("order", `${tracked("a", "1")}${tracked("b", "2")}${tracked("c", "3")}${tracked("d", "4")}${tracked("e", "5")}`, log.join(""));
try {
	console.log(many(1, 2, Symbol("s"), 4, 5));
} catch (error) {
	console.log("symbol", error.constructor.name);
}
// Ropes of ropes, and their characters read back.
let built = "";
for (let i = 0; i < 300; i++) built = strings(built.slice(-20), String(i), six("a", "b", i, "c", "d", i), built.length);
console.log("built", digest(built), built[5], built.charCodeAt(built.length - 1));
// Too long to make: the same error as the runtime's. (A rope of ropes: nothing that long is ever written out.)
let huge = "x".repeat(1024);
for (let i = 0; i < 19; i++) huge = huge + huge;
try {
	console.log(six(huge, huge, huge, huge, "a", "b").length);
} catch (error) {
	console.log("huge", error.constructor.name);
}
let total = 0;
for (let r = 0; r < 2000; r++) total += ansi(r & 255, (r * 3) & 255, (r * 7) & 255, "word").length + many("a", r, "b", r * 2, "c").length;
console.log("rounds", total);
