/** What a script's unfinished calls still do after the script returned. */
import type { ClassifierResult } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import type { ExtensionToolContext } from "../src/core/extensions/types.ts";
import { executeCodemode } from "../src/extensions/codemode/execute.ts";

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("calls a script did not wait for", () => {
	/** A script that starts six classifications, of which four run at a time, and returns without waiting for them. */
	async function returnBeforeClassified() {
		const model = { type: "classifier", provider: "scorer", id: "judge", name: "Judge" };
		const answers: (() => void)[] = [];
		let started = 0;
		let updates = 0;
		const ctx = {
			tools: [],
			sessionManager: { getSessionId: () => "session", getBranch: () => [] },
			modelRegistry: {
				getModelOfType: () => model,
				classify: () => {
					started++;
					return new Promise<Partial<ClassifierResult>>((resolve) => {
						answers.push(() => resolve({ answers: {}, stopReason: "stop" }));
					});
				},
			},
		} as unknown as ExtensionToolContext;
		const result = await executeCodemode(
			"late",
			{
				code: `const questions = { ok: { type: "bool", instructions: "Ok?", criteria: { true: "yes", false: "no" } } };
				for (let i = 0; i < 6; i++) {
					models.classify({ provider: "scorer", id: "judge" }, { state: {}, questions }).catch(() => {});
				}
				return "returned";`,
			},
			undefined,
			() => updates++,
			ctx,
			{ models: true },
		);
		expect(result.details.calls.map((call) => call.status)).toEqual(Array(6).fill("cancelled"));
		expect(started).toBe(4);
		const before = updates;
		while (answers.length > 0) {
			answers.shift()!();
			await settle();
		}
		return { started, late: updates - before };
	}

	it("starts no queued model call after the script returned", async () => {
		expect((await returnBeforeClassified()).started).toBe(4);
	});

	it("publishes no progress after the script returned", async () => {
		expect((await returnBeforeClassified()).late).toBe(0);
	});
});
