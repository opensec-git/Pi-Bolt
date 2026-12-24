import { describe, expect, it } from "vitest";
import { stream } from "../src/api/openai-completions.ts";
import type { Model } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

const model: Model<"openai-completions"> = {
	id: "test-model",
	name: "Test",
	api: "openai-completions",
	provider: "test",
	baseUrl: "https://deltas.example/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 1000,
};

interface WireEvent {
	/** Sent with an explicit `event: message`. */
	named?: boolean;
	data: string;
}

const chunk = (delta: unknown, extra: Record<string, unknown> = {}, finish: string | null = null): string =>
	JSON.stringify({ id: "chatcmpl-1", ...extra, choices: [{ index: 0, delta, finish_reason: finish }] });
const args = (index: number, text: string, extra?: Record<string, unknown>): string =>
	chunk({ tool_calls: [{ index, function: { arguments: text } }] }, extra);
const open = (index: number): string =>
	chunk({
		tool_calls: [
			{ index, id: `call_${index}`, type: "function", function: { name: "read", arguments: '{"path":"' } },
		],
	});

/** The answer's text and the path each call got. */
async function receive(events: WireEvent[], direct: boolean): Promise<{ text: string; paths: unknown[] }> {
	const wire = [...events, { data: chunk({}, {}, "tool_calls") }, { data: "[DONE]" }]
		.map(({ named, data }) => `${named ? "event: message\n" : ""}data: ${data}\n\n`)
		.join("");
	const context = normalizeContext({ messages: [{ role: "user", content: "read", timestamp: 1 }] });
	const response = stream(model, context, {
		apiKey: "test",
		maxRetries: 0,
		fetch: async () => new Response(wire, { headers: { "content-type": "text/event-stream" } }),
	});
	if (direct) await response.consume(() => undefined);
	const { content } = await response.result();
	return {
		text: content.map((block) => (block.type === "text" ? block.text : "")).join(""),
		paths: content.flatMap((block) => (block.type === "toolCall" ? [block.arguments.path] : [])),
	};
}

describe.each([false, true])("openai-completions deltas of parallel calls (direct consumer: %s)", (direct) => {
	it("keeps the arguments of each call when an event has a name", async () => {
		const events = [
			{ data: open(0) },
			{ data: open(1) },
			{ data: args(0, "A") },
			{ named: true, data: args(1, "A") },
			{ data: args(0, "B") },
			{ named: true, data: args(0, '"}') },
			{ named: true, data: args(1, '"}') },
		];
		expect((await receive(events, direct)).paths).toEqual(["AB", "A"]);
	});

	it("keeps calls apart that all have index 0", async () => {
		const call = (id: string, text: string) =>
			chunk({ tool_calls: [{ index: 0, id, type: "function", function: { name: "read", arguments: text } }] });
		const whole = [{ data: call("a", '{"path":"A"}') }, { data: call("b", '{"path":"B"}') }];
		expect((await receive(whole, direct)).paths).toEqual(["A", "B"]);
		const pieces = [
			{ data: call("a", '{"path":"') },
			{ data: args(0, "A") },
			{ data: args(0, '"}') },
			{ data: call("b", '{"path":"') },
			{ data: args(0, "B") },
			{ data: args(0, '"}') },
		];
		expect((await receive(pieces, direct)).paths).toEqual(["A", "B"]);
		// The same call again, by its id.
		expect((await receive([{ data: call("a", '{"path":"') }, { data: call("a", 'A"}') }], direct)).paths).toEqual([
			"A",
		]);
	});

	it("takes the arguments, not another field of that name", async () => {
		// The delta is escaped in another way than JSON.stringify() does, the other field is not.
		const odd = (text: string, other: string) =>
			args(0, "@", { meta: { arguments: other } }).replace('"@"', `"${text}"`);
		const events = [
			{ data: open(0) },
			{ data: odd("\\u003cA", "<A") },
			{ data: odd("\\u003cA", "<B") },
			{ data: args(0, '"}') },
		];
		expect((await receive(events, direct)).paths).toEqual(["<A<A"]);
	});

	it("receives what was sent, however the deltas are mixed", async () => {
		let seed = 1702;
		const random = (count: number): number => {
			seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
			return (seed >>> 8) % count;
		};
		const pieces = ["A", "B", "\\", "/", "<", "é", "arguments", "content", "AB", "😀"];
		for (let round = 0; round < 300; round++) {
			const events: WireEvent[] = [{ data: open(0) }, { data: open(1) }];
			const sent = { text: "", paths: ["", ""] };
			for (let step = 0; step < 25; step++) {
				const piece = pieces[random(pieces.length)]!;
				const extra = random(4) === 0 ? { meta: { arguments: piece, content: piece } } : undefined;
				const target = random(3);
				let data: string;
				if (target === 2) {
					sent.text += piece;
					data = chunk({ content: piece }, extra);
				} else {
					sent.paths[target] += piece;
					data = args(target, JSON.stringify(piece).slice(1, -1), extra);
				}
				if (random(3) === 0) data = data.replaceAll("<", "\\u003c").replaceAll("/", "\\/");
				events.push({ named: random(4) === 0, data });
			}
			events.push({ data: args(0, '"}') }, { data: args(1, '"}') });
			expect(await receive(events, direct), `round ${round}`).toEqual(sent);
		}
	});
});
