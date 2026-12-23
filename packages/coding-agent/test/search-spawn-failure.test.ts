import type * as childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock("child_process", async (importOriginal) => ({
	...(await importOriginal<typeof childProcess>()),
	spawn: mocks.spawn,
}));

vi.mock("../src/utils/tools-manager.ts", () => ({
	ensureTool: async (name: string) => name,
}));

import type { ExtensionToolContext } from "../src/core/extensions/types.ts";
import { createFindToolDefinition } from "../src/core/tools/find.ts";
import { createGrepToolDefinition } from "../src/core/tools/grep.ts";

/** A child as Windows gives it for a working directory that is too long: it fails, and then its pipes do. */
function failingChild() {
	const child = Object.assign(new EventEmitter(), {
		stdout: new PassThrough(),
		stderr: new PassThrough(),
		killed: false,
		kill: () => true,
	});
	setImmediate(() => {
		child.emit("error", new Error("spawn ENOENT"));
		child.stdout.destroy(new Error("read ENOTCONN"));
		child.stderr.destroy(new Error("read ENOTCONN"));
	});
	return child;
}

// earendil-works/pi#13036. (An error event without a listener is an uncaught exception, which fails the run.)
describe("a search program that does not start", () => {
	it.each([createGrepToolDefinition(tmpdir()), createFindToolDefinition(tmpdir())])(
		"$name reports it, also when the pipes fail too",
		async (definition) => {
			mocks.spawn.mockImplementation(failingChild);
			const context = { cwd: tmpdir() } as ExtensionToolContext;
			await expect(
				definition.execute("call-1", { pattern: "a", path: tmpdir() }, undefined, undefined, context),
			).rejects.toThrow("spawn ENOENT");
			await new Promise((resolve) => setTimeout(resolve, 20));
		},
	);
});
