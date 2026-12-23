import type { Usage } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import type { SessionMessageEntry } from "../src/core/session-manager.ts";
import { accumulateSessionStats, combineUsage, getUsageCostBreakdown } from "../src/core/usage-totals.ts";

function usage(total: number, totalFromProvider?: boolean): Usage {
	return {
		input: 1,
		output: 1,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 2,
		cost: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			total,
			...(totalFromProvider === undefined ? {} : { totalFromProvider }),
		},
	};
}

describe("a session of an early version", () => {
	const answer = (usage: unknown) =>
		({
			type: "message",
			id: "a",
			parentId: null,
			timestamp: "2025-01-01T00:00:00Z",
			message: { role: "assistant", provider: "p", model: "m", content: [], usage },
		}) as unknown as SessionMessageEntry;

	it("has totals though its answers have no costs, or no usage", () => {
		const entries = [
			answer({ input: 3, output: 1, cacheRead: 0, cacheWrite: 0 }),
			answer(undefined),
			answer(usage(2)),
		];
		expect(accumulateSessionStats(entries)).toMatchObject({ assistantMessages: 3, input: 4, output: 2, cost: 2 });
		expect(getUsageCostBreakdown(entries)).toEqual([{ key: "p/m", cost: 2, tokens: 6 }]);
	});
});

describe("combineUsage", () => {
	it("marks the combined total as provider-reported only when both totals are", () => {
		expect(combineUsage(usage(1, true), usage(2, true)).cost).toMatchObject({ total: 3, totalFromProvider: true });
		expect(combineUsage(usage(1, true), usage(2)).cost.totalFromProvider).toBe(false);
		expect(combineUsage(usage(1), usage(2, true)).cost.totalFromProvider).toBe(false);
		expect(combineUsage(usage(1), usage(2)).cost.totalFromProvider).toBe(false);
	});

	it("sums image output tokens when either side reports them", () => {
		expect(combineUsage({ ...usage(1), imageOutput: 3 }, usage(2)).imageOutput).toBe(3);
		expect(combineUsage({ ...usage(1), imageOutput: 3 }, { ...usage(2), imageOutput: 4 }).imageOutput).toBe(7);
		expect(combineUsage(usage(1), usage(2)).imageOutput).toBeUndefined();
	});
});
