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
const styled: string[] = [];
for (let k = 0; k < 2000; k++) styled.push(`\x1b[38;2;100;100;100m${"word ".repeat(k % 15)}\x1b[0m plain text here ${k} \x1b[1mbold\x1b[22m and more text`.split("").join(""));
for (let k = 0; k < 2; k++) {
	const t = performance.now();
	let total = 0;
	for (let r = 0; r < 200; r++) for (const l of styled) total += noRegex(l);
	console.log("no regex", (performance.now() - t).toFixed(1), total);
}
