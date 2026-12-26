import type { AssistantMessage } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import {
	collectCacheMisses,
	computeCacheWaste,
	detectCacheMiss,
	type ModelPriceSource,
} from "../src/core/cache-stats.ts";
import { type SessionEntry, SessionManager } from "../src/core/session-manager.ts";

const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

const models: ModelPriceSource = {
	// $/million tokens; used as cache-read price fallback on full-miss turns
	getModel: () => ({ cost: { cacheRead: 0.3 } }),
};

function assistant(options: {
	input?: number;
	cacheRead?: number;
	cacheWrite?: number;
	cost?: Partial<typeof zeroCost>;
	provider?: string;
	model?: string;
	responseModel?: string;
	timestamp?: number;
}): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "anthropic-messages",
		provider: options.provider ?? "test",
		model: options.model ?? "test-model",
		responseModel: options.responseModel,
		usage: {
			input: options.input ?? 0,
			output: 10,
			cacheRead: options.cacheRead ?? 0,
			cacheWrite: options.cacheWrite ?? 0,
			totalTokens: 0,
			cost: { ...zeroCost, ...options.cost },
		},
		stopReason: "stop",
		timestamp: options.timestamp ?? 0,
	} as AssistantMessage;
}

function entry(message: AssistantMessage): SessionEntry {
	return { type: "message", id: "x", parentId: null, timestamp: "", message } as SessionEntry;
}

function usageEntry(kind: string, timestamp: number, model = "test-model"): SessionEntry {
	return {
		type: "usage",
		id: `usage-${kind}`,
		parentId: null,
		timestamp: new Date(timestamp).toISOString(),
		kind,
		provider: "test",
		model,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 100_000,
			cacheWrite: 0,
			totalTokens: 100_000,
			cost: zeroCost,
		},
	};
}

// Turn 1: fresh 100k cache write at $3.75/M
const turn1 = assistant({ cacheWrite: 100_000, cost: { cacheWrite: 0.375 }, timestamp: 0 });
// Turn 2: healthy, everything read back at $0.30/M
const turn2 = assistant({
	cacheRead: 100_000,
	cacheWrite: 5_000,
	cost: { cacheRead: 0.03, cacheWrite: 0.019 },
	timestamp: 60_000,
});

describe("computeCacheWaste", () => {
	it("accumulates missed tokens and cost across turns", () => {
		// Turn 3: full miss, previous 105k prompt re-billed at $3.75/M write
		const turn3 = assistant({ cacheWrite: 110_000, cost: { cacheWrite: 0.4125 }, timestamp: 120_000 });
		const totals = computeCacheWaste([entry(turn1), entry(turn2), entry(turn3)], models);
		expect(totals.missedTokens).toBe(105_000);
		// 105k at ($3.75 - $0.30)/M
		expect(totals.missedCost).toBeCloseTo(0.36225, 5);
	});

	it("counts nothing for healthy sessions", () => {
		const totals = computeCacheWaste([entry(turn1), entry(turn2)], models);
		expect(totals.missedTokens).toBe(0);
		expect(totals.missedCost).toBe(0);
	});

	it("skips the turn after a compaction reset", () => {
		const reset = { type: "compaction", id: "c", parentId: null, timestamp: "" } as SessionEntry;
		const afterReset = assistant({ cacheWrite: 20_000, cost: { cacheWrite: 0.075 } });
		const totals = computeCacheWaste([entry(turn1), reset, entry(afterReset)], models);
		expect(totals.missedTokens).toBe(0);
	});

	it("counts misses caused by model switches", () => {
		const otherModel = assistant({ cacheWrite: 100_000, cost: { cacheWrite: 0.375 }, model: "other-model" });
		const totals = computeCacheWaste([entry(turn1), entry(otherModel)], models);
		expect(totals.missedTokens).toBe(100_000);
		expect(totals.missCount).toBe(1);
	});

	it("skips messages without usage", () => {
		const { usage: _usage, ...unmeasured } = assistant({});
		const missTurn = assistant({ cacheWrite: 110_000, cost: { cacheWrite: 0.4125 } });
		const entries = [turn1, unmeasured as AssistantMessage, missTurn].map(entry);
		expect(computeCacheWaste(entries, models)).toEqual(computeCacheWaste([entry(turn1), entry(missTurn)], models));
		expect(collectCacheMisses(entries, models).size).toBe(1);
	});

	it("counts a miss of a message without a cost at no cost", () => {
		const uncosted = (options: Parameters<typeof assistant>[0]) => {
			const message = assistant(options);
			const { cost: _cost, ...usage } = message.usage;
			return entry({ ...message, usage } as AssistantMessage);
		};
		const hit = uncosted({ cacheRead: 100_000 });
		const missed = (cacheRead: number) => ({ missedTokens: 100_000 - cacheRead, missedCost: 0, missCount: 1 });
		expect(computeCacheWaste([hit, uncosted({ input: 100_000 })], models)).toEqual(missed(0));
		expect(computeCacheWaste([hit, uncosted({ input: 90_000, cacheRead: 10_000 })], models)).toEqual(missed(10_000));
	});

	it("prices a full miss at the cache rate of its pricing tier", () => {
		const tiered: ModelPriceSource = {
			getModel: () => ({ cost: { cacheRead: 0.25, tiers: [{ inputTokensAbove: 200_000, cacheRead: 0.5 }] } }),
		};
		const hit = (tokens: number) => entry(assistant({ cacheRead: tokens }));
		const miss = (tokens: number, input: number) => entry(assistant({ input: tokens, cost: { input } }));
		// $5/M input above 200k tokens, $2.50/M below.
		expect(computeCacheWaste([hit(300_000), miss(300_000, 1.5)], tiered).missedCost).toBeCloseTo(1.35, 5);
		expect(computeCacheWaste([hit(100_000), miss(100_000, 0.25)], tiered).missedCost).toBeCloseTo(0.225, 5);
	});

	it("skips providers that report no cache activity", () => {
		const a = assistant({ input: 100_000 });
		const b = assistant({ input: 110_000 });
		const totals = computeCacheWaste([entry(a), entry(b)], models);
		expect(totals.missedTokens).toBe(0);
	});
});

describe("collectCacheMisses", () => {
	it("skips a provider that reports no cache activity after one that does", () => {
		const local = { provider: "local", model: "local-model" };
		const entries = [
			entry(assistant({ cacheWrite: 20_000 })),
			entry(assistant({ cacheRead: 20_000, input: 5_000 })),
			entry(assistant({ ...local, input: 30_000 })),
			entry(assistant({ ...local, input: 40_000 })),
			entry(assistant({ ...local, input: 50_000 })),
		];
		// Only the switch itself counts.
		expect([...collectCacheMisses(entries, models).values()].map((miss) => miss.modelChanged)).toEqual([true]);
	});

	it("uses hidden requests as predecessors and only prices visible misses", () => {
		const hidden = assistant({ input: 70_000 });
		const visible = assistant({ input: 75_000 });
		const getModel = vi.fn(models.getModel);
		const misses = collectCacheMisses(
			[entry(turn1), entry(hidden), entry(visible)],
			{ getModel },
			(m) => m === visible,
		);
		expect([...misses.keys()]).toEqual([visible]);
		expect(misses.get(visible)?.missedTokens).toBe(70_000);
		expect(getModel).toHaveBeenCalledTimes(1);
	});

	it("maps counted misses to their assistant messages by reference", () => {
		const missTurn = assistant({ cacheWrite: 110_000, cost: { cacheWrite: 0.4125 }, timestamp: 120_000 });
		const misses = collectCacheMisses([entry(turn1), entry(turn2), entry(missTurn)], models);
		expect(misses.size).toBe(1);
		expect(misses.get(missTurn)?.missedTokens).toBe(105_000);
	});
});

describe("detectCacheMiss", () => {
	it("keeps file-order usage through branches, resets and failed appends", () => {
		const session = SessionManager.inMemory();
		const current = assistant({ input: 150_000 });
		const miss = () => session.getCacheMiss(current, models)?.missedTokens;
		const first = session.appendMessage(turn1);
		expect(miss()).toBe(100_000);
		session.appendMessage(assistant({ input: 70_000 }));
		session.branch(first);
		expect(miss()).toBe(70_000);
		session.createBranchedSession(first);
		expect(miss()).toBe(100_000);
		const fail = vi.spyOn(session, "_persist").mockImplementationOnce(() => {
			expect(miss()).toBe(105_000);
			throw new Error("disk full");
		});
		try {
			expect(() => session.appendMessage(turn2)).toThrow("disk full");
		} finally {
			fail.mockRestore();
		}
		expect(miss()).toBe(100_000);
		session.appendCompaction("Summary", first, 100_000);
		expect(miss()).toBeUndefined();
		session.appendUsage("cache_warm", "test", "test-model", turn2.usage);
		expect(miss()).toBe(105_000);
		session.newSession();
		expect(miss()).toBeUndefined();
	});

	it("detects a miss on a just-completed message with idle time", () => {
		const missMessage = assistant({ cacheWrite: 110_000, cost: { cacheWrite: 0.4125 }, timestamp: 600_000 });
		const miss = detectCacheMiss([entry(turn1), entry(turn2)], missMessage, models);
		expect(miss).toBeDefined();
		expect(miss?.missedTokens).toBe(105_000);
		expect(miss?.missedCost).toBeCloseTo(0.36225, 5);
		// 600s - 60s since the previous request
		expect(miss?.idleMs).toBe(540_000);
		expect(miss?.modelChanged).toBe(false);
	});

	it("flags model switches on detected misses", () => {
		const otherModel = assistant({
			cacheWrite: 110_000,
			cost: { cacheWrite: 0.4125 },
			model: "other-model",
			timestamp: 120_000,
		});
		const miss = detectCacheMiss([entry(turn1), entry(turn2)], otherModel, models);
		expect(miss?.missedTokens).toBe(105_000);
		expect(miss?.modelChanged).toBe(true);
	});

	it("uses only cache-warm usage entries as cache refreshes", () => {
		const missMessage = assistant({ cacheWrite: 110_000, cost: { cacheWrite: 0.4125 }, timestamp: 600_000 });

		const afterCacheWarm = detectCacheMiss([entry(turn1), usageEntry("cache_warm", 500_000)], missMessage, models);
		const afterOtherUsage = detectCacheMiss(
			[entry(turn1), usageEntry("custom_operation", 500_000)],
			missMessage,
			models,
		);

		expect(afterCacheWarm?.idleMs).toBe(100_000);
		expect(afterOtherUsage?.idleMs).toBe(600_000);
	});

	// #13009
	it("does not flag a model switch after a cache warm recorded with the served model ID", () => {
		const configured = { model: "claude-opus-5.5", responseModel: "claude-opus-5-5" };
		const first = assistant({ ...configured, cacheWrite: 100_000, cost: { cacheWrite: 0.375 } });
		const missMessage = assistant({
			...configured,
			cacheWrite: 110_000,
			cost: { cacheWrite: 0.4125 },
			timestamp: 600_000,
		});

		const miss = detectCacheMiss(
			[entry(first), usageEntry("cache_warm", 500_000, "claude-opus-5-5")],
			missMessage,
			models,
		);

		expect(miss?.missedTokens).toBe(100_000);
		expect(miss?.modelChanged).toBe(false);
	});

	it("returns undefined for healthy turns", () => {
		const healthy = assistant({
			cacheRead: 105_000,
			cacheWrite: 2_000,
			cost: { cacheRead: 0.0315, cacheWrite: 0.0075 },
			timestamp: 120_000,
		});
		expect(detectCacheMiss([entry(turn1), entry(turn2)], healthy, models)).toBeUndefined();
	});

	it("returns undefined for the first turn of a session", () => {
		expect(detectCacheMiss([], turn1, models)).toBeUndefined();
	});
});
