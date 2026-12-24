// What RpcClient does with waits, listeners and answers when a command fails, is handled, or the process ends.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RpcClient } from "../src/modes/rpc/rpc-client.ts";

interface ClientInternals {
	send: (command: { type: string }) => Promise<unknown>;
	handleLine: (line: string) => void;
	eventListeners: unknown[];
}

const internals = (client: RpcClient) => client as unknown as ClientInternals;
const receive = (client: RpcClient, event: object) => internals(client).handleLine(JSON.stringify(event));
const answer = (client: RpcClient, response: object) => {
	internals(client).send = async (command) => ({ type: "response", command: command.type, ...response });
};

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("promptAndWait", () => {
	it("returns the events of a run", async () => {
		const client = new RpcClient();
		answer(client, { success: true, data: { disposition: "started" } });
		const result = client.promptAndWait("hi");
		await vi.advanceTimersByTimeAsync(0);
		receive(client, { type: "agent_start" });
		receive(client, { type: "agent_settled" });
		expect((await result).map((event) => event.type)).toEqual(["agent_start", "agent_settled"]);
		expect(internals(client).eventListeners).toHaveLength(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("leaves no listener and no timer behind when the prompt is refused", async () => {
		const client = new RpcClient();
		answer(client, { success: false, error: "no model" });
		await expect(client.promptAndWait("hi")).rejects.toThrow("no model");
		expect(internals(client).eventListeners).toHaveLength(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("returns without an error after a handled prompt that starts no run", async () => {
		const client = new RpcClient();
		answer(client, { success: true, data: { disposition: "handled" } });
		const result = client.promptAndWait("/handled", undefined, 50);
		await vi.advanceTimersByTimeAsync(0);
		receive(client, { type: "extension_ui_request", id: "1", method: "notify", message: "done" });
		await vi.advanceTimersByTimeAsync(50);
		expect(await result).toHaveLength(1);
	});

	it("returns the events of the run that a handled prompt's command starts", async () => {
		const client = new RpcClient();
		answer(client, { success: true, data: { disposition: "handled" } });
		const result = client.promptAndWait("/ask", undefined, 50);
		await vi.advanceTimersByTimeAsync(10);
		receive(client, { type: "agent_start" });
		receive(client, { type: "agent_settled" });
		expect(await result).toHaveLength(2);

		const unfinished = expect(client.promptAndWait("/ask", undefined, 50)).rejects.toThrow(
			"Timeout collecting events",
		);
		await vi.advanceTimersByTimeAsync(10);
		receive(client, { type: "agent_start" });
		await vi.advanceTimersByTimeAsync(40);
		await unfinished;
	});
});

describe("event listeners", () => {
	it("each get an event, also after one that throws", async () => {
		const client = new RpcClient();
		const seen = vi.fn();
		client.onEvent(() => {
			throw new Error("listener failed");
		});
		client.onEvent(seen);
		const idle = client.waitForIdle();
		receive(client, { type: "agent_settled" });
		await idle;
		expect(seen).toHaveBeenCalledTimes(1);
	});
});

describe("commands without data", () => {
	it("fail when Pi refuses them", async () => {
		const client = new RpcClient();
		answer(client, { success: false, error: "refused" });
		const calls: Array<Promise<void>> = [
			client.abort(),
			client.setThinkingLevel("high"),
			client.setSteeringMode("all"),
			client.setFollowUpMode("all"),
			client.setAutoCompaction(true),
			client.setAutoRetry(true),
			client.abortRetry(),
			client.abortBash(),
			client.setSessionName(""),
		];
		for (const result of await Promise.allSettled(calls)) {
			expect(result).toMatchObject({ status: "rejected", reason: { message: "refused" } });
		}
		answer(client, { success: true });
		await expect(client.setSessionName("name")).resolves.toBeUndefined();
	});
});
