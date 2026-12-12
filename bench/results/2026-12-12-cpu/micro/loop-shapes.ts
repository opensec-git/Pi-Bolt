// Loop shapes of Pi's text scanners, compiled ahead of time.
const lines: string[] = [];
for (let k = 0; k < 2000; k++) {
	lines.push(`\x1b[38;2;100;100;100m${"word ".repeat(k % 15)}\x1b[0m plain text here ${k} \x1b[1mbold\x1b[22m and more text`.split("").join(""));
}
function forCanonical(str: string): number {
	let count = 0;
	for (let i = 0; i < str.length; i++) if (str.charCodeAt(i) > 0x40) count++;
	return count;
}
function whileZero(str: string): number {
	let count = 0;
	let i = 0;
	while (i < str.length) {
		if (str.charCodeAt(i) > 0x40) count++;
		i++;
	}
	return count;
}
function whileJumps(str: string): number {
	let count = 0;
	let i = 0;
	while (i < str.length) {
		const c = str.charCodeAt(i);
		if (c === 0x1b) {
			i += 2;
			continue;
		}
		if (c > 0x40) count++;
		i++;
	}
	return count;
}
function forFromLiteral(str: string): number {
	let count = 0;
	for (let i = 1; i < str.length; i++) if (str.charCodeAt(i) > 0x40) count++;
	return count;
}
function forAt(str: string): number {
	let count = 0;
	for (let i = 0; i < str.length; i++) if (str[i]! > "@") count++;
	return count;
}
function forCodePointAt(str: string): number {
	let count = 0;
	for (let i = 0; i < str.length; i++) if (str.codePointAt(i)! > 0x40) count++;
	return count;
}
function time(name: string, f: (s: string) => number) {
	const t = performance.now();
	let total = 0;
	for (let r = 0; r < 200; r++) for (const l of lines) total += f(l);
	console.log(name.padEnd(30), (performance.now() - t).toFixed(1).padStart(7), "ms", total);
}
for (let k = 0; k < 2; k++) {
	time("for i=0; i<s.length", forCanonical);
	time("while i=0; i<s.length", whileZero);
	time("while, i += 2 on ESC", whileJumps);
	time("for i=1 (literal)", forFromLiteral);
	time("str[i] compare", forAt);
	time("codePointAt", forCodePointAt);
}
