import { describe, expect, it, vi } from "vitest";
import { execCommand } from "../src/core/exec.ts";
import * as childProcess from "../src/utils/child-process.ts";

vi.mock("../src/utils/child-process.ts", async (importOriginal) => {
	const original = await importOriginal<typeof import("../src/utils/child-process.ts")>();
	return { ...original, spawnProcess: vi.fn(original.spawnProcess) };
});

describe("execCommand", () => {
	// earendil-works/pi#10616: a plain spawn does not find npm.cmd and other .cmd files on Windows.
	it("starts the command with spawnProcess, which finds .cmd files on Windows", async () => {
		const args = ["-e", "process.stdout.write('ok')"];
		const result = await execCommand(process.execPath, args, process.cwd());
		expect(result).toMatchObject({ stdout: "ok", code: 0 });
		expect(childProcess.spawnProcess).toHaveBeenCalledWith(process.execPath, args, expect.anything());
	});
});
