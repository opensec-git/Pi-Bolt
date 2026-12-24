import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createReadTool } from "../src/core/tools/read.ts";

// Opening a pipe that nothing writes to waits in one of the threads for file access, four by default.
test.skipIf(process.platform === "win32")("cancelled reads of named pipes do not hold up later reads", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pibolt-cancelled-pipe-"));
	try {
		const read = createReadTool(dir);
		writeFileSync(join(dir, "a.txt"), "text");
		for (let i = 0; i < 6; i++) {
			const path = join(dir, `pipe-${i}`);
			execFileSync("mkfifo", [path]);
			const controller = new AbortController();
			const result = read.execute("pipe", { path }, controller.signal);
			controller.abort();
			await expect(result).rejects.toThrow("Operation aborted");
			const { content } = await read.execute("file", { path: join(dir, "a.txt") });
			expect(content).toEqual([{ type: "text", text: "text" }]);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
