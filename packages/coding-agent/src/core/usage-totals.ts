import type { Usage } from "@earendil-works/pi-ai/compat";
import type { FileEntry, SessionEntry } from "./session-manager.ts";

export interface UsageTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

export function createUsageTotals(): UsageTotals {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0,
	};
}

/** Sessions of early versions and of other tools have messages whose usage has no costs, or that have none. */
export function addUsageToTotals(totals: UsageTotals, usage: Usage): void {
	totals.input += usage.input;
	totals.output += usage.output;
	totals.cacheRead += usage.cacheRead;
	totals.cacheWrite += usage.cacheWrite;
	totals.cost += usage.cost?.total ?? 0;
}

/** Billable usage across all branches and the message counts reported by the session. */
export interface SessionEntryStats extends UsageTotals {
	userMessages: number;
	assistantMessages: number;
	toolResults: number;
	toolCalls: number;
	totalMessages: number;
	latestCacheHitRate: number | undefined;
}

export function accumulateSessionStats(
	entries: readonly FileEntry[],
	start = 0,
	stats: SessionEntryStats = {
		...createUsageTotals(),
		userMessages: 0,
		assistantMessages: 0,
		toolResults: 0,
		toolCalls: 0,
		totalMessages: 0,
		latestCacheHitRate: undefined,
	},
): SessionEntryStats {
	for (let i = start; i < entries.length; i++) {
		const entry = entries[i];
		if (entry.type === "message") {
			stats.totalMessages++;
			const message = entry.message;
			if (message.role === "user") stats.userMessages++;
			else if (message.role === "toolResult") {
				stats.toolResults++;
				if (message.usage) addUsageToTotals(stats, message.usage);
			} else if (message.role === "assistant") {
				stats.assistantMessages++;
				if (Array.isArray(message.content)) {
					for (const part of message.content) if (part.type === "toolCall") stats.toolCalls++;
				}
				if (!message.usage) continue;
				addUsageToTotals(stats, message.usage);
				const { input, cacheRead, cacheWrite } = message.usage;
				const promptTokens = input + cacheRead + cacheWrite;
				stats.latestCacheHitRate = promptTokens > 0 ? (cacheRead / promptTokens) * 100 : undefined;
			}
		} else if (entry.type === "usage" || entry.type === "branch_summary" || entry.type === "compaction") {
			if (entry.usage) addUsageToTotals(stats, entry.usage);
		}
	}
	return stats;
}

/** Sum of two usages, keeping the optional token splits when either side reports them. */
export function combineUsage(first: Usage, second: Usage): Usage {
	return {
		input: first.input + second.input,
		output: first.output + second.output,
		cacheRead: first.cacheRead + second.cacheRead,
		cacheWrite: first.cacheWrite + second.cacheWrite,
		...(first.cacheWrite1h !== undefined || second.cacheWrite1h !== undefined
			? { cacheWrite1h: (first.cacheWrite1h ?? 0) + (second.cacheWrite1h ?? 0) }
			: {}),
		...(first.reasoning !== undefined || second.reasoning !== undefined
			? { reasoning: (first.reasoning ?? 0) + (second.reasoning ?? 0) }
			: {}),
		...(first.imageOutput !== undefined || second.imageOutput !== undefined
			? { imageOutput: (first.imageOutput ?? 0) + (second.imageOutput ?? 0) }
			: {}),
		totalTokens: first.totalTokens + second.totalTokens,
		cost: {
			input: first.cost.input + second.cost.input,
			output: first.cost.output + second.cost.output,
			cacheRead: first.cost.cacheRead + second.cost.cacheRead,
			cacheWrite: first.cost.cacheWrite + second.cost.cacheWrite,
			total: first.cost.total + second.cost.total,
			// A sum is provider-reported only when every part is.
			totalFromProvider: first.cost.totalFromProvider === true && second.cost.totalFromProvider === true,
		},
	};
}

export interface UsageCostBreakdownEntry {
	key: string;
	cost: number;
	tokens: number;
}

/** Group model-attributed usage by model and all other usage into a separate bucket. */
export function getUsageCostBreakdown(entries: SessionEntry[]): UsageCostBreakdownEntry[] {
	const totalsByKey = new Map<string, UsageTotals>();

	for (const entry of entries) {
		let key: string | undefined;
		let usage: Usage | undefined;
		if (entry.type === "message" && entry.message.role === "assistant") {
			key = `${entry.message.provider}/${entry.message.responseModel ?? entry.message.model}`;
			usage = entry.message.usage;
		} else if (entry.type === "usage") {
			key = `${entry.provider}/${entry.model}`;
			usage = entry.usage;
		} else if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.usage) {
			key = "Tools/summaries";
			usage = entry.message.usage;
		} else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
			key = "Tools/summaries";
			usage = entry.usage;
		}
		if (!key || !usage) continue;

		let totals = totalsByKey.get(key);
		if (!totals) {
			totals = createUsageTotals();
			totalsByKey.set(key, totals);
		}
		addUsageToTotals(totals, usage);
	}

	const result: UsageCostBreakdownEntry[] = [];
	for (const [key, totals] of totalsByKey) {
		const tokens = totals.input + totals.output + totals.cacheRead + totals.cacheWrite;
		if (totals.cost > 0 || tokens > 0) {
			result.push({ key, cost: totals.cost, tokens });
		}
	}
	return result.sort((a, b) => b.cost - a.cost);
}
