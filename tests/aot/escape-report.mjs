// Allocations whose fate is plain, for tests/aot/escape-report.sh: what the compiler's allocation report
// (BUN_JSC_aotEscapeReportPath) says of each, and how many the compiled code counts (BUN_JSC_aotCountAllocations).
function sumOfPair(a, b) {
	const pair = { a, b }; // only read: the compiler keeps its values and makes no object
	return pair.a + pair.b;
}

const kept = [];
function keep(x) {
	kept.push({ x }); // kept in an array that outlives the call
}

let total = 0;
for (let i = 0; i < 1000; i++) {
	total += sumOfPair(i, 1);
	keep(i);
}
console.log(total, kept.length, kept[999].x);
