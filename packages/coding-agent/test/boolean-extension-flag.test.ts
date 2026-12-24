// A boolean flag of an extension takes no word after it, and has the value that is given with it.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";

const cliPath = resolve(__dirname, "../src/cli.ts");
// --import takes a module specifier, not a filesystem path.
const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../src/experimental/source-resolver.ts")).href;
const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const EXTENSION = `export default function (pi) {
	pi.registerFlag("plan", { type: "boolean", default: false });
	for (const name of ["first", "last"]) {
		pi.registerCommand(name, { handler: async () => console.error("ran " + name + " " + pi.getFlag("plan")) });
	}
}
`;

/** The commands Pi ran, each with the flag's value, for these arguments in print mode. */
function run(args: string[]): string[] {
	const root = mkdtempSync(join(tmpdir(), "pi-boolean-flag-"));
	tempDirs.push(root);
	const agentDir = join(root, "agent");
	mkdirSync(agentDir);
	const extension = join(root, "plan.ts");
	writeFileSync(extension, EXTENSION);
	const provider = {
		baseUrl: "http://127.0.0.1:9/v1",
		api: "openai-completions",
		apiKey: "test",
		models: [{ id: "fake-model" }],
	};
	writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fake: provider } }));
	const child = spawnSync(
		process.execPath,
		["--import", sourceResolverUrl, cliPath, "--no-session", "-ne", "-e", extension, "--print", ...args],
		{ cwd: root, env: { ...process.env, [ENV_AGENT_DIR]: agentDir, PI_OFFLINE: "1" }, input: "", encoding: "utf8" },
	);
	expect(child.status, child.stderr).toBe(0);
	return child.stderr.split("\n").filter((line) => line.startsWith("ran "));
}

describe("a boolean extension flag", () => {
	it("leaves the message after it", () => {
		expect(run(["--plan", "/first", "/last"])).toEqual(["ran first true", "ran last true"]);
	});

	it("is off when it is given as false", () => {
		expect(run(["--plan=false", "/first"])).toEqual(["ran first false"]);
	});
});
