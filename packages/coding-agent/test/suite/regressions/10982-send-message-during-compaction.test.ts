import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { createHarness, type Harness } from "../harness.ts";

// earendil-works/pi#10982: an extension's triggerTurn message sent while /compact ran started a run on the branch that
// the compaction was replacing.
describe("sendMessage with triggerTurn during a manual compaction", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	/** A session with one exchange, whose compaction waits for `finishCompaction()` once it has started. */
	async function setup() {
		let api: ExtensionAPI | undefined;
		const started = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1 } },
			extensionFactories: [
				(pi) => {
					api = pi;
					pi.on("session_before_compact", async (event) => {
						started.resolve();
						await gate.promise;
						const { firstKeptEntryId, tokensBefore } = event.preparation;
						return { compaction: { summary: "summary", firstKeptEntryId, tokensBefore } };
					});
				},
			],
		});
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		await harness.session.prompt("first");
		await harness.session.prompt("second");
		harness.setResponses([fauxAssistantMessage("woken")]);
		harness.events.length = 0;
		if (!api) throw new Error("No extension API");
		return { harness, pi: api, compactionStarted: started.promise, finishCompaction: () => gate.resolve() };
	}

	const wake = (pi: ExtensionAPI) =>
		pi.sendMessage({ customType: "child", content: "child finished", display: true }, { triggerTurn: true });
	const steps = (harness: Harness) =>
		harness.events.map((event) => event.type).filter((type) => /^(compaction|agent_(start|settled))/.test(type));
	const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

	it("starts the run once the compaction is done, on the compacted context", async () => {
		const { harness, pi, compactionStarted, finishCompaction } = await setup();
		const compaction = harness.session.compact();
		await compactionStarted;
		wake(pi);
		await settle();
		expect(steps(harness)).toEqual(["compaction_start"]);
		expect(harness.sessionManager.getBranch().some((entry) => entry.type === "custom_message")).toBe(false);

		const idle = harness.session.waitForIdle();
		finishCompaction();
		await compaction;
		await idle;
		expect(steps(harness)).toEqual(["compaction_start", "compaction_end", "agent_start", "agent_settled"]);
		const types = harness.sessionManager.getBranch().map((entry) => entry.type);
		expect(types.slice(types.indexOf("compaction"))).toEqual(["compaction", "custom_message", "message"]);
		expect(harness.getPendingResponseCount()).toBe(0);
	});

	it("starts the run when only the compaction is cancelled", async () => {
		const { harness, pi, compactionStarted, finishCompaction } = await setup();
		const compaction = harness.session.compact();
		await compactionStarted;
		wake(pi);
		harness.session.abortCompaction();
		finishCompaction();
		await expect(compaction).rejects.toThrow("Compaction cancelled");
		await vi.waitFor(() => expect(steps(harness)).toContain("agent_settled"));
		expect(harness.getPendingResponseCount()).toBe(0);
	});

	it("starts no run after abort(), also for a message sent while the compaction unwinds", async () => {
		const { harness, pi, compactionStarted, finishCompaction } = await setup();
		const compaction = harness.session.compact();
		await compactionStarted;
		wake(pi);
		const aborted = harness.session.abort();
		wake(pi);
		finishCompaction();
		await expect(compaction).rejects.toThrow("Compaction cancelled");
		await aborted;
		await settle();
		expect(steps(harness)).toEqual(["compaction_start", "compaction_end"]);
		expect(harness.getPendingResponseCount()).toBe(1);
	});
});
