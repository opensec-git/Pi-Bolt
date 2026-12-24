import { describe, expect, it } from "vitest";
import { convertMessages } from "../src/api/openai-completions.ts";
import { getModel, normalizeContext } from "../src/compat.ts";
import type { AssistantMessage, Model, OpenAICompletionsCompat, ToolResultMessage, Usage } from "../src/types.ts";

const emptyUsage: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const compat: Omit<
	Required<OpenAICompletionsCompat>,
	"promptCacheKeyMode" | "thinkingTokenBudgetField" | "vllmPriority"
> & {
	thinkingTokenBudgetField?: OpenAICompletionsCompat["thinkingTokenBudgetField"];
} = {
	supportsStore: true,
	supportsDeveloperRole: true,
	supportsReasoningEffort: true,
	supportsUsageInStreaming: true,
	supportsFinishReason: true,
	maxTokensField: "max_completion_tokens",
	requiresToolResultName: false,
	requiresAssistantAfterToolResult: false,
	requiresNonNullAssistantContent: false,
	requiresToolsWithToolHistory: false,
	requiresThinkingAsText: false,
	requiresReasoningContentOnAssistantMessages: false,
	thinkingFormat: "openai",
	openRouterRouting: {},
	vercelGatewayRouting: {},
	chatTemplateKwargs: {},
	chatTemplateArgs: {},
	zaiToolStream: false,
	supportsThinkingTokenBudget: false,
	thinkingTokenBudgetField: undefined,
	supportsStrictMode: true,
	supportsOpenAIGrammarTools: false,
	supportsMidConvoSystemMessages: false,
	supportsMidConvoToolAdditions: false,
	cacheControlFormat: "anthropic",
	sendSessionAffinityHeaders: false,
	sessionAffinityFormat: "openai",
	supportsLongCacheRetention: true,
};

function buildToolResult(toolCallId: string, timestamp: number): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName: "read",
		content: [
			{ type: "text", text: "Read image file [image/png]" },
			{ type: "image", data: "ZmFrZQ==", mimeType: "image/png" },
		],
		isError: false,
		timestamp,
	};
}

function buildEmptyToolResult(toolCallId: string, timestamp: number, text = ""): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName: "bash",
		content: [{ type: "text", text }],
		isError: false,
		timestamp,
	};
}

describe("openai-completions convertMessages", () => {
	// Regression test for https://github.com/earendil-works/pi/issues/9797
	it("omits empty text parts from user messages with images", () => {
		const { compat: _compat, ...baseModel } = getModel("openai", "gpt-4o-mini");
		const model: Model<"openai-completions"> = {
			...baseModel,
			api: "openai-completions",
			input: ["text", "image"],
		};
		const context = normalizeContext({
			messages: [
				{
					role: "user",
					content: [
						{ type: "text", text: "" },
						{ type: "image", data: "ZmFrZQ==", mimeType: "image/png" },
					],
					timestamp: Date.now(),
				},
			],
		});

		expect(convertMessages(model, context, compat)).toEqual([
			{
				role: "user",
				content: [{ type: "image_url", image_url: { url: "data:image/png;base64,ZmFrZQ==" } }],
			},
		]);
	});

	it("batches tool-result images after consecutive tool results", () => {
		const { compat: _compat, ...baseModel } = getModel("openai", "gpt-4o-mini");
		const model: Model<"openai-completions"> = {
			...baseModel,
			api: "openai-completions",
			input: ["text", "image"],
		};

		const now = Date.now();
		const assistantMessage: AssistantMessage = {
			role: "assistant",
			content: [
				{ type: "toolCall", id: "tool-1", name: "read", arguments: { path: "img-1.png" } },
				{ type: "toolCall", id: "tool-2", name: "read", arguments: { path: "img-2.png" } },
			],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: emptyUsage,
			stopReason: "toolUse",
			timestamp: now,
		};

		const context = normalizeContext({
			messages: [
				{ role: "user", content: "Read the images", timestamp: now - 2 },
				assistantMessage,
				buildToolResult("tool-1", now + 1),
				buildToolResult("tool-2", now + 2),
			],
		});

		const messages = convertMessages(model, context, compat);
		const roles = messages.map((message) => message.role);
		expect(roles).toEqual(["user", "assistant", "tool", "tool", "user"]);

		const imageMessage = messages[messages.length - 1];
		expect(imageMessage.role).toBe("user");
		expect(Array.isArray(imageMessage.content)).toBe(true);

		const imageParts = (imageMessage.content as Array<{ type?: string }>).filter(
			(part) => part?.type === "image_url",
		);
		expect(imageParts.length).toBe(2);
	});

	it("names the call of each image when the order does not tell it", () => {
		const { compat: _compat, ...baseModel } = getModel("openai", "gpt-4o-mini");
		const model: Model<"openai-completions"> = {
			...baseModel,
			api: "openai-completions",
			input: ["text", "image"],
		};
		const image = (data: string) => ({ type: "image" as const, data, mimeType: "image/png" });
		const part = (data: string) => ({ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } });
		const label = (text: string) => ({ type: "text", text });
		/** The user message with the images of the results of `a` and `b`. */
		const attached = (a: string[], b: string[]) => {
			const call: AssistantMessage = {
				role: "assistant",
				content: ["a", "b"].map((id) => ({ type: "toolCall", id, name: "read", arguments: {} })),
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: emptyUsage,
				stopReason: "toolUse",
				timestamp: 1,
			};
			const results = [a, b].map(
				(images, index): ToolResultMessage => ({
					...buildEmptyToolResult(index === 0 ? "a" : "b", 2),
					toolName: "read",
					content: images.map(image),
				}),
			);
			return convertMessages(model, normalizeContext({ messages: [call, ...results] }), compat).at(-1)?.content;
		};

		const heading = label("Attached image(s) from tool result:");
		const fromA = label("Images from the result of tool call a (read):");
		const fromB = label("Images from the result of tool call b (read):");
		expect(attached(["1"], ["2", "3"])).toEqual([heading, fromA, part("1"), fromB, part("2"), part("3")]);
		expect(attached(["1", "2"], ["3"])).toEqual([heading, fromA, part("1"), part("2"), fromB, part("3")]);
		// One image for each result, or one result with images: sent without labels.
		expect(attached(["1"], ["2"])).toEqual([heading, part("1"), part("2")]);
		expect(attached([], ["1", "2"])).toEqual([heading, part("1"), part("2")]);
	});

	// Extension tools are not type checked, and such a result stays in the session.
	it.each([
		["a number", [7], "7"],
		["false", [false], "false"],
		["a list", [["x", "y"]], "x,y"],
		["null", [null], "(no tool output)"],
		["nothing between two texts", ["a", undefined, "b"], "a\n\nb"],
	])("sends a tool result whose text is %s", (_name, texts, expected) => {
		const { compat: _compat, ...baseModel } = getModel("openai", "gpt-4o-mini");
		const model: Model<"openai-completions"> = { ...baseModel, api: "openai-completions" };
		const result = {
			...buildEmptyToolResult("tool-1", 2),
			content: texts.map((text) => ({ type: "text", text })),
		} as ToolResultMessage;
		const call: AssistantMessage = {
			role: "assistant",
			content: [{ type: "toolCall", id: "tool-1", name: "bash", arguments: {} }],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: emptyUsage,
			stopReason: "toolUse",
			timestamp: 1,
		};

		const messages = convertMessages(model, normalizeContext({ messages: [call, result] }), compat);
		expect(messages.at(-1)).toMatchObject({ role: "tool", content: expected });
	});

	// Whitespace-only cases: https://github.com/earendil-works/pi/issues/8720
	it.each(["", "\r\n", " \n\t"])(
		"uses '(no tool output)' placeholder for tool result text %j without images",
		(text) => {
			const { compat: _compat, ...baseModel } = getModel("openai", "gpt-4o-mini");
			const model: Model<"openai-completions"> = {
				...baseModel,
				api: "openai-completions",
				input: ["text", "image"],
			};

			const now = Date.now();
			const assistantMessage: AssistantMessage = {
				role: "assistant",
				content: [{ type: "toolCall", id: "tool-1", name: "bash", arguments: { command: "true" } }],
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: emptyUsage,
				stopReason: "toolUse",
				timestamp: now,
			};

			const context = normalizeContext({
				messages: [
					{ role: "user", content: "Run the command", timestamp: now - 1 },
					assistantMessage,
					buildEmptyToolResult("tool-1", now + 1, text),
				],
			});

			const messages = convertMessages(model, context, compat);
			const toolMessage = messages.find((m) => m.role === "tool") as { role: "tool"; content: string } | undefined;
			expect(toolMessage).toBeTruthy();
			expect(toolMessage?.content).toBe("(no tool output)");
			expect(toolMessage?.content).not.toContain("see attached image");
		},
	);
});
