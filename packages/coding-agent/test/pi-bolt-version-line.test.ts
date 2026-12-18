import { describe, expect, it } from "vitest";
import { piBoltVersionLine } from "../src/pi-bolt.ts";

describe("piBoltVersionLine", () => {
	it("names Pi-Bolt and its version first, then the Pi it is built from", () => {
		expect(piBoltVersionLine({ version: "1.5.0", variant: "arm64", jit: false }, "1.10.0", "darwin")).toBe(
			"Pi-Bolt 1.5.0 (Pi 1.10.0), darwin-arm64, JIT off",
		);
	});

	it("says when the JIT is on", () => {
		expect(piBoltVersionLine({ version: "1.5.0", variant: "x64-jit", jit: true }, "1.10.0", "linux")).toBe(
			"Pi-Bolt 1.5.0 (Pi 1.10.0), linux-x64-jit, JIT on",
		);
	});

	it("starts the way the release checks and installers match it", () => {
		const line = piBoltVersionLine({ version: "1.5.0", variant: "x64", jit: false }, "1.10.0", "win32");
		expect(line).toMatch(/^Pi-Bolt 1\.5\.0 /);
		expect(/^Pi-Bolt \S+ \((Pi [^)]+)\)(.*)$/.exec(line)?.slice(1).join("")).toBe("Pi 1.10.0, win32-x64, JIT off");
	});
});
