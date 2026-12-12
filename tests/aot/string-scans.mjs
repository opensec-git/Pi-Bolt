// Loops that scan strings as Pi's text code does: codePointAt (taken in the fast copy of a loop, surrogate pairs included), and
// a RegExp object's lastIndex read and written in place (also when it is made read-only, or holds what is not a number).
"use strict";
const SPECIAL = /[^\x20-\x7e]/g;
const STICKY = /[a-z]+/y;
function width(str) {
	let w = 0;
	let i = 0;
	while (i < str.length) {
		const code = str.charCodeAt(i);
		if (code >= 0x20 && code <= 0x7e) {
			SPECIAL.lastIndex = i + 1;
			if (!SPECIAL.test(str)) return w + str.length - i;
			const end = SPECIAL.lastIndex - 1;
			w += end - i;
			i = end;
			continue;
		}
		w += 2;
		i++;
	}
	return w;
}
function words(str) {
	const out = [];
	for (let i = 0; i < str.length; i++) {
		STICKY.lastIndex = i;
		if (STICKY.test(str)) {
			out.push(str.slice(i, STICKY.lastIndex));
			i = STICKY.lastIndex;
		}
	}
	return out.join(",");
}
function points(str) {
	let sum = 0;
	for (let i = 0; i < str.length; i++) sum = (sum * 31 + str.codePointAt(i)) | 0;
	return sum;
}
function pointsWithEnd(str) {
	const out = [];
	for (let i = 0; i <= str.length; i++) out.push(str.codePointAt(i) ?? -1);
	return out.join(" ");
}
const texts = ["plain ascii text", "café au lait", "tab\there", "\x1b[1mbold\x1b[0m", "emoji \u{1F600} and \u{1F389}!", "lone \ud800 lead",
	"lone \udc00 trail", "\ud800", "a\ud800", "\udc00b", "\ud800𐀀", "漢字 text \u{10FFFF}", ""];
const lines = [];
for (let round = 0; round < 3; round++) {
	for (const text of texts) lines.push(`${JSON.stringify(text)} ${width(text)} ${words(text)} ${points(text)} ${pointsWithEnd(text)}`);
	let built = "";
	for (let k = 0; k < 50; k++) built += k % 7 ? "x" : "\u{1F600}";
	lines.push(`rope ${points(built)} ${width(built)}`);
	// lastIndex holding what is not a number, and an object (a cell: the store needs a barrier).
	SPECIAL.lastIndex = "3";
	lines.push(`string lastIndex ${typeof SPECIAL.lastIndex} ${SPECIAL.test("abcé")} ${SPECIAL.lastIndex}`);
	SPECIAL.lastIndex = { valueOf() { return 1; } };
	lines.push(`object lastIndex ${typeof SPECIAL.lastIndex} ${SPECIAL.test("aé")} ${SPECIAL.lastIndex}`);
	SPECIAL.lastIndex = 0;
}
// Read-only lastIndex: the store throws in strict code, and the regex keeps its value.
const frozen = /x/g;
Object.defineProperty(frozen, "lastIndex", { writable: false, value: 0 });
function setAll(re, n) {
	let thrown = 0;
	for (let i = 0; i < n; i++) {
		try {
			re.lastIndex = i;
		} catch {
			thrown++;
		}
	}
	return thrown;
}
lines.push(`frozen ${setAll(frozen, 5)} ${frozen.lastIndex} ${setAll(/y/g, 5)}`);
console.log(lines.join("\n"));
