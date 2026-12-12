// What one pass over a conversation costs when it reads a property of every message, by the number of object shapes the
// messages have: Pi's messages are user, assistant (with and without some fields), tool result and system objects, so a
// read of `.role` in such a loop sees five or more shapes. Prints ns per message for each loop.
const N = 8000;
const REPEAT = 400;

function makeMessages(shapes) {
	const out = [];
	for (let i = 0; i < N; i++) {
		const k = i % shapes;
		if (k === 0) out.push({ role: "user", content: "x", timestamp: i });
		else if (k === 1) out.push({ role: "assistant", content: [], api: "a", provider: "p", model: "m", usage: {}, stopReason: "toolUse", timestamp: i });
		else if (k === 2) out.push({ role: "toolResult", toolCallId: "c", toolName: "read", content: [], isError: false, timestamp: i });
		else if (k === 3) out.push({ role: "assistant", content: [], api: "a", provider: "p", model: "m", usage: {}, stopReason: "stop", timestamp: i, responseId: "r" });
		else if (k === 4) out.push({ role: "system", content: "", timestamp: i });
		else if (k === 5) out.push({ role: "user", content: "x", timestamp: i, images: [] });
		else out.push({ role: "custom", customType: "t", content: "", display: true, timestamp: i, details: k });
	}
	return out;
}

function countSystem(messages) {
	let n = 0;
	for (let i = 0; i < messages.length; i++) if (messages[i].role === "system") n++;
	return n;
}

function countSystemForOf(messages) {
	let n = 0;
	for (const message of messages) if (message.role === "system") n++;
	return n;
}

function maxTimestamp(messages) {
	let latest = Number.NEGATIVE_INFINITY;
	for (let i = 0; i < messages.length; i++) {
		if (Number.isFinite(messages[i].timestamp)) latest = Math.max(latest, messages[i].timestamp);
	}
	return latest;
}

function maxTimestampInPlace(messages) {
	let latest = Number.NEGATIVE_INFINITY;
	for (let i = 0; i < messages.length; i++) {
		const timestamp = messages[i].timestamp;
		if (typeof timestamp === "number" && timestamp > latest && timestamp !== Number.POSITIVE_INFINITY) latest = timestamp;
	}
	return latest;
}

function sameObjects(a, b) {
	let same = 0;
	for (let i = 0; i < a.length; i++) if (a[i] === b[i]) same++;
	return same;
}

for (const shapes of [1, 3, 5, 7]) {
	const messages = makeMessages(shapes);
	const copy = messages.slice();
	for (const [name, fn] of [
		["role, index loop", () => countSystem(messages)],
		["role, for-of", () => countSystemForOf(messages)],
		["timestamp max", () => maxTimestamp(messages)],
		["timestamp max, compared in place", () => maxTimestampInPlace(messages)],
		["identity compare", () => sameObjects(messages, copy)],
	]) {
		let sink = 0;
		for (let r = 0; r < 20; r++) sink += fn();
		const start = performance.now();
		for (let r = 0; r < REPEAT; r++) sink += fn();
		const ns = ((performance.now() - start) * 1e6) / (REPEAT * N);
		console.log(JSON.stringify({ shapes, loop: name, ns_per_message: +ns.toFixed(2), sink: sink > 0 }));
	}
}
