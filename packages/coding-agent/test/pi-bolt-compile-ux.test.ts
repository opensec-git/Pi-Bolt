// `pi-bolt compile` offline from its cache, what it says while it works, what it cleans up, and what an extension compiled in
// is fingerprinted by (pi-bolt-compile.ts, core/extensions/compiled.ts).
import { spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { compiledExtensionFor, extensionFingerprint, setCompiledExtensions } from "../src/core/extensions/compiled.ts";
import { forBuildWithoutJit, planPlugins, writePluginFolder } from "../src/gen-plugin-manifest.mjs";
import {
	bundledFiles,
	cacheUnpackedRuntime,
	checkOutFolder,
	compileLogPath,
	download,
	extensionFiles,
	install,
	projectExtensionLines,
	publishTo,
	releaseArchives,
	removeOldLog,
	removeStaleWorkFolders,
	runBuild,
	sourceOf,
} from "../src/pi-bolt-compile.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pibolt-compile-ux-"));
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	rmSync(dir, { recursive: true, force: true });
});

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

describe("pi-bolt compile works offline once the release's files are cached (#6, #8)", () => {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const key = publicKey.export({ type: "spki", format: "pem" }).toString();
	const runtime = Buffer.from("the runtime");
	const kit = Buffer.from("the kit");
	const sums = Buffer.from(
		`# pi-bolt 0.9.0\n${sha256(runtime)}  pi-bolt-runtime-linux-x64.tar.gz\n${sha256(kit)}  pi-bolt-kit-linux-x64.tar.gz\n`,
	);
	const base = "https://example.invalid/download/bolt-v0.9.0";

	let served: Map<string, Buffer>;
	let requested: string[];
	beforeEach(() => {
		served = new Map([
			[`${base}/SHA256SUMS`, sums],
			[`${base}/SHA256SUMS.sig`, sign(null, sums, privateKey)],
			[`${base}/pi-bolt-runtime-linux-x64.tar.gz`, runtime],
			[`${base}/pi-bolt-kit-linux-x64.tar.gz`, kit],
		]);
		requested = [];
		vi.stubGlobal("fetch", async (input: string | URL) => {
			const url = String(input);
			requested.push(url);
			const body = served.get(url);
			return body ? new Response(new Uint8Array(body)) : new Response("not found", { status: 404 });
		});
	});

	test("the first compile downloads, the next needs no network", async () => {
		const cache = join(dir, "cache");
		const first = await releaseArchives(base, "0.9.0", "linux-x64", cache, key);
		expect(readFileSync(first.runtime)).toEqual(runtime);
		expect(readFileSync(first.kit)).toEqual(kit);
		expect(readdirSync(cache).sort()).toEqual(
			[
				`${sha256(kit).slice(0, 16)}-pi-bolt-kit-linux-x64.tar.gz`,
				`${sha256(runtime).slice(0, 16)}-pi-bolt-runtime-linux-x64.tar.gz`,
				"SHA256SUMS",
				"SHA256SUMS.sig",
			].sort(),
		);

		vi.stubGlobal("fetch", async () => {
			throw new Error("offline");
		});
		expect(await releaseArchives(base, "0.9.0", "linux-x64", cache, key)).toEqual(first);
	});

	test("the cache is checked as a download is: a changed archive is downloaded again, changed checksums are refused", async () => {
		const cache = join(dir, "cache");
		const first = await releaseArchives(base, "0.9.0", "linux-x64", cache, key);
		writeFileSync(first.kit, "tampered");
		requested = [];
		await releaseArchives(base, "0.9.0", "linux-x64", cache, key);
		expect(requested).toEqual([`${base}/pi-bolt-kit-linux-x64.tar.gz`]);
		expect(readFileSync(first.kit)).toEqual(kit);

		// Checksums changed in the cache no longer verify: they are fetched again, and the release's own are what count.
		writeFileSync(join(cache, "SHA256SUMS"), sums.toString().replace(sha256(kit), "0".repeat(64)));
		requested = [];
		await releaseArchives(base, "0.9.0", "linux-x64", cache, key);
		expect(requested).toEqual([`${base}/SHA256SUMS`, `${base}/SHA256SUMS.sig`]);
		expect(readFileSync(join(cache, "SHA256SUMS"))).toEqual(sums);
	});

	test("what another compile is still writing into the cache stays, and what one that ended left goes", async () => {
		const cache = join(dir, "cache");
		const first = await releaseArchives(base, "0.9.0", "linux-x64", cache, key);
		const ended = spawnSync(process.execPath, ["-e", ""]).pid;
		const active = `${first.runtime}.unpacked.tmp-${process.ppid}`;
		const partial = `${first.kit}.part-${process.ppid}`;
		const left = `${first.runtime}.unpacked.tmp-${ended}`;
		mkdirSync(active);
		mkdirSync(left);
		writeFileSync(partial, "half");
		await releaseArchives(base, "0.9.0", "linux-x64", cache, key);
		expect([active, partial, left].map((path) => existsSync(path))).toEqual([true, true, false]);
	});

	test("another release's files go, and what is not a release's stays: the installation may be in a folder the user shares", async () => {
		const cache = join(dir, "cache");
		const old = join(cache, "0123456789abcdef-pi-bolt-runtime-linux-x64.tar.gz");
		mkdirSync(join(cache, "other-tool"), { recursive: true });
		mkdirSync(`${old}.unpacked`);
		for (const file of [old, join(cache, "other-tool", "index"), join(cache, "notes")]) writeFileSync(file, "x");
		await releaseArchives(base, "0.9.0", "linux-x64", cache, key);
		expect([old, `${old}.unpacked`].map((path) => existsSync(path))).toEqual([false, false]);
		expect(["other-tool/index", "notes"].map((name) => existsSync(join(cache, name)))).toEqual([true, true]);
	});

	test("the runtime another compile unpacked first is the one that stays", () => {
		const unpacked = (name: string, ready: boolean) => {
			mkdirSync(join(dir, name));
			writeFileSync(join(dir, name, "bun"), name);
			if (ready) writeFileSync(join(dir, name, ".ready"), "1\n");
			return join(dir, name);
		};
		const cached = join(dir, "cached");
		unpacked("cached", false);
		cacheUnpackedRuntime(unpacked("one", true), cached);
		expect(readFileSync(join(cached, "bun"), "utf8")).toBe("one");
		cacheUnpackedRuntime(unpacked("two", true), cached);
		expect(readFileSync(join(cached, "bun"), "utf8")).toBe("one");
		expect(readdirSync(dir)).toEqual(["cached"]);
	});

	test("another version's cached checksums are not this one's", async () => {
		const cache = join(dir, "cache");
		await releaseArchives(base, "0.9.0", "linux-x64", cache, key);
		// (A 404, which is not tried again: the checksums are asked for, not taken from the cache.)
		vi.stubGlobal("fetch", async () => new Response("not found", { status: 404 }));
		await expect(releaseArchives(base, "0.9.1", "linux-x64", cache, key)).rejects.toThrow(
			`could not download ${base}/SHA256SUMS: the server answered 404`,
		);
	});

	test("a download that does not match the signed checksum is refused", async () => {
		served.set(`${base}/pi-bolt-kit-linux-x64.tar.gz`, Buffer.from("something else"));
		await expect(releaseArchives(base, "0.9.0", "linux-x64", join(dir, "cache"), key)).rejects.toThrow(
			"checksum mismatch",
		);
	});
});

describe("a download that fails says what it tried, and gives up instead of hanging (#6)", () => {
	test("the URL, why, and what to do", async () => {
		vi.stubGlobal("fetch", async () => {
			throw Object.assign(new TypeError("fetch failed"), { cause: new Error("connect ECONNREFUSED 127.0.0.1:9") });
		});
		await expect(download("http://127.0.0.1:9/SHA256SUMS", { retryDelayMs: 0 })).rejects.toThrow(
			/could not download http:\/\/127\.0\.0\.1:9\/SHA256SUMS: fetch failed: connect ECONNREFUSED.*\n.*--kit and --runtime/,
		);
		vi.stubGlobal("fetch", async () => new Response("gone", { status: 404 }));
		await expect(download("https://example.invalid/x")).rejects.toThrow(
			"could not download https://example.invalid/x: the server answered 404",
		);
	});

	test("nothing received for the idle time: given up", async () => {
		vi.stubGlobal(
			"fetch",
			(_url: string, init: { signal: AbortSignal }) =>
				new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))),
		);
		await expect(download("http://10.255.255.1/x", { idleSeconds: 0.05, retryDelayMs: 0 })).rejects.toThrow(
			"could not download http://10.255.255.1/x: nothing came for 0.05 s",
		);
	});

	test("the size is said before the body comes", async () => {
		vi.stubGlobal("fetch", async () => new Response(new Uint8Array(3), { headers: { "content-length": "3" } }));
		const sizes: Array<number | undefined> = [];
		expect((await download("https://example.invalid/x", { onSize: (bytes) => sizes.push(bytes) })).length).toBe(3);
		expect(sizes).toEqual([3]);
	});
});

describe("the build: its lines as they come, and a stop signal (#7, #12)", () => {
	test("each line is given as it comes, and all of it is kept", async () => {
		const lines: string[] = [];
		const result = await runBuild("sh", ["-c", "echo one; echo AOT: two >&2; printf three"], {}, (line) =>
			lines.push(line),
		);
		expect(result.status).toBe(0);
		expect(result.interrupted).toBeUndefined();
		expect(lines.sort()).toEqual(["AOT: two", "one"]);
		expect(result.output).toContain("three");
	});

	test("a build stopped by Ctrl-C is interrupted, not failed", async () => {
		const result = await runBuild("sh", ["-c", "kill -INT $$; sleep 5"], {});
		expect(result.interrupted).toBe("SIGINT");
	});

	test("SIGTERM to this process is passed on to the build, which this process waits for", async () => {
		const handlers = process.listenerCount("SIGTERM");
		const running = runBuild("sh", ["-c", "sleep 5"], {});
		expect(process.listenerCount("SIGTERM")).toBe(handlers + 1);
		await new Promise((done) => setTimeout(done, 50));
		process.emit("SIGTERM");
		expect((await running).interrupted).toBe("SIGTERM");
		expect(process.listenerCount("SIGTERM")).toBe(handlers);
	});
});

describe("pi-bolt compile cleans up after itself (#11)", () => {
	test("work folders of a process that no longer runs go; one in use, and other folders, stay", async () => {
		const gone = spawn("true");
		await new Promise((done) => gone.on("close", done));
		const folder = (name: string, pid?: number) => {
			mkdirSync(join(dir, name, "kit"), { recursive: true });
			if (pid !== undefined) writeFileSync(join(dir, name, "pid"), `${pid}\n`);
			return join(dir, name);
		};
		const killed = folder(".compile-Ab12Cd", gone.pid);
		folder(".compile-InUse1", process.pid);
		// (Pi-Bolt 1.0.4's name no process: by age, and only in an installation's folder.)
		const old = folder(".compile-Old123");
		utimesSync(old, 1_000_000, 1_000_000);
		folder(".compile-New123");
		folder(".compile-not-a-work-folder");

		expect(removeStaleWorkFolders(dir, false)).toEqual([killed]);
		expect(removeStaleWorkFolders(dir, true)).toEqual([old]);
		expect(readdirSync(dir).sort()).toEqual([".compile-InUse1", ".compile-New123", ".compile-not-a-work-folder"]);
	});

	test("a successful compile removes the old compile.log: in the installation always, beside --out only its own", () => {
		const log = join(dir, "compile.log");
		writeFileSync(log, "an old failure\n");
		removeOldLog(log, false);
		expect(existsSync(log)).toBe(true);
		removeOldLog(log, true);
		expect(existsSync(log)).toBe(false);
		writeFileSync(log, "# pi-bolt compile: all of what the compiler printed, 2026-10-27T00:00:00.000Z\nerror\n");
		removeOldLog(log, false);
		expect(existsSync(log)).toBe(false);
		removeOldLog(log, true);
	});

	test("with --out, the log is named after the output folder: two builds into one folder have their own", () => {
		expect(compileLogPath("/install", undefined)).toBe("/install/compile.log");
		expect(compileLogPath("/work", "/work/one")).toBe("/work/one.compile.log");
		expect(compileLogPath("/work", "/work/two/")).toBe("/work/two.compile.log");
	});

	test("with --out, a file that is no log of this command keeps its name, and the log gets a number", () => {
		const out = join(dir, "one");
		const log = join(dir, "one.compile.log");
		writeFileSync(log, "another program's log\n");
		expect(compileLogPath(dir, out)).toBe(join(dir, "one.compile.2.log"));
		mkdirSync(join(dir, "one.compile.2.log"));
		expect(compileLogPath(dir, out)).toBe(join(dir, "one.compile.3.log"));
		// (Its own from before is written again, and removed once a compile succeeds.)
		const own = "# pi-bolt compile: all of what the compiler printed, 2026-10-27T00:00:00.000Z\nerror\n";
		writeFileSync(join(dir, "one.compile.3.log"), own);
		expect(compileLogPath(dir, out)).toBe(join(dir, "one.compile.3.log"));
		writeFileSync(log, own);
		expect(compileLogPath(dir, out)).toBe(log);
	});

	test("the installer's uninstall removes compile.log and the work folders too", () => {
		const install = join(dir, "install");
		mkdirSync(join(install, "pi-bolt-linux-x64"), { recursive: true });
		mkdirSync(join(install, ".compile-Ab12Cd", "kit"), { recursive: true });
		mkdirSync(join(install, "cache"));
		// (What the installer knows its own files by: those of these names that are someone else's stay.)
		const files = {
			"compile.json": '{ "extensions": [] }',
			"compile.log": "# pi-bolt compile: all of what the compiler printed, 2026-10-27T00:00:00.000Z\nerror\n",
			channel: "beta\n",
			"auto-update.json": "",
			"auto-update.log": "",
		};
		for (const [file, text] of Object.entries(files)) writeFileSync(join(install, file), text);
		mkdirSync(join(install, "auto-update.lock"));
		const installer = readFileSync(resolve(__dirname, "../../../install.sh"), "utf8");
		const uninstall = /^uninstall\(\) \{\n[\s\S]*?\n\}\n/m.exec(installer)?.[0];
		expect(uninstall).toBeDefined();
		const result = spawnSync("sh", ["-c", `${uninstall}\nuninstall`], {
			env: { ...process.env, INSTALL: install, BIN_DIR: join(dir, "bin") },
			encoding: "utf8",
		});
		expect(result.status, result.stderr).toBe(0);
		expect(existsSync(install)).toBe(false);
	});
});

describe("pi-bolt compile --out replaces only an earlier build", () => {
	const build = (folder: string, version: string) => {
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "pi"), version);
		writeFileSync(
			join(folder, "pi-bolt.txt"),
			`Pi-Bolt ${version} (Pi 1.0.0), linux-x64, JIT off, built 2026-01-01\n`,
		);
		return folder;
	};

	test("a new folder, an empty one and an earlier build take the build", () => {
		const out = join(dir, "out");
		publishTo(build(join(dir, "first"), "1.0.0"), out);
		expect(readFileSync(join(out, "pi"), "utf8")).toBe("1.0.0");
		publishTo(build(join(dir, "second"), "1.0.1"), out);
		expect(readFileSync(join(out, "pi"), "utf8")).toBe("1.0.1");
		mkdirSync(join(dir, "empty"));
		publishTo(build(join(dir, "third"), "1.0.2"), join(dir, "empty"));
		expect(readdirSync(dir).sort()).toEqual(["empty", "out"]);
	});

	test("a folder with anything else, and a file, are refused and left as they are", () => {
		const out = join(dir, "project");
		mkdirSync(out);
		writeFileSync(join(out, "notes.txt"), "mine");
		const stage = build(join(dir, "stage"), "1.0.0");
		expect(() => publishTo(stage, out)).toThrow("is not empty and holds no earlier build");
		expect(() => checkOutFolder(join(out, "notes.txt"))).toThrow("is a file");
		// (A file of that name alone is no build.)
		writeFileSync(join(out, "pi-bolt.txt"), "what I think of Pi-Bolt");
		writeFileSync(join(out, "pi"), "3.14");
		expect(() => checkOutFolder(out)).toThrow("is not empty and holds no earlier build");
		expect(readFileSync(join(out, "notes.txt"), "utf8")).toBe("mine");
	});

	test("the earlier build stays when the new one cannot be put there", () => {
		const out = build(join(dir, "out"), "1.0.0");
		expect(() => publishTo(join(dir, "no-stage"), out)).toThrow();
		expect(readFileSync(join(out, "pi"), "utf8")).toBe("1.0.0");
		expect(readdirSync(dir)).toEqual(["out"]);
	});
});

describe("pi-bolt compile in place", () => {
	const build = (folder: string, version: string) => {
		mkdirSync(folder);
		writeFileSync(join(folder, "pi"), version);
		return folder;
	};

	test("keeps the build it replaces as .previous", () => {
		const current = build(join(dir, "pi-bolt"), "1.0.0");
		build(`${current}.previous`, "0.9.0");
		install(build(join(dir, "stage"), "1.0.1"), current);
		expect(readFileSync(join(current, "pi"), "utf8")).toBe("1.0.1");
		expect(readFileSync(join(`${current}.previous`, "pi"), "utf8")).toBe("1.0.0");
		expect(readdirSync(dir).sort()).toEqual(["pi-bolt", "pi-bolt.previous"]);
	});

	test("the build stays in place when the new one cannot be put there", () => {
		const current = build(join(dir, "pi-bolt"), "1.0.0");
		expect(() => install(join(dir, "no-stage"), current)).toThrow(/ENOENT.*no-stage/);
		expect(readFileSync(join(current, "pi"), "utf8")).toBe("1.0.0");
		expect(readdirSync(dir)).toEqual(["pi-bolt"]);
	});
});

describe("pi-bolt compile names the project's extensions it leaves out (#9)", () => {
	test("its .pi/extensions and those its settings name, each with why", () => {
		const project = join(dir, "project");
		mkdirSync(join(project, ".pi", "extensions", "folder-ext"), { recursive: true });
		writeFileSync(join(project, ".pi", "extensions", "file-ext.ts"), "export default () => {};\n");
		writeFileSync(join(project, ".pi", "extensions", "folder-ext", "index.ts"), "export default () => {};\n");
		writeFileSync(
			join(project, ".pi", "settings.json"),
			JSON.stringify({
				packages: ["npm:proj-pkg", { source: "git:github.com/a/b" }],
				extensions: ["-x.ts", "./y.ts"],
			}),
		);
		const why = "not compiled in: a project's extensions load from their files (docs/PLUGINS.md#pi-bolt-compile)";
		expect(projectExtensionLines(project, join(dir, "agent")).sort()).toEqual(
			[
				`.pi/extensions/file-ext.ts (project): ${why}`,
				`.pi/extensions/folder-ext/index.ts (project): ${why}`,
				`./y.ts (project .pi/settings.json extensions): ${why}`,
				`npm:proj-pkg (project .pi/settings.json packages): ${why}`,
				`git:github.com/a/b (project .pi/settings.json packages): ${why}`,
			].sort(),
		);
		expect(projectExtensionLines(join(dir, "nothing-here"), join(dir, "agent"))).toEqual([]);
		// (The agent directory is not a project.)
		expect(projectExtensionLines(project, join(project, ".pi"))).toEqual([]);
	});
});

describe("an extension compiled in is fingerprinted by the files it was compiled from (loader parity #10)", () => {
	function at(path: string, text: string, seconds: number): string {
		mkdirSync(resolve(path, ".."), { recursive: true });
		writeFileSync(path, text);
		utimesSync(path, seconds, seconds);
		return path;
	}

	test("state written into its folder is no change; an edit to any module it was compiled from is", () => {
		const root = join(dir, "node_modules", "pkg");
		const entry = at(join(root, "index.js"), 'export { v } from "./helper.js";\n', 1_000_000);
		const helper = at(join(root, "helper.js"), 'export const v = "v1";\n', 1_000_000);
		const dependency = at(join(dir, "node_modules", "dep", "index.js"), "export const d = 1;\n", 1_000_000);
		const source = { entry, scope: "package" as const, root, files: [dependency, entry, helper] };
		const before = extensionFingerprint(source);

		at(join(root, "state.json"), "{}", 2_000_000);
		expect(extensionFingerprint(source)).toBe(before);
		at(helper, 'export const v = "v2";\n', 2_000_000);
		expect(extensionFingerprint(source)).not.toBe(before);
		at(helper, 'export const v = "v1";\n', 1_000_000);
		expect(extensionFingerprint(source)).toBe(before);
		at(dependency, "export const d = 2;\n", 2_000_000);
		expect(extensionFingerprint(source)).not.toBe(before);
		rmSync(helper);
		expect(extensionFingerprint(source)).toBeUndefined();
	});

	test("a same-size edit within one millisecond invalidates a verified module", (context) => {
		const entry = at(join(dir, "index.js"), "export default 1;", 1_000_000.0001);
		const before = statSync(entry).mtimeMs;
		const source = { name: "ext", entry, root: dir, scope: "file" as const, files: [entry] };
		const fingerprint = extensionFingerprint(source)!;
		try {
			setCompiledExtensions([{ ...source, fingerprint, factory: () => {} }]);
			expect(compiledExtensionFor(entry)).toHaveProperty("factory");
			at(entry, "export default 2;", 1_000_000.0009);
			if (statSync(entry).mtimeMs === before) return context.skip();
			expect(compiledExtensionFor(entry)).toHaveProperty("changed");
		} finally {
			setCompiledExtensions([]);
		}
	});

	test("the files each extension reaches in the bundler's graph, as installed; Pi's modules are not its own", () => {
		const src = "/kit/agent/.pibolt-plugins/src";
		const plan = {
			manifest: `${src}/plugins.ts`,
			plugins: [
				{
					name: "a",
					entry: "/agent/extensions/a.ts",
					origin: "global",
					stageDir: "global",
					importPath: "./global/a.ts",
					aliases: [],
				},
				{
					name: "pkg",
					entry: "/agent/npm/node_modules/pkg/index.ts",
					origin: "package",
					stageDir: "package-pkg",
					importPath: "./package-pkg/index.ts",
					aliases: [],
				},
			],
			roots: [
				{ stageDir: "global", root: "/agent/extensions", origin: "global" },
				{ stageDir: "package-pkg", root: "/agent/npm/node_modules/pkg", origin: "package" },
			],
			dependencies: [{ name: "dep", from: "/agent/npm/node_modules/dep" }],
		};
		const inputs = {
			".pibolt-plugins/src/plugins.ts": [
				".pibolt-plugins/src/global/a.ts",
				".pibolt-plugins/src/package-pkg/index.ts",
			],
			".pibolt-plugins/src/global/a.ts": [".pibolt-plugins/src/global/shared/util.ts", "src/core/pi-module.ts"],
			".pibolt-plugins/src/global/shared/util.ts": [],
			".pibolt-plugins/src/package-pkg/index.ts": [
				".pibolt-plugins/src/package-pkg/lib/helper.ts",
				".pibolt-plugins/src/node_modules/dep/index.js",
			],
			".pibolt-plugins/src/package-pkg/lib/helper.ts": [".pibolt-plugins/src/global/a.ts"],
			".pibolt-plugins/src/node_modules/dep/index.js": [],
			"src/core/pi-module.ts": [],
		};
		const files = bundledFiles(inputs, "/kit/agent", src, plan);
		expect(files.get("a")).toEqual(["/agent/extensions/a.ts", "/agent/extensions/shared/util.ts"]);
		expect(files.get("pkg")).toEqual([
			"/agent/extensions/a.ts",
			"/agent/extensions/shared/util.ts",
			"/agent/npm/node_modules/dep/index.js",
			"/agent/npm/node_modules/pkg/index.ts",
			"/agent/npm/node_modules/pkg/lib/helper.ts",
		]);
	});

	test("with the bundler: an extension's files are its modules and its dependencies', not the rest of its folder", (context) => {
		if (spawnSync("bun", ["--version"]).status !== 0) return context.skip();
		const installed = join(dir, "installed");
		at(
			join(installed, "ext", "index.ts"),
			'import { d } from "dep";\nimport { h } from "./helper.ts";\nexport default () => d + h;\n',
			1,
		);
		at(join(installed, "ext", "helper.ts"), "export const h = 1;\n", 1);
		at(join(installed, "ext", "state.json"), "{}\n", 1);
		// (Its package.json chooses modules too: an `imports` mapping changed is a change of its code.)
		at(join(installed, "ext", "package.json"), '{"imports":{"#impl":"./helper.ts"}}\n', 1);
		at(join(installed, "node_modules", "dep", "package.json"), '{"name":"dep","main":"index.js"}\n', 1);
		at(join(installed, "node_modules", "dep", "index.js"), "export const d = 1;\n", 1);
		// The copies, as the generator makes them.
		const agent = join(dir, "kit-agent");
		const src = join(agent, ".pibolt-plugins", "src");
		at(join(src, "global", "ext", "index.ts"), readFileSync(join(installed, "ext", "index.ts"), "utf8"), 1);
		at(join(src, "global", "ext", "helper.ts"), "export const h = 1;\n", 1);
		at(join(src, "node_modules", "dep", "package.json"), '{"name":"dep","main":"index.js"}\n', 1);
		at(join(src, "node_modules", "dep", "index.js"), "export const d = 1;\n", 1);
		const manifest = at(
			join(src, "plugins.ts"),
			'export default [(await import("./global/ext/index.ts")).default];\n',
			1,
		);
		const plan = {
			manifest,
			plugins: [
				{
					name: "ext",
					entry: join(installed, "ext", "index.ts"),
					origin: "global",
					stageDir: "global",
					importPath: "./global/ext/index.ts",
					aliases: [],
				},
			],
			roots: [{ stageDir: "global", root: installed, origin: "global" }],
			dependencies: [{ name: "dep", from: join(installed, "node_modules", "dep") }],
		};
		const work = mkdtempSync(join(tmpdir(), "pibolt-inputs-"));
		try {
			const real = (path: string) => spawnSync("realpath", [path], { encoding: "utf8" }).stdout.trim();
			expect(extensionFiles("bun", plan, agent, work).get("ext")).toEqual(
				[
					real(join(installed, "ext", "helper.ts")),
					real(join(installed, "ext", "index.ts")),
					real(join(installed, "ext", "package.json")),
					real(join(installed, "node_modules", "dep", "index.js")),
					real(join(installed, "node_modules", "dep", "package.json")),
				].sort(),
			);
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	});

	test("with the bundler: a module only the copies have, as the stand-in for a package that needs the JIT, is not one of its files", (context) => {
		if (spawnSync("bun", ["--version"]).status !== 0) return context.skip();
		const agentDir = join(dir, "agent-dir");
		const extension = join(agentDir, "extensions", "search");
		const dep = join(extension, "node_modules", "@ff-labs", "fff-bun");
		at(
			join(extension, "index.ts"),
			'export default async () => { try { await import("@ff-labs/fff-bun"); } catch {} };\n',
			1,
		);
		at(join(dep, "package.json"), '{"name":"@ff-labs/fff-bun","type":"module","main":"dist/index.js"}\n', 1);
		at(join(dep, "dist", "index.js"), "export default 1;\n", 1);
		// (An entry the bundler cannot name is imported through a copy under another name.)
		if (process.platform !== "win32") {
			at(join(agentDir, "extensions", 'quo"ted.ts'), "export default () => {};\n", 1);
		}
		const agent = join(dir, "kit-agent");
		const out = join(agent, ".pibolt-plugins", "src");
		const plan = planPlugins({ agentDir });
		const manifest = writePluginFolder(plan, out);
		forBuildWithoutJit(out);
		const files = extensionFiles("bun", { ...plan, manifest }, agent, dir);
		expect(files.size).toBe(plan.plugins.length);
		for (const plugin of plan.plugins) {
			const entry = realpathSync(plugin.entry);
			const paths = files.get(plugin.name)!;
			expect(
				extensionFingerprint({ entry, scope: "file", root: extension, files: [entry, ...paths] }),
			).toBeDefined();
			// The package's own package.json is one: an update of the package is a change.
			if (plugin.name === "search") expect(paths).toContain(realpathSync(join(dep, "package.json")));
		}
	});

	test("with the bundler: an extension with a module removed while it was compiled loads from its files, once it is back too", (context) => {
		if (spawnSync("bun", ["--version"]).status !== 0) return context.skip();
		const agentDir = join(dir, "agent-dir");
		const extension = join(agentDir, "extensions", "work");
		const entry = at(
			join(extension, "index.ts"),
			'import value from "./helper.ts";\nexport default () => value;\n',
			1,
		);
		const helper = at(join(extension, "helper.ts"), "export default 1;\n", 1);
		const agent = join(dir, "kit-agent");
		const plan = planPlugins({ agentDir });
		const manifest = writePluginFolder(plan, join(agent, ".pibolt-plugins", "src"));
		rmSync(helper);
		const files = extensionFiles("bun", { ...plan, manifest }, agent, dir).get("work")!;
		expect(files.map((file) => basename(file)).sort()).toEqual(["helper.ts", "index.ts"]);
		const source = sourceOf(plan.plugins[0], plan.roots, new Map(), files, Number.POSITIVE_INFINITY);
		at(helper, "export default 2;\n", 1);
		try {
			setCompiledExtensions([{ ...source, factory: () => {} }]);
			expect(compiledExtensionFor(entry)).toHaveProperty("changed");
		} finally {
			setCompiledExtensions([]);
		}
	});

	test("with the bundler: an extension whose dependency is a link that leads to another folder since has changed", (context) => {
		if (spawnSync("bun", ["--version"]).status !== 0) return context.skip();
		const store = join(dir, "store");
		for (const version of ["1.0.0", "2.0.0"]) {
			at(join(store, version, "package.json"), `{"name":"lib","version":"${version}","main":"index.js"}\n`, 1);
			at(
				join(store, version, "index.js"),
				`export const from = "version ${version}, ${version}";\n`,
				version === "1.0.0" ? 1 : 2,
			);
		}
		const link = (path: string, version: string) => {
			rmSync(path, { recursive: true, force: true });
			mkdirSync(dirname(path), { recursive: true });
			symlinkSync(join(store, version), path, "junction");
		};
		const agentDir = join(dir, "agent-dir");
		const code = 'import { from } from "lib";\nexport default () => from;\n';
		// One has the link in its own folder, which is copied with it; a package of a workspace has it above its folder.
		at(
			join(agentDir, "extensions", "own", "index.ts"),
			`${code}export { from as local } from "./local/index.js";\n`,
			1,
		);
		const own = join(agentDir, "extensions", "own", "node_modules", "lib");
		const local = join(agentDir, "extensions", "own", "local");
		const root = join(dir, "workspace", "packages", "shared");
		const entry = at(join(root, "index.ts"), code, 1);
		at(join(root, "package.json"), '{"name":"shared","dependencies":{"lib":"*"}}\n', 1);
		const shared = join(dir, "workspace", "node_modules", "lib");
		link(own, "1.0.0");
		link(local, "1.0.0");
		link(shared, "1.0.0");

		const agent = join(dir, "kit-agent");
		const plan = planPlugins({ agentDir, packages: [{ source: root, root, entries: [entry] }] });
		const manifest = writePluginFolder(plan, join(agent, ".pibolt-plugins", "src"));
		const files = extensionFiles("bun", { ...plan, manifest }, agent, dir);
		const fingerprints = () =>
			plan.plugins.map((plugin) =>
				extensionFingerprint({ entry: plugin.entry, scope: "file", root: dir, files: files.get(plugin.name)! }),
			);
		expect(plan.plugins.map((plugin) => plugin.name)).toEqual(["own", "shared"]);
		const [ownBefore, sharedBefore] = fingerprints();
		link(local, "2.0.0");
		expect(fingerprints()[0]).not.toBe(ownBefore);
		link(local, "1.0.0");
		link(own, "2.0.0");
		expect(fingerprints()[0]).not.toBe(ownBefore);
		expect(fingerprints()[1]).toBe(sharedBefore);
		link(shared, "2.0.0");
		expect(fingerprints()[1]).not.toBe(sharedBefore);
		link(own, "1.0.0");
		link(shared, "1.0.0");
		expect(fingerprints()).toEqual([ownBefore, sharedBefore]);
	});
});
