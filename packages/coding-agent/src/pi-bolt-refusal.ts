/**
 * Pi-Bolt: what the session shows when a provider ends a turn with a policy refusal. A refusal is neither a bug nor a
 * passing failure, and the model cannot report where the work stands, so the interactive UI shows a short summary made from
 * the session branch, without a model call. It is derived whenever the transcript is drawn and never stored.
 */
import { type AssistantMessage, isContextOverflow, isRetryableAssistantError } from "@earendil-works/pi-ai";
import { sanitizeTerminalText } from "@earendil-works/pi-tui";
import type { SessionEntry } from "./core/session-manager.ts";

/**
 * Stop reasons with which providers report a refusal, in lower case: Anthropic (refusal, sensitive), OpenAI-compatible
 * (content_filter), Bedrock (content_filtered, guardrail_intervened) and Google (the rest).
 */
const REFUSAL_STOP_REASONS: ReadonlySet<string> = new Set([
	"refusal",
	"sensitive",
	"content_filter",
	"content_filtered",
	"guardrail_intervened",
	"safety",
	"prohibited_content",
	"blocklist",
	"spii",
	"model_armor",
	"image_safety",
	"image_prohibited_content",
]);

/**
 * Error texts that name a policy. An error code such as `invalid_prompt` is not enough: it is also sent for a malformed
 * request.
 */
const REFUSAL_ERROR_PATTERN = new RegExp(
	[
		// OpenAI: "Invalid prompt: your prompt was flagged as potentially violating our usage policy."
		// Anthropic: "... was blocked under Anthropic's Usage Policy."
		"\\b(?:flagged|violat\\w*|blocked|refused|rejected|restricted)\\b[^\\n]{0,120}\\b(?:usage|content|safety) polic(?:y|ies)\\b",
		// OpenAI: "Invalid prompt: we've limited access to this content for safety reasons."
		"limited access to this content for safety reasons",
		// Anthropic: "Output blocked by content filtering policy"
		"blocked by (?:our |the )?content filter",
		// Azure OpenAI: "The response was filtered due to the prompt triggering Azure OpenAI's content management policy."
		"filtered due to the prompt triggering",
		// The same as an error code: in a JSON body, or as openai-responses-shared.ts writes a failed response.
		'"code"\\s*:\\s*"(?:content_filter|content_policy_violation)"',
		"^(?:Error Code )?(?:content_filter|content_policy_violation):",
		// Google: formatGooglePromptBlockError in google-shared.ts.
		"prompt blocked: (?:safety|blocklist|prohibited_content|image_safety|model_armor|jailbreak)\\b",
	].join("|"),
	"i",
);

/**
 * Whether `message` ended with a provider's policy refusal: a final error that names a policy. Errors that are retried or
 * lead to a compaction, cancellations and plain request errors are not.
 */
export function isPolicyRefusal(message: AssistantMessage): boolean {
	if (message.stopReason !== "error" || isRetryableAssistantError(message) || isContextOverflow(message)) return false;
	// A reason can carry a prefix: "incomplete.content_filter" (OpenAI Responses), "stop.SAFETY" (OpenRouter).
	const reason = message.rawStopReason?.split(".").at(-1)?.toLowerCase();
	return (
		(reason !== undefined && REFUSAL_STOP_REASONS.has(reason)) ||
		REFUSAL_ERROR_PATTERN.test(message.errorMessage ?? "")
	);
}

const MAX_LISTED = 8;
const MAX_LABEL_LENGTH = 100;

/** Names come from the model: one line each, without escape sequences, and not longer than a row or two. */
function label(text: string): string {
	const line = sanitizeTerminalText(text).replace(/\s+/g, " ").trim();
	const characters = [...line];
	return characters.length > MAX_LABEL_LENGTH ? `${characters.slice(0, MAX_LABEL_LENGTH - 1).join("")}…` : line;
}

function list(title: string, items: readonly string[]): string[] {
	if (items.length === 0) return [];
	const lines = items.slice(0, MAX_LISTED).map((item) => `  - ${item}`);
	if (items.length > MAX_LISTED) lines.push(`  - and ${items.length - MAX_LISTED} more`);
	return [`${title} (${items.length}):`, ...lines];
}

/** The open and completed items of a todo tool result's `details.tasks`, or undefined when it has none. */
function todoItems(details: unknown): { open: string[]; completed: string[] } | undefined {
	const tasks = (details as { tasks?: unknown } | null | undefined)?.tasks;
	if (!Array.isArray(tasks)) return undefined;
	const open: string[] = [];
	const completed: string[] = [];
	for (const task of tasks as ({ subject?: unknown; status?: unknown } | null)[]) {
		if (typeof task?.subject !== "string") continue;
		if (task.status === "completed") completed.push(label(task.subject));
		else if (task.status === "in_progress") open.push(`${label(task.subject)} (in progress)`);
		else if (task.status === "pending") open.push(label(task.subject));
	}
	return { open, completed };
}

/**
 * The summary for a refusal at the end of `branch`. A live refusal is passed as `refusal`, as it reaches the UI before it is
 * in the branch; without it, the branch's last message must be one, else there is no summary. It names tools and todo items
 * only: no arguments, output or prompt text.
 */
export function policyRefusalSummary(branch: readonly SessionEntry[], refusal?: AssistantMessage): string | undefined {
	if (!refusal) {
		const last = branch.findLast(
			(entry) =>
				entry.type === "message" ||
				entry.type === "custom_message" ||
				entry.type === "compaction" ||
				entry.type === "branch_summary",
		);
		if (last?.type !== "message" || last.message.role !== "assistant" || !isPolicyRefusal(last.message))
			return undefined;
	}
	const messages = branch.flatMap((entry) => (entry.type === "message" ? [entry.message] : []));
	if (refusal) messages.push(refusal);

	let lastSuccessfulTool: string | undefined;
	let todos: ReturnType<typeof todoItems>;
	const unanswered = new Map<string, string>();
	for (const [index, message] of messages.entries()) {
		if (message.role === "assistant") {
			// The calls of an earlier failed or cancelled response were never run.
			const failed = message.stopReason === "error" || message.stopReason === "aborted";
			if (failed && index < messages.length - 1) continue;
			for (const content of message.content) {
				if (content.type === "toolCall") unanswered.set(content.id, label(content.name));
			}
		} else if (message.role === "toolResult") {
			unanswered.delete(message.toolCallId);
			if (!message.isError) lastSuccessfulTool = label(message.toolName);
			if (message.toolName === "todo") todos = todoItems(message.details) ?? todos;
		}
	}

	return [
		"The provider refused this request on policy grounds. Where this session stands:",
		`Last successful tool: ${lastSuccessfulTool ?? "none"}`,
		...list("Tool calls without a result", [...unanswered.values()]),
		...list("Open todo items", todos?.open ?? []),
		...list("Completed todo items", todos?.completed ?? []),
	].join("\n");
}
