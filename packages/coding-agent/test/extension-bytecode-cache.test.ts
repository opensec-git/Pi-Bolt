import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { extensionBytecodeCacheDirectory } from "../src/core/extensions/loader.ts";

describe("extension bytecode cache", () => {
	const build = { runtimeStamp: "3154ff030b7855d8" };
	const agentDir = join("/home", "user", ".pi-bolt", "agent");

	test("is off while the executable runs its compiled code (#396)", () => {
		expect(extensionBytecodeCacheDirectory({}, true, build, agentDir)).toBeUndefined();
		expect(extensionBytecodeCacheDirectory({ BUN_AOT: "1" }, true, build, agentDir)).toBeUndefined();
	});

	test("is in the agent's cache, under the engine's stamp, with BUN_AOT=0", () => {
		expect(extensionBytecodeCacheDirectory({ BUN_AOT: "0" }, true, build, agentDir)).toBe(
			join(agentDir, "cache", "bytecode", "3154ff030b7855d8"),
		);
	});

	test("is off outside a Pi-Bolt executable or without the engine's stamp", () => {
		expect(extensionBytecodeCacheDirectory({ BUN_AOT: "0" }, false, build, agentDir)).toBeUndefined();
		expect(extensionBytecodeCacheDirectory({ BUN_AOT: "0" }, true, undefined, agentDir)).toBeUndefined();
		expect(extensionBytecodeCacheDirectory({ BUN_AOT: "0" }, true, {}, agentDir)).toBeUndefined();
	});
});
