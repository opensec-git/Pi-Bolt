// The length of a typed array or Buffer read through a property cache (a prototype's getter that the cache reads in place),
// and caches of properties found on prototypes that are dictionaries (Buffer.prototype is one): what a program reads must
// follow every change made to the objects on the way, while the sites keep running.

function lengthOf(x) {
	return x.length;
}

function sumOfLengths(list, times) {
	let total = 0;
	for (let i = 0; i < times; i++) {
		for (const x of list) total += lengthOf(x);
	}
	return total;
}

function report(name, list, times = 2000) {
	let text;
	try {
		text = String(sumOfLengths(list, times));
	} catch (error) {
		text = `${error.constructor.name}`;
	}
	console.log(`${name}: ${text} [${list.map((x) => String(lengthOf(x))).join(", ")}]`);
}

class Bytes extends Uint8Array {}

const buffer = Buffer.from("line one\nline two\n");
const bytes = new Uint8Array(7);
const doubles = new Float64Array(3);
const big = new BigInt64Array(5);
const sub = new Bytes(11);
const view = new DataView(new ArrayBuffer(4));

report("buffer", [buffer]);
report("bytes", [bytes]);
report("all kinds", [buffer, bytes, doubles, big, sub, [1, 2, 3], "abcd"]);
report("data view (no length)", [view], 3);
report("subarray", [buffer.subarray(2, 9), bytes.subarray(1)]);

// Detached: the length is 0.
const detachable = new Uint8Array(new ArrayBuffer(16));
report("before detach", [detachable]);
detachable.buffer.transfer();
report("after detach", [detachable]);

// A view of a resizable buffer that tracks its length, and one that ends up out of bounds.
const resizable = new ArrayBuffer(8, { maxByteLength: 64 });
const tracking = new Uint8Array(resizable);
const fixed = new Uint8Array(resizable, 0, 6);
report("resizable", [tracking, fixed]);
resizable.resize(32);
report("grown", [tracking, fixed]);
resizable.resize(4);
report("shrunk", [tracking, fixed]);

// The prototypes are changed while the sites have cached what they found.
const original = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), "length");
Object.defineProperty(Buffer.prototype, "length", { get() { return 1000; }, configurable: true });
report("Buffer.prototype has a length", [buffer, bytes]);
delete Buffer.prototype.length;
report("and no longer", [buffer, bytes]);
Object.defineProperty(Uint8Array.prototype, "length", { get() { return -this.byteLength; }, configurable: true });
report("Uint8Array.prototype has a length", [buffer, bytes, doubles]);
delete Uint8Array.prototype.length;
report("and no longer", [buffer, bytes, doubles]);
Object.defineProperty(Object.getPrototypeOf(Uint8Array.prototype), "length", { get() { return 7; }, configurable: true });
report("%TypedArray%.prototype's getter replaced", [buffer, bytes, doubles, sub]);
Object.defineProperty(Object.getPrototypeOf(Uint8Array.prototype), "length", original);
report("and put back", [buffer, bytes, doubles, sub]);
Object.defineProperty(bytes, "length", { value: 42 });
report("an array with a length of its own", [bytes, buffer]);
Object.defineProperty(Bytes.prototype, "length", { value: 5 });
report("a subclass with a length of its own", [sub, buffer]);

// Caches through a prototype that is a dictionary: one that got too many properties, as Buffer.prototype does.
function makeBigPrototype() {
	const proto = {};
	for (let i = 0; i < 120; i++) proto[`m${i}`] = i;
	proto.read = function () {
		return this.value + 1;
	};
	return proto;
}
const big1 = makeBigPrototype();
const objects = [];
for (let i = 0; i < 4; i++) {
	const o = Object.create(big1);
	o.value = i;
	objects.push(o);
}
function callRead(o) {
	return o.read();
}
function readM5(o) {
	return o.m5;
}
function readMissing(o) {
	return o.missing;
}
function sumReads(times) {
	let total = 0;
	for (let i = 0; i < times; i++) {
		for (const o of objects) total += callRead(o) + readM5(o) + (readMissing(o) === undefined ? 0 : 1000);
	}
	return total;
}
console.log("dictionary prototype:", sumReads(3000));
big1.read = function () {
	return this.value * 10;
};
console.log("its method replaced:", sumReads(3000));
big1.m5 = 50;
console.log("a value replaced:", sumReads(3000));
big1.missing = 1;
console.log("a property that was missing:", sumReads(3000));
delete big1.missing;
console.log("deleted again:", sumReads(3000));
Object.setPrototypeOf(big1, { read() { return -1; } });
delete big1.read;
console.log("the method now inherited from further up:", sumReads(3000));

// Stores whose prototype chain has a dictionary: a setter turning up there must be called.
const big2 = makeBigPrototype();
function makeAndStore(times) {
	let made = 0;
	for (let i = 0; i < times; i++) {
		const o = Object.create(big2);
		o.added = i;
		made += Object.hasOwn(o, "added") ? 1 : 0;
	}
	return made;
}
console.log("stores:", makeAndStore(3000));
let seen = 0;
Object.defineProperty(big2, "added", { set(v) { seen += v; }, configurable: true });
console.log("stores with a setter on the prototype:", makeAndStore(3000), seen);
