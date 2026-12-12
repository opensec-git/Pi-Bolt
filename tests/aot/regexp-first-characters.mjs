// Regular expressions made at run time, which a build without the JIT matches with Yarr's interpreter: it skips positions whose
// character cannot start a match (Yarr::computeFirstCharacterFilter()). Every kind of first term, and the patterns where no such
// filter may be used (a match that can be empty, a back reference first, lookbehind, sticky), on 8-bit and 16-bit subjects.
// Prints a digest of every match's position and groups; stock Bun prints the same.

const make = (source, flags) => new RegExp(source, flags);
const hash = (text) => {
	let h = 0;
	for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
	return h;
};

function allMatches(source, flags, subject) {
	const re = make(source, flags.includes("g") ? flags : `${flags}g`);
	const out = [];
	let m;
	let guard = 0;
	while ((m = re.exec(subject)) !== null && guard++ < 10000) {
		out.push(`${m.index}:${m[0].length}:${m.slice(1).join("|")}`);
		if (m[0].length === 0) re.lastIndex++;
	}
	return out.join(" ");
}

const ascii = "say FIXME here; XXX there\nexport async function readStream() {}\nexport function writeStream()\nclass ParseError extends Error {}\nfoo_bar foo bar.baz\n  indented ^caret $dollar\nKelvin k K ſ s S\n";
const latin1 = `${ascii}ümlaut Ünïcode ÿ ß µ é É\n`;
const twoByte = `${latin1}日本語 テキスト ĀĂ Ÿ Μ Ω ω K ſ 😀 😃 end\n`;
const long = (ascii + latin1).repeat(50) + "tail FIXME";

const patterns = [
	["FIXME|XXX", "m"],
	["export (async )?function [a-z]+Stream", ""],
	["class [A-Za-z]+ extends Error", ""],
	["[A-Z][a-z]+Error", ""],
	["\\bfoo\\b", ""],
	["foo|bar|baz", "i"],
	["fixme", "i"],
	["k", "i"],
	["k", "iu"],
	["s", "iu"],
	["ſ", "i"],
	["ÿ", "i"],
	["Ÿ", "i"],
	["µ", "i"],
	["Μ", "iu"],
	["é", "i"],
	["[é-ü]+", ""],
	["[^a-z ]+", ""],
	["\\d+", ""],
	["\\w+\\(", ""],
	["\\s+\\$", ""],
	["a*", ""],
	["x?y", ""],
	["(?:ab)?c", ""],
	["(?=ex)\\w+", ""],
	["(?!e)x\\w*", ""],
	["(?<=say )\\w+", ""],
	["(?<!b)ar", ""],
	["^\\s+\\w+", "m"],
	["^export", "m"],
	["^say", ""],
	["\\w+$", "m"],
	["(\\w)\\1", ""],
	["(?<q>o)\\k<q>", ""],
	["(a|b|ü)\\w", ""],
	["(?:日本|テ)\\S+", ""],
	["[日本語]+", ""],
	["😀|😃", "u"],
	["\\u{1F600}", "u"],
	["[\\u{1F600}-\\u{1F64F}]", "u"],
	["\\p{L}+", "u"],
	["Ω", "i"],
	["ω", "iu"],
	[".a", ""],
	["[\\s\\S]e", ""],
	["e.", "s"],
	["(?i:fix)ME", ""],
	["FIXME", "y"],
	["", ""],
	["[]", ""],
	["[^]x", ""],
];

for (const [source, flags] of patterns) {
	try {
		make(source, flags);
	} catch (error) {
		console.log(JSON.stringify([source, flags]), "error", error.name);
		continue;
	}
	const results = [];
	for (const subject of [ascii, latin1, twoByte, long, "", "F", "XX"]) results.push(allMatches(source, flags, subject));
	// test() from a lastIndex past the start, and split/replace, which go through the same matcher.
	const re = make(source, flags);
	results.push(String(re.test(twoByte)));
	results.push(String(long.split(make(source, flags.replace("y", ""))).length));
	results.push(String(twoByte.replace(make(source, flags.includes("g") ? flags : `${flags}g`), "#").length));
	const all = results.join(" / ");
	console.log(JSON.stringify([source, flags]), all.length, hash(all), all.slice(0, 200));
}
// Sticky matching at given positions, which must not skip ahead.
const sticky = make("FIXME|XXX", "y");
for (const at of [0, 4, 5, 16, 17]) {
	sticky.lastIndex = at;
	console.log("sticky", at, sticky.test(ascii), sticky.lastIndex);
}
// The global form, from a lastIndex.
const global = make("XXX|FIXME", "g");
global.lastIndex = 10;
console.log("global", global.exec(ascii)?.index, global.lastIndex);
