// JSON.parse and JSON.stringify on inputs that the engine's caches and fast paths treat specially: many objects of one shape
// and the shape changing in the middle, repeated keys and values, huge and deep values, revivers, replacers, toJSON, 8-bit and
// 16-bit text, lone surrogates, numbers at the edges, and invalid text. Compiled ahead of time, it must print what Bun prints
// running the source (errors by class only: their messages differ between engines).
const out = [];
const hash = (s) => {
	let h = 0;
	for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
	return `${s.length}:${h}`;
};
const P = (tag, x) => out.push(`${tag} ${typeof x === "string" && x.length > 120 ? `#${hash(x)}` : x}`);
const tryP = (tag, f) => {
	try {
		P(tag, f());
	} catch (e) {
		out.push(`${tag} ${e.constructor.name}`);
	}
};

// Many objects of one shape, then shapes that change in the middle of an array.
function rows(n, shape) {
	const a = [];
	for (let i = 0; i < n; i++) a.push(shape(i));
	return a;
}
const same = rows(2000, (i) => ({ id: i, name: `n${i}`, ok: i % 2 === 0, score: i / 7, tags: ["x", i] }));
P("same", JSON.stringify(same));
P("same-rt", JSON.stringify(JSON.parse(JSON.stringify(same))) === JSON.stringify(same));
const changing = rows(300, (i) => ({ id: i, name: `n${i}` }));
changing[100].extra = 1; // a new property
delete changing[150].name; // a missing property
Object.defineProperty(changing[160], "name", { get: () => "getter", enumerable: true });
Object.defineProperty(changing[170], "hidden", { value: 1, enumerable: false });
changing[180] = Object.assign(Object.create({ inherited: 1 }), { id: 180, name: "proto" });
changing[190].toJSON = function (key) {
	return `toJSON:${key}:${this.id}`;
};
changing[200] = { name: "first", id: 200 }; // same keys, other order
changing[210] = { 2: "b", 1: "a", id: 210, name: "indexed" };
const dictionary = { id: 220, name: "dict" };
for (let k = 0; k < 200; k++) dictionary[`k${k}`] = k;
for (let k = 0; k < 195; k++) delete dictionary[`k${k}`];
changing[220] = dictionary;
P("changing", JSON.stringify(changing));
P("changing-indent", JSON.stringify(changing.slice(95, 225), null, 2));
for (let round = 0; round < 3; round++) {
	// The same array again after the shapes changed: a cache must not answer for the old shape.
	changing[100 + round].id = `s${round}`;
	changing[101 + round].more = { round };
	P(`changing${round}`, JSON.stringify(changing));
}

// Parse: repeated keys and values, keys in other orders, duplicate keys, __proto__, index keys, escaped keys.
const text = JSON.stringify(rows(3000, (i) => ({ type: "content_block_delta", index: i % 3, delta: { type: "text_delta", text: i % 5 ? "same" : `t${i}` } })));
const parsed = JSON.parse(text);
P("parse-len", parsed.length);
P("parse-rt", JSON.stringify(parsed) === text);
P("parse-mid", JSON.stringify(parsed[1234]));
P("dupes", JSON.stringify(JSON.parse('{"a":1,"b":2,"a":3}')));
P("order", JSON.stringify(JSON.parse('[{"a":1,"b":2},{"b":3,"a":4},{"a":5},{"a":6,"b":7,"c":8},{"a":9,"b":10}]')));
const proto = JSON.parse('{"__proto__":{"x":1},"y":2}');
P("proto", `${Object.getPrototypeOf(proto) === Object.prototype} ${Object.keys(proto).join(",")} ${JSON.stringify(proto)}`);
P("index-keys", JSON.stringify(JSON.parse('{"1":"a","0":"b","x":"c","4294967295":"d","-1":"e"}')));
P("escaped-keys", JSON.stringify(JSON.parse('[{"\\u0061":1},{"a":2},{"\\ud83d\\ude00":3},{"\\u00e9":4}]')));
const longKey = "k".repeat(5000);
P("long-key", hash(JSON.stringify(JSON.parse(`{"${longKey}":1,"${longKey}x":2}`))));
P("many-keys", hash(JSON.stringify(JSON.parse(JSON.stringify(Object.fromEntries(rows(3000, (i) => [`key${i}`, i])))))));

// Strings: 8-bit, 16-bit, lone surrogates, escapes, control characters.
const latin1 = "caf\u00e9 na\u00efve \u00ff\u00a0";
const utf16 = "\u65e5\u672c\u8a9e \u0100 \ud83d\ude00 \u2028\u2029";
const lone = ["\ud800", "\udc00", "a\ud800b", "\udbff\udfff", "\udfff\ud800", "x\ud83d"];
P("latin1", JSON.stringify(latin1));
P("utf16", JSON.stringify(utf16));
P("lone", JSON.stringify(lone));
P("lone-rt", JSON.parse(JSON.stringify(lone)).every((s, i) => s === lone[i]));
P("lone-parse", JSON.stringify(JSON.parse('["\\ud800","\\udc00x","\\ud83d\\ude00"]').map((s) => [...s].map((c) => c.codePointAt(0)))));
P("controls", JSON.stringify(Array.from({ length: 40 }, (_, i) => String.fromCharCode(i)).join("") + '"\\/'));
P("mixed-array", JSON.stringify([latin1, utf16, "ascii", latin1 + utf16, `${latin1}`.slice(1)]));
P("parse-16bit-source", JSON.stringify(JSON.parse(`{"s":"${utf16}","t":"${latin1}","n":1}`)));
for (const bad of ['"\u0000"', '"\n"', "'x'", "[1,]", '{"a":1,}', "01", "1.", ".5", "+1", "[1 2]", '{"a" 1}', "nul", '"\\x41"', '"\\u12"', "", " ", "[", '{"a":'])
	tryP(`bad ${JSON.stringify(bad)}`, () => JSON.stringify(JSON.parse(bad)));

// Numbers.
const nums = "[0,-0,1e400,-1e400,1e-400,12345678901234567890,0.1,1e21,1E-7,2147483647,2147483648,-2147483649,9007199254740993,1.7976931348623157e308,5e-324,123.456e2]";
P("nums", JSON.stringify(JSON.parse(nums)));
P("neg-zero", Object.is(JSON.parse("-0"), -0));
P("specials", JSON.stringify([NaN, Infinity, -Infinity, -0, 1 / 3, 1e21, 1e-7, 123456789012345680000]));
tryP("bigint", () => JSON.stringify({ a: 1n }));

// Huge values.
const big = "abcdefghij".repeat(1_600_000); // 16 MB, 8-bit
P("huge-8bit", hash(JSON.parse(JSON.stringify({ big })).big));
const big16 = "\u0100\u65e5".repeat(1_000_000); // 4 MB of 16-bit text
P("huge-16bit", hash(JSON.parse(JSON.stringify([big16, big16]))[1]));
const escapes = '"\\\n\t\u2028'.repeat(300_000);
P("huge-escapes", hash(JSON.stringify(escapes)) + " " + (JSON.parse(JSON.stringify(escapes)) === escapes));
const wide = rows(200_000, (i) => i % 10);
P("wide-array", hash(JSON.stringify(wide)) + " " + JSON.parse(JSON.stringify(wide)).length);

// Deep values.
let deep = 0;
for (let i = 0; i < 2000; i++) deep = i % 2 ? [deep] : { d: deep };
P("deep-2000", hash(JSON.stringify(JSON.parse(JSON.stringify(deep)))));
const deepText = "[".repeat(200_000) + "]".repeat(200_000);
tryP("deep-parse", () => {
	let v = JSON.parse(deepText);
	let n = 0;
	while (Array.isArray(v) && v.length) {
		v = v[0];
		n++;
	}
	return n;
});
tryP("deep-stringify", () => {
	let v = [];
	for (let i = 0; i < 1_000_000; i++) v = [v];
	return JSON.stringify(v).length;
});
const cyc = { a: 1 };
cyc.self = cyc;
tryP("cycle", () => JSON.stringify(cyc));

// Revivers.
const revived = JSON.parse('{"a":1,"b":{"c":[1,2,{"d":3}],"e":"x"},"f":null}', function (k, v) {
	if (k === "e") return undefined;
	if (typeof v === "number") return v * 10 + (this === undefined ? 0 : 1);
	return v;
});
P("reviver", JSON.stringify(revived));
const keysSeen = [];
JSON.parse('[{"x":{"y":1}},2,"s"]', (k, v) => {
	keysSeen.push(k);
	return v;
});
P("reviver-order", keysSeen.join("|"));
P("reviver-mutate", JSON.stringify(JSON.parse('{"a":{"b":1},"c":2}', function (k, v) {
	if (k === "a") this.c = 99;
	return v;
})));
P("reviver-same-shape", hash(JSON.stringify(JSON.parse(text, (k, v) => (k === "index" ? v + 1 : v)))));

// Replacers, indentation and toJSON.
const value = { a: 1, b: [1, { c: 2, d: undefined, e: () => 1, f: Symbol("s") }], g: new Date(0), h: new Number(3), i: new String("s"), j: new Boolean(false), k: null, [Symbol("sym")]: 1 };
P("plain", JSON.stringify(value));
P("replacer-fn", JSON.stringify(value, (k, v) => (typeof v === "number" ? v + 100 : v)));
P("replacer-array", JSON.stringify(value, ["a", "b", "c", 0, "g"]));
P("replacer-dupes", JSON.stringify({ a: 1, b: 2 }, ["b", "a", "b"]));
P("indent-num", JSON.stringify(value, null, 4));
P("indent-big", JSON.stringify([1, [2]], null, 20));
P("indent-str", JSON.stringify({ a: [1, { b: 2 }] }, null, "--tab--long-prefix"));
P("indent-empty", JSON.stringify({ a: [], b: {} }, null, 2));
P("toJSON-key", JSON.stringify({ x: { toJSON: (k) => `key=${k}` }, y: [{ toJSON: (k) => `idx=${k}` }] }));
P("toJSON-proto", JSON.stringify(rows(5, (i) => Object.assign(Object.create({ toJSON() { return this.v * 2; } }), { v: i }))));
tryP("toJSON-throws", () => JSON.stringify({ a: { toJSON() { throw new RangeError("x"); } } }));

globalThis.Bun?.gc?.(true);
P("after-gc", JSON.stringify(JSON.parse(text)[2999]) + " " + JSON.stringify(changing[300 - 1]));
console.log(out.join("\n"));
