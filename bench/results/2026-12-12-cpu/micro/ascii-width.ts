// asciiVisibleWidth (packages/tui/src/utils.ts) as it is, and as one canonical for loop.
const ASCII_WIDTH_SPECIAL = /[^\x20-\x7e]/g;
function ansiCodeLength(str: string, pos: number): number {
	if (pos >= str.length || str.charCodeAt(pos) !== 0x1b) return 0;
	if (pos + 1 >= str.length) return 0;
	const next = str.charCodeAt(pos + 1);
	if (next === 0x5b) {
		let j = pos + 2;
		while (j < str.length) {
			const c = str.charCodeAt(j);
			if (c >= 0x40 && c <= 0x7e) return j + 1 - pos;
			j++;
		}
		return 0;
	}
	return 0;
}
function current(str: string): number {
	let width = 0;
	let i = 0;
	while (i < str.length) {
		let code = str.charCodeAt(i);
		if (code >= 0x20 && code <= 0x7e) {
			ASCII_WIDTH_SPECIAL.lastIndex = i + 1;
			if (!ASCII_WIDTH_SPECIAL.test(str)) return width + str.length - i;
			const end = ASCII_WIDTH_SPECIAL.lastIndex - 1;
			width += end - i;
			i = end;
			code = str.charCodeAt(i);
		}
		if (code === 0x09) {
			width += 3;
			i++;
		} else if (code === 0x1b) {
			const length = ansiCodeLength(str, i);
			if (length === 0) return -1;
			i += length;
		} else if ((code >= 0xa0 && code <= 0x2ff && code !== 0xad) || (code >= 0x2500 && code <= 0x25fc)) {
			width++;
			i++;
		} else {
			return -1;
		}
	}
	return width;
}
function canonical(str: string): number {
	let width = 0;
	for (let i = 0; i < str.length; i++) {
		const code = str.charCodeAt(i);
		if (code >= 0x20 && code <= 0x7e) {
			width++;
		} else if (code === 0x09) {
			width += 3;
		} else if (code === 0x1b) {
			const length = ansiCodeLength(str, i);
			if (length === 0) return -1;
			i += length - 1;
		} else if ((code >= 0xa0 && code <= 0x2ff && code !== 0xad) || (code >= 0x2500 && code <= 0x25fc)) {
			width++;
		} else {
			return -1;
		}
	}
	return width;
}
function inlineCsi(str: string): number {
	let width = 0;
	let i = 0;
	while (i < str.length) {
		let code = str.charCodeAt(i);
		if (code >= 0x20 && code <= 0x7e) {
			ASCII_WIDTH_SPECIAL.lastIndex = i + 1;
			if (!ASCII_WIDTH_SPECIAL.test(str)) return width + str.length - i;
			const end = ASCII_WIDTH_SPECIAL.lastIndex - 1;
			width += end - i;
			i = end;
			code = str.charCodeAt(i);
		}
		if (code === 0x09) {
			width += 3;
			i++;
		} else if (code === 0x1b) {
			// A CSI sequence (ESC [ ... final byte), the common case, read here; anything else as before.
			if (str.charCodeAt(i + 1) === 0x5b) {
				let j = i + 2;
				for (; j < str.length; j++) {
					const c = str.charCodeAt(j);
					if (c >= 0x40 && c <= 0x7e) break;
				}
				if (j >= str.length) return -1;
				i = j + 1;
				continue;
			}
			const length = ansiCodeLength(str, i);
			if (length === 0) return -1;
			i += length;
		} else if ((code >= 0xa0 && code <= 0x2ff && code !== 0xad) || (code >= 0x2500 && code <= 0x25fc)) {
			width++;
			i++;
		} else {
			return -1;
		}
	}
	return width;
}
function noRegex(str: string): number {
	let width = 0;
	let i = 0;
	while (i < str.length) {
		const code = str.charCodeAt(i);
		if (code >= 0x20 && code <= 0x7e) {
			width++;
			i++;
		} else if (code === 0x1b && str.charCodeAt(i + 1) === 0x5b) {
			let j = i + 2;
			for (; j < str.length; j++) {
				const c = str.charCodeAt(j);
				if (c >= 0x40 && c <= 0x7e) break;
			}
			if (j >= str.length) return -1;
			i = j + 1;
		} else {
			return -1;
		}
	}
	return width;
}
function hybrid(str: string): number {
	let width = 0;
	let i = 0;
	while (i < str.length) {
		let code = str.charCodeAt(i);
		if (code >= 0x20 && code <= 0x7e) {
			// A short span is read here; a long one is left to the regular expression, which reads it faster.
			let end = i + 1;
			const limit = Math.min(str.length, i + 16);
			while (end < limit) {
				const c = str.charCodeAt(end);
				if (c < 0x20 || c > 0x7e) break;
				end++;
			}
			if (end === limit && end < str.length) {
				ASCII_WIDTH_SPECIAL.lastIndex = end;
				if (!ASCII_WIDTH_SPECIAL.test(str)) return width + str.length - i;
				end = ASCII_WIDTH_SPECIAL.lastIndex - 1;
			}
			if (end === str.length) return width + end - i;
			width += end - i;
			i = end;
			code = str.charCodeAt(i);
		}
		if (code === 0x09) {
			width += 3;
			i++;
		} else if (code === 0x1b) {
			const length = ansiCodeLength(str, i);
			if (length === 0) return -1;
			i += length;
		} else if ((code >= 0xa0 && code <= 0x2ff && code !== 0xad) || (code >= 0x2500 && code <= 0x25fc)) {
			width++;
			i++;
		} else {
			return -1;
		}
	}
	return width;
}
const styled: string[] = [];
const plain: string[] = [];
for (let k = 0; k < 2000; k++) {
	styled.push(`\x1b[38;2;100;100;100m${"word ".repeat(k % 15)}\x1b[0m plain text here ${k} \x1b[1mbold\x1b[22m and more text`.split("").join(""));
	plain.push(`${"lorem ipsum ".repeat(1 + (k % 12))} dolor ${k}`.split("").join(""));
}
function time(name: string, input: string[], f: (s: string) => number) {
	const t = performance.now();
	let total = 0;
	for (let r = 0; r < 200; r++) for (const l of input) total += f(l);
	console.log(name.padEnd(22), (performance.now() - t).toFixed(1).padStart(7), "ms", total);
}
for (let k = 0; k < 2; k++) {
	time("current, styled", styled, current);
	time("canonical, styled", styled, canonical);
	time("inline CSI, styled", styled, inlineCsi);
	time("no regex, styled", styled, noRegex);
	time("hybrid, styled", styled, hybrid);
	time("hybrid, plain", plain, hybrid);
	time("current, plain", plain, current);
	time("inline CSI, plain", plain, inlineCsi);
	time("canonical, plain", plain, canonical);
}
