// The client's cost of one model request as a function of the conversation's length: pi-ai's openai-completions
// streamSimple() from the built packages (dist/), with the request cache on (a session id and immutable messages, as the
// coding agent sends them) and a fetch that answers at once with a short streamed reply without reading the request body,
// so what is measured is building the request (conversion, request cache, body parts) and parsing a short answer.
//
// Each measured request follows the previous one with two new messages (an assistant turn with a read tool call and its
// result), as in an agent run. Prints, per conversation length, the median and the 90th percentile of the time per request.
//
// Usage: bun bench/request_build_bench.mjs [N,N,...] [requests]   (or compiled ahead of time, see bench/README.md)
import { streamSimple as anthropicStreamSimple } from "../packages/ai/dist/api/anthropic-messages.js";
import { streamSimple as completionsStreamSimple } from "../packages/ai/dist/api/openai-completions.js";
import { streamSimple as googleStreamSimple } from "../packages/ai/dist/api/google-generative-ai.js";
import { streamSimple as responsesStreamSimple } from "../packages/ai/dist/api/openai-responses.js";
import { RUNTIME_FETCH_WRAPPER } from "../packages/ai/dist/utils/request-body.js";
import { normalizeContext } from "../packages/ai/dist/utils/transcript.js";
import { samplingProfilerStackTraces, startSamplingProfiler } from "bun:jsc";

// REQUEST_BENCH_API=anthropic-messages, openai-responses or google-generative-ai: that provider instead.
const api = process.env.REQUEST_BENCH_API ?? "openai-completions";
const anthropic = api === "anthropic-messages";
const responses = api === "openai-responses";
const google = api === "google-generative-ai";
const streamSimple = {
	"openai-completions": completionsStreamSimple,
	"anthropic-messages": anthropicStreamSimple,
	"openai-responses": responsesStreamSimple,
	"google-generative-ai": googleStreamSimple,
}[api];
const sizes = (process.argv[2] ?? "100,1000,4000,8000").split(",").map(Number);
const requests = Number(process.argv[3] ?? 30);

const model = {
	id: google ? "gemini-3-fake" : "fake-model",
	name: "fake-model",
	api,
	provider: "fake",
	baseUrl: anthropic ? "http://127.0.0.1:9" : google ? "http://127.0.0.1:9/v1beta" : "http://127.0.0.1:9/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000_000,
	maxTokens: 8192,
};

const chunk = (delta, finish) =>
	`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "fake-model", choices: [{ index: 0, delta, finish_reason: finish ?? null }] })}\n\n`;
const sse =
	chunk({ role: "assistant", content: "" }) +
	Array.from({ length: 20 }, (_, i) => chunk({ content: `word${i} ` })).join("") +
	chunk({}, "stop") +
	`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "fake-model", choices: [], usage: { prompt_tokens: 1000, completion_tokens: 20, total_tokens: 1020 } })}\n\n` +
	"data: [DONE]\n\n";

const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const anthropicSse =
	event("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fake-model", content: [], stop_reason: null, usage: { input_tokens: 1000, output_tokens: 0 } } }) +
	event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
	Array.from({ length: 20 }, (_, i) => event("content_block_delta", { index: 0, delta: { type: "text_delta", text: `word${i} ` } })).join("") +
	event("content_block_stop", { index: 0 }) +
	event("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } }) +
	event("message_stop", {});

const responsesEvent = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const words = Array.from({ length: 20 }, (_, i) => `word${i} `);
const responsesSse =
	responsesEvent("response.created", { response: { id: "resp_1", status: "in_progress" } }) +
	responsesEvent("response.output_item.added", { output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", content: [], status: "in_progress" } }) +
	words.map((delta) => responsesEvent("response.output_text.delta", { output_index: 0, content_index: 0, delta })).join("") +
	responsesEvent("response.output_item.done", { output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: words.join(""), annotations: [] }] } }) +
	responsesEvent("response.completed", { response: { id: "resp_1", status: "completed", usage: { input_tokens: 1000, output_tokens: 20, total_tokens: 1020, input_tokens_details: { cached_tokens: 0 } } } });
const googleSse =
	words.map((text) => `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text }] } }] })}\r\n\r\n`).join("") +
	`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 20, totalTokenCount: 1020 } })}\r\n\r\n`;

let bodyParts = 0;
const fakeFetch = async (_url, init) => {
	bodyParts += init?.body instanceof Blob ? 1 : 0;
	const body = anthropic ? anthropicSse : responses ? responsesSse : google ? googleSse : sse;
	return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
};
fakeFetch[RUNTIME_FETCH_WRAPPER] = fetch;

const prose = "Looking at the code structure the module wires the session state into the renderer and then streams ".repeat(8);
const fileText = "export function step(input: number[]): number { return input.reduce((a, b) => a + b, 0); }\n".repeat(90);
let stamp = 1_700_000_000_000;
const usage = { input: 1000, output: 150, cacheRead: 0, cacheWrite: 0, totalTokens: 1150, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function turn(messages, k, last) {
	if (k % 5 === 0) messages.push({ role: "user", content: [{ type: "text", text: "Read the four fixture files" }], timestamp: stamp++ });
	if (last) {
		messages.push({ role: "assistant", content: [{ type: "text", text: `${prose}\n\nDone ${k}.` }], api: model.api, provider: model.provider, model: model.id, usage, stopReason: "stop", timestamp: stamp++ });
		return;
	}
	const id = `call_${k}`;
	messages.push({ role: "assistant", content: [{ type: "text", text: prose }, { type: "toolCall", id, name: "read", arguments: { path: `fixture/f${k % 4}.ts` } }], api: model.api, provider: model.provider, model: model.id, usage, stopReason: "toolUse", timestamp: stamp++ });
	messages.push({ role: "toolResult", toolCallId: id, toolName: "read", content: [{ type: "text", text: `${k}\n${fileText}` }], isError: false, timestamp: stamp++ });
}

const tools = ["read", "write", "edit", "bash", "grep", "find", "ls"].map((name) => ({
	name,
	description: `The ${name} tool.`,
	parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
}));

// REQUEST_BENCH_PROFILE=1: sample the measured requests of the last size and print the busiest functions.
const profile = process.env.REQUEST_BENCH_PROFILE === "1";
if (profile) startSamplingProfiler();
const selfSamples = new Map();
const inclusiveSamples = new Map();
function collect(keep) {
	for (const trace of samplingProfilerStackTraces().traces) {
		if (!keep) continue;
		const names = trace.frames.map((f) => `${f.name || "(anonymous)"}${f.line > 0 && f.line < 4294967295 ? `:${f.line}` : ""}`);
		selfSamples.set(names[0], (selfSamples.get(names[0]) ?? 0) + 1);
		for (const name of new Set(names)) inclusiveSamples.set(name, (inclusiveSamples.get(name) ?? 0) + 1);
	}
}

// The coding agent's leading system message is one object for the whole session (agent.ts); REQUEST_BENCH_HEAD=rebuilt
// makes a new one for every request instead.
const rebuiltHead = process.env.REQUEST_BENCH_HEAD === "rebuilt";
const head = normalizeContext({ systemPrompt: "You are a coding agent.", tools, messages: [] }).messages[0];

let session = 0;
for (const size of sizes) {
	const messages = [];
	let k = 0;
	while (messages.length < size) turn(messages, k++, k % 5 === 4);
	const sessionId = `bench-${++session}`;
	const times = [];
	for (let r = 0; r < requests + 3; r++) {
		turn(messages, k++, false);
		const context = rebuiltHead
			? normalizeContext({ systemPrompt: "You are a coding agent.", tools, messages: [...messages] })
			: { messages: [head, ...messages] };
		if (profile) collect(false);
		const start = performance.now();
		const s = streamSimple(model, context, { apiKey: "fake", sessionId, immutableMessages: true, fetch: fakeFetch });
		const result = await s.result();
		const ms = performance.now() - start;
		if (result.stopReason !== "stop") throw new Error(`request failed: ${result.errorMessage}`);
		if (r >= 3) times.push(ms);
		if (profile) collect(r >= 3 && size === sizes[sizes.length - 1]);
	}
	times.sort((a, b) => a - b);
	console.log(
		JSON.stringify({
			messages: size,
			requests,
			median_ms: +times[times.length >> 1].toFixed(3),
			p90_ms: +times[Math.floor(times.length * 0.9)].toFixed(3),
			body_as_parts: bodyParts > 0,
		}),
	);
}
if (profile) {
	for (const [title, map] of [["self", selfSamples], ["inclusive", inclusiveSamples]]) {
		console.log(`-- ${title}`);
		for (const [name, n] of [...map].sort((a, b) => b[1] - a[1]).slice(0, 40)) console.log(`${String(n).padStart(6)}  ${name}`);
	}
}
