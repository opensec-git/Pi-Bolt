import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/main.ts";

/** Whether `pi --version` with these arguments and PI_OFFLINE runs offline, as everything after main() reads it. */
async function startsOffline(args: string[], variable?: string): Promise<boolean> {
	vi.stubEnv("PI_OFFLINE", variable);
	vi.stubEnv("PI_SKIP_VERSION_CHECK", undefined);
	await expect(main(["--version", ...args])).rejects.toThrow("exit:0");
	expect(process.env.PI_SKIP_VERSION_CHECK).toBe(process.env.PI_OFFLINE);
	return process.env.PI_OFFLINE !== undefined;
}

describe("offline mode", () => {
	beforeEach(() => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(process, "exit").mockImplementation((code) => {
			throw new Error(`exit:${code}`);
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
	});

	it("is turned on by the option, not by the same word as a message or another option's value", async () => {
		expect(await startsOffline(["--offline"])).toBe(true);
		expect(await startsOffline(["--", "--offline"])).toBe(false);
		expect(await startsOffline(["--system-prompt", "--offline"])).toBe(false);
	});

	it.each(["1", "true", "YES"])("is turned on by PI_OFFLINE=%s", async (value) => {
		expect(await startsOffline([], value)).toBe(true);
	});

	it.each(["", "0", "False", "no"])("is not turned on by PI_OFFLINE=%j", async (value) => {
		expect(await startsOffline([], value)).toBe(false);
	});
});
