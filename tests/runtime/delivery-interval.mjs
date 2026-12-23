// fetch()'s `deliveryInterval`: while a streamed body comes in faster than that, its parts are delivered together. The bytes are
// the same, and the first part, the end, a failure, an abort and a long part are not held back.
import { createServer } from "node:http";

let failed = false;
const check = (name, ok, detail = "") => {
	console.log(`${ok ? "ok" : "FAIL"} ${name}${ok ? "" : `: ${detail}`}`);
	if (!ok) failed = true;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const INTERVAL = 200;

const server = createServer(async (req, res) => {
	const path = req.url;
	res.writeHead(200, { "content-type": "text/event-stream" });
	if (path === "/slow") {
		for (let i = 0; i < 3; i++) {
			res.write(`part ${i};`);
			await sleep(INTERVAL * 1.5);
		}
		res.end();
		return;
	}
	if (path === "/long") {
		res.write("a");
		await sleep(20);
		res.write("b");
		await sleep(20);
		for (let i = 0; i < 40; i++) res.write("x".repeat(65536));
		res.end("end");
		return;
	}
	for (let i = 0; i < 60; i++) {
		if (res.destroyed) return;
		res.write(`part ${i};`);
		await sleep(5);
	}
	if (path === "/cut") {
		res.write("last");
		await sleep(20);
		res.destroy();
		return;
	}
	if (path === "/hang") return;
	res.end("end");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function read(path, init) {
	const started = performance.now();
	const response = await fetch(base + path, init);
	const parts = [];
	let error;
	const decoder = new TextDecoder();
	try {
		for await (const chunk of response.body) parts.push({ at: performance.now() - started, text: decoder.decode(chunk) });
	} catch (caught) {
		error = caught;
	}
	return { parts, text: parts.map((part) => part.text).join(""), took: performance.now() - started, error };
}

const expected = `${Array.from({ length: 60 }, (_, i) => `part ${i};`).join("")}end`;
const plain = await read("/", {});
const held = await read("/", { deliveryInterval: INTERVAL });
check("the bytes are the same", plain.text === expected && held.text === expected, held.text.slice(-80));
check("parts are delivered together", held.parts.length <= 8 && plain.parts.length > 20, `${held.parts.length} and ${plain.parts.length} deliveries`);
check("the first part is not held", held.parts[0].at < INTERVAL * 0.75, `${held.parts[0].at} ms`);
check("nor is the end", held.took < plain.took + INTERVAL * 0.6, `${held.took} ms, ${plain.took} ms without`);

const slow = await read("/slow", { deliveryInterval: INTERVAL });
check("parts that come slower than the interval are delivered one by one", slow.parts.length === 3, JSON.stringify(slow.parts));

const long = await read("/long", { deliveryInterval: 1000 });
check("long parts are not held", long.text.length === 2 + 40 * 65536 + 3 && long.took < 900, `${long.text.length} characters in ${long.took} ms`);

const cut = await read("/cut", { deliveryInterval: 1000 });
check(
	"a connection that breaks fails the body at once, after the bytes that came before",
	cut.error !== undefined && cut.text.endsWith("part 59;last") && cut.took < 900,
	`${cut.error} after ${cut.took} ms, ${cut.text.slice(-20)}`,
);

const controller = new AbortController();
setTimeout(() => controller.abort(), 100);
const aborted = await read("/hang", { deliveryInterval: 1000, signal: controller.signal });
check("an abort is not held", aborted.error?.name === "AbortError" && aborted.took < 500, `${aborted.error} after ${aborted.took} ms`);

for (const consume of ["text", "arrayBuffer"]) {
	const body = await (await fetch(`${base}/`, { deliveryInterval: INTERVAL }))[consume]();
	check(`${consume}() is whole`, (typeof body === "string" ? body : new TextDecoder().decode(body)) === expected);
}
let refused = false;
try {
	await fetch(base, { deliveryInterval: -1 });
} catch {
	refused = true;
}
check("a negative interval is refused", refused);
// Many at once, each with its own timer, some dropped half-way.
const many = await Promise.all(
	Array.from({ length: 40 }, async (_, i) => {
		const response = await fetch(`${base}/`, { deliveryInterval: 16 });
		if (i % 4 === 0) {
			const reader = response.body.getReader();
			await reader.read();
			await reader.cancel();
			return true;
		}
		return (await response.text()) === expected;
	}),
);
check("many at once", many.every(Boolean));
server.closeAllConnections();
server.close();
process.exit(failed ? 1 : 0);
