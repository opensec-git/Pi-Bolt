import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { stream } from "../src/api/openai-completions.ts";
import type { Message, Model, StreamOptions, Tool } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

const model: Model<"openai-completions"> = {
	id: "test-model",
	name: "Test",
	api: "openai-completions",
	provider: "test",
	baseUrl: "https://tools.example/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 1000,
};
const messages: Message[] = [{ role: "user", content: "hi", timestamp: 1 }];

interface SentTools {
	tools: { function: { description: string } }[];
}

/** The descriptions of the tools a request with `tools` sends. */
async function sentDescriptions(tools: Tool[], options: StreamOptions = {}): Promise<string[]> {
	let sent: string[] = [];
	const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const body = (await new Request(input, init).json()) as SentTools;
		sent = body.tools.map((tool) => tool.function.description);
		return new Response("{}", { status: 400 });
	};
	await stream(model, normalizeContext({ systemPrompt: "system", messages, tools }), {
		apiKey: "test",
		maxRetries: 0,
		fetch,
		...options,
	}).result();
	return sent;
}

const makeTools = (): Tool[] => [
	{ name: "read", description: "Read", parameters: Type.Object({ path: Type.String() }) },
];

describe("openai-completions tools between requests", () => {
	it("does not keep what a payload hook changed in the tools", async () => {
		const tools = makeTools();
		const options: StreamOptions = {
			sessionId: "tool-edits",
			immutableMessages: true,
			onPayload: (payload) => {
				for (const tool of (payload as SentTools).tools) tool.function.description += " (edited)";
			},
		};
		expect(await sentDescriptions(tools, options)).toEqual(["Read (edited)"]);
		expect(await sentDescriptions(tools, options)).toEqual(["Read (edited)"]);
		expect(await sentDescriptions(tools)).toEqual(["Read"]);
	});

	it("sends a tool as it is now after it changed in place", async () => {
		const tools = makeTools();
		expect(await sentDescriptions(tools)).toEqual(["Read"]);
		tools[0]!.description = "Read a file";
		expect(await sentDescriptions(tools)).toEqual(["Read a file"]);
	});
});
