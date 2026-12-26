import type * as childProcess from "node:child_process";
import { getEventListeners } from "node:events";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), ensureTool: vi.fn(async () => "rg") }));

vi.mock("child_process", async (importOriginal) => ({
	...(await importOriginal<typeof childProcess>()),
	spawn: mocks.spawn,
}));

vi.mock("../src/utils/tools-manager.ts", () => ({
	ensureTool: mocks.ensureTool,
}));

import type { ExtensionToolContext } from "../src/core/extensions/types.ts";
import { createGrepToolDefinition } from "../src/core/tools/grep.ts";

describe("grep abort before ripgrep starts", () => {
	it.each(["ripgrep", "directory", "alternative spelling"])("does not wait for the %s lookup", async (stage) => {
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		if (stage === "ripgrep") {
			mocks.ensureTool.mockImplementationOnce(async () => {
				started.resolve();
				await release.promise;
				return "rg";
			});
		}
		const def = createGrepToolDefinition(tmpdir(), {
			operations: {
				isDirectory: async () => {
					started.resolve();
					await release.promise;
					return true;
				},
			},
		});
		const controller = new AbortController();
		const context = { cwd: tmpdir() } as ExtensionToolContext;
		const path = stage === "alternative spelling" ? "meeting\u3000notes" : ".";
		const result = def.execute("grep", { pattern: "a", path }, controller.signal, undefined, context);
		await started.promise;
		controller.abort();
		try {
			await expect(Promise.race([result, new Promise((resolve) => setImmediate(resolve))])).rejects.toThrow(
				"Operation aborted",
			);
			expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
		} finally {
			release.resolve();
			await result.catch(() => {});
		}
		expect(mocks.spawn).not.toHaveBeenCalled();
	});

	it("does not start ripgrep after an abort while it looks up the path's spellings", async () => {
		const controller = new AbortController();
		const def = createGrepToolDefinition(tmpdir(), {
			operations: {
				isDirectory: async () => {
					controller.abort();
					throw Object.assign(new Error("missing"), { code: "ENOENT" });
				},
			},
		});
		await expect(
			def.execute("call-1", { pattern: "a", path: "meeting\u3000notes" }, controller.signal, undefined, {
				cwd: tmpdir(),
			} as ExtensionToolContext),
		).rejects.toThrow("Operation aborted");
		expect(mocks.spawn).not.toHaveBeenCalled();
	});
});
