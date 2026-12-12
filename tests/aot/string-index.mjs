// A string's character by index (`s[i]`): in loops (their fast copy, and its exit to the generic copy) and outside them, for
// every kind of string the engine has (8-bit, 16-bit, characters above 0xff that have no shared single-character string,
// surrogates, slices of another string, ropes) and for what may be a string or something else at the same site. Prints a digest
// per case; stock Bun prints the same.

function digest(values) {
	let h = 0;
	for (const v of values) {
		const s = v === undefined ? "<u>" : typeof v === "string" ? v : `<${typeof v}:${String(v)}>`;
		for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
		h = (Math.imul(h, 31) + 7) | 0;
	}
	return h;
}

function scan(s) {
	const out = [];
	for (let i = 0; i < s.length; i++) out.push(s[i]);
	return out;
}
function countAbove(s, c) {
	let n = 0;
	for (let i = 0; i < s.length; i++) if (s[i] > c) n++;
	return n;
}
function countEqual(s, c) {
	let n = 0;
	for (let i = 0; i < s.length; i++) if (s[i] === c) n++;
	return n;
}
function pastTheEnd(s) {
	// Reads one past the end and before the start: undefined, not a character.
	const out = [];
	for (let i = -1; i <= s.length; i++) out.push(s[i]);
	return out;
}
function withOffset(s, k) {
	let n = 0;
	for (let i = 0; i + k < s.length; i++) if (s[i + k] === " ") n++;
	return n;
}
function byDouble(s) {
	const out = [];
	for (let i = 0; i < s.length; i += 0.5) out.push(s[i]);
	return out;
}
function mixed(values) {
	// The same site reads strings, arrays, typed arrays, objects and primitives.
	const out = [];
	for (const v of values) for (let i = 0; i < 3; i++) out.push(v[i]);
	return out;
}
function once(s, i) {
	return s[i];
}
function lastIndexOf(s, c) {
	let i = s.length - 1;
	while (i >= 0 && s[i] !== c) i--;
	return i;
}

const latin1 = "plain text, ümlaut and ÿ at the end ÿ";
const twoByte = "日本語のテキスト and ascii ĀĂ";
const surrogates = "a😀b😃c";
const base = "0123456789abcdefghijklmnopqrstuvwxyz".repeat(4);
const slices = [base.slice(3, 40), base.substring(10, 11), base.slice(50), twoByte.slice(2, 12)];
const ropes = [base + latin1, `${latin1}${twoByte}`, ["a", "b", "c"].join("") + "def"];
const cases = { latin1, twoByte, surrogates, empty: "", one: "x", long: "word ".repeat(1000) };
for (const [i, s] of slices.entries()) cases[`slice${i}`] = s;
for (const [i, s] of ropes.entries()) cases[`rope${i}`] = s;

for (const [name, s] of Object.entries(cases)) {
	console.log(name, digest(scan(s)), countAbove(s, "a"), countEqual(s, " "), digest(pastTheEnd(s)), withOffset(s, 2), digest(byDouble(s)), lastIndexOf(s, " "));
}
console.log("mixed", digest(mixed([latin1, [1, 2, 3], new Uint8Array([4, 5, 6]), { 0: "a", 2: "c" }, twoByte, new String("str"), 42, true, surrogates, ["x"]])));
console.log("once", once(latin1, 0), once(latin1, 13), once(twoByte, 0), once(twoByte, 25), once(latin1, 99), once(latin1, -1), once(latin1, "1"), once(latin1, 1.5), once(latin1, -0));
// A String object: its characters are elements too.
const boxed = new String("boxed");
console.log("boxed", digest(scan(boxed)), countAbove(boxed, "c"));
// A string whose prototype has an element where the string has none.
Object.defineProperty(String.prototype, "7", { value: "proto", configurable: true });
console.log("proto", digest(pastTheEnd("short")), once("short", 7), once("longer string", 7));
delete String.prototype[7];
console.log("after", once("short", 7));
// Many rounds, so that any fast path is taken many times.
let total = 0;
for (let r = 0; r < 200; r++) for (const s of Object.values(cases)) total += countAbove(s, "m") + countEqual(s, "o");
console.log("rounds", total);
