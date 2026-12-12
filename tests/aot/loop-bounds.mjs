// Loops whose bound, or start, is a value read before the loop (the compiler takes it for an int32 in the fast copy, behind a
// check in the pre-header): every kind of value as the bound and the start, including those the check turns away.
function count(str, n) {
	let c = 0;
	for (let i = 0; i < n; i++) {
		if (str.charCodeAt(i) > 0x40) c++;
		if (i > 2000) break;
	}
	return c;
}
function cached(str) {
	let c = 0;
	const n = str.length;
	for (let i = 0; i < n; i++) if (str.charCodeAt(i) > 0x40) c++;
	return c;
}
function from(str, start) {
	let c = 0;
	let i = start;
	while (i < str.length) {
		if (str.charCodeAt(i) > 0x40) c++;
		i++;
		if (i < -2000) i = -2000;
	}
	return c;
}
function down(arr, start, stop) {
	let sum = 0;
	for (let i = start; i >= stop; i--) {
		sum += arr[i] ?? 1;
		if (sum > 2000) break;
	}
	return sum;
}
function steps(n, step) {
	let k = 0;
	for (let i = 0; i < n; i += 3) {
		k += step;
		if (k > 1e9) break;
	}
	return k;
}
function lessEq(a, n) {
	const out = [];
	for (let i = 1; i <= n; i++) {
		out.push(a[i % a.length]);
		if (i > 2000) break;
	}
	return out.join("");
}
let calls = 0;
const counting = { valueOf() { calls++; return 5; } };
const text = "Hello, World! abc XYZ 0123456789 ".repeat(20);
const bounds = [0, 1, 7, 100, text.length, text.length + 5, -1, -2147483648, 2147483647, 2147483648, 4294967296, 1.5, 7.0, -0, NaN,
	Infinity, -Infinity, undefined, null, true, false, "12", "abc", "", [], [3], {}, counting, 10n];
const results = [];
for (let round = 0; round < 3; round++) {
	for (const n of bounds) {
		const label = typeof n === "bigint" ? `${n}n` : typeof n === "object" && n !== null && n !== counting ? JSON.stringify(n) : String(n);
		try {
			results.push(`count ${label}: ${count(text, n)}`);
		} catch (error) {
			results.push(`count ${label}: ${error.constructor.name}`);
		}
		try {
			results.push(`from ${label}: ${from(text, n)}`);
		} catch (error) {
			results.push(`from ${label}: ${error.constructor.name}`);
		}
		try {
			results.push(`steps ${label}: ${steps(typeof n === "number" && n > 1e6 ? 30 : n, 2)}`);
		} catch (error) {
			results.push(`steps ${label}: ${error.constructor.name}`);
		}
		try {
			results.push(`lessEq ${label}: ${lessEq("abcdef", typeof n === "number" && n > 1e6 ? 9 : n).length}`);
		} catch (error) {
			results.push(`lessEq ${label}: ${error.constructor.name}`);
		}
	}
	results.push(`cached: ${cached(text)} ${cached("")} ${cached({ length: 3, charCodeAt: () => 90 })} ${(() => { try { return cached([1, 2]); } catch (error) { return error.constructor.name; } })()}`);
	results.push(`down: ${down([1, 2, 3, 4], 3, 0)} ${down([1, 2, 3], 2.5, 0)} ${down([5, 6], "1", 0)} ${down([7], 0, -2)} ${down([], NaN, 0)}`);
	results.push(`valueOf calls: ${calls}`);
}
console.log(results.join("\n"));
