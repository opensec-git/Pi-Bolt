import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	fauxAssistantMessage,
	type Model,
	type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { computeFileLists, generateBranchSummary, prepareBranchEntries } from "../src/core/compaction/index.ts";
import type { SessionEntry } from "../src/core/session-manager.ts";

const model: Model<"anthropic-messages"> = {
	id: "test-model",
	name: "Test Model",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://api.anthropic.com",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200000,
	maxTokens: 8192,
};

const entries: SessionEntry[] = [
	{
		type: "message",
		id: "branch-user",
		parentId: null,
		timestamp: new Date(1).toISOString(),
		message: { role: "user", content: "Abandoned request", timestamp: 1 },
	},
];

function response(content: AssistantMessage["content"]): AssistantMessage {
	return {
		...fauxAssistantMessage(""),
		content,
		api: model.api,
		provider: model.provider,
		model: model.id,
	};
}

describe("branch summarization", () => {
	// Upstream #13811
	it("skips system messages and excluded shell output without asking for an empty summary", async () => {
		const hidden: SessionEntry[] = [
			{
				type: "message",
				id: "s",
				parentId: null,
				timestamp: new Date(1).toISOString(),
				message: { role: "system", content: "instructions", timestamp: 1 },
			},
			{
				type: "message",
				id: "b",
				parentId: "s",
				timestamp: new Date(2).toISOString(),
				message: {
					role: "bashExecution",
					command: "pwd",
					output: "/tmp",
					exitCode: 0,
					cancelled: false,
					truncated: false,
					excludeFromContext: true,
					timestamp: 2,
				},
			},
		];
		expect(prepareBranchEntries(hidden).messages).toEqual([]);
		expect(prepareBranchEntries([...entries, ...hidden]).messages).toHaveLength(1);
		expect(
			await generateBranchSummary(hidden, {
				model,
				signal: new AbortController().signal,
				streamFn: () => {
					throw new Error("unexpected request");
				},
			}),
		).toEqual({ summary: "No content to summarize" });
	});

	it("passes the thinking level only for reasoning-capable models", async () => {
		const seen: Array<SimpleStreamOptions["reasoning"]> = [];
		const streamFn: StreamFn = (_model, _context, options) => {
			seen.push(options?.reasoning);
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() =>
				stream.push({ type: "done", reason: "stop", message: response([{ type: "text", text: "summary" }]) }),
			);
			return stream;
		};
		const reasoningModel = { ...model, reasoning: true };
		const signal = new AbortController().signal;

		await generateBranchSummary(entries, { model: reasoningModel, signal, streamFn, thinkingLevel: "xhigh" });
		await generateBranchSummary(entries, { model: reasoningModel, signal, streamFn, thinkingLevel: "off" });
		await generateBranchSummary(entries, { model, signal, streamFn, thinkingLevel: "high" });

		expect(seen).toEqual(["xhigh", undefined, undefined]);
	});

	it("does not override tool choice for branch summaries", async () => {
		let requestOptions: SimpleStreamOptions | undefined;
		const streamFn: StreamFn = (_model, _context, options) => {
			requestOptions = options;
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() =>
				stream.push({ type: "done", reason: "stop", message: response([{ type: "text", text: "summary" }]) }),
			);
			return stream;
		};

		await generateBranchSummary(entries, {
			model,
			signal: new AbortController().signal,
			streamFn,
		});

		expect(requestOptions?.maxTokens).toBe(4096);
		expect(requestOptions?.toolChoice).toBeUndefined();
	});

	it("clamps the branch summary output cap to the model limit", async () => {
		let requestOptions: SimpleStreamOptions | undefined;
		const streamFn: StreamFn = (_model, _context, options) => {
			requestOptions = options;
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() =>
				stream.push({ type: "done", reason: "stop", message: response([{ type: "text", text: "summary" }]) }),
			);
			return stream;
		};

		await generateBranchSummary(entries, {
			model: { ...model, maxTokens: 1024 },
			signal: new AbortController().signal,
			streamFn,
		});

		expect(requestOptions?.maxTokens).toBe(1024);
	});

	it("limits the history for a model whose window is smaller than the reserve", async () => {
		let prompt = "";
		const streamFn: StreamFn = (_model, context) => {
			prompt = JSON.stringify(context);
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() =>
				stream.push({ type: "done", reason: "stop", message: response([{ type: "text", text: "summary" }]) }),
			);
			return stream;
		};
		const history = [1, 2, 3, 4].map(
			(number): SessionEntry => ({
				type: "message",
				id: `user-${number}`,
				parentId: number === 1 ? null : `user-${number - 1}`,
				timestamp: new Date(number).toISOString(),
				message: { role: "user", content: `request ${number} ${"x".repeat(20_000)}`, timestamp: number },
			}),
		);

		await generateBranchSummary(history, {
			model: { ...model, contextWindow: 12_288, maxTokens: 4096 },
			signal: new AbortController().signal,
			streamFn,
		});

		expect(prompt).toContain("request 4");
		expect(prompt).not.toContain("request 3");
		expect(prompt.length / 4).toBeLessThan(12_288 - 4096);
	});

	it("rejects tool calls from branch summaries", async () => {
		const streamFn: StreamFn = () => {
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() =>
				stream.push({
					type: "done",
					reason: "toolUse",
					message: response([
						{ type: "toolCall", id: "tool-call-1", name: "read", arguments: { path: "README.md" } },
					]),
				}),
			);
			return stream;
		};

		const result = await generateBranchSummary(entries, {
			model,
			signal: new AbortController().signal,
			streamFn,
		});

		expect(result.error).toBe("Branch summarization attempted to call a tool");
	});

	it("rejects length-limited branch summaries", async () => {
		const streamFn: StreamFn = () => {
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() =>
				stream.push({
					type: "done",
					reason: "length",
					message: { ...response([{ type: "text", text: "partial" }]), stopReason: "length" },
				}),
			);
			return stream;
		};

		const result = await generateBranchSummary(entries, {
			model,
			signal: new AbortController().signal,
			streamFn,
		});

		expect(result.error).toBe(
			"Branch summarization failed: generation hit the token cap and the summary is incomplete",
		);
	});

	it("budgets the serialized text, without thinking", async () => {
		let prompt = "";
		const streamFn: StreamFn = (_model, context) => {
			prompt = JSON.stringify(context);
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() =>
				stream.push({ type: "done", reason: "stop", message: response([{ type: "text", text: "summary" }]) }),
			);
			return stream;
		};
		const reply = (content: AssistantMessage["content"]): SessionEntry => ({
			type: "message",
			id: "branch-reply",
			parentId: "branch-user",
			timestamp: new Date(2).toISOString(),
			message: response(content),
		});
		const options = {
			model: { ...model, contextWindow: 32_768 },
			signal: new AbortController().signal,
			streamFn,
		};

		const thinking = { type: "thinking" as const, thinking: "x".repeat(65_536) };
		await generateBranchSummary([...entries, reply([thinking, { type: "text", text: "Tests passed." }])], options);
		expect(prompt).toContain("Abandoned request");
		expect(prompt).toContain("Tests passed.");
		expect(prompt).not.toContain("xxx");

		// A newest message over the budget keeps its start and end.
		const long = `Report start ${"y".repeat(200_000)} report end`;
		await generateBranchSummary([...entries, reply([{ type: "text", text: long }])], options);
		expect(prompt).toContain("[Assistant]: Report start");
		expect(prompt).toContain("report end");
		expect(prompt.length / 4).toBeLessThan(32_768 - 4096);
	});

	it("lists files changed by calls nested in tool results", () => {
		const result: SessionEntry = {
			type: "message",
			id: "script-result",
			parentId: "branch-user",
			timestamp: new Date(2).toISOString(),
			message: {
				role: "toolResult",
				toolCallId: "codemode-1",
				toolName: "codemode",
				content: [{ type: "text", text: "script output" }],
				isError: false,
				timestamp: 2,
				nestedCalls: {
					calls: [
						{ id: "codemode-1/1", name: "read", arguments: { path: "src/a.ts" }, status: "ok" },
						{ id: "codemode-1/2", name: "edit", arguments: { path: "src/main.ts", edits: [] }, status: "ok" },
					],
					complete: true,
				},
			},
		};
		const { fileOps, messages } = prepareBranchEntries([...entries, result]);
		expect(computeFileLists(fileOps)).toMatchObject({ readFiles: ["src/a.ts"], modifiedFiles: ["src/main.ts"] });
		expect(messages.map((message) => message.role)).toEqual(["user"]);
	});

	it("counts the tokens of a transiently failed attempt once", async () => {
		const spent = (input: number) => ({
			input,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: input,
			cost: { input: input / 1e6, output: 0, cacheRead: 0, cacheWrite: 0, total: input / 1e6 },
		});
		const attempts: AssistantMessage[] = [
			{ ...response([]), stopReason: "error", errorMessage: "terminated", usage: spent(0) },
			{ ...response([]), stopReason: "error", errorMessage: "terminated", usage: spent(20_000) },
			{ ...response([{ type: "text", text: "summary" }]), usage: spent(21_000) },
		];
		const streamFn: StreamFn = () => {
			const stream = createAssistantMessageEventStream();
			const message = attempts.shift();
			if (!message) throw new Error("unexpected attempt");
			queueMicrotask(() =>
				message.stopReason === "error"
					? stream.push({ type: "error", reason: "error", error: message })
					: stream.push({ type: "done", reason: "stop", message }),
			);
			return stream;
		};
		const result = await generateBranchSummary(entries, {
			model,
			signal: new AbortController().signal,
			streamFn,
			retry: { enabled: true, maxRetries: 2, baseDelayMs: 0 },
		});
		expect(attempts).toEqual([]);
		expect(result.usage).toMatchObject({ input: 41_000, totalTokens: 41_000 });
		expect(result.usage?.cost.total).toBeCloseTo(0.041);
	});

	it("applies context edits to branch entries", () => {
		const ts = (n: number) => new Date(n).toISOString();
		const branch: SessionEntry[] = [
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: ts(1),
				message: { role: "user", content: "Investigate login", timestamp: 1 },
			},
			{
				type: "message",
				id: "failed",
				parentId: "u1",
				timestamp: ts(2),
				message: fauxAssistantMessage("FAILED_ATTEMPT", { stopReason: "error", errorMessage: "lost" }),
			},
			{
				type: "context_edit",
				id: "e1",
				parentId: "failed",
				timestamp: ts(3),
				targetId: "failed",
				replacement: null,
			},
			{
				type: "message",
				id: "ok",
				parentId: "e1",
				timestamp: ts(4),
				message: fauxAssistantMessage("ORIGINAL_TEXT"),
			},
			{
				type: "context_edit",
				id: "e2",
				parentId: "ok",
				timestamp: ts(5),
				targetId: "ok",
				replacement: { content: "REPLACED_TEXT" },
			},
		];

		const serialized = JSON.stringify(prepareBranchEntries(branch).messages);

		expect(serialized).toContain("Investigate login");
		expect(serialized).not.toContain("FAILED_ATTEMPT");
		expect(serialized).not.toContain("ORIGINAL_TEXT");
		expect(serialized).toContain("REPLACED_TEXT");
	});
});
