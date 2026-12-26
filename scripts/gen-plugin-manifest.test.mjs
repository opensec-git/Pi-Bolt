/**
 * Covers gen-plugin-manifest.mjs (packages/coding-agent/src/, run by scripts/gen-plugin-manifest.mjs), and in particular
 * the discovery rules it repeats from Pi.
 *
 * Those rules are Pi's: packages/coding-agent/src/core/extensions/loader.ts, `discoverExtensionsInDir` and
 * `resolveExtensionEntries`. The generator cannot import them, because they are private to Pi and this script belongs to
 * Pi-Bolt. `pi rules` below is therefore a case for every rule in Pi's own list, so that a change in Pi fails this test
 * instead of quietly shortening a manifest. A plugin missing from a manifest still loads at run time, so a short manifest
 * is invisible.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ignore from "ignore";
import {
	defaultAgentDir,
	expandPackageEntry,
	forBuildWithoutJit,
	ignoreRulesOf,
	namesPlugin,
	PI_MODULE_ALIASES,
	planPlugins,
	renderManifest,
	rewriteCopy,
	selectionProblem,
	withoutBunCondition,
	writePluginFolder,
} from "../packages/coding-agent/src/gen-plugin-manifest.mjs";

/** The generator's module (scripts/gen-plugin-manifest.mjs is its command), for scripts that import it. */
const GENERATOR_URL = new URL("../packages/coding-agent/src/gen-plugin-manifest.mjs", import.meta.url).href;

const temporary = [];
function scratch(prefix = "pibolt-plugins-") {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	temporary.push(dir);
	return dir;
}
after(() => {
	for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

/** An extension whose factory does nothing: discovery looks at where a file is, not at what is in it. */
const FACTORY = "export default () => {};\n";

function write(file, contents = FACTORY) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, contents);
}

/** An agent directory with a settings.json, as the generator reads it. */
function agent(settings = {}) {
	const dir = scratch();
	mkdirSync(join(dir, "extensions"), { recursive: true });
	writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
	return dir;
}

function installPackage(agentDir, name, manifest, files) {
	const dir = join(agentDir, "npm", "node_modules", ...name.split("/"));
	write(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", ...manifest }));
	for (const file of files) write(join(dir, file));
	return dir;
}

const names = (plan) => plan.plugins.map((plugin) => plugin.name);

describe("pi rules", () => {
	it("rule 1: a direct .ts or .js file in the folder", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "ban-sleep.ts"));
		write(join(agentDir, "extensions", "legacy.js"));
		write(join(agentDir, "extensions", "notes.md"), "# not an extension");

		assert.deepEqual(names(planPlugins({ agentDir })).sort(), ["ban-sleep", "legacy"]);
	});

	it("rule 2: a subfolder with an index, .ts before .js", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "reader", "index.ts"));
		write(join(agentDir, "extensions", "reader", "index.js"));

		const plan = planPlugins({ agentDir });
		assert.deepEqual(names(plan), ["reader"]);
		assert.ok(plan.plugins[0].entry.endsWith("index.ts"));
	});

	it("rule 3: a package.json with a pi.extensions list, which wins over an index", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "tools", "index.ts"));
		write(join(agentDir, "extensions", "tools", "src", "alpha.ts"));
		write(join(agentDir, "extensions", "tools", "src", "beta.ts"));
		write(
			join(agentDir, "extensions", "tools", "package.json"),
			JSON.stringify({ name: "tools", pi: { extensions: ["src/alpha.ts", "src/beta.ts"] } }),
		);

		assert.deepEqual(names(planPlugins({ agentDir })), ["tools-alpha", "tools-beta"]);
	});

	it("keeps the entries Pi enables from a manifest glob, without falling back to the index", () => {
		const agentDir = agent();
		const dir = join(agentDir, "extensions", "multi");
		const desired = join(dir, "src", "desired.ts");
		write(join(dir, "index.ts"));
		write(desired);
		write(join(dir, "src", "old.ts"));
		write(join(dir, "src", ".hidden.ts"));
		const declare = (...extensions) => write(join(dir, "package.json"), JSON.stringify({ pi: { extensions } }));
		const entries = (enabled) => planPlugins({ agentDir, enabled }).plugins.map((plugin) => plugin.entry);

		declare("./src/*.ts", "!./src/old.ts");
		assert.deepEqual(entries([desired]), [desired]);
		assert.deepEqual(entries(), [desired]);
		declare("./src", "!*.ts", "+src/desired.ts", "+src/old.ts", "-src/old.ts");
		assert.deepEqual(entries(), [desired]);
		declare("./src/*.js");
		assert.deepEqual(entries(), []);
		declare();
		assert.deepEqual(entries(), []);
		declare(".", "./src/desired.ts");
		assert.deepEqual(entries(), [desired]);
		declare("./src/desired.ts", "./src/*.ts", "!old.ts");
		assert.deepEqual(entries(), [desired]);

		// A nested manifest can select nothing. The outer literal then falls back to its own index.
		write(join(dir, "src", "package.json"), JSON.stringify({ pi: { extensions: ["*.ts", "!*.ts"] } }));
		declare("./src");
		const index = join(dir, "index.ts");
		assert.deepEqual(entries([index]), [index]);
	});

	it("uses Pi's file order and enabled paths when the kit generates a manifest with Bun", (context) => {
		if (spawnSync("bun", ["--version"]).status !== 0) return context.skip("no bun on PATH");
		const agentDir = agent();
		const pkg = join(agentDir, "extensions", "multi");
		const enabled = ["a.ts", "b.ts", "demo.ts", "x.ts", ".hidden.ts"].map((name) => join(pkg, "src", name));
		for (const path of enabled) write(path);
		// Pi's minimatch leaves explicit dot files out of !?hidden.ts. Bun's path.matchesGlob includes them.
		write(join(pkg, "package.json"), JSON.stringify({ pi: { extensions: ["src", "src/.hidden.ts", "!?hidden.ts"] } }));
		const enabledFile = join(agentDir, "enabled.json");
		write(enabledFile, JSON.stringify(enabled));
		for (const options of [["--enabled", enabledFile], []]) {
			const args = [fileURLToPath(GENERATOR_URL), "--agent-dir", agentDir, "--out", join(scratch(), "src"), ...options, "--json"];
			const generated = spawnSync("bun", args, { encoding: "utf8" });
			assert.equal(generated.status, 0, generated.stderr);
			assert.deepEqual(JSON.parse(generated.stdout).plugins.map((plugin) => plugin.entry), enabled);
		}
	});

	it("a declared entry that does not exist is ignored, and the folder falls back to its index", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "half", "index.ts"));
		write(
			join(agentDir, "extensions", "half", "package.json"),
			JSON.stringify({ name: "half", pi: { extensions: ["src/absent.ts"] } }),
		);

		assert.deepEqual(names(planPlugins({ agentDir })), ["half"]);
	});

	it("does not recurse past one level", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "deep", "nested", "index.ts"));

		assert.deepEqual(names(planPlugins({ agentDir })), []);
	});

	it("takes a symbolic link, as Pi does", () => {
		const agentDir = agent();
		const elsewhere = scratch("pibolt-elsewhere-");
		write(join(elsewhere, "index.ts"));
		symlinkSync(elsewhere, join(agentDir, "extensions", "linked"), "dir");

		assert.deepEqual(names(planPlugins({ agentDir })), ["linked"]);
	});

	it("stages a linked file with its own relative imports and keeps the link's name for selection", () => {
		for (const origin of ["global", "configured"]) {
			const agentDir = agent();
			const folder = join(agentDir, origin === "global" ? "extensions" : "specified");
			const linked = join(folder, "tools.ts");
			const workspace = scratch();
			const entry = join(workspace, "real.ts");
			write(entry, 'import value from "./helper.js";\nexport default () => value;\n');
			write(join(workspace, "helper.js"), 'export default "workspace";\n');
			write(join(folder, "helper.js"), 'export default "other";\n');
			symlinkSync(entry, linked);
			if (origin === "configured") write(join(agentDir, "settings.json"), JSON.stringify({ extensions: [linked] }));

			const plan = planPlugins({ agentDir, only: [linked], enabled: [linked] });
			assert.deepEqual(names(plan), ["tools"]);
			const out = join(scratch(), "plugins");
			writePluginFolder(plan, out);
			const staged = join(out, plan.plugins[0].importPath);
			assert.equal(readFileSync(join(dirname(staged), "helper.js"), "utf8"), 'export default "workspace";\n');
		}
	});
});

describe("where it looks", () => {
	it("takes the agent directory, a project, and the extensions setting, in Pi's order", () => {
		const outside = scratch("pibolt-configured-");
		write(join(outside, "bridge", "index.ts"));
		const agentDir = agent({ extensions: [join(outside, "bridge", "index.ts")] });
		write(join(agentDir, "extensions", "global-one.ts"));
		const project = scratch("pibolt-project-");
		write(join(project, ".pi", "extensions", "project-one.ts"));

		const plan = planPlugins({ agentDir, cwd: project });
		assert.deepEqual(names(plan), ["project-one", "global-one", "bridge"]);
		assert.deepEqual(
			plan.plugins.map((plugin) => plugin.origin),
			["project", "global", "configured"],
		);
	});

	it("names a configured path after its folder, because `index` names nothing", () => {
		const outside = scratch("pibolt-configured-");
		for (const name of ["pap-code-bridge", "autolith-bridge"]) write(join(outside, name, "index.ts"));
		const agentDir = agent({
			extensions: [join(outside, "pap-code-bridge", "index.ts"), join(outside, "autolith-bridge", "index.ts")],
		});

		assert.deepEqual(names(planPlugins({ agentDir })), ["pap-code-bridge", "autolith-bridge"]);
	});

	it("does not read a project's settings, because it cannot tell whether the project is trusted", () => {
		const agentDir = agent();
		const project = scratch("pibolt-project-");
		write(join(project, ".pi", "extensions", "trusted-folder.ts"));
		const outside = scratch("pibolt-untrusted-");
		write(join(outside, "from-project-settings.ts"));
		writeFileSync(
			join(project, ".pi", "settings.json"),
			JSON.stringify({ extensions: [join(outside, "from-project-settings.ts")] }),
		);

		assert.deepEqual(names(planPlugins({ agentDir, cwd: project })), ["trusted-folder"]);
	});

	// Loader-parity review #8: where the generator's own discovery took what Pi does not load (package-manager.ts,
	// collectAutoExtensionEntries and resolveLocalEntries).
	it("passes over what Pi passes over in a folder: dot names, a link to nothing, ignored names (#8)", () => {
		const agentDir = agent();
		const extensions = join(agentDir, "extensions");
		write(join(extensions, "kept.ts"));
		write(join(extensions, ".hidden.ts"));
		write(join(extensions, ".hidden-folder", "index.ts"));
		// (An editor's lock file: a link to nowhere. Copied, it stopped the generator with ENOENT.)
		symlinkSync(join(agentDir, "nowhere", "lock"), join(extensions, ".#kept.ts"));
		symlinkSync(join(agentDir, "nowhere", "gone"), join(extensions, "gone.ts"));
		write(join(extensions, "scratch.ts"));
		write(join(extensions, "drafts", "index.ts"));
		// (An ignored link to a file: PR #179 review.)
		write(join(agentDir, "elsewhere", "linked.ts"));
		symlinkSync(join(agentDir, "elsewhere", "linked.ts"), join(extensions, "ignored-link.ts"));
		writeFileSync(join(extensions, ".gitignore"), "scratch.ts\ndrafts/\nignored-link.ts\n");

		const plan = planPlugins({ agentDir });
		assert.deepEqual(names(plan), ["kept"]);
		writePluginFolder(plan, join(scratch(), "folder"));
	});

	it("takes only the folder's own index when the extensions folder has one, as Pi does (#8)", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "index.ts"), 'import "./helper.ts";\nexport default () => {};\n');
		write(join(agentDir, "extensions", "helper.ts"), "export const helper = 1;\n");

		const plan = planPlugins({ agentDir });
		assert.deepEqual(
			plan.plugins.map((plugin) => plugin.entry),
			[join(agentDir, "extensions", "index.ts")],
		);
	});

	it("takes a relative path in the extensions setting from the agent directory, as Pi does (#8)", () => {
		const agentDir = agent({ extensions: ["my-tools/configured.ts", "./more"] });
		write(join(agentDir, "my-tools", "configured.ts"));
		write(join(agentDir, "more", "one.ts"));
		write(join(agentDir, "more", ".dot.ts"));

		const cwd = process.cwd();
		process.chdir(scratch());
		try {
			assert.deepEqual(names(planPlugins({ agentDir })), ["configured", "one"]);
		} finally {
			process.chdir(cwd);
		}
	});

	it("passes over an extension the extensions setting turns off, which then cannot stop the build (#8)", () => {
		const agentDir = agent({ extensions: ["-extensions/off.ts"] });
		write(join(agentDir, "extensions", "on.ts"));
		write(join(agentDir, "extensions", "off.ts"), 'import "not-installed";\nexport default () => {};\n');

		const plan = planPlugins({ agentDir, enabled: [join(agentDir, "extensions", "on.ts")] });
		assert.deepEqual(names(plan), ["on"]);
		assert.deepEqual(plan.skipped, [
			{ path: join(agentDir, "extensions", "off.ts"), reason: "turned off in the extensions setting" },
		]);
	});

	it("copies a file in the extensions setting with what it imports, not its whole folder (#8)", (context) => {
		const bun = spawnSync("bun", ["--version"], { encoding: "utf8" });
		if (bun.status !== 0) return context.skip("no bun on PATH");
		const home = scratch("pibolt-home-");
		write(join(home, "ext.ts"), 'import { helper } from "./lib/helper.ts";\nexport default () => helper;\n');
		write(join(home, "lib", "helper.ts"), 'export { data as helper } from "./data.json";\nexport * from "./uses-mapped.ts";\n');
		write(join(home, "lib", "data.json"), '{ "data": 1 }\n');
		write(join(home, "lib", "unrelated.ts"), "export const unrelated = 1;\n");
		// (A name the folder's package.json maps: PR #179 review.)
		write(join(home, "package.json"), JSON.stringify({ imports: { "#mapped": "./mapped.ts" } }));
		write(join(home, "mapped.ts"), "export const mapped = 1;\n");
		write(join(home, "lib", "uses-mapped.ts"), 'export { mapped } from "#mapped";\n');
		write(join(home, "Downloads", "big.bin"), "x".repeat(1024));
		const agentDir = agent({ extensions: [join(home, "ext.ts")] });

		const out = join(scratch(), "folder");
		const script = join(scratch(), "run.mjs");
		write(
			script,
			[
				`import { planPlugins, writePluginFolder } from ${JSON.stringify(GENERATOR_URL)};`,
				`const plan = planPlugins({ agentDir: ${JSON.stringify(agentDir)} });`,
				`writePluginFolder(plan, ${JSON.stringify(out)});`,
				"console.log(plan.roots[0].stageDir);",
			].join("\n"),
		);
		const generated = spawnSync("bun", [script], { encoding: "utf8" });
		assert.equal(generated.status, 0, generated.stderr);
		const staged = join(out, generated.stdout.trim());
		const files = (dir, prefix = "") =>
			readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
				entry.isDirectory() ? files(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
			);
		assert.deepEqual(files(staged).sort(), [
			"ext.ts",
			"lib/data.json",
			"lib/helper.ts",
			"lib/uses-mapped.ts",
			"mapped.ts",
			"package.json",
		]);
	});

	it("keeps a project and a global extension of the same name apart", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "preset", "index.ts"));
		const project = scratch("pibolt-project-");
		write(join(project, ".pi", "extensions", "preset", "index.ts"));

		assert.deepEqual(names(planPlugins({ agentDir, cwd: project })), ["preset", "preset-global"]);
	});
});

describe("packages installed with pi install", () => {
	it("expands a declared directory into concrete imports, as pi-computer-use requires", () => {
		const agentDir = agent({ packages: ["npm:@injaneity/pi-computer-use"] });
		const dir = installPackage(agentDir, "@injaneity/pi-computer-use", { pi: { extensions: ["./extensions"] } }, [
			"extensions/computer-use.ts",
		]);

		const plan = planPlugins({ agentDir });
		assert.deepEqual(names(plan), ["injaneity-pi-computer-use"]);
		assert.equal(plan.plugins[0].entry, join(dir, "extensions", "computer-use.ts"));
		assert.equal(plan.plugins[0].importPath, "./package-injaneity-pi-computer-use/extensions/computer-use.ts");

		const out = join(scratch(), "folder");
		const manifest = writePluginFolder(plan, out);
		assert.match(
			readFileSync(manifest, "utf8"),
			/\(\) => import\("\.\/package-injaneity-pi-computer-use\/extensions\/computer-use\.ts"\)/,
		);
		assert.equal(readFileSync(join(out, plan.plugins[0].importPath), "utf8"), FACTORY);
	});

	it("takes a directory's index before discovering sibling helpers", () => {
		const agentDir = agent({ packages: ["npm:with-index"] });
		const dir = installPackage(agentDir, "with-index", { pi: { extensions: ["./extensions"] } }, [
			"extensions/index.ts",
			"extensions/index.js",
			"extensions/helper.ts",
		]);

		assert.deepEqual(
			planPlugins({ agentDir }).plugins.map((plugin) => plugin.entry),
			[join(dir, "extensions", "index.ts")],
		);
	});

	it("expands mixed file and directory entries once, without scanning arbitrary nested helpers", () => {
		const agentDir = agent({ packages: ["npm:mixed"] });
		const dir = installPackage(
			agentDir,
			"mixed",
			{ pi: { extensions: ["./extensions", "./extra.ts", "./extensions/alpha.ts"] } },
			[
				"extensions/alpha.ts",
				"extensions/beta.js",
				"extensions/nested/index.ts",
				"extensions/shared/deeper/helper.ts",
				"extra.ts",
			],
		);

		const plan = planPlugins({ agentDir });
		assert.deepEqual(names(plan), ["mixed-alpha", "mixed-beta", "mixed-index", "mixed-extra"]);
		assert.deepEqual(plan.plugins.map((plugin) => plugin.entry), [
			join(dir, "extensions", "alpha.ts"),
			join(dir, "extensions", "beta.js"),
			join(dir, "extensions", "nested", "index.ts"),
			join(dir, "extra.ts"),
		]);
	});

	it("honours a declared directory's own manifest before its index", () => {
		const agentDir = agent({ packages: ["npm:nested-manifest"] });
		const dir = installPackage(agentDir, "nested-manifest", { pi: { extensions: ["./extensions"] } }, [
			"extensions/index.ts",
			"extensions/src/entry.ts",
		]);
		write(join(dir, "extensions", "package.json"), JSON.stringify({ pi: { extensions: ["./src/entry.ts"] } }));

		assert.deepEqual(
			planPlugins({ agentDir }).plugins.map((plugin) => plugin.entry),
			[join(dir, "extensions", "src", "entry.ts")],
		);
	});

	it("reports a declared directory containing no extension instead of importing the directory", () => {
		const agentDir = agent({ packages: ["npm:empty-directory"] });
		const dir = installPackage(agentDir, "empty-directory", { pi: { extensions: ["./extensions"] } }, [
			"extensions/README.md",
		]);

		const plan = planPlugins({ agentDir });
		assert.deepEqual(plan.plugins, []);
		assert.match(plan.skipped.find((entry) => entry.path === dir).reason, /no entry point/);
	});

	it("checks concrete directory entries for cores that need vendoring", () => {
		const agentDir = agent({ packages: ["npm:directory-core"] });
		const dir = installPackage(agentDir, "directory-core", { pi: { extensions: ["./dist-bun"] } }, [
			"dist-bun/index.js",
			"dist-bun/core.cjs",
		]);

		const plan = planPlugins({ agentDir });
		assert.deepEqual(plan.plugins, []);
		assert.match(plan.skipped.find((entry) => entry.path === dir).reason, /vendoring/);
	});

	it("names a package after the package, not after its entry file", () => {
		const agentDir = agent({ packages: ["npm:pi-provider-litellm"] });
		installPackage(agentDir, "pi-provider-litellm", { pi: { extensions: ["./src/index.ts"] } }, ["src/index.ts"]);

		const plan = planPlugins({ agentDir });
		assert.deepEqual(names(plan), ["pi-provider-litellm"]);
		assert.equal(plan.plugins[0].importPath, "./package-pi-provider-litellm/src/index.ts");
	});

	it("takes a pinned version and a scope, and flattens a name a setting could not carry", () => {
		const agentDir = agent({ packages: ["npm:@scope/thing", "npm:pinned@2.13.0"] });
		installPackage(agentDir, "@scope/thing", { pi: { extensions: ["./index.js"] } }, ["index.js"]);
		installPackage(agentDir, "pinned", { pi: { extensions: ["./index.js"] } }, ["index.js"]);

		assert.deepEqual(names(planPlugins({ agentDir })), ["scope-thing", "pinned"]);
	});

	it("copies the dependency closure, which is hoisted beside the package and not inside it", () => {
		const agentDir = agent({ packages: ["npm:needs-deps"] });
		installPackage(agentDir, "needs-deps", { pi: { extensions: ["./index.js"] }, dependencies: { direct: "1" } }, [
			"index.js",
		]);
		installPackage(agentDir, "direct", { dependencies: { transitive: "1" } }, ["index.js"]);
		installPackage(agentDir, "transitive", {}, ["index.js"]);
		installPackage(agentDir, "unrelated", {}, ["index.js"]);

		const plan = planPlugins({ agentDir });
		assert.deepEqual(
			plan.dependencies.map((dependency) => dependency.name).sort(),
			["direct", "transitive"],
		);

		const out = join(scratch(), "folder");
		writePluginFolder(plan, out);
		assert.ok(readFileSync(join(out, "node_modules", "transitive", "index.js"), "utf8"));
		assert.throws(() => readFileSync(join(out, "node_modules", "unrelated", "index.js"), "utf8"));
	});

	it("copies an installed optionalDependency, which the bundler still has to resolve", () => {
		// pi-lens declares web-tree-sitter optional. Leaving it out failed the build; it did not degrade.
		const agentDir = agent({ packages: ["npm:lens-like", "npm:opt-absent"] });
		installPackage(
			agentDir,
			"lens-like",
			{ pi: { extensions: ["./index.js"] }, optionalDependencies: { "tree-sitter-ish": "1" } },
			["index.js"],
		);
		installPackage(agentDir, "tree-sitter-ish", {}, ["index.js"]);
		installPackage(agentDir, "opt-absent", { pi: { extensions: ["./index.js"] }, optionalDependencies: { gone: "1" } }, [
			"index.js",
		]);

		const plan = planPlugins({ agentDir });
		assert.deepEqual(
			plan.dependencies.map((dependency) => dependency.name),
			["tree-sitter-ish"],
		);
	});

	it("does not copy Pi's own packages, which would be a second Pi", () => {
		const agentDir = agent({ packages: ["npm:peer-user"] });
		installPackage(
			agentDir,
			"peer-user",
			{ pi: { extensions: ["./index.js"] }, dependencies: { "@earendil-works/pi-tui": "1", typebox: "1" } },
			["index.js"],
		);
		installPackage(agentDir, "@earendil-works/pi-tui", {}, ["index.js"]);
		installPackage(agentDir, "typebox", {}, ["index.js"]);

		assert.deepEqual(planPlugins({ agentDir }).dependencies, []);
	});

	// Loader-parity review #7 (case b20): npm installs a peer beside the package that needs it, where Pi finds it. Pi's own
	// are Pi's, by any name Pi gives them, even when npm installed an old copy too.
	it("copies an installed peer that is not one of Pi's", () => {
		const agentDir = agent({ packages: ["npm:peer-user"] });
		const peers = { "peer-lib": "1", "@earendil-works/pi-tui": "*", "@sinclair/typebox": "*", "@mariozechner/pi-tui": "*" };
		installPackage(agentDir, "peer-user", { pi: { extensions: ["./index.js"] }, peerDependencies: peers }, ["index.js"]);
		for (const name of Object.keys(peers)) installPackage(agentDir, name, {}, ["index.js"]);
		installPackage(agentDir, "peer-absent-user", { peerDependencies: { absent: "1" } }, ["index.js"]);

		assert.deepEqual(
			planPlugins({ agentDir }).dependencies.map((dependency) => dependency.name),
			["peer-lib"],
		);
	});

	// Loader-parity review #7 (case b11): @earendil-works/chord, pi-web-ui and the like are packages of their own, which an
	// extension depends on as on any other; only those Pi gives extensions are Pi's.
	it("copies a package of Pi's scope that Pi does not give extensions", () => {
		const agentDir = agent({ packages: ["npm:scope-user"] });
		installPackage(
			agentDir,
			"scope-user",
			{ pi: { extensions: ["./index.js"] }, dependencies: { "@earendil-works/chord": "1", "@earendil-works/pi-tui": "1" } },
			["index.js", "node_modules/@earendil-works/pi-extra/index.js", "node_modules/@earendil-works/pi-ai/index.js"],
		);
		installPackage(agentDir, "@earendil-works/chord", {}, ["index.js"]);
		installPackage(agentDir, "@earendil-works/pi-tui", {}, ["index.js"]);

		const plan = planPlugins({ agentDir });
		assert.deepEqual(
			plan.dependencies.map((dependency) => dependency.name),
			["@earendil-works/chord"],
		);
		const out = join(scratch(), "folder");
		writePluginFolder(plan, out);
		const staged = join(out, "package-scope-user", "node_modules", "@earendil-works");
		assert.deepEqual(readdirSync(staged), ["pi-extra"]);
		assert.ok(readFileSync(join(out, "node_modules", "@earendil-works", "chord", "index.js"), "utf8"));
	});

	it("takes the files of a folder in pi.extensions, as Pi does, and not the folder", () => {
		// pi-openrouter-session declares "./extensions", a folder holding one .ts file and no index.
		const agentDir = agent({ packages: ["npm:pi-openrouter-session", "npm:two-files"] });
		installPackage(agentDir, "pi-openrouter-session", { pi: { extensions: ["./extensions"] } }, [
			"extensions/openrouter-session.ts",
		]);
		installPackage(agentDir, "two-files", { pi: { extensions: ["./extensions"] } }, [
			"extensions/a.ts",
			"extensions/b/index.ts",
			"extensions/.hidden.ts",
			"extensions/node_modules/dep/index.ts",
		]);

		const plan = planPlugins({ agentDir });
		assert.deepEqual(
			plan.plugins.map((plugin) => [plugin.name, plugin.importPath]),
			[
				["pi-openrouter-session", "./package-pi-openrouter-session/extensions/openrouter-session.ts"],
				["two-files-a", "./package-two-files/extensions/a.ts"],
				["two-files-index", "./package-two-files/extensions/b/index.ts"],
			],
		);

		const out = join(scratch(), "folder");
		const manifest = writePluginFolder(plan, out);
		const imports = [...readFileSync(manifest, "utf8").matchAll(/\(\) => import\("\.\/(.+?)"\)/g)];
		assert.equal(imports.length, 3);
		for (const [, path] of imports) assert.ok(readFileSync(join(out, path), "utf8"));
	});

	it("leaves out of a folder in pi.extensions what its ignore files leave out, as Pi does", () => {
		// A named-export-only helper.js listed in .ignore: imported as an extension, the build would stop (PR #110 review).
		const agentDir = agent({ packages: ["npm:ignoring"] });
		const dir = installPackage(agentDir, "ignoring", { pi: { extensions: ["./extensions"] } }, [
			"extensions/extension.js",
			"extensions/helper.js",
			"extensions/lib/index.ts",
			"extensions/kept/index.ts",
		]);
		write(join(dir, "extensions", ".ignore"), "helper.js\n");
		write(join(dir, "extensions", ".gitignore"), "# folders\n*/\n!kept/\n");

		assert.deepEqual(expandPackageEntry(join(dir, "extensions")), [
			join(dir, "extensions", "extension.js"),
			join(dir, "extensions", "kept", "index.ts"),
		]);
	});

	it("applies ignore rules as the ignore package Pi uses does, for names directly in the folder", () => {
		const rules = [
			"*.js", "!keep.js", "/anchored.ts", "dir/", "**/deep.ts", "**", "a/b.ts", "x/**", "[ab].ts", "[!c]x.ts", "?.ts",
			"file.ts   ", "esc\\ aped\\ ", "\\#hash.ts", "\\!bang.ts", "# comment", "", "a**b.ts", "*.d.ts", "q/",
		];
		const names = [
			["one.js", false], ["keep.js", false], ["anchored.ts", false], ["dir", true], ["dir", false], ["deep.ts", false],
			["b.ts", false], ["x", true], ["a.ts", false], ["c.ts", false], ["cx.ts", false], ["dx.ts", false], ["z.ts", false],
			["file.ts", false], ["esc aped ", false], ["#hash.ts", false], ["!bang.ts", false], ["axyb.ts", false],
			["types.d.ts", false], ["q", true], ["q", false], ["other.md", false],
			["Keep.js", false], ["One.JS", false], ["Dir", true], ["A.ts", false],
		];
		// Each rule alone, then all of them in order, against Pi's handling (package-manager.ts, addIgnoreRules).
		for (const set of [...rules.map((rule) => [rule]), rules.filter((rule) => rule !== "**")]) {
			const dir = scratch();
			writeFileSync(join(dir, ".fdignore"), set.join("\n"));
			const ours = ignoreRulesOf(dir);
			const pis = ignore().add(
				set
					.filter((line) => line.trim() && !(line.trim().startsWith("#") && !line.trim().startsWith("\\#")))
					.map((line) => {
						const negated = line.startsWith("!");
						let pattern = negated || line.startsWith("\\!") ? line.slice(1) : line;
						if (pattern.startsWith("/")) pattern = pattern.slice(1);
						return negated ? `!${pattern}` : pattern;
					}),
			);
			for (const [name, folder] of names) {
				assert.equal(ours(name, folder), pis.ignores(folder ? `${name}/` : name), `${JSON.stringify(set)} ${name}${folder ? "/" : ""}`);
			}
		}
	});

	it("says a folder in pi.extensions with no extension in it has no entry point", () => {
		const agentDir = agent({ packages: ["npm:empty-folder"] });
		installPackage(agentDir, "empty-folder", { pi: { extensions: ["./extensions"] } }, ["extensions/README.md"]);

		const plan = planPlugins({ agentDir });
		assert.deepEqual(plan.plugins, []);
		assert.match(plan.skipped.map((entry) => entry.reason).join("\n"), /empty-folder: no entry point/);
	});

	it("passes over a Bun build that loads its core at run time, and says why", () => {
		const agentDir = agent({ packages: ["npm:opensec-pi-todo"] });
		const dir = installPackage(agentDir, "opensec-pi-todo", { pi: { extensions: ["./dist-bun/index.js"] } }, [
			"dist-bun/index.js",
			"dist-bun/core.cjs",
		]);

		const plan = planPlugins({ agentDir });
		assert.deepEqual(plan.plugins, []);
		assert.match(plan.skipped.find((entry) => entry.path === dir).reason, /vendoring/);
	});

	it("says so for a package that is absent, is not an npm source, or has no entry", () => {
		const agentDir = agent({ packages: ["npm:absent", "git:https://example.invalid/x.git", "npm:no-entry"] });
		installPackage(agentDir, "no-entry", {}, ["README.md"]);

		const reasons = planPlugins({ agentDir }).skipped.map((entry) => entry.reason).join("\n");
		assert.match(reasons, /not installed/);
		assert.match(reasons, /only npm: packages/);
		assert.match(reasons, /no entry point/);
	});

	it("leaves packages out with --no-packages", () => {
		const agentDir = agent({ packages: ["npm:a-package"] });
		write(join(agentDir, "extensions", "local.ts"));
		installPackage(agentDir, "a-package", { pi: { extensions: ["./index.js"] } }, ["index.js"]);

		assert.deepEqual(names(planPlugins({ agentDir, noPackages: true })), ["local"]);
	});
});

describe("the packages pi-bolt compile gives it (--packages)", () => {
	it("takes them instead of the packages setting, local folders too, each with the entries given (#108)", () => {
		// The settings name npm:pi-web-access; piBolt.packages removed it and added these, which pi-bolt compile resolved.
		const agentDir = agent({ packages: ["npm:pi-web-access"] });
		installPackage(agentDir, "pi-web-access", { pi: { extensions: ["./index.js"] } }, ["index.js"]);
		const todo = installPackage(agentDir, "opensec-pi-todo", { dependencies: { direct: "1" } }, ["src/index.ts"]);
		installPackage(agentDir, "direct", {}, ["index.js"]);
		const bundle = join(agentDir, "pi-bolt-bundles", "pi-bolt-web-access");
		write(join(bundle, "package.json"), JSON.stringify({ name: "pi-bolt-web-access", dependencies: { own: "1" } }));
		write(join(bundle, "extensions", "a.ts"));
		write(join(bundle, "node_modules", "own", "index.js"));
		const bare = join(agentDir, "pi-bolt-bundles", "no-manifest");
		write(join(bare, "index.ts"));

		const plan = planPlugins({
			agentDir,
			packages: [
				{ source: "npm:opensec-pi-todo@0.11.0", root: todo, entries: [join(todo, "src", "index.ts")] },
				{ source: "pi-bolt-bundles/pi-bolt-web-access", root: bundle, entries: [join(bundle, "extensions", "a.ts")] },
				{ source: "pi-bolt-bundles/no-manifest", root: bare, entries: [join(bare, "index.ts")] },
			],
		});
		assert.deepEqual(
			plan.plugins.map((plugin) => [plugin.name, plugin.origin, plugin.importPath]),
			[
				["opensec-pi-todo", "package", "./package-opensec-pi-todo/src/index.ts"],
				["pi-bolt-web-access", "package", "./package-pi-bolt-web-access/extensions/a.ts"],
				["no-manifest", "package", "./package-no-manifest/index.ts"],
			],
		);
		// An npm package's dependencies are hoisted beside it; a local folder's are in its own node_modules, copied with it.
		assert.deepEqual(
			plan.dependencies.map((dependency) => dependency.name),
			["direct"],
		);
		const out = join(scratch(), "folder");
		writePluginFolder(plan, out);
		assert.ok(readFileSync(join(out, "package-pi-bolt-web-access", "node_modules", "own", "index.js"), "utf8"));
	});

	it("finds a workspace package's dependencies hoisted above it, as Node does", () => {
		// workspace/packages/plugin imports `hoisted`, installed in workspace/node_modules (PR #114 review).
		const agentDir = agent();
		const workspace = join(scratch(), "workspace");
		const plugin = join(workspace, "packages", "plugin");
		write(join(plugin, "package.json"), JSON.stringify({ name: "plugin", dependencies: { hoisted: "1", own: "1" } }));
		write(join(plugin, "index.ts"), 'import value from "hoisted";\nexport default () => value;\n');
		write(join(plugin, "node_modules", "own", "package.json"), JSON.stringify({ name: "own" }));
		write(join(workspace, "node_modules", "hoisted", "package.json"), JSON.stringify({ name: "hoisted", dependencies: { deep: "1" } }));
		write(join(workspace, "node_modules", "hoisted", "index.js"), "export default 1;\n");
		write(join(workspace, "node_modules", "deep", "package.json"), JSON.stringify({ name: "deep" }));

		const plan = planPlugins({
			agentDir,
			packages: [{ source: plugin, root: plugin, entries: [join(plugin, "index.ts")] }],
		});
		assert.deepEqual(
			plan.dependencies.map((dependency) => [dependency.name, dependency.from]),
			[
				["hoisted", join(realpathSync(workspace), "node_modules", "hoisted")],
				["deep", join(realpathSync(workspace), "node_modules", "deep")],
			],
		);
		const out = join(scratch(), "folder");
		writePluginFolder(plan, out);
		const staged = join(out, plan.plugins[0].importPath);
		const resolved = spawnSync(
			process.execPath,
			["--input-type=module", "-e", `import("hoisted").then(() => process.exit(0))`],
			{ cwd: dirname(staged), encoding: "utf8" },
		);
		assert.equal(resolved.status, 0, resolved.stderr);
	});

	describe("one node_modules holds one folder per name", () => {
		/** A plugin in `workspace/packages/<name>` that needs `shared`, hoisted to `workspace/node_modules/shared`. */
		const workspacePlugin = (workspace, name, version, leaf) => {
			const plugin = join(workspace, "packages", name);
			write(join(plugin, "package.json"), JSON.stringify({ name, type: "module", dependencies: { shared: "*" } }));
			write(join(plugin, "index.js"), 'import shared from "shared";\nexport const value = shared;\nexport default () => {};\n');
			const shared = join(workspace, "node_modules", "shared");
			write(join(shared, "package.json"), JSON.stringify({ name: "shared", version, type: "module" }));
			if (leaf === undefined) {
				write(join(shared, "index.js"), `export default ${JSON.stringify(version)};\n`);
			} else {
				// shared's own leaf, nested in it: two copies of shared@1.0.0 may carry different ones.
				write(join(shared, "index.js"), 'import leaf from "leaf";\nexport default leaf;\n');
				write(join(shared, "node_modules", "leaf", "package.json"), JSON.stringify({ name: "leaf", version: leaf, type: "module" }));
				write(join(shared, "node_modules", "leaf", "index.js"), `export default ${JSON.stringify(leaf)};\n`);
			}
			return { source: `./${name}`, root: plugin, entries: [join(plugin, "index.js")] };
		};
		const realShared = (workspace) => realpathSync(join(workspace, "node_modules", "shared"));
		/** What each plugin of `plan` exports from its staged copy. */
		const stagedValues = (plan) => {
			const out = join(scratch(), "folder");
			writePluginFolder(plan, out);
			return plan.plugins.map((plugin) => {
				const url = pathToFileURL(join(out, plugin.importPath)).href;
				const loaded = spawnSync(
					process.execPath,
					["--input-type=module", "-e", `import(${JSON.stringify(url)}).then((m) => console.log(m.value))`],
					{ encoding: "utf8" },
				);
				assert.equal(loaded.status, 0, loaded.stderr);
				return loaded.stdout.trim();
			});
		};

		it("shares a name among packages that find it in the same folder, and passes over one that finds another", () => {
			// Two workspaces hoist different versions of `shared`; a third plugin is in the first workspace.
			const first = scratch();
			const second = scratch();
			const one = workspacePlugin(first, "plugin-one", "1.0.0");
			const two = workspacePlugin(second, "plugin-two", "2.0.0");
			const three = workspacePlugin(first, "plugin-three", "1.0.0");

			const plan = planPlugins({ agentDir: agent(), packages: [one, two, three] });
			assert.deepEqual(names(plan), ["plugin-one", "plugin-three"]);
			assert.deepEqual(plan.skipped, [
				{
					path: two.source,
					reason: `its shared@2.0.0 (${realShared(second)}) differs from the one plugin-one is compiled in with (${realShared(first)})`,
				},
			]);
			assert.deepEqual(
				plan.dependencies.map((dependency) => dependency.name),
				["shared"],
			);
			assert.deepEqual(stagedValues(plan), ["1.0.0", "1.0.0"]);
		});

		it("passes over one whose folder of the same version differs, as two copies with other nested leaves do (PR #114 review)", () => {
			const first = scratch();
			const second = scratch();
			const a = workspacePlugin(first, "plugin-a", "1.0.0", "1");
			const b = workspacePlugin(second, "plugin-b", "1.0.0", "2");

			const plan = planPlugins({ agentDir: agent(), packages: [a, b] });
			assert.deepEqual(names(plan), ["plugin-a"]);
			assert.deepEqual(plan.skipped, [
				{
					path: b.source,
					reason: `its shared@1.0.0 (${realShared(second)}) differs from the one plugin-a is compiled in with (${realShared(first)})`,
				},
			]);
			assert.deepEqual(stagedValues(plan), ["1"]);
		});
	});

	it("follows a pnpm link to find what the linked dependency needs beside its target", () => {
		// plugin/node_modules/foo links to .pnpm/foo@1.0.0/node_modules/foo, whose own dependency bar is beside it there.
		const agentDir = agent();
		const plugin = join(scratch(), "plugin");
		const store = join(plugin, "node_modules", ".pnpm", "foo@1.0.0", "node_modules");
		write(join(plugin, "package.json"), JSON.stringify({ name: "plugin", type: "module", dependencies: { foo: "1" } }));
		write(join(plugin, "index.js"), 'import foo from "foo";\nexport const value = foo;\nexport default () => {};\n');
		write(join(store, "foo", "package.json"), JSON.stringify({ name: "foo", type: "module", dependencies: { bar: "1" } }));
		write(join(store, "foo", "index.js"), 'import bar from "bar";\nexport default bar;\n');
		write(join(store, "bar", "package.json"), JSON.stringify({ name: "bar", type: "module" }));
		write(join(store, "bar", "index.js"), "export default 42;\n");
		symlinkSync(join(store, "foo"), join(plugin, "node_modules", "foo"), "dir");

		const plan = planPlugins({
			agentDir,
			packages: [{ source: plugin, root: plugin, entries: [join(plugin, "index.js")] }],
		});
		assert.deepEqual(
			plan.dependencies.map((dependency) => dependency.name),
			["foo", "bar"],
		);
		const out = join(scratch(), "folder");
		writePluginFolder(plan, out);
		const staged = join(out, plan.plugins[0].importPath);
		const loaded = spawnSync(
			process.execPath,
			["--input-type=module", "-e", `import(${JSON.stringify(pathToFileURL(staged).href)}).then((m) => console.log(m.value))`],
			{ encoding: "utf8" },
		);
		assert.equal(loaded.stdout.trim(), "42", loaded.stderr);
	});

	it("still passes over a package that needs vendoring, by its source", () => {
		const agentDir = agent();
		const dir = installPackage(agentDir, "opensec-pi-todo", {}, ["dist-bun/index.js", "dist-bun/core.cjs"]);

		const plan = planPlugins({
			agentDir,
			packages: [{ source: "npm:opensec-pi-todo@2.13.1", root: dir, entries: [join(dir, "dist-bun", "index.js")] }],
		});
		assert.deepEqual(plan.plugins, []);
		assert.match(plan.skipped.find((entry) => entry.path === "npm:opensec-pi-todo@2.13.1").reason, /vendoring/);
	});

	it("reads them from a file given to the command", () => {
		const agentDir = agent();
		const bundle = join(agentDir, "pi-bolt-bundles", "b");
		write(join(bundle, "index.ts"));
		const list = join(scratch(), "packages.json");
		writeFileSync(list, JSON.stringify([{ source: "pi-bolt-bundles/b", root: bundle, entries: [join(bundle, "index.ts")] }]));
		const out = join(scratch(), "out");
		const script = fileURLToPath(new URL("./gen-plugin-manifest.mjs", import.meta.url));
		const run = (file) =>
			spawnSync(process.execPath, [script, "--out", out, "--agent-dir", agentDir, "--packages", file, "--json"], {
				encoding: "utf8",
			});

		const result = run(list);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(
			JSON.parse(result.stdout).plugins.map((plugin) => plugin.name),
			["b"],
		);
		writeFileSync(list, JSON.stringify([{ source: "x" }]));
		assert.match(run(list).stderr, /not a list of \{ source, root, entries \}/);
	});
});

describe("the dependencies of a local package, as the staged copy finds them", () => {
	/** A module's JSON file: its package.json, with `type: module`. */
	const pkg = (dir, manifest) => write(join(dir, "package.json"), JSON.stringify({ type: "module", ...manifest }));
	const link = (target, path) => {
		mkdirSync(dirname(path), { recursive: true });
		symlinkSync(target, path, "dir");
	};
	/** Plans `plugin` (a folder with index.js), writes the folder, and returns what the staged copy's `value` is. */
	function staged(plugin) {
		const plan = planPlugins({
			agentDir: agent(),
			packages: [{ source: plugin, root: plugin, entries: [join(plugin, "index.js")] }],
		});
		const out = join(scratch(), "folder");
		writePluginFolder(plan, out);
		const url = pathToFileURL(join(out, plan.plugins[0].importPath)).href;
		const loaded = spawnSync(
			process.execPath,
			["--input-type=module", "-e", `import(${JSON.stringify(url)}).then((m) => console.log(JSON.stringify(m.value)))`],
			{ encoding: "utf8" },
		);
		assert.equal(loaded.status, 0, loaded.stderr);
		return { plan, value: JSON.parse(loaded.stdout) };
	}
	/** A plugin in `workspace/packages/plugin` that needs `dependencies` and exports `value` from `code`. */
	function workspacePlugin(dependencies, code) {
		const workspace = join(scratch(), "workspace");
		const plugin = join(workspace, "packages", "plugin");
		pkg(plugin, { name: "plugin", dependencies: Object.fromEntries(dependencies.map((name) => [name, "*"])) });
		write(join(plugin, "index.js"), `${code}\nexport default () => {};\n`);
		return { workspace, plugin };
	}

	it("copies each name two links give one folder (PR #114 review)", () => {
		const { workspace, plugin } = workspacePlugin(
			["alias-a", "alias-b"],
			'import a from "alias-a";\nimport b from "alias-b";\nexport const value = [a, b];',
		);
		const shared = join(workspace, "store", "shared");
		pkg(shared, { name: "shared", version: "1.0.0" });
		write(join(shared, "index.js"), "export default 42;\n");
		link(shared, join(workspace, "node_modules", "alias-a"));
		link(shared, join(workspace, "node_modules", "alias-b"));

		const { plan, value } = staged(plugin);
		assert.deepEqual(value, [42, 42]);
		assert.deepEqual(
			plan.dependencies.map((dependency) => dependency.name),
			["alias-a", "alias-b"],
		);
	});

	it("looks again at a folder copied with the package when a dependency outside it needs it too", () => {
		// plugin/node_modules/m and n come with the plugin's folder; `outer`, hoisted above it, reaches m by a link into it,
		// and m's copy beside outer then needs n from elsewhere.
		const { workspace, plugin } = workspacePlugin(
			["m", "outer"],
			'import m from "m";\nimport outer from "outer";\nexport const value = [m, outer];',
		);
		const m = join(plugin, "node_modules", "m");
		pkg(m, { name: "m", version: "1.0.0", dependencies: { n: "*" } });
		write(join(m, "index.js"), 'import n from "n";\nexport default `m+${n}`;\n');
		pkg(join(plugin, "node_modules", "n"), { name: "n" });
		write(join(plugin, "node_modules", "n", "index.js"), 'export default "n";\n');
		const outer = join(workspace, "node_modules", "outer");
		pkg(outer, { name: "outer", dependencies: { m: "*" } });
		write(join(outer, "index.js"), 'import m from "m";\nexport default `outer+${m}`;\n');
		link(m, join(outer, "node_modules", "m"));

		assert.deepEqual(staged(plugin).value, ["m+n", "outer+m+n"]);
	});

	it("finds a scoped dependency and its own scoped dependency", () => {
		const { workspace, plugin } = workspacePlugin(["@scope/pkg"], 'import pkg from "@scope/pkg";\nexport const value = pkg;');
		const scoped = join(workspace, "node_modules", "@scope", "pkg");
		pkg(scoped, { name: "@scope/pkg", dependencies: { "@scope/dep": "*" } });
		write(join(scoped, "index.js"), 'import dep from "@scope/dep";\nexport default `pkg+${dep}`;\n');
		pkg(join(workspace, "node_modules", "@scope", "dep"), { name: "@scope/dep" });
		write(join(workspace, "node_modules", "@scope", "dep", "index.js"), 'export default "dep";\n');

		const { plan, value } = staged(plugin);
		assert.equal(value, "pkg+dep");
		assert.deepEqual(
			plan.dependencies.map((dependency) => dependency.name),
			["@scope/pkg", "@scope/dep"],
		);
	});

	it("follows a workspace link to another local folder, and finds what that folder needs from where it is", () => {
		// npm workspaces link workspace/node_modules/lib to packages/lib; lib needs `leaf`, hoisted beside the link.
		const { workspace, plugin } = workspacePlugin(["lib"], 'import lib from "lib";\nexport const value = lib;');
		const lib = join(workspace, "packages", "lib");
		pkg(lib, { name: "lib", dependencies: { leaf: "*" } });
		write(join(lib, "index.js"), 'import leaf from "leaf";\nexport default `lib+${leaf}`;\n');
		pkg(join(workspace, "node_modules", "leaf"), { name: "leaf" });
		write(join(workspace, "node_modules", "leaf", "index.js"), 'export default "leaf";\n');
		link(lib, join(workspace, "node_modules", "lib"));

		assert.equal(staged(plugin).value, "lib+leaf");
	});

	it("copies packages that link to each other, or to themselves, without copying them into themselves", () => {
		// A pnpm workspace links packages/plugin/node_modules/b to ../../b, and b's node_modules/plugin back to the plugin.
		const { workspace, plugin } = workspacePlugin(["b", "plugin"], 'import b from "b";\nexport const value = b;');
		const b = join(workspace, "packages", "b");
		pkg(b, { name: "b", dependencies: { plugin: "*" } });
		write(join(b, "index.js"), 'export default "b";\n');
		link(b, join(plugin, "node_modules", "b"));
		link(plugin, join(b, "node_modules", "plugin"));
		link(plugin, join(plugin, "node_modules", "plugin"));

		assert.equal(staged(plugin).value, "b");
	});

	it("copies a dependency whose name only begins like one of Pi's own packages", () => {
		const { workspace, plugin } = workspacePlugin(["typebox-extra"], 'import extra from "typebox-extra";\nexport const value = extra;');
		pkg(join(workspace, "node_modules", "typebox-extra"), { name: "typebox-extra" });
		write(join(workspace, "node_modules", "typebox-extra", "index.js"), 'export default "extra";\n');

		assert.equal(staged(plugin).value, "extra");
	});
});

// Loader-parity review #7 (case b5): Pi finds a package from an extension's file as Node does, up through the folders above
// it; the copy is elsewhere, and the build stopped at the import.
describe("packages imported from above the extension's folder", () => {
	it("resolves packages from a linked extension's real file, even when Pi has another version", (context) => {
		const bun = spawnSync("bun", ["--version"], { encoding: "utf8" });
		if (bun.status !== 0) return context.skip("no bun on PATH");
		const agentDir = agent();
		const workspace = scratch();
		const out = join(scratch(), "build");
		const install = (root, name, version) => {
			write(join(root, "node_modules", name, "package.json"), JSON.stringify({ name, version, main: "index.js" }));
			write(join(root, "node_modules", name, "index.js"), `module.exports = ${JSON.stringify(version)};\n`);
		};
		install(workspace, "local-lib", "1.0.0");
		install(workspace, "shared-lib", "2.0.0");
		install(out, "shared-lib", "1.0.0");
		const entry = join(workspace, "src", "extension.ts");
		write(entry, 'import local from "local-lib";\nimport shared from "shared-lib";\nexport default () => [local, shared];\n');
		write(join(agentDir, "extensions", "index.ts"), 'export { default } from "./linked.ts";\n');
		symlinkSync(entry, join(agentDir, "extensions", "linked.ts"));

		const generated = spawnSync(
			"bun",
			[fileURLToPath(GENERATOR_URL), "--agent-dir", agentDir, "--out", join(out, "src"), "--json"],
			{ encoding: "utf8" },
		);
		assert.equal(generated.status, 0, generated.stderr);
		const main = join(out, "main.ts");
		write(main, 'import plugins from "./src/plugins.ts";\nconsole.log(JSON.stringify(await plugins[0].factory()));\n');
		const ran = spawnSync("bun", [main], { encoding: "utf8" });
		assert.equal(ran.status, 0, ran.stderr);
		assert.deepEqual(JSON.parse(ran.stdout), ["1.0.0", "2.0.0"]);
	});

	it("copies a package the build finds only from the extension's own file, and what it depends on", (context) => {
		const bun = spawnSync("bun", ["--version"], { encoding: "utf8" });
		if (bun.status !== 0) return context.skip("no bun on PATH");
		const agentDir = agent();
		write(join(agentDir, "node_modules", "above-dep", "package.json"), JSON.stringify({ name: "above-dep", main: "index.js", dependencies: { "its-dep": "1" } }));
		write(join(agentDir, "node_modules", "above-dep", "index.js"), 'module.exports = require("its-dep") + "+above";\n');
		write(join(agentDir, "node_modules", "its-dep", "package.json"), JSON.stringify({ name: "its-dep", main: "index.js" }));
		write(join(agentDir, "node_modules", "its-dep", "index.js"), 'module.exports = "its";\n');
		write(join(agentDir, "node_modules", "@scope", "scoped", "package.json"), JSON.stringify({ name: "@scope/scoped", main: "index.js" }));
		write(join(agentDir, "node_modules", "@scope", "scoped", "index.js"), 'module.exports = "scoped";\n');
		write(join(agentDir, "node_modules", "unused", "index.js"), "module.exports = 0;\n");
		write(
			join(agentDir, "extensions", "uses-above.ts"),
			'import above from "above-dep";\nimport scoped from "@scope/scoped/index.js";\nexport default () => `${above} ${scoped}`;\n',
		);

		const out = join(scratch(), "build");
		const script = join(out, "run.mjs");
		write(
			script,
			[
				`import { copyDependenciesFound, planPlugins, writePluginFolder } from ${JSON.stringify(GENERATOR_URL)};`,
				`const plan = planPlugins({ agentDir: ${JSON.stringify(agentDir)} });`,
				`writePluginFolder(plan, ${JSON.stringify(join(out, "src"))});`,
				`const copied = await copyDependenciesFound(plan, ${JSON.stringify(join(out, "src"))});`,
				"console.log(JSON.stringify(copied.map((dependency) => dependency.name).sort()));",
			].join("\n"),
		);
		const generated = spawnSync("bun", [script], { encoding: "utf8" });
		assert.equal(generated.status, 0, generated.stderr);
		assert.deepEqual(JSON.parse(generated.stdout), ["@scope/scoped", "above-dep", "its-dep"]);

		writeFileSync(
			join(out, "main.ts"),
			'const { default: plugins } = await import("./src/plugins.ts");\nconsole.log(await plugins[0].factory());\n',
		);
		const built = spawnSync("bun", ["build", "--target=bun", "--format=esm", "--splitting", "./main.ts", "--outdir", "dist"], {
			cwd: out,
			encoding: "utf8",
		});
		assert.equal(built.status, 0, built.stderr);
		const ran = spawnSync("bun", [join(out, "dist", "main.js")], { encoding: "utf8" });
		assert.equal(ran.stdout.trim(), "its+above scoped", ran.stderr);
	});

	it("copies the installed version of a package Pi has in another one, and leaves one Pi has in the same", (context) => {
		const bun = spawnSync("bun", ["--version"], { encoding: "utf8" });
		if (bun.status !== 0) return context.skip("no bun on PATH");
		const agentDir = agent();
		const out = join(scratch(), "build");
		const install = (root, name, version, value) => {
			write(join(root, "node_modules", name, "package.json"), JSON.stringify({ name, version, main: "index.js" }));
			write(join(root, "node_modules", name, "index.js"), `module.exports = ${JSON.stringify(value)};\n`);
		};
		for (const name of ["lib", "lazy-lib"]) {
			install(agentDir, name, "2.0.0", "installed");
			install(out, name, "1.0.0", "of Pi");
		}
		install(agentDir, "same-lib", "1.0.0", "installed");
		install(out, "same-lib", "1.0.0", "of Pi");
		install(out, "only-pi", "1.0.0", "of Pi");
		write(
			join(agentDir, "extensions", "uses-libs.ts"),
			[
				'import lib from "lib";',
				'import same from "same-lib";',
				'import only from "only-pi";',
				'export default async () => [lib, (await import("lazy-lib")).default, same, only].join();',
			].join("\n"),
		);
		const script = join(out, "run.mjs");
		write(
			script,
			[
				`import { copyDependenciesFound, planPlugins, writePluginFolder } from ${JSON.stringify(GENERATOR_URL)};`,
				`const plan = planPlugins({ agentDir: ${JSON.stringify(agentDir)} });`,
				`writePluginFolder(plan, ${JSON.stringify(join(out, "src"))});`,
				`const copied = await copyDependenciesFound(plan, ${JSON.stringify(join(out, "src"))});`,
				"console.log(copied.map((dependency) => dependency.name).sort().join());",
			].join("\n"),
		);
		const generated = spawnSync("bun", [script], { encoding: "utf8" });
		assert.equal(generated.stdout.trim(), "lazy-lib,lib", generated.stderr);
		const main = join(out, "main.ts");
		writeFileSync(main, 'import plugins from "./src/plugins.ts";\nconsole.log(await plugins[0].factory());\n');
		const ran = spawnSync("bun", [main], { encoding: "utf8" });
		assert.equal(ran.stdout.trim(), "installed,installed,of Pi,of Pi", ran.stderr);
	});

	it("leaves out an extension that finds a package elsewhere than the one compiled in, which loads from its files", (context) => {
		const bun = spawnSync("bun", ["--version"], { encoding: "utf8" });
		if (bun.status !== 0) return context.skip("no bun on PATH");
		const agentDir = agent();
		const out = join(scratch(), "build");
		const workspaces = scratch();
		const install = (root, name, version, code = `module.exports = ${JSON.stringify(version)};\n`) => {
			write(join(root, "node_modules", name, "package.json"), JSON.stringify({ name, version, main: "index.js" }));
			write(join(root, "node_modules", name, "index.js"), code);
		};
		const uses = (name) => `import value from ${JSON.stringify(name)};\nexport default () => value;\n`;
		// (Each a file of its own, whose packages are beside it: `through` needs lib by way of a package of its own.)
		const files = ["first", "other", "through"].map((name) => join(workspaces, name, `${name}.ts`));
		write(files[0], uses("lib"));
		install(join(workspaces, "first"), "lib", "1.0.0");
		write(files[1], uses("lib"));
		install(join(workspaces, "other"), "lib", "2.0.0");
		write(files[2], uses("middle"));
		install(join(workspaces, "through"), "middle", "1.0.0", 'module.exports = require("lib");\n');
		install(join(workspaces, "through"), "lib", "3.0.0");
		write(join(agentDir, "settings.json"), JSON.stringify({ extensions: files }));
		// (One with a package in its own folder, which is copied with it, has that one.)
		write(join(agentDir, "extensions", "own", "index.ts"), uses("lib"));
		install(join(agentDir, "extensions", "own"), "lib", "4.0.0");

		const script = join(out, "run.mjs");
		write(
			script,
			[
				`import { copyDependenciesFound, planPlugins, writePluginFolder } from ${JSON.stringify(GENERATOR_URL)};`,
				`const plan = planPlugins({ agentDir: ${JSON.stringify(agentDir)} });`,
				`writePluginFolder(plan, ${JSON.stringify(join(out, "src"))});`,
				`await copyDependenciesFound(plan, ${JSON.stringify(join(out, "src"))});`,
				"const left = plan.skipped.filter((entry) => entry.plugin);",
				"console.log(JSON.stringify({ names: plan.plugins.map((plugin) => plugin.name), left }));",
			].join("\n"),
		);
		const generated = spawnSync("bun", [script], { encoding: "utf8" });
		assert.equal(generated.status, 0, generated.stderr);
		const { names, left } = JSON.parse(generated.stdout);
		const main = join(out, "main.ts");
		writeFileSync(
			main,
			'import plugins from "./src/plugins.ts";\nconst values = {};\nfor (const plugin of plugins) values[plugin.name] = await plugin.factory();\nconsole.log(JSON.stringify(values));\n',
		);
		const ran = spawnSync("bun", [main], { encoding: "utf8" });
		assert.equal(ran.status, 0, ran.stderr);
		const values = JSON.parse(ran.stdout);
		assert.deepEqual(names, ["own", "first"]);
		assert.deepEqual(values, { own: "4.0.0", first: "1.0.0" });
		assert.deepEqual(left.map((entry) => entry.plugin.name), ["other", "through"]);
		assert.match(left[0].reason, /^its lib@2\.0\.0 \(.*\) differs from the lib@1\.0\.0 compiled in \(/);
		assert.match(left[1].reason, /^its lib@3\.0\.0 \(.*\) differs from the lib@1\.0\.0 compiled in \(/);
	});
});

// Loader-parity review #11 (cases a18, b14): from its files, Pi gives a package's `node` export, and without the JIT refuses
// a package that needs bun:ffi at its import, so that an extension falls back to its Node package.
describe("the build without the JIT", () => {
	it("takes what Pi loads there: the node condition, and a failing import for a package that needs bun:ffi", (context) => {
		const bun = spawnSync("bun", ["--version"], { encoding: "utf8" });
		if (bun.status !== 0) return context.skip("no bun on PATH");
		const agentDir = agent();
		const extension = join(agentDir, "extensions", "ffi-fallback");
		const conditions = join(extension, "node_modules", "conditions");
		write(
			join(conditions, "package.json"),
			JSON.stringify({ name: "conditions", exports: { ".": { bun: "./bun.js", node: "./node.js", default: "./node.js" } } }),
		);
		write(join(conditions, "bun.js"), 'export const via = "bun";\n');
		write(join(conditions, "node.js"), 'export const via = "node";\n');
		const ffi = join(extension, "node_modules", "@ff-labs", "fff-bun");
		write(join(ffi, "package.json"), JSON.stringify({ name: "@ff-labs/fff-bun", type: "module", main: "index.js" }));
		write(join(ffi, "index.js"), 'export const pid = () => "bun:ffi";\n');
		write(join(extension, "node_modules", "fallback", "index.js"), 'module.exports = { pid: () => "node" };\n');
		write(
			join(extension, "index.ts"),
			[
				'import { via } from "conditions";',
				"export default async () => {",
				"	let mod;",
				'	try { mod = await import("@ff-labs/fff-bun"); } catch { mod = await import("fallback"); }',
				"	return [via, mod.pid()];",
				"};",
				"",
			].join("\n"),
		);

		const run = (noJit) => {
			const out = join(scratch(), "build");
			writePluginFolder(planPlugins({ agentDir }), join(out, "src"));
			if (noJit) forBuildWithoutJit(join(out, "src"));
			writeFileSync(
				join(out, "main.ts"),
				'const { default: plugins } = await import("./src/plugins.ts");\nconsole.log(JSON.stringify(await plugins[0].factory()));\n',
			);
			const built = spawnSync("bun", ["build", "--target=bun", "--format=esm", "--splitting", "./main.ts", "--outdir", "dist"], {
				cwd: out,
				encoding: "utf8",
			});
			assert.equal(built.status, 0, built.stderr);
			const ran = spawnSync("bun", [join(out, "dist", "main.js")], { encoding: "utf8" });
			assert.equal(ran.status, 0, ran.stderr);
			return JSON.parse(ran.stdout);
		};
		assert.deepEqual(run(false), ["bun", "bun:ffi"]);
		assert.deepEqual(run(true), ["node", "node"]);
		// (The installed package is as it was.)
		assert.equal(JSON.parse(readFileSync(join(conditions, "package.json"), "utf8")).exports["."].bun, "./bun.js");
	});

	it("takes the bun condition out at any depth", () => {
		assert.deepEqual(
			withoutBunCondition({ ".": { bun: "./b.js", import: { bun: "./b.mjs", default: "./i.mjs" } }, "./x": ["./x.js"] }),
			{ ".": { import: { default: "./i.mjs" } }, "./x": ["./x.js"] },
		);
	});
});

describe("what it leaves out", () => {
	it("lists each extension --only or --exclude leaves out, and by which (#108)", () => {
		const agentDir = agent();
		for (const name of ["a", "b", "c"]) write(join(agentDir, "extensions", `${name}.ts`));

		const excluded = (options) => planPlugins({ agentDir, ...options }).excluded.map((entry) => [entry.name, entry.by]);
		assert.deepEqual(excluded({ exclude: ["b"] }), [["b", "exclude"]]);
		assert.deepEqual(excluded({ only: ["a", "b"], exclude: ["b"] }), [["b", "exclude"], ["c", "only"]]);
		assert.deepEqual(excluded({}), []);
	});

	// #174: `--exclude "@mariozechner/pi-tui"` (a package the extension imports) and `--exclude @acme/pi-tools` (named
	// acme-pi-tools here) left out nothing, without a word.
	it("takes an extension by its name, a package by its name, source or folder, and either by its file or folder", () => {
		const agentDir = agent({ extensions: [] });
		write(join(agentDir, "extensions", "hello.ts"));
		write(join(agentDir, "extensions", "word-tools", "index.ts"));
		const tools = installPackage(agentDir, "@acme/pi-tools", { pi: { extensions: ["./a.ts", "./b.ts"] } }, ["a.ts", "b.ts"]);
		const packages = [{ source: "npm:@acme/pi-tools@1.2.0", root: tools, entries: [join(tools, "a.ts"), join(tools, "b.ts")] }];
		const plan = planPlugins({ agentDir, packages });
		const named = (value) => plan.plugins.filter((plugin) => namesPlugin(value, plugin)).map((plugin) => plugin.name);
		assert.deepEqual(named("acme-pi-tools-a"), ["acme-pi-tools-a"]);
		for (const value of ["@acme/pi-tools", "npm:@acme/pi-tools@1.2.0", "npm:@acme/pi-tools", tools]) {
			assert.deepEqual(named(value), ["acme-pi-tools-a", "acme-pi-tools-b"], value);
		}
		assert.deepEqual(named(join(tools, "b.ts")), ["acme-pi-tools-b"]);
		assert.deepEqual(named(join(agentDir, "extensions", "hello.ts")), ["hello"]);
		assert.deepEqual(named(join(agentDir, "extensions", "word-tools")), ["word-tools"]);
		assert.deepEqual(named("@mariozechner/pi-tui"), []);
		assert.deepEqual(
			planPlugins({ agentDir, packages, exclude: ["@acme/pi-tools"] }).plugins.map((plugin) => plugin.name),
			["hello", "word-tools"],
		);
	});

	it("takes the name it gives an extension as that one's, though a package has the same", () => {
		const agentDir = agent({ extensions: [] });
		write(join(agentDir, "extensions", "simple.ts"));
		const root = installPackage(agentDir, "simple", { pi: { extensions: ["./index.ts"] } }, ["index.ts"]);
		const packages = [{ source: "npm:simple", root, entries: [join(root, "index.ts")] }];
		assert.deepEqual(names(planPlugins({ agentDir, packages })), ["simple", "simple-package"]);
		assert.deepEqual(names(planPlugins({ agentDir, packages, only: ["simple"] })), ["simple"]);
		assert.deepEqual(names(planPlugins({ agentDir, packages, exclude: ["simple"] })), ["simple-package"]);
	});

	it("says what is wrong with --only and --exclude: a value that names nothing, one both name, nothing left", () => {
		const agentDir = agent();
		for (const name of ["a", "b"]) write(join(agentDir, "extensions", `${name}.ts`));
		const problem = (options) => selectionProblem(planPlugins({ agentDir, ...options }), agentDir);
		assert.equal(problem({ exclude: ["b"] }), undefined);
		assert.match(problem({ exclude: ["@mariozechner/pi-tui"] }), /^no extension is named @mariozechner\/pi-tui\. The extensions here are a, b /);
		assert.match(problem({ only: ["nope"] }), /^no extension is named nope\./);
		assert.equal(problem({ only: ["a"], exclude: ["a"] }), "a: both in --only and in --exclude");
		assert.equal(problem({ exclude: ["a", "b"] }), "all 2 extensions found are left out (--exclude)");
		const empty = agent();
		assert.equal(selectionProblem(planPlugins({ agentDir: empty }), empty), `no extensions found to compile in (in ${empty})`);
	});
});

describe("what it passes over", () => {
	it("reports an empty folder, shared code, and a file that is not .ts or .js", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "real", "index.ts"));
		mkdirSync(join(agentDir, "extensions", "ao-bridge"), { recursive: true });
		write(join(agentDir, "extensions", "shared", "skills.ts"));
		write(join(agentDir, "extensions", "notes.md"), "# notes");

		const plan = planPlugins({ agentDir });
		assert.deepEqual(names(plan), ["real"]);
		const reasons = Object.fromEntries(plan.skipped.map((entry) => [entry.path, entry.reason]));
		assert.equal(reasons[join(agentDir, "extensions", "ao-bridge")], "empty folder");
		assert.match(reasons[join(agentDir, "extensions", "shared")], /shared code/);
		assert.equal(reasons[join(agentDir, "extensions", "notes.md")], "not a .ts or .js file");
	});

	it("takes no extension from a filter in the extensions setting, and reports a path that is not there", () => {
		const agentDir = agent({
			extensions: ["-builtin:opensec-pi-todo", "!~/old/*.ts", "+pinned.ts", "builtin:mcp", join(tmpdir(), "pibolt-no-such.ts")],
		});
		write(join(agentDir, "extensions", "real.ts"));

		const plan = planPlugins({ agentDir });
		assert.deepEqual(names(plan), ["real"]);
		assert.deepEqual(plan.skipped, [
			{ path: join(tmpdir(), "pibolt-no-such.ts"), reason: "in the extensions setting, but not found" },
		]);
	});
});

describe("the manifest and its folder", () => {
	it("imports the type only, loads each plugin with import(), and names it a replaceable built-in", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "pdf-reader", "index.ts"));

		const text = renderManifest(planPlugins({ agentDir }));
		assert.match(text, /^import type \{ InlineExtension \}/m);
		assert.match(
			text,
			/^\t\{ name: "pdf-reader", builtin: true, replaceable: true, factory: lazy\(\(\) => import\("\.\/global\/pdf-reader\/index\.ts"\)\) \},$/m,
		);
		// A value import would evaluate Pi's whole public API at every launch; a static one would join the plugins' top-level
		// code in one function (#129).
		assert.doesNotMatch(text, /^import (?!type )/m);
	});

	it("writes a manifest whose every import() resolves to a file it copied", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "ban-sleep.ts"));
		write(join(agentDir, "extensions", "pdf-reader", "index.ts"));

		const out = join(scratch(), "folder");
		const manifest = writePluginFolder(planPlugins({ agentDir }), out);
		const imports = [...readFileSync(manifest, "utf8").matchAll(/\(\) => import\("\.\/(.+?)"\)/g)];
		assert.equal(imports.length, 2);
		for (const [, path] of imports) assert.ok(readFileSync(join(out, path), "utf8"));
	});

	it("brings along a sibling that is not an extension itself", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "shared", "skills.ts"), "export const skills = [];\n");
		write(join(agentDir, "extensions", "uses-shared", "index.ts"), 'import "../shared/skills.ts";\n');

		const out = join(scratch(), "folder");
		writePluginFolder(planPlugins({ agentDir }), out);
		assert.ok(readFileSync(join(out, "global", "shared", "skills.ts"), "utf8"));
	});

	// Issue #129: imported, the extensions' top-level code joined Pi's in the program's top-level code, one function, which the
	// compiler refuses past 256 KB of bytecode, so a few extensions together stopped the build. #142: required instead, an
	// extension with an `await` at its top level stopped the bundler. The manifest loads each extension with import(), and the
	// entry loads the manifest so, in a build that splits its code: each extension is a file of its own, and they run once each
	// in the order a manifest that imported them ran them, an extension that waits before the next one, with the same values.
	it("each extension is a file of its own, and runs as when the manifest imported it (#129, #142)", (context) => {
		const bun = spawnSync("bun", ["--version"], { encoding: "utf8" });
		if (bun.status !== 0) return context.skip("no bun on PATH");
		const agentDir = agent();
		const ran = (name) => `globalThis.ran.push(${JSON.stringify(name)});\n`;
		write(join(agentDir, "extensions", "shared", "words.ts"), `${ran("shared")}export const words = ["a"];\n`);
		write(
			join(agentDir, "extensions", "alpha.ts"),
			`import { words } from "./shared/words.ts";\n${ran("alpha")}export default () => words;\n`,
		);
		// (Waits at its top level, as @juicesharp/rpiv-ask-user-question does for its translations: #142.)
		write(join(agentDir, "extensions", "beta", "helper.ts"), `${ran("beta helper")}export const two = 2;\n`);
		write(
			join(agentDir, "extensions", "beta", "index.ts"),
			[
				'import { words } from "../shared/words.ts";',
				ran("beta").trim(),
				'const { two } = await import("./helper.ts");',
				ran("beta after await").trim(),
				"export default () => [two, words];",
				"",
			].join("\n"),
		);
		// (CommonJS: imported, its default is module.exports itself.)
		write(join(agentDir, "extensions", "gamma.js"), `${ran("gamma")}module.exports = function gamma() { return 3; };\n`);

		const out = join(scratch(), "build");
		const plan = planPlugins({ agentDir });
		writePluginFolder(plan, join(out, "src"));
		// (The manifest as it was until #142: each extension imported with it.)
		writeFileSync(
			join(out, "src", "imported.ts"),
			[
				...plan.plugins.map((plugin, index) => `import p${index} from "${plugin.importPath}";`),
				`export default [${plan.plugins.map((plugin, index) => `{ name: "${plugin.name}", factory: p${index} }`).join(", ")}];`,
				"",
			].join("\n"),
		);
		writeFileSync(join(out, "start.ts"), "globalThis.ran = [];\n");
		// (As Pi's loader does: each factory called, and waited for, one after the other.)
		const report = [
			"const results = [];",
			"for (const p of plugins) results.push([p.name, String(await p.factory())]);",
			"console.log(JSON.stringify({ ran: globalThis.ran, plugins: results }));",
			"",
		].join("\n");
		writeFileSync(join(out, "imported.ts"), `import "./start.ts";\nimport plugins from "./src/imported.ts";\n${report}`);
		writeFileSync(
			join(out, "loaded.ts"),
			`import "./start.ts";\nconst { default: plugins } = await import("./src/plugins.ts");\n${report}`,
		);
		const build = (entry) => {
			const outdir = join(out, `dist-${entry}`);
			const built = spawnSync(
				"bun",
				["build", "--target=bun", "--format=esm", "--splitting", `./${entry}.ts`, "--outdir", outdir],
				{ cwd: out, encoding: "utf8" },
			);
			assert.equal(built.status, 0, built.stderr);
			const ranIt = spawnSync("bun", [join(outdir, `${entry}.js`)], { encoding: "utf8" });
			assert.equal(ranIt.status, 0, ranIt.stderr);
			const files = readdirSync(outdir).map((name) => readFileSync(join(outdir, name), "utf8"));
			return { files, result: JSON.parse(ranIt.stdout) };
		};
		const imported = build("imported");
		const loaded = build("loaded");

		assert.deepEqual(loaded.result, imported.result);
		assert.deepEqual(loaded.result.ran, ["shared", "alpha", "beta", "beta helper", "beta after await", "gamma"]);
		assert.deepEqual(loaded.result.plugins.at(-1), ["gamma", "3"]);
		// Imported, the extensions' top-level code is all in one file; loaded, each extension's is in a file of its own.
		const fileOf = (files, name) => files.filter((text) => text.includes(`globalThis.ran.push("${name}")`));
		assert.equal(fileOf(imported.files, "alpha")[0], fileOf(imported.files, "beta")[0]);
		const own = ["alpha", "beta", "gamma"].map((name) => fileOf(loaded.files, name));
		for (const files of own) assert.equal(files.length, 1);
		assert.equal(new Set(own.flat()).size, 3);
	});

	// Loader-parity review #4 and #14: TypeScript's CommonJS output (`exports.__esModule` and `exports.default`), whose factory
	// Pi's loader finds with jiti's `default` interop while the manifest took the module's exports object for it ("factory is
	// not a function"); and a file name with a `"` or a `\`, which ended the manifest's string and stopped the build.
	it("takes the factory as Pi's loader does, and any file name", (context) => {
		const bun = spawnSync("bun", ["--version"], { encoding: "utf8" });
		if (bun.status !== 0) return context.skip("no bun on PATH");
		const agentDir = agent();
		const extensions = join(agentDir, "extensions");
		// (tsc's output for `export default function () {}` with `module: commonjs`.)
		write(
			join(extensions, "tsc-cjs.js"),
			'"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\nexports.default = default_1;\nfunction default_1() { return "tsc-cjs"; }\n',
		);
		write(join(extensions, "plain-cjs.js"), 'module.exports = function () { return "plain-cjs"; };\n');
		write(join(extensions, "esm.ts"), 'export default function () { return "esm"; }\n');
		write(join(extensions, "no-factory.js"), "module.exports = { notAFactory: true };\n");
		write(join(extensions, 'quoted "name".ts'), 'export default () => "quoted";\n');
		write(join(extensions, "back\\slash.ts"), 'export default () => "backslash";\n');

		const out = join(scratch(), "build");
		const plan = planPlugins({ agentDir });
		assert.deepEqual(plan.skipped, []);
		writePluginFolder(plan, join(out, "src"));
		writeFileSync(
			join(out, "main.ts"),
			'const { default: plugins } = await import("./src/plugins.ts");\nconst results = [];\nfor (const p of plugins) {\n\ttry { results.push([p.name, await p.factory()]); } catch { results.push([p.name, null]); }\n}\nconsole.log(JSON.stringify(results));\n',
		);
		const built = spawnSync("bun", ["build", "--target=bun", "--format=esm", "--splitting", "./main.ts", "--outdir", "dist"], {
			cwd: out,
			encoding: "utf8",
		});
		assert.equal(built.status, 0, built.stderr);
		const ran = spawnSync("bun", [join(out, "dist", "main.js")], { encoding: "utf8" });
		assert.equal(ran.status, 0, ran.stderr);
		assert.deepEqual(Object.fromEntries(JSON.parse(ran.stdout)), {
			"back-slash": "backslash",
			esm: "esm",
			"no-factory": null,
			"plain-cjs": "plain-cjs",
			"quoted-name": "quoted",
			"tsc-cjs": "tsc-cjs",
		});
	});

	// Every compiled-in extension's module ran before Pi started, turned off or not, and one that threw stopped every start of
	// the build. Each module is imported when its factory is first called, as Pi loads it: one that throws fails then, alone.
	it("runs an extension's module only when its factory is called; one that throws fails alone", (context) => {
		const bun = spawnSync("bun", ["--version"], { encoding: "utf8" });
		if (bun.status !== 0) return context.skip("no bun on PATH");
		const agentDir = agent();
		const ran = (name) => `globalThis.ran.push(${JSON.stringify(name)});\n`;
		write(join(agentDir, "extensions", "alpha.ts"), `${ran("alpha")}export default () => "alpha";\n`);
		write(
			join(agentDir, "extensions", "broken.ts"),
			`${ran("broken")}import { readFileSync } from "node:fs";\nreadFileSync("/pibolt-no-such-dir/package.json");\nexport default () => "broken";\n`,
		);
		write(join(agentDir, "extensions", "off.ts"), `${ran("off")}export default () => "off";\n`);
		write(join(agentDir, "extensions", "gamma.ts"), `${ran("gamma")}export default (pi) => pi;\n`);

		const out = join(scratch(), "build");
		writePluginFolder(planPlugins({ agentDir }), join(out, "src"));
		writeFileSync(
			join(out, "loaded.ts"),
			[
				"globalThis.ran = [];",
				'const { default: plugins } = await import("./src/plugins.ts");',
				'const before = [...globalThis.ran];',
				"const results = [];",
				'for (const p of plugins.filter((p) => p.name !== "off")) {',
				'\ttry { results.push([p.name, await p.factory("api")]); } catch (error) { results.push([p.name, error.code]); }',
				"}",
				"console.log(JSON.stringify({ before, ran: globalThis.ran, results, names: plugins.map((p) => [p.name, p.builtin, p.replaceable]) }));",
				"",
			].join("\n"),
		);
		const outdir = join(out, "dist");
		const built = spawnSync("bun", ["build", "--target=bun", "--format=esm", "--splitting", "./loaded.ts", "--outdir", outdir], {
			cwd: out,
			encoding: "utf8",
		});
		assert.equal(built.status, 0, built.stderr);
		const ranIt = spawnSync("bun", [join(outdir, "loaded.js")], { encoding: "utf8" });
		assert.equal(ranIt.status, 0, ranIt.stderr);
		assert.deepEqual(JSON.parse(ranIt.stdout), {
			before: [],
			ran: ["alpha", "broken", "gamma"],
			results: [
				["alpha", "alpha"],
				["broken", "ENOENT"],
				["gamma", "api"],
			],
			names: [
				["alpha", true, true],
				["broken", true, true],
				["gamma", true, true],
				["off", true, true],
			],
		});
	});

	it("replaces its own output, and refuses a folder holding anything else", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "alpha.ts"));
		const plan = planPlugins({ agentDir });

		const out = join(scratch(), "folder");
		writePluginFolder(plan, out);
		writeFileSync(join(out, "stale.txt"), "from an earlier run");
		writePluginFolder(plan, out);
		assert.throws(() => readFileSync(join(out, "stale.txt"), "utf8"));
	});
});

// Issue #53: bundling resolves import.meta.url to the executable, so an extension lost the skills and prompts beside it.
describe("import.meta in the copies", () => {
	const FILE = "/installed/ext/src/index.ts";
	const URL_OF = JSON.stringify(pathToFileURL(FILE).href);

	it("replaces each property the bundler resolves to the output file, with its value for the installed file", () => {
		const source = [
			"const a = import.meta.url;",
			"const b = [import.meta.dir, import.meta.dirname, import.meta.filename, import.meta.path, import.meta.file];",
		].join("\n");
		assert.equal(
			rewriteCopy(source, FILE),
			[
				`const a = ${URL_OF};`,
				'const b = ["/installed/ext/src", "/installed/ext/src", "/installed/ext/src/index.ts", "/installed/ext/src/index.ts", "index.ts"];',
			].join("\n"),
		);
	});

	it("leaves comments, strings, template text and regular expressions, and other properties", () => {
		const source = [
			"#!/usr/bin/env node",
			"// import.meta.url in a comment",
			"/* import.meta.dir */",
			"const s = \"import.meta.url\" + 'import.meta.url';",
			"const r = /import.meta.url/g;",
			"const t = `import.meta.url`;",
			"const keep = [import.meta.main, import.meta.urls, import.meta.url$, x.import, x.__dirname, x.require(y)];",
		].join("\n");
		assert.equal(rewriteCopy(source, FILE), source);
	});

	it("leaves a class's private names that match the rewritten ones: #require(), #import(), #__dirname", () => {
		const source = [
			"class Store {",
			"	#__dirname() { return 1; }",
			"	#require(id) { return id; }",
			"	#import(id) { return id; }",
			'	get(id) { return [this.#require(id), this?.#import(id), this. #__dirname(), this.#import("@mariozechner/pi-tui")]; }',
			"}",
		].join("\n");
		assert.equal(rewriteCopy(source, FILE), source);
	});

	it("still rewrites require() and __dirname in a module whose class has private fields of those names", () => {
		const REQUIRE = 'process.getBuiltinModule("node:module").createRequire("\\u002finstalled\\u002fext\\u002fsrc\\u002findex.ts")';
		const source = [
			"class Store { #require = (id) => id; #__dirname = 1; m() { this.#require = null; } }",
			"const m = require(name), d = __dirname;",
		].join("\n");
		assert.equal(
			rewriteCopy(source, FILE),
			[
				"class Store { #require = (id) => id; #__dirname = 1; m() { this.#require = null; } }",
				`const m = ${REQUIRE}(name), d = "/installed/ext/src";`,
			].join("\n"),
		);
	});

	it("replaces inside a template literal's expressions, and tells a division from a regular expression", () => {
		assert.equal(
			rewriteCopy("`at ${import.meta.url} in ${ { f: import.meta.file }.f }`", FILE),
			`\`at \${${URL_OF}} in \${ { f: "index.ts" }.f }\``,
		);
		assert.equal(
			rewriteCopy("const n = total / 2 / import.meta.url.length;", FILE),
			`const n = total / 2 / ${URL_OF}.length;`,
		);
		assert.equal(
			rewriteCopy("if (x) return /'/.test(y) ? import.meta.url : 'it\\'s';", FILE),
			`if (x) return /'/.test(y) ? ${URL_OF} : 'it\\'s';`,
		);
	});

	it("takes a / after a condition's parentheses or a block for a regular expression, and after an object for a division", () => {
		// Each regular expression holds a quote: taken for a division, the quote would begin a string to the end of the line.
		for (const source of [
			`if (ok) /"/.test(s); const u = import.meta.url;`,
			`while (m) /'/g.exec(s); const u = import.meta.url;`,
			`for (;;) /"/.test(s) && import.meta.url;`,
			`function f() {} /'/.test(s) && import.meta.url;`,
		]) {
			assert.equal(rewriteCopy(source, FILE), source.replace("import.meta.url", URL_OF), source);
		}
		for (const source of [
			`const n = f(x) / y; const s = '/'; const u = import.meta.url;`,
			`const n = { a: 1 } / y; const s = '/'; const u = import.meta.url;`,
			`const n = (() => {}) / y; const s = '/'; const u = import.meta.url;`,
		]) {
			assert.equal(rewriteCopy(source, FILE), source.replace("import.meta.url", URL_OF), source);
		}
	});

	it("in a .jsx or .tsx file, takes JSX text and attribute strings for text, and its {} for code", () => {
		const TSX = "/installed/ext/src/view.tsx";
		const url = JSON.stringify(pathToFileURL(TSX).href);
		const cases = [
			["const x = <div><span>it's</span>{import.meta.url}</div>;", `const x = <div><span>it's</span>{${url}}</div>;`],
			[
				'const x = <img src={import.meta.url} alt="import.meta.url" />;',
				`const x = <img src={${url}} alt="import.meta.url" />;`,
			],
			[
				"const x = <>{items.map((i) => <li key={i}>{import.meta.file}</li>)}</>;",
				'const x = <>{items.map((i) => <li key={i}>{"view.tsx"}</li>)}</>;',
			],
			["const x = <p>import.meta.url</p>; const u = import.meta.url;", `const x = <p>import.meta.url</p>; const u = ${url};`],
			["const id = <T,>(x: T) => x; const u = import.meta.url;", `const id = <T,>(x: T) => x; const u = ${url};`],
			["const less = a < b && c > d; const u = import.meta.url;", `const less = a < b && c > d; const u = ${url};`],
		];
		for (const [source, expected] of cases) assert.equal(rewriteCopy(source, TSX), expected, source);
		// (A .ts file has no JSX: there `<number>value` is a type assertion.)
		assert.equal(
			rewriteCopy("const n = <number>value; const u = import.meta.url;", FILE),
			`const n = <number>value; const u = ${URL_OF};`,
		);
	});

	it("keeps line numbers, and writes any path as a valid string literal", () => {
		assert.equal(rewriteCopy("f(import\n\t.meta\n\t.url);\ng();", FILE), `f(${URL_OF}\n\n);\ng();`);
		const odd = '/home/o"brien/a\\b/ext.ts';
		assert.equal(rewriteCopy("x = import.meta.filename;", odd), `x = ${JSON.stringify(odd)};`);
	});

	// Loader-parity review #5: the bundler resolves these per module, against the copy, which `pi-bolt compile` deletes, or
	// leaves them to resolve from the executable's own file system (/$bunfs). Loaded from its files, a module finds them
	// from where it is installed.
	it("pins __dirname and __filename, and resolves require.resolve, import.meta.resolve, require(x) and import(x) from the installed file", () => {
		const pinned = rewriteCopy(
			[
				'const data = join(__dirname, "data.txt"), self = __filename;',
				"const o = { a: __dirname, b: 1, c: __filename };",
				"const p = { __dirname: 1, __filename() {} };",
				'const r = require.resolve("./data.txt");',
				'const lit = require("./literal.cjs"), dyn = require(name);',
				'const imported = [import("./literal.ts"), import(`./template-${x}.ts`), import(name), import(name, { with: { type: "json" } })];',
				'const url = import.meta.resolve("./data.txt");',
			].join("\n"),
			FILE,
		);
		// (A path put into code is a string literal with its `/` escaped, as any `<`, `>` and line separator.)
		const SRC = '"\\u002finstalled\\u002fext\\u002fsrc"';
		const REQUIRE = 'process.getBuiltinModule("node:module").createRequire("\\u002finstalled\\u002fext\\u002fsrc\\u002findex.ts")';
		const lines = pinned.split("\n");
		assert.equal(lines[0], 'const data = join("/installed/ext/src", "data.txt"), self = "/installed/ext/src/index.ts";');
		assert.equal(lines[1], 'const o = { a: "/installed/ext/src", b: 1, c: "/installed/ext/src/index.ts" };');
		assert.equal(lines[2], "const p = { __dirname: 1, __filename() {} };");
		assert.equal(lines[3], `const r = ${REQUIRE}.resolve("./data.txt");`);
		assert.equal(lines[4], `const lit = require("./literal.cjs"), dyn = ${REQUIRE}(name);`);
		assert.match(lines[5], /^const imported = \[import\("\.\/literal\.ts"\), \(\(s, o\) => import\(/);
		// (A template literal with a `${}` is an expression too: #193.)
		assert.match(lines[5], /\)\(`\.\/template-\$\{x\}\.ts`\), /);
		assert.equal(lines[5].split(`Bun.resolveSync(s, ${SRC})`).length - 1, 3);
		assert.ok(lines[6].startsWith(`const url = ((s) => { const p = Bun.resolveSync(s, ${SRC});`), lines[6]);
		assert.equal(lines.length, 7);
	});

	it("pins __dirname and __filename given as shorthand properties", () => {
		const DIR = '"/installed/ext/src"';
		const SELF = '"/installed/ext/src/index.ts"';
		for (const [source, expected] of [
			["const info = { __dirname };", `const info = { __dirname: ${DIR} };`],
			["use({ a: f(1, 2), __dirname, __filename });", `use({ a: f(1, 2), __dirname: ${DIR}, __filename: ${SELF} });`],
			["return {\n\t__filename,\n};", `return {\n\t__filename: ${SELF},\n};`],
			["const o = { paths: [a, __dirname, b], __dirname };", `const o = { paths: [a, ${DIR}, b], __dirname: ${DIR} };`],
			["const s = `${__dirname}`, o = { f: f(a, __dirname, b) };", `const s = \`\${${DIR}}\`, o = { f: f(a, ${DIR}, b) };`],
		]) {
			assert.equal(rewriteCopy(source, FILE), expected);
		}
		// (After a call whose specifier is resolved as it runs, whose brackets are the module's too.)
		const calls = rewriteCopy("const o = { a: require(name), __dirname, b: import(name), __filename };", FILE);
		assert.ok(calls.includes(`(name), __dirname: ${DIR}, b: `), calls);
		assert.ok(calls.endsWith(`(name), __filename: ${SELF} };`), calls);
	});

	it("preserves the property names when a comment follows __dirname or __filename", () => {
		const source = [
			"const paths = { __dirname /* installed directory */, __filename // entry",
			"};",
			"const custom = { __dirname /* key */: 2, __filename /* method */() {} };",
			"class C { get __dirname() { return 2; } __filename() {} }",
		];
		assert.equal(
			rewriteCopy(source.join("\n"), FILE),
			['const paths = { __dirname: "/installed/ext/src" /* installed directory */, __filename: "/installed/ext/src/index.ts" // entry', ...source.slice(1)].join("\n"),
		);
	});

	it("pins __dirname in an array, and leaves it alone where an array pattern declares it", () => {
		const DIR = '"/installed/ext/src"';
		for (const source of [
			"const [a, __dirname, b] = list;\nuse(__dirname);",
			"let [__dirname] = list;\nuse(__dirname);",
			"const { a: [b, ...__dirname] } = list;\nuse(__dirname);",
			"const [a, [b, __dirname]]: [string, string[]] = list;\nuse(__dirname);",
			"for (const [a, __dirname] of list) use(__dirname);",
			"const f = ([a, __dirname]) => __dirname;",
			"function f(a, [__dirname, b]: string[]): string { return __dirname; }",
		]) {
			assert.equal(rewriteCopy(source, FILE), source);
		}
		for (const source of [
			"const [a]: string[] = [b, __dirname];",
			"for (const [a] of [[b, __dirname]]) use(a);",
			"const { a } = b, c = [d, __dirname];",
			"cache[__dirname] = use(a, [b, __dirname]);",
			"const a = b ? use(c, [d, __dirname]) : {};",
		]) {
			assert.equal(rewriteCopy(source, FILE), source.replaceAll("__dirname", DIR));
		}
	});

	it("leaves __dirname, __filename and require alone in a module that declares its own", () => {
		for (const source of [
			"const __dirname = dirname(fileURLToPath(import.meta.url));\nexport const d = __dirname;",
			"var __filename = x;\nexport const f = __filename;",
			"(function (exports, require, module, __filename, __dirname) { use(__dirname, __filename); })();",
			'import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);\nrequire(name);',
			"const f = ({ __dirname, __filename }) => [__dirname, __filename];",
			"function f({ __dirname }) { return { __dirname }; }",
			"const { __dirname } = paths, { a: { __filename } } = paths;\nuse({ __dirname });\nuse({ __filename });",
			"let a = { __dirname } = paths;\nuse(__dirname);",
			"for (const { __dirname } of list) use({ __dirname });",
			'import { __dirname } from "./paths.js";\nexport default { __dirname };',
			"try { x(); } catch (__dirname) { use(__dirname); }\nconst __filename = 1;",
			"class A { __dirname = 1; m() { return this.__dirname; } }\nlet __filename;",
		]) {
			const pinned = rewriteCopy(source, FILE);
			for (const name of ["__dirname", "__filename"]) {
				assert.equal(pinned.split(name).length, source.split(name).length, `${name} in ${source}`);
			}
			assert.doesNotMatch(pinned, /getBuiltinModule/);
		}
	});

	it("keeps bindings in renamed properties, rest patterns, later declarators and arrow parameters", () => {
		for (const source of [
			"const { filename: __filename, dirname: __dirname } = paths; use(__filename, __dirname);",
			"const f = ({ dir: __dirname }) => __dirname;",
			"const { first, ...__filename } = values; use(__filename);",
			"const marker = 1, [__dirname] = paths; use(__dirname);",
			"const f = __dirname => __dirname;",
			"const f = (__dirname: string) => __dirname;",
			"function f(__filename?: string): string { return __filename ?? ''; }",
			"const g = require => require(name);",
		]) {
			assert.equal(rewriteCopy(source, FILE), source);
		}
	});

	it("finds data files, modules and packages from the installed file once the copy is gone (#5)", (context) => {
		const bun = spawnSync("bun", ["--version"], { encoding: "utf8" });
		if (bun.status !== 0) return context.skip("no bun on PATH");
		const agentDir = agent();
		const extension = join(agentDir, "extensions", "finds-files");
		write(join(extension, "data.txt"), "data");
		write(join(extension, "dyn.cjs"), 'module.exports = "dyn";\n');
		write(join(extension, "dyn-esm.ts"), 'export default "dyn-esm";\n');
		write(join(extension, "node_modules", "late-pkg", "package.json"), JSON.stringify({ name: "late-pkg", main: "index.js" }));
		write(join(extension, "node_modules", "late-pkg", "index.js"), 'module.exports = "late";\n');
		// (As node-gyp-build and bindings load a native addon: by a path from __dirname.)
		write(
			join(extension, "node_modules", "addon-like", "index.js"),
			'const { join } = require("node:path");\nmodule.exports = require(join(__dirname, "build", "addon.cjs"));\n',
		);
		write(join(extension, "node_modules", "addon-like", "build", "addon.cjs"), 'module.exports = "addon";\n');
		write(join(extension, "node_modules", "addon-like", "package.json"), JSON.stringify({ name: "addon-like", main: "index.js" }));
		write(join(extension, "package.json"), JSON.stringify({ name: "finds-files", dependencies: { "addon-like": "1" } }));
		write(
			join(extension, "index.ts"),
			[
				'import { readFileSync } from "node:fs";',
				'import { join } from "node:path";',
				'import addon from "addon-like";',
				"const name = (n: string) => n;",
				"export default async () => ({",
				'	data: readFileSync(join(__dirname, "data.txt"), "utf8"),',
				"	file: __filename,",
				'	resolved: require.resolve("./data.txt"),',
				'	dyn: require(name("./dyn.cjs")),',
				'	dynEsm: (await import(name("./dyn-esm.ts"))).default,',
				'	pkg: (await import(name("late-pkg"))).default,',
				'	url: import.meta.resolve("./data.txt"),',
				"	addon,",
				"});",
				"",
			].join("\n"),
		);

		const out = join(scratch(), "build");
		writePluginFolder(planPlugins({ agentDir }), join(out, "src"));
		writeFileSync(
			join(out, "main.ts"),
			'const { default: plugins } = await import("./src/plugins.ts");\nconsole.log(JSON.stringify(await plugins[0].factory()));\n',
		);
		const built = spawnSync("bun", ["build", "--target=bun", "--format=esm", "--splitting", "./main.ts", "--outdir", "dist"], {
			cwd: out,
			encoding: "utf8",
		});
		assert.equal(built.status, 0, built.stderr);
		// (As after `pi-bolt compile`: the copies are gone.)
		rmSync(join(out, "src"), { recursive: true, force: true });
		const ran = spawnSync("bun", [join(out, "dist", "main.js")], { encoding: "utf8" });
		assert.equal(ran.status, 0, ran.stderr);
		// (Every path is the real one, as loaded from its files: Pi's loader imports the extension by its real path.)
		const real = realpathSync(extension);
		assert.deepEqual(JSON.parse(ran.stdout), {
			data: "data",
			file: join(real, "index.ts"),
			resolved: join(real, "data.txt"),
			dyn: "dyn",
			dynEsm: "dyn-esm",
			pkg: "late",
			url: pathToFileURL(join(real, "data.txt")).href,
			addon: "addon",
		});
	});

	// Issue #193: the bundler bundles neither `import("./" + name)` nor `` import(`./${name}`) ``, nor any file they may name,
	// and leaves them to resolve from /$bunfs. A webpack build loads its split chunks so: @cursor/sdk/sqlite's ESM build
	// failed with "Cannot find module './19.js'" compiled in.
	it("resolves an import() or require() of a specifier built from a string from the installed file, and leaves one of a whole string (#193)", () => {
		const RESOLVE = `Bun.resolveSync(s, "\\u002finstalled\\u002fext\\u002fsrc")`;
		const REQUIRE = 'process.getBuiltinModule("node:module").createRequire("\\u002finstalled\\u002fext\\u002fsrc\\u002findex.ts")';
		for (const source of [
			'var s = import("./" + _.u(t)).then(p);',
			"const m = await import(`./chunks/${id}.js`);",
			'const m = await import("./chunks/" + id + ".js", { with: { type: "json" } });',
			"const m = await import(\n\t'./' + id\n);",
		]) {
			const rewritten = rewriteCopy(source, FILE);
			assert.ok(rewritten.includes(RESOLVE), `${source}\n${rewritten}`);
			assert.equal(rewritten.split("\n").length, source.split("\n").length, source);
		}
		assert.equal(rewriteCopy('const c = require("./" + id + ".js");', FILE), `const c = ${REQUIRE}("./" + id + ".js");`);
		for (const source of [
			'import("./a.js"); import( "./a.js" ); import("./a.js" /* a chunk */); import("./a.js", { with: { type: "json" } });',
			"import(`./a.js`); import('./a.js');",
			'const a = require("./a.cjs").a, b = require("./b.cjs")[0];',
			'const c = "import(\\"./\\" + x)"; import();',
		]) {
			assert.equal(rewriteCopy(source, FILE), source);
		}
	});

	it("loads a webpack build's split chunks from the installed package once the copy is gone (#193)", (context) => {
		const bun = spawnSync("bun", ["--version"], { encoding: "utf8" });
		if (bun.status !== 0) return context.skip("no bun on PATH");
		const agentDir = agent({ packages: ["npm:uses-chunked"] });
		installPackage(agentDir, "uses-chunked", { type: "module", pi: { extensions: ["./index.js"] }, dependencies: { chunked: "1" } }, []);
		write(
			join(agentDir, "npm", "node_modules", "uses-chunked", "index.js"),
			'import { load, loadTemplate, loadRequired } from "chunked";\nexport default async () => ({ esm: await load(19), template: await loadTemplate(19), cjs: loadRequired(52) });\n',
		);
		const chunked = installPackage(agentDir, "chunked", { type: "module", main: "./dist/main.js" }, []);
		// (As webpack's ESM output loads a chunk: `import("./" + __webpack_require__.u(chunkId))`.)
		write(
			join(chunked, "dist", "main.js"),
			[
				'import required from "./required.cjs";',
				"const _ = { u: (id) => id + \".js\" };",
				"export const load = async (id) => (await import(\"./\" + _.u(id))).value;",
				"export const loadTemplate = async (id) => (await import(`./${_.u(id)}`)).value;",
				"export const loadRequired = required;",
				"",
			].join("\n"),
		);
		write(join(chunked, "dist", "required.cjs"), 'module.exports = (id) => require("./" + id + ".cjs");\n');
		write(join(chunked, "dist", "19.js"), 'export const value = "chunk 19";\n');
		write(join(chunked, "dist", "52.cjs"), 'module.exports = "chunk 52";\n');

		const out = join(scratch(), "build");
		writePluginFolder(planPlugins({ agentDir }), join(out, "src"));
		writeFileSync(
			join(out, "main.ts"),
			'const { default: plugins } = await import("./src/plugins.ts");\nconsole.log(JSON.stringify(await plugins[0].factory()));\n',
		);
		const built = spawnSync("bun", ["build", "--target=bun", "--format=esm", "--splitting", "./main.ts", "--outdir", "dist"], {
			cwd: out,
			encoding: "utf8",
		});
		assert.equal(built.status, 0, built.stderr);
		// (As after `pi-bolt compile`: the copies are gone, and the build's folder has no chunk of the package.)
		rmSync(join(out, "src"), { recursive: true, force: true });
		const ran = spawnSync("bun", [join(out, "dist", "main.js")], { encoding: "utf8" });
		assert.equal(ran.status, 0, ran.stderr);
		assert.deepEqual(JSON.parse(ran.stdout), { esm: "chunk 19", template: "chunk 19", cjs: "chunk 52" });
	});

	it("pins the copies to the installed files, and leaves the installed files as they were", async () => {
		const agentDir = agent({ packages: ["npm:uses-dep"] });
		const extension = join(agentDir, "extensions", "with-skills");
		const RESOLVES = [
			'import { dirname, join } from "node:path";',
			'import { fileURLToPath } from "node:url";',
			'export const skills = () => join(dirname(fileURLToPath(import.meta.url)), "..", "skills");',
			"export default () => {};",
			"",
		].join("\n");
		write(join(extension, "package.json"), JSON.stringify({ type: "module", pi: { extensions: ["./src/index.js"] } }));
		write(join(extension, "src", "index.js"), RESOLVES);
		write(join(extension, "skills", "probe", "SKILL.md"), "---\nname: probe\n---\n");
		installPackage(agentDir, "uses-dep", { pi: { extensions: ["./index.js"] }, dependencies: { dep: "1" } }, []);
		write(join(agentDir, "npm", "node_modules", "uses-dep", "index.js"), "export default () => {};\n");
		const dep = installPackage(agentDir, "dep", { type: "module" }, []);
		write(join(dep, "index.js"), "export const here = import.meta.dirname;\n");
		// (An installed file may be read-only, and its copy keeps the mode.)
		chmodSync(join(dep, "index.js"), 0o444);

		const out = join(scratch(), "folder");
		writePluginFolder(planPlugins({ agentDir }), out);

		const copy = await import(pathToFileURL(join(out, "global", "with-skills", "src", "index.js")).href);
		// (Pinned to the real path, as Pi's loader imports the installed file: /var is /private/var on macOS.)
		assert.equal(copy.skills(), join(realpathSync(extension), "skills"));
		assert.equal(readFileSync(join(extension, "src", "index.js"), "utf8"), RESOLVES);
		// (A dependency is pinned to its real path: where it is when the installed extension imports it, as Node resolves links.)
		assert.equal(
			readFileSync(join(out, "node_modules", "dep", "index.js"), "utf8"),
			`export const here = ${JSON.stringify(realpathSync(dep))};\n`,
		);
		assert.equal(readFileSync(join(dep, "index.js"), "utf8"), "export const here = import.meta.dirname;\n");
	});
});

// Issue #174: Pi's loader gives an extension its modules under the names they had before (@mariozechner/pi-*), and
// @sinclair/typebox, and the pi-ai root's compat entry; the build resolved none of these as Pi does, and stopped.
describe("Pi's other names for its modules in the copies", () => {
	const FILE = "/installed/ext/index.ts";

	it("are the names VIRTUAL_MODULES gives: each name Pi's loader has, the module the build resolves for it", () => {
		const virtual = readFileSync(
			new URL("../packages/coding-agent/src/core/extensions/virtual-modules.ts", import.meta.url),
			"utf8",
		);
		// (Each module by the variable it is imported as: `import * as bundledPiTui from "@earendil-works/pi-tui";`. The
		// coding agent's is its own index.)
		const modules = new Map(
			[...virtual.matchAll(/^import \* as (\w+) from "([^"]+)";$/gm)].map(([, name, from]) => [
				name,
				from === "../../index.ts"
					? "@earendil-works/pi-coding-agent"
					: from === "./pi-ai-extension-view.ts"
						? "@earendil-works/pi-coding-agent/pi-ai-extension-view"
						: from,
			]),
		);
		const named = [...virtual.matchAll(/^\t"?([^":\s]+)"?: (\w+),$/gm)].map(([, name, module]) => [name, modules.get(module)]);
		assert.ok(named.length >= 20, `VIRTUAL_MODULES not found in virtual-modules.ts (${named.length} names)`);
		for (const [name, module] of named) {
			assert.equal(PI_MODULE_ALIASES[name] ?? name, module, name);
		}
		assert.deepEqual(
			Object.keys(PI_MODULE_ALIASES).filter((name) => !named.some(([known]) => known === name)),
			[],
		);
	});

	it("are replaced where a module is imported by one: import, export, import(), require()", () => {
		const source = [
			'import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";',
			"import { matchesKey } from '@mariozechner/pi-tui';",
			'import "@mariozechner/pi-agent-core";',
			'export * from "@sinclair/typebox/value";',
			'const ai = await import( "@mariozechner/pi-ai" );',
			'const compat = await import("@earendil-works/pi-ai", { with: {} });',
			'const { Type } = require("@sinclair/typebox");',
			'import oauth = require("@mariozechner/pi-ai/oauth");',
		].join("\n");
		assert.equal(
			rewriteCopy(source, FILE),
			[
				'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
				'import { matchesKey } from "@earendil-works/pi-tui";',
				'import "@earendil-works/pi-agent-core";',
				'export * from "typebox/value";',
				'const ai = await import( "@earendil-works/pi-coding-agent/pi-ai-extension-view" );',
				'const compat = await import("@earendil-works/pi-coding-agent/pi-ai-extension-view", { with: {} });',
				'const { Type } = require("typebox");',
				'import oauth = require("@earendil-works/pi-ai/oauth");',
			].join("\n"),
		);
	});

	it("are left where nothing is imported by them, and other names are left", () => {
		const source = [
			'const name = "@mariozechner/pi-tui"; // import "@mariozechner/pi-tui"',
			'/* from "@sinclair/typebox" */ log(`import("@mariozechner/pi-ai")`);',
			'loader.require("@mariozechner/pi-tui"); f("@mariozechner/pi-tui");',
			'import { x } from "@mariozechner/pi-tui/dist/utils.js"; import { y } from "@mariozechner/clipboard";',
			'import { z } from "@earendil-works/pi-ai/models"; import { w } from "constructor";',
		].join("\n");
		assert.equal(rewriteCopy(source, FILE), source);
		// (Part of a specifier built as it runs: the require() is from the installed file (#193), the name as it is.)
		assert.match(
			rewriteCopy('require("@mariozechner/pi-tui" + suffix);', FILE),
			/^process\.getBuiltinModule\("node:module"\)\.createRequire\([^)]*\)\("@mariozechner\/pi-tui" \+ suffix\);$/,
		);
	});

	it("resolves static import() and require() aliases with comments or a template literal", () => {
		const tagged = "const data = from`@mariozechner/pi-tui`;";
		assert.equal(rewriteCopy(tagged, FILE), tagged);
		for (const source of [
			'const m = import(/* chunk */ "@mariozechner/pi-tui");',
			'const m = require("@mariozechner/pi-tui" /* alias */);',
			'const m = import("@mariozechner/pi-tui" // alias\n);',
			"const m = require(`@mariozechner/pi-tui`);",
		]) {
			assert.equal(rewriteCopy(source, FILE), source.replace("@mariozechner", "@earendil-works").replaceAll("`", '"'));
		}
	});

	it("are replaced in the copies of extensions and of their dependencies, and not in the installed files", () => {
		const agentDir = agent({ packages: ["npm:old-names"] });
		const OLD = 'import { matchesKey } from "@mariozechner/pi-tui";\nexport default () => matchesKey;\n';
		write(join(agentDir, "extensions", "old.ts"), OLD);
		installPackage(agentDir, "old-names", { pi: { extensions: ["./index.js"] }, dependencies: { helper: "1" } }, []);
		write(join(agentDir, "npm", "node_modules", "old-names", "index.js"), "export default () => {};\n");
		const helper = installPackage(agentDir, "helper", { type: "module" }, []);
		write(join(helper, "index.js"), 'export { Type } from "@sinclair/typebox";\n');

		const out = join(scratch(), "folder");
		writePluginFolder(planPlugins({ agentDir }), out);

		assert.equal(readFileSync(join(out, "global", "old.ts"), "utf8"), OLD.replace("@mariozechner", "@earendil-works"));
		assert.equal(readFileSync(join(out, "node_modules", "helper", "index.js"), "utf8"), 'export { Type } from "typebox";\n');
		assert.equal(readFileSync(join(agentDir, "extensions", "old.ts"), "utf8"), OLD);
	});

	it("are not hidden by an extension's own tsconfig.json or jsconfig.json, which are not copied", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "typed", "index.ts"));
		write(join(agentDir, "extensions", "typed", "tsconfig.json"), "{}\n");
		write(join(agentDir, "extensions", "typed", "web", "jsconfig.json"), "{}\n");
		const out = join(scratch(), "folder");
		writePluginFolder(planPlugins({ agentDir }), out);
		assert.deepEqual(readdirSync(join(out, "global", "typed")).sort(), ["index.ts", "web"]);
		assert.deepEqual(readdirSync(join(out, "global", "typed", "web")), []);
	});
});

describe("source maps and type declarations", () => {
	it("are not copied, and folders with such names are", () => {
		const agentDir = agent();
		const extension = join(agentDir, "extensions", "demo.map");
		write(join(extension, "index.ts"));
		write(join(extension, "index.js.map"), "{}\n");
		write(join(extension, "types.d.ts"), "export {};\n");
		write(join(extension, "node_modules", "example.map", "index.js"), "export default 1;\n");
		const out = join(scratch(), "folder");
		writePluginFolder(planPlugins({ agentDir }), out);
		assert.deepEqual(readdirSync(join(out, "global", "demo.map")).sort(), ["index.ts", "node_modules"]);
		assert.deepEqual(readdirSync(join(out, "global", "demo.map", "node_modules")), ["example.map"]);
	});
});

describe("the command", () => {
	it("does not write a folder named --json when --out has no path", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "hello.ts"));
		const cwd = scratch();
		const result = spawnSync(
			process.execPath,
			[fileURLToPath(GENERATOR_URL), "--agent-dir", agentDir, "--out", "--json"],
			{ cwd, encoding: "utf8" },
		);
		assert.equal(result.status, 1);
		assert.equal(result.stderr, "error: --out needs a value\n");
		assert.deepEqual(readdirSync(cwd), []);
	});

	it("stops at an --exclude that names no extension, and lists the extensions (#174)", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "hello.ts"));
		const generator = fileURLToPath(new URL("./gen-plugin-manifest.mjs", import.meta.url));
		const result = spawnSync(
			process.execPath,
			[generator, "--out", join(scratch(), "out"), "--agent-dir", agentDir, "--exclude", "@mariozechner/pi-tui"],
			{ encoding: "utf8" },
		);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /^error: no extension is named @mariozechner\/pi-tui\. The extensions here are hello /);
	});

	it("stops at an --only or --exclude without a name", () => {
		const agentDir = agent();
		write(join(agentDir, "extensions", "hello.ts"));
		const generator = fileURLToPath(new URL("./gen-plugin-manifest.mjs", import.meta.url));
		for (const option of ["--only", "--exclude"]) {
			const result = spawnSync(
				process.execPath,
				[generator, "--out", join(scratch(), "out"), "--agent-dir", agentDir, option, " , "],
				{ encoding: "utf8" },
			);
			assert.equal(result.status, 1);
			assert.equal(result.stderr, `error: ${option} needs a list of names\n`);
		}
	});

	it("runs when started through a link to it, as /var is to /private/var on macOS: in a checkout and in a kit", () => {
		for (const file of ["./gen-plugin-manifest.mjs", "../packages/coding-agent/src/gen-plugin-manifest.mjs"]) {
			const link = join(scratch(), "gen-plugin-manifest.mjs");
			symlinkSync(fileURLToPath(new URL(file, import.meta.url)), link);
			const result = spawnSync(process.execPath, [link, "--help"], { encoding: "utf8" });
			assert.equal(result.status, 0, result.stderr);
			assert.match(result.stdout, /^Usage: scripts\/gen-plugin-manifest\.mjs/, file);
		}
	});
});

describe("the agent directory", () => {
	it("follows PI_CODING_AGENT_DIR, then ~/.pi/agent", () => {
		assert.equal(defaultAgentDir({ PI_CODING_AGENT_DIR: "/somewhere/agent" }), "/somewhere/agent");
		assert.match(defaultAgentDir({}), /[\\/]\.pi[\\/]agent$/);
	});
});
