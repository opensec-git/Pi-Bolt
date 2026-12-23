import { afterEach, describe, expect, it, vi } from "vitest";
import { pollOAuthDeviceCodeFlow } from "../src/auth/oauth/device-code.ts";

const neverAbortedSignal = new AbortController().signal;

describe("OAuth device-code polling", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("polls immediately and returns the completed value", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-03-09T00:00:00Z"));

		const pollTimes: number[] = [];
		const poll = vi.fn(async () => {
			pollTimes.push(Date.now());
			return pollTimes.length === 1
				? { status: "pending" as const }
				: { status: "complete" as const, value: "token" };
		});

		const resultPromise = pollOAuthDeviceCodeFlow({
			intervalSeconds: 2,
			expiresInSeconds: 30,
			poll,
			signal: neverAbortedSignal,
		});

		await vi.advanceTimersByTimeAsync(0);
		expect(pollTimes).toEqual([new Date("2026-03-09T00:00:00Z").getTime()]);

		await vi.advanceTimersByTimeAsync(1999);
		expect(pollTimes).toEqual([new Date("2026-03-09T00:00:00Z").getTime()]);

		await vi.advanceTimersByTimeAsync(1);
		await expect(resultPromise).resolves.toBe("token");
		expect(pollTimes).toEqual([
			new Date("2026-03-09T00:00:00Z").getTime(),
			new Date("2026-03-09T00:00:02Z").getTime(),
		]);
	});

	it("can wait before the first poll", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-03-09T00:00:00Z"));

		const pollTimes: number[] = [];
		const resultPromise = pollOAuthDeviceCodeFlow({
			intervalSeconds: 2,
			expiresInSeconds: 30,
			waitBeforeFirstPoll: true,
			poll: async () => {
				pollTimes.push(Date.now());
				return { status: "complete" as const, value: "token" };
			},
			signal: neverAbortedSignal,
		});

		await vi.advanceTimersByTimeAsync(1999);
		expect(pollTimes).toEqual([]);

		await vi.advanceTimersByTimeAsync(1);
		await expect(resultPromise).resolves.toBe("token");
		expect(pollTimes).toEqual([new Date("2026-03-09T00:00:02Z").getTime()]);
	});

	it("increases the interval by 5 seconds after slow_down without a server interval", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-03-09T00:00:00Z"));
		const startTime = Date.now();

		const pollTimes: number[] = [];
		const results = [{ status: "slow_down" as const }, { status: "complete" as const, value: "token" }];
		const resultPromise = pollOAuthDeviceCodeFlow({
			intervalSeconds: 2,
			expiresInSeconds: 900,
			poll: async () => {
				pollTimes.push(Date.now());
				const result = results.shift();
				if (!result) throw new Error("Unexpected extra poll");
				return result;
			},
			signal: neverAbortedSignal,
		});

		await vi.advanceTimersByTimeAsync(0);
		expect(pollTimes).toEqual([startTime]);

		await vi.advanceTimersByTimeAsync(6999);
		expect(pollTimes).toEqual([startTime]);

		await vi.advanceTimersByTimeAsync(1);
		await expect(resultPromise).resolves.toBe("token");
		expect(pollTimes).toEqual([startTime, startTime + 7000]);
	});

	it("honors a server-provided slow_down interval", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-03-09T00:00:00Z"));
		const startTime = Date.now();

		const pollTimes: number[] = [];
		const results = [
			{ status: "slow_down" as const, intervalSeconds: 30 },
			{ status: "complete" as const, value: "token" },
		];
		const resultPromise = pollOAuthDeviceCodeFlow({
			intervalSeconds: 2,
			expiresInSeconds: 900,
			poll: async () => {
				pollTimes.push(Date.now());
				const result = results.shift();
				if (!result) throw new Error("Unexpected extra poll");
				return result;
			},
			signal: neverAbortedSignal,
		});

		await vi.advanceTimersByTimeAsync(0);
		expect(pollTimes).toEqual([startTime]);

		await vi.advanceTimersByTimeAsync(29999);
		expect(pollTimes).toEqual([startTime]);

		await vi.advanceTimersByTimeAsync(1);
		await expect(resultPromise).resolves.toBe("token");
		expect(pollTimes).toEqual([startTime, startTime + 30000]);
	});

	// earendil-works/pi#10694: in WSL and VMs the clock can run fast, so each wait ends a little early for the server,
	// which answers every poll with slow_down and a longer interval.
	it("signs in with a clock that runs 3% fast", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-03-09T00:00:00Z"));
		const startTime = Date.now();

		let required = 5000;
		let lastPoll = 0;
		const poll = vi.fn(async () => {
			const serverTime = (Date.now() - startTime) * 0.97;
			const early = serverTime - lastPoll < required;
			lastPoll = serverTime;
			if (!early) return { status: "complete" as const, value: "token" };
			required += 5000;
			return { status: "slow_down" as const, intervalSeconds: required / 1000 };
		});
		const result = pollOAuthDeviceCodeFlow({
			intervalSeconds: 5,
			expiresInSeconds: 900,
			waitBeforeFirstPoll: true,
			poll,
			signal: neverAbortedSignal,
		}).catch((error: Error) => error.message);

		await vi.advanceTimersByTimeAsync(900_000);
		await expect(result).resolves.toBe("token");
		expect(poll.mock.calls.length).toBeLessThan(8);
	});

	it("cancels an in-flight wait", async () => {
		vi.useFakeTimers();
		const controller = new AbortController();

		const resultPromise = pollOAuthDeviceCodeFlow({
			intervalSeconds: 5,
			expiresInSeconds: 30,
			poll: async () => ({ status: "pending" }),
			signal: controller.signal,
		});

		controller.abort();
		await expect(resultPromise).rejects.toThrow("Login cancelled");
	});
});
