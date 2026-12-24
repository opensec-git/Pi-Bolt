import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { Usage } from "@earendil-works/pi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./suite/harness.ts";
import { assistantMsg, userMsg } from "./utilities.ts";

describe("Branch summary extensions", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) {
			harnesses.pop()?.cleanup();
		}
	});

	it("persists extension-provided summary usage in session totals", async () => {
		const usage: Usage = {
			input: 10,
			output: 20,
			cacheRead: 30,
			cacheWrite: 40,
			totalTokens: 100,
			cost: { input: 0.1, output: 0.2, cacheRead: 0.3, cacheWrite: 0.4, total: 1 },
		};
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("session_before_tree", () => ({
						summary: {
							summary: "Summary provided by extension",
							usage,
						},
					}));
				},
			],
		});
		harnesses.push(harness);

		const targetId = harness.sessionManager.appendMessage(userMsg("first branch"));
		harness.sessionManager.appendMessage(assistantMsg("first reply"));
		harness.sessionManager.appendMessage(userMsg("abandoned branch work"));
		const sourceId = harness.sessionManager.appendMessage(assistantMsg("abandoned reply"));

		const result = await harness.session.navigateTree(targetId, { summarize: true });
		const summaryEntry = result.summaryEntry;

		expect(summaryEntry?.type).toBe("branch_summary");
		// The target is the root entry, so the summary attaches to the root's parent.
		expect(summaryEntry?.parentId).toBeNull();
		expect(summaryEntry?.fromId).toBe(sourceId);
		expect(summaryEntry?.fromHook).toBe(true);
		expect(summaryEntry?.summary).toBe("Summary provided by extension");
		expect(summaryEntry?.usage).toEqual(usage);

		const stats = harness.session.getSessionStats();
		expect(stats.tokens).toEqual({ input: 12, output: 22, cacheRead: 30, cacheWrite: 40, total: 104 });
		expect(stats.cost).toBe(1);
	});

	it("does not apply replaceInstructions of one handler to the instructions of another", async () => {
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("session_before_tree", () => ({ customInstructions: "Only names", replaceInstructions: true }));
				},
				(pi) => {
					pi.on("session_before_tree", () => ({ customInstructions: "Also mention tests" }));
				},
			],
		});
		harnesses.push(harness);
		const targetId = harness.sessionManager.appendMessage(userMsg("first branch"));
		harness.sessionManager.appendMessage(assistantMsg("first reply"));
		let request = "";
		harness.setResponses([
			(context) => {
				request = JSON.stringify(context.messages);
				return fauxAssistantMessage("Summary");
			},
		]);

		await harness.session.navigateTree(targetId, { summarize: true });

		// Added to the default prompt, not in its place.
		expect(request).toContain("Additional focus: Also mention tests");
	});

	it("combines the fields that several session_before_tree handlers return", async () => {
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("session_before_tree", () => ({ summary: { summary: "Custom summary" }, label: "first" }));
				},
				(pi) => {
					pi.on("session_before_tree", () => ({ label: "Milestone", summary: undefined }));
				},
			],
		});
		harnesses.push(harness);
		const targetId = harness.sessionManager.appendMessage(userMsg("first branch"));
		harness.sessionManager.appendMessage(assistantMsg("first reply"));

		const { summaryEntry } = await harness.session.navigateTree(targetId, { summarize: true });

		expect(summaryEntry?.summary).toBe("Custom summary");
		expect(harness.sessionManager.getLabel(summaryEntry!.id)).toBe("Milestone");
		expect(harness.faux.state.callCount).toBe(0);
	});
});
