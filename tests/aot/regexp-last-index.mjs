// A RegExp object's lastIndex read where the compiler does not know the object is a RegExp (a module-level constant, a
// parameter): the property cache reads it from the object's field. What is read must be what was set, whatever was set (numbers,
// strings, objects, undefined), for RegExps of subclasses, ones given properties of their own, ones whose lastIndex was made
// read-only, and at sites that also see plain objects with a lastIndex.

const STICKY = /[^\x20-\x7e]/y;
const GLOBAL = /[^\x20-\x7e]/g;

// As Pi's simpleVisibleWidth(): from each printable span to the next special character.
function spans(text, re) {
	const ends = [];
	let i = 0;
	while (i < text.length) {
		re.lastIndex = i + 1;
		if (!re.test(text)) {
			ends.push(`rest@${i}`);
			break;
		}
		ends.push(re.lastIndex - 1);
		i = re.lastIndex;
	}
	return ends.join(",");
}

function lastIndexOf(x) {
	return x.lastIndex;
}

function readMany(list, times) {
	const seen = [];
	for (let i = 0; i < times; i++) {
		for (const x of list) {
			const v = lastIndexOf(x);
			if (i === times - 1) seen.push(typeof v === "object" && v !== null ? "object" : String(v));
		}
	}
	return seen.join(" ");
}

const text = "plain \x1b[1mbold\x1b[0m tab\there é and more ✓ text";
for (let round = 0; round < 3; round++) {
	console.log("sticky", spans(text, STICKY));
	console.log("global", spans(text, GLOBAL));
}

class Sub extends RegExp {}
const sub = new Sub("a", "g");
const withProps = /b/g;
withProps.extra = 1;
const frozenIndex = /c/g;
frozenIndex.lastIndex = 3;
Object.defineProperty(frozenIndex, "lastIndex", { writable: false });
const plain = { lastIndex: "plain" };
const inherits = Object.create({ lastIndex: "inherited" });

STICKY.lastIndex = 5;
GLOBAL.lastIndex = "7";
sub.lastIndex = { valueOf() { return 2; } };
withProps.lastIndex = undefined;
console.log("values", readMany([STICKY, GLOBAL, sub, withProps, frozenIndex], 3000));
console.log("mixed", readMany([STICKY, plain, sub, inherits, frozenIndex, withProps], 3000));

// The value changes between reads at the same site.
let total = 0;
for (let i = 0; i < 5000; i++) {
	STICKY.lastIndex = i;
	total += lastIndexOf(STICKY);
}
console.log("changing", total);

// Writing a read-only lastIndex: ignored in sloppy code, an error in strict code (modules are strict).
try {
	frozenIndex.lastIndex = 9;
	console.log("frozen write", "no error");
} catch (error) {
	console.log("frozen write", error.constructor.name, lastIndexOf(frozenIndex));
}

// exec and test move lastIndex of a global RegExp; the cached read sees it.
const words = /\w+/g;
const found = [];
while (words.test("one two three")) found.push(lastIndexOf(words));
console.log("after test", found.join(","), lastIndexOf(words));
