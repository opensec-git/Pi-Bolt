import {
	type AssistantMessage,
	fauxAssistantMessage,
	fauxToolCall,
	isRetryableAssistantError,
	type JsonValue,
} from "@earendil-works/pi-ai";
import { Container } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import type * as PiBolt from "../src/pi-bolt.ts";
import { isPolicyRefusal, policyRefusalSummary } from "../src/pi-bolt-refusal.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

// A Pi-Bolt build (scripts/build-pi.sh defines PIBOLT_BUILD); the tests run as Pi otherwise. (vi.mock runs before the imports.)
vi.mock("../src/pi-bolt.ts", async (importOriginal) => ({
	...(await importOriginal<typeof PiBolt>()),
	PIBOLT: { version: "1.7.4", variant: "arm64", jit: false },
}));

const REFUSAL =
	'{"type":"error","error":{"type":"invalid_request_error","code":"invalid_prompt","message":"Invalid prompt: your prompt was flagged as potentially violating our usage policy."}}';

function failed(errorMessage: string, rawStopReason?: string): AssistantMessage {
	return { ...fauxAssistantMessage("partial text", { stopReason: "error", errorMessage }), rawStopReason };
}

function addTool(session: SessionManager, name: string, details?: JsonValue, isError = false): void {
	const call = fauxToolCall(name, { secret: "SECRET-ARGUMENT" });
	session.appendMessage(fauxAssistantMessage([call], { stopReason: "toolUse" }));
	session.appendMessage({
		role: "toolResult",
		toolCallId: call.id,
		toolName: name,
		content: [{ type: "text", text: "SECRET-OUTPUT" }],
		details,
		isError,
		timestamp: 1,
	});
}

function workSession(): SessionManager {
	const session = SessionManager.inMemory();
	session.appendMessage({ role: "user", content: "SECRET-PROMPT", timestamp: 1 });
	addTool(session, "todo", { tasks: [{ id: 1, subject: "Outdated", status: "pending" }] });
	addTool(session, "todo", {
		tasks: [
			{ id: 1, subject: "Write the parser", status: "completed" },
			{ id: 2, subject: "Review\n\u001b[31mthe docs", status: "in_progress" },
			{ id: 3, subject: "Publish", status: "pending" },
			{ id: 4, subject: "Dropped", status: "deleted" },
		],
	});
	addTool(session, "edit");
	addTool(session, "bash", undefined, true);
	return session;
}

const SUMMARY = [
	"The provider refused this request on policy grounds. Where this session stands:",
	"Last successful tool: edit",
	"Open todo items (2):",
	"  - Review the docs (in progress)",
	"  - Publish",
	"Completed todo items (1):",
	"  - Write the parser",
].join("\n");

describe("isPolicyRefusal", () => {
	test.each([
		["OpenAI's invalid_prompt with its policy text", failed(REFUSAL)],
		[
			"the same from a Responses stream",
			failed("invalid_prompt: Invalid prompt: we've limited access to this content for safety reasons."),
		],
		["Anthropic's refusal without an explanation", failed("The model refused to complete the request", "refusal")],
		["Anthropic's sensitive", failed("Provider stopped with: sensitive", "sensitive")],
		["Anthropic's output filter", failed("400 Output blocked by content filtering policy")],
		["content_filter", failed("Provider finish_reason: content_filter", "content_filter")],
		["Responses' content_filter", failed("Response incomplete: content_filter", "incomplete.content_filter")],
		["Bedrock's guardrail", failed("Provider stopped with: guardrail_intervened", "guardrail_intervened")],
		["Google's SAFETY", failed("Provider stopped with: SAFETY", "SAFETY")],
		["a prompt Google blocks", failed("Google prompt blocked: PROHIBITED_CONTENT")],
	])("%s is one, and is not retried", (_name, message) => {
		expect(isPolicyRefusal(message)).toBe(true);
		expect(isRetryableAssistantError(message)).toBe(false);
	});

	test.each([
		["invalid_prompt for a missing field", failed("invalid_prompt: Missing required field 'input[3].content'")],
		["a parameter named content_filter", failed("400 Unknown parameter: 'content_filter'")],
		["429", failed("429 Too Many Requests")],
		["503", failed("503 Service Unavailable")],
		["a context overflow", failed("prompt is too long: 213462 tokens > 200000 maximum")],
		["an aborted turn", { ...failed(REFUSAL), stopReason: "aborted" as const }],
		[
			"a malformed function call",
			failed("Provider stopped with: MALFORMED_FUNCTION_CALL", "MALFORMED_FUNCTION_CALL"),
		],
		["an unknown error", failed("Unexpected internal state")],
	])("%s is not", (_name, message) => {
		expect(isPolicyRefusal(message)).toBe(false);
	});
});

describe("policyRefusalSummary", () => {
	test("names the last successful tool and the latest todo items, and nothing private", () => {
		const summary = policyRefusalSummary(workSession().getBranch(), failed(REFUSAL));
		expect(summary).toBe(SUMMARY);
		expect(summary).not.toContain("SECRET");
	});

	test("names the calls without a result, but not those of an earlier failed response", () => {
		const session = SessionManager.inMemory();
		session.appendMessage(fauxAssistantMessage([fauxToolCall("write", {})], { stopReason: "aborted" }));
		session.appendMessage(fauxAssistantMessage([fauxToolCall("bash", {})], { stopReason: "toolUse" }));
		const refusal = { ...failed(REFUSAL), content: [fauxToolCall("edit", {})] };
		expect(policyRefusalSummary(session.getBranch(), refusal)?.split("\n").slice(1)).toEqual([
			"Last successful tool: none",
			"Tool calls without a result (2):",
			"  - bash",
			"  - edit",
		]);
	});

	test("without a live refusal, only for a branch that ends with one", () => {
		const session = workSession();
		expect(policyRefusalSummary(session.getBranch())).toBeUndefined();
		session.appendMessage(failed(REFUSAL));
		expect(policyRefusalSummary(session.getBranch())).toBe(SUMMARY);
		session.appendMessage({ role: "user", content: "Go on", timestamp: 2 });
		expect(policyRefusalSummary(session.getBranch())).toBeUndefined();
	});
});

describe("InteractiveMode", () => {
	beforeAll(() => initTheme("dark"));

	function interactiveMode(session: SessionManager) {
		const chatContainer = new Container();
		const suggestBugReport = vi.fn();
		const mode: InteractiveMode = Object.create(InteractiveMode.prototype);
		Object.assign(mode, {
			runtimeHost: { session: { sessionManager: session } },
			chatContainer,
			ui: { requestRender: () => {} },
			outputPad: 0,
			suggestBugReport,
			maybeShowInstallChangeWarning: () => false,
			renderSessionEntries: () => {},
			renderProjectTrustWarningIfNeeded: () => {},
		});
		const text = () =>
			chatContainer
				.render(120)
				.map((line) => stripAnsi(line).trimEnd())
				.join("\n")
				.trim();
		return { mode, suggestBugReport, text };
	}

	test("shows the summary instead of the /bug hint, and again after resume", () => {
		const session = workSession();
		const live = interactiveMode(session);
		const end = Reflect.get(InteractiveMode.prototype, "maybeSuggestBugReport") as (
			this: InteractiveMode,
			message: AssistantMessage,
		) => void;
		end.call(live.mode, failed(REFUSAL));
		expect(live.text()).toBe(SUMMARY);
		expect(live.suggestBugReport).not.toHaveBeenCalled();

		session.appendMessage(failed(REFUSAL));
		const resumed = interactiveMode(session);
		resumed.mode.renderInitialMessages();
		expect(resumed.text()).toBe(SUMMARY);
	});

	test("keeps the /bug hint for a plain request error", () => {
		const { mode, suggestBugReport, text } = interactiveMode(workSession());
		Reflect.get(InteractiveMode.prototype, "maybeSuggestBugReport").call(
			mode,
			failed("invalid_prompt: Missing required field 'input'"),
		);
		expect(suggestBugReport).toHaveBeenCalledOnce();
		expect(text()).toBe("");
	});
});
