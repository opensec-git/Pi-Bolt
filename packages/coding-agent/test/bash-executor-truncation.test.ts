import { readFile, rm } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { executeBashWithOperations } from "../src/core/bash-executor.ts";
import { bashExecutionToText } from "../src/core/messages.ts";
import { createLocalBashOperations } from "../src/core/tools/bash.ts";
import { truncateTail } from "../src/core/tools/truncate.ts";

describe("user bash output truncation (#10164)", () => {
	const tempFiles: string[] = [];

	afterEach(async () => {
		await Promise.all(tempFiles.splice(0).map((path) => rm(path, { force: true })));
	});

	// #10164: what is shown can end where a chunk began.
	it.each([false, true])("reports discarded chunks when cancelled=%s", async (cancelled) => {
		const first = `${"error: missing build dependency\n".padEnd(64 * 1024 - 1, "x")}\n`;
		const last = "remaining build output\n".padEnd(44 * 1024, "y");
		const controller = new AbortController();
		const result = await executeBashWithOperations(
			"cat build.log",
			process.cwd(),
			{
				exec: async (_command, _cwd, { onData }) => {
					onData(Buffer.from(first));
					onData(Buffer.from(last));
					if (cancelled) {
						controller.abort();
						throw new Error("aborted");
					}
					return { exitCode: 0 };
				},
			},
			{ signal: controller.signal },
		);
		if (result.fullOutputPath) tempFiles.push(result.fullOutputPath);
		// The executor returns after the file is flushed.
		expect(await readFile(result.fullOutputPath!, "utf-8")).toBe(first + last);

		expect(result.cancelled).toBe(cancelled);
		expect(result.output).toBe(last);
		expect(result.truncated).toBe(true);
		expect(
			bashExecutionToText({ role: "bashExecution", command: "cat build.log", timestamp: 0, ...result }),
		).toContain(`[Output truncated. Full output: ${result.fullOutputPath}]`);
	});

	it.each([
		["one long chunk", [180 * 1024]],
		["chunks that together are too long", [72 * 1024, 29 * 1024]],
	])("shows as much of the end as usual when a short chunk follows %s", async (_name, sizes) => {
		const line = "a line of output\n";
		const chunks = [...sizes.map((size) => line.repeat(size / line.length)), "done\n"];
		const result = await executeBashWithOperations("make", process.cwd(), {
			exec: async (_command, _cwd, { onData }) => {
				for (const chunk of chunks) onData(Buffer.from(chunk));
				return { exitCode: 0 };
			},
		});
		if (result.fullOutputPath) tempFiles.push(result.fullOutputPath);
		expect(result.output).toBe(truncateTail(chunks.join("")).content);
		expect(result.output.split("\n")).toHaveLength(2000);
		expect(result.truncated).toBe(true);
		expect(await readFile(result.fullOutputPath!, "utf-8")).toBe(chunks.join(""));
	});

	it("does not mark short output as truncated", async () => {
		const result = await executeBashWithOperations("echo done", process.cwd(), {
			exec: async (_command, _cwd, { onData }) => {
				onData(Buffer.from("done\n"));
				return { exitCode: 0 };
			},
		});
		expect(result.output).toBe("done\n");
		expect(result.truncated).toBe(false);
		expect(result.fullOutputPath).toBeUndefined();
	});
});

describe.skipIf(process.platform === "win32")("local shell output", () => {
	const run = async (command: string, options: { timeout?: number; signal?: AbortSignal } = {}) => {
		const parts: Buffer[] = [];
		const onData = (data: Buffer) => void parts.push(data);
		const ended = await createLocalBashOperations()
			.exec(command, process.cwd(), { onData, ...options })
			.then(String, (error: Error) => error.message);
		return { ended, output: Buffer.concat(parts) };
	};

	it("keeps a character whole when the other stream writes while it is incomplete", async () => {
		const { output } = await run("printf 'caf\\303'; sleep 0.1; printf 'warn' >&2; sleep 0.1; printf '\\251\\n'");
		expect(output.toString()).toContain("é\n");
		expect(output.toString()).toContain("warn");
		expect(output.toString()).not.toContain("\ufffd");
	});

	it("passes on the bytes of a character the command never finished", async () => {
		const { output } = await run("printf 'a\\303'; printf 'b\\342\\202' >&2");
		expect([...output].sort()).toEqual([...Buffer.from([0x61, 0xc3, 0x62, 0xe2, 0x82])].sort());
	});

	it.each(["timeout", "abort"])(
		"ends at the %s while a job in its own process group goes on writing",
		async (stop) => {
			const script =
				'setInterval(() => console.log("tick"), 20); setTimeout(() => { console.log("end"); process.exit(); }, 3000)';
			const controller = new AbortController();
			const timer = stop === "abort" ? setTimeout(() => controller.abort(), 300) : undefined;
			const { ended, output } = await run(
				`set -m; ${JSON.stringify(process.execPath)} -e '${script}' & sleep 30`,
				stop === "abort" ? { signal: controller.signal } : { timeout: 0.3 },
			);
			clearTimeout(timer);
			expect(ended).toBe(stop === "abort" ? "aborted" : "timeout:0.3");
			expect(output.toString()).not.toContain("end");
		},
	);
});

describe.skipIf(process.platform === "win32")("local shell output backpressure", () => {
	it("drains final stdout and stderr after exit while the consumer is still waiting", async () => {
		const gate = Promise.withResolvers<void>();
		const parts: Buffer[] = [];
		try {
			const result = await createLocalBashOperations().exec(
				"printf first; sleep 0.05; printf last >&2",
				process.cwd(),
				{
					onData: (data) => parts.push(data),
					waitForOutputDrain: () => gate.promise,
				},
			);
			expect(result.exitCode).toBe(0);
			expect(Buffer.concat(parts).toString()).toBe("firstlast");
		} finally {
			gate.resolve();
		}
	});

	it("can abort a producer while its consumer is stalled", async () => {
		const controller = new AbortController();
		const paused = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		const running = createLocalBashOperations().exec("exec yes", process.cwd(), {
			onData: () => {},
			waitForOutputDrain: () => {
				paused.resolve();
				return gate.promise;
			},
			signal: controller.signal,
		});
		try {
			await paused.promise;
			controller.abort();
			await expect(running).rejects.toThrow("aborted");
		} finally {
			controller.abort();
			gate.resolve();
		}
	});
});
