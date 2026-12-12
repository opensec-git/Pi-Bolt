// The search workers and the walks kept for the next search (tools/search-pool.ts, tools/native-search.ts) serve every
// session in the process; they are let go when the last session ends, not before.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { keptWalkStats, nativeFind, releaseKeptWalks } from "../../src/core/tools/native-search.ts";
import { createHarness, type Harness } from "./harness.ts";

describe("search memory at the end of a session", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		for (const harness of harnesses.splice(0)) harness.cleanup();
		releaseKeptWalks();
	});

	it("is kept while another session is open, and let go with the last", async () => {
		const first = await createHarness();
		const second = await createHarness();
		harnesses.push(first, second);
		mkdirSync(join(first.tempDir, "tree", "src"), { recursive: true });
		writeFileSync(join(first.tempDir, "tree", "src", "a.ts"), "a\n");
		// (Kept from the second walk of a folder.)
		for (let k = 0; k < 2; k++) {
			expect(await nativeFind({ root: join(first.tempDir, "tree"), pattern: "*.ts", limit: 10 })).toEqual([
				"src/a.ts",
			]);
		}
		expect(keptWalkStats().walks).toBeGreaterThan(0);
		first.session.dispose();
		expect(keptWalkStats().walks).toBeGreaterThan(0);
		second.session.dispose();
		expect(keptWalkStats().walks).toBe(0);
	});
});
