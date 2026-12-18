import { describe, expect, it } from "vitest";
import { piBoltVersionLine } from "../src/pi-bolt.ts";

describe("piBoltVersionLine", () => {
	it("names Pi-Bolt and its version first, then the Pi it is built from", () => {
		expect(piBoltVersionLine({ version: "1.5.0", variant: "arm64", jit: false }, "1.10.0", "darwin")).toBe(
			"Pi-Bolt 1.5.0, Pi 1.10.0, darwin-arm64, JIT off",
		);
	});

	it("says when the JIT is on", () => {
		expect(piBoltVersionLine({ version: "1.5.0", variant: "x64-jit", jit: true }, "1.10.0", "linux")).toBe(
			"Pi-Bolt 1.5.0, Pi 1.10.0, linux-x64-jit, JIT on",
		);
	});

	it('keeps "Pi-Bolt <version>," that `pi-bolt update` and `pi-bolt compile` of every release check for', () => {
		const line = piBoltVersionLine({ version: "0.8.1", variant: "x64", jit: false }, "1.10.0", "win32");
		expect(line.includes("Pi-Bolt 0.8.1,")).toBe(true);
		expect(line.includes("Pi-Bolt 0.8.10,")).toBe(false);
		// The installers' closing line takes what follows "Pi-Bolt <version>, ".
		expect(/^Pi-Bolt \S+, (Pi .*)$/.exec(line)?.[1]).toBe("Pi 1.10.0, win32-x64, JIT off");
	});
});
