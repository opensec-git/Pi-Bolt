import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { RpcClient } from "../src/modes/rpc/rpc-client.ts";

const tempDirs: string[] = [];

function writeChildScript(contents: string): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-rpc-client-exit-"));
	tempDirs.push(dir);
	const path = join(dir, "child.mjs");
	writeFileSync(path, contents);
	return path;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("RpcClient child process failures", () => {
	test("rejects an in-flight request when the child process exits", async () => {
		const client = new RpcClient({
			cliPath: writeChildScript(`
process.stdin.once("data", () => {
	process.exit(43);
});
process.stdin.resume();
`),
		});

		await client.start();

		await expect(client.getCommands()).rejects.toThrow(/Agent process exited \(code=43 signal=null\)/);
	});

	test("start() fails when the process cannot be started, or is killed at once", async () => {
		const cliPath = writeChildScript("process.stdin.resume();\n");
		const missing = new RpcClient({ cliPath, cwd: join(cliPath, "..", "missing") });
		await expect(missing.start()).rejects.toThrow(/Agent process error: /);

		const killed = new RpcClient({ cliPath });
		const started = killed.start();
		(killed as unknown as { process: ChildProcess }).process.kill("SIGKILL");
		await expect(started).rejects.toThrow(/Agent process exited \(code=null signal=SIGKILL\)/);
	});

	test("waits for events fail when the child process exits", async () => {
		const client = new RpcClient({
			cliPath: writeChildScript(`
process.stdin.once("data", () => {
	process.exit(43);
});
process.stdin.resume();
`),
		});
		await client.start();

		const waits = [client.waitForIdle(), client.collectEvents(), client.promptAndWait("hi")] as Promise<unknown>[];
		for (const result of await Promise.allSettled(waits)) {
			expect(result).toMatchObject({
				status: "rejected",
				reason: { message: expect.stringMatching(/^Agent process exited \(code=43 signal=null\)/) },
			});
		}
	});

	test("stop() ends the requests and waits of a process that has to be killed", async () => {
		const client = new RpcClient({
			cliPath: writeChildScript(`
process.on("SIGTERM", () => {});
process.stdin.resume();
`),
		});
		await client.start();
		const waits = Promise.allSettled([client.getCommands(), client.waitForIdle()]);
		await client.stop();
		for (const result of await waits) {
			expect(result).toMatchObject({
				status: "rejected",
				reason: { message: expect.stringMatching(/^Agent process (stopped|exited)/) },
			});
		}
	});
});
