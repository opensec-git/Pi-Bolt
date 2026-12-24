import { type AssistantMessage, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionEntry, SessionManager } from "../../src/core/session-manager.ts";
import { createHarness, type Harness } from "./harness.ts";

/** Makes the session file refuse the first entry of the type `type`, as a full disk does. */
function failOnce(manager: SessionManager, type: SessionEntry["type"]): void {
	const persist = manager._persist.bind(manager);
	let failed = false;
	manager._persist = (entry) => {
		if (!failed && entry.type === type) {
			failed = true;
			throw new Error("ENOSPC: no space left on device");
		}
		persist(entry);
	};
}

describe("a session file that refuses an entry", () => {
	let harness: Harness | undefined;
	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	it("while a prompt starts: the prompt fails, and the next one runs", async () => {
		harness = await createHarness({ tools: [], models: [{ id: "reasoning", reasoning: true }] });
		const { session, sessionManager } = harness;
		harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		await session.prompt("first");
		// (The branch records another level than the session's: the next prompt records it.)
		sessionManager.appendThinkingLevelChange(session.thinkingLevel === "high" ? "low" : "high");
		failOnce(sessionManager, "thinking_level_change");

		await expect(session.prompt("refused")).rejects.toThrow("ENOSPC");
		expect(session.isIdle).toBe(true);
		await session.waitForIdle();
		await session.prompt("second");
		expect((session.messages.at(-1) as AssistantMessage).content).toEqual([
			expect.objectContaining({ type: "text", text: "two" }),
		]);
	});

	it("at the end of a run: the session is idle again", async () => {
		harness = await createHarness({
			tools: [],
			extensionFactories: [
				(pi) => {
					pi.on("message_end", (event) => {
						if (event.message.role !== "assistant") return;
						harness!.session.recordBashResult("true", {
							output: "",
							exitCode: 0,
							cancelled: false,
							truncated: false,
						});
						const append = harness!.sessionManager.appendMessage.bind(harness!.sessionManager);
						harness!.sessionManager.appendMessage = (message) => {
							if (message.role === "bashExecution") throw new Error("ENOSPC: no space left on device");
							return append(message);
						};
					});
				},
			],
		});
		harness.setResponses([fauxAssistantMessage("one")]);
		await expect(harness.session.prompt("first")).rejects.toThrow("ENOSPC");
		expect(harness.session.isIdle).toBe(true);
		await harness.session.waitForIdle();
	});

	it.each(["branch_summary", "label"] as const)("while the branch is changed (%s): the branch stays", async (type) => {
		harness = await createHarness({ tools: [] });
		const { session, sessionManager } = harness;
		harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two"), fauxAssistantMessage("summary")]);
		await session.prompt("first");
		await session.prompt("second");
		const leaf = sessionManager.getLeafId();
		const target = sessionManager
			.getEntries()
			.find((entry) => entry.type === "message" && entry.message.role === "assistant");
		failOnce(sessionManager, type);

		await expect(
			session.navigateTree(target!.id, { summarize: type === "branch_summary", label: "here" }),
		).rejects.toThrow("ENOSPC");
		expect(sessionManager.getLeafId()).toBe(leaf);
	});
});
