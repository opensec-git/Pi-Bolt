import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { handlePackageCommand } from "../src/package-manager-cli.ts";
import type * as PiBolt from "../src/pi-bolt.ts";
import { piBoltInstallMethod, piBoltJitSwitchCommand, piBoltUpdateCommand } from "../src/pi-bolt.ts";
import { runPiBoltCompile } from "../src/pi-bolt-compile.ts";
import type * as VersionCheck from "../src/utils/version-check.ts";

// A Pi-Bolt build (scripts/build-pi.sh defines PIBOLT_BUILD); the tests run as Pi otherwise. (vi.mock runs before the imports.)
vi.mock("../src/pi-bolt.ts", async (importOriginal) => ({
	...(await importOriginal<typeof PiBolt>()),
	PIBOLT: { version: "1.0.0", variant: "x64", jit: false },
}));
// A newer release, without going online.
vi.mock("../src/utils/version-check.ts", async (importOriginal) => ({
	...(await importOriginal<typeof VersionCheck>()),
	getLatestPiRelease: async () => ({ version: "1.0.1" }),
}));

const STORE = "/nix/store/0c1f3h5k7m9p1r3v5x7z9b1d3f5h7k9m-pi-bolt-1.0.0/libexec/pi-bolt";
const realExecPath = process.execPath;
let dir: string;

function runningFrom(execPath: string): void {
	Object.defineProperty(process, "execPath", { value: execPath, configurable: true });
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pibolt-nix-"));
	vi.stubEnv("PIBOLT_NPM", "");
	vi.stubEnv(ENV_AGENT_DIR, join(dir, "agent"));
	runningFrom(`${STORE}/pi`);
});

afterEach(() => {
	runningFrom(realExecPath);
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	process.exitCode = undefined;
	rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("a Pi-Bolt installed with Nix", () => {
	it("is told by where the executable is, in the Nix store", () => {
		expect(piBoltInstallMethod()).toBe("nix");
		expect(piBoltUpdateCommand()).toBe("nix profile upgrade Pi-Bolt");
		expect(piBoltJitSwitchCommand()).toBe(
			"nix profile remove Pi-Bolt && nix profile install github:opensec-git/Pi-Bolt#jit",
		);
		runningFrom("/home/me/nix/store/pi-bolt-linux-x64/pi");
		expect(piBoltInstallMethod()).toBe("installer");
	});

	it("update says to update it with Nix, and does not run the installer", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await handlePackageCommand(["update", "--self"])).toBe(true);
		const output = log.mock.calls.flat().join("\n");
		expect(output).toContain("This Pi-Bolt was installed with Nix");
		expect(output).toContain("nix profile upgrade Pi-Bolt");
		expect(output).toContain("update its flake input and rebuild");
		expect(output).not.toContain("Updating Pi-Bolt");
		expect(process.exitCode).toBe(1);
	});

	it("update --rollback says to go back with nix profile", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await handlePackageCommand(["update", "--rollback"])).toBe(true);
		expect(process.exitCode).toBe(1);
		expect(error.mock.calls.flat().join("\n")).toContain("nix profile rollback");
	});

	it("compile refuses, naming nix", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const installAgain = vi.fn(async () => true);
		expect(await runPiBoltCompile([], installAgain)).toBe(1);
		expect(error.mock.calls.flat().join("\n")).toContain(
			"this Pi-Bolt was installed with Nix, whose folder nix owns",
		);
		expect(installAgain).not.toHaveBeenCalled();
	});
});
