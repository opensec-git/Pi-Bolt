// What an extension loaded from disk may use although Pi itself does not: the compiler sees only what Pi uses, and scripts/build-pi.sh
// lists what it has to keep besides (compile.trim). And the package manager in the executable (BUN_BE_BUN=1), which installs extensions
// where npm is not, and runs install.sh's scripts.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = (name) => import(name);
const dir = mkdtempSync(join(tmpdir(), "pibolt-apis-"));

const checks = {
	"node:sqlite": async () => new (await load("node:sqlite")).DatabaseSync(":memory:").prepare("select 1 as x").get().x === 1,
	"bun:sqlite": async () => new (await load("bun:sqlite")).Database(":memory:").query("select 41 + 1 as x").get().x === 42,
	"node:inspector": async () => typeof (await load("node:inspector")).Session === "function",
	"node:repl": async () => typeof (await load("node:repl")).start === "function",
	"every builtin module": async () => {
		const missing = [];
		for (const name of builtinModules) await load(name).catch(() => missing.push(name));
		if (missing.length) throw new Error(missing.join(", "));
		return true;
	},
	"node:test": async () => typeof (await load("node:test")).test === "function",
	WebAssembly: () => new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])) instanceof WebAssembly.Module,
	URLPattern: () => new URLPattern({ pathname: "/a/:b" }).test("https://x/a/c"),
	Temporal: () => String(Temporal.PlainDate.from("2026-01-02")) === "2026-01-02",
	"Bun.$": async () => (await Bun.$`echo hi`.text()).trim() === "hi",
	"Bun.YAML": () => Bun.YAML.parse("a: 1").a === 1,
	"Bun.TOML": () => Bun.TOML.parse("a = 1").a === 1,
	"Bun.JSON5": () => Bun.JSON5.parse("{a: 1}").a === 1,
	"Bun.JSONC": () => Bun.JSONC.parse('{"a": 1,}').a === 1,
	"Bun.XML": () => Bun.XML.parse("<a>1</a>").a === "1",
	"Bun.markdown": () => Bun.markdown.html("# a").includes("<h1>"),
	HTMLRewriter: () => new HTMLRewriter().transform("<a></a>") === "<a></a>",
	"Bun.password": async () => Bun.password.verify("x", await Bun.password.hash("x", { algorithm: "bcrypt", cost: 4 })),
	"Bun.color": () => Bun.color("red", "hex") === "#ff0000",
	"Bun.Cookie": () => new Bun.Cookie("a", "b").value === "b",
	"Bun.CSRF": () => Bun.CSRF.verify(Bun.CSRF.generate("s"), { secret: "s" }),
	"Bun.Archive": async () => (await new Bun.Archive({ "a.txt": "x" }).bytes()).length > 0,
	"Bun.Image": () => new Bun.Image(new Uint8Array(8)) instanceof Bun.Image,
	"Bun.SQL": () => typeof new Bun.SQL("postgres://u:p@127.0.0.1:1/x").options === "object",
	"Bun.RedisClient": () => new Bun.RedisClient("redis://127.0.0.1:1").connected === false,
	"Bun.S3Client": () => new Bun.S3Client({ accessKeyId: "a", secretAccessKey: "b", bucket: "c" }).presign("x").includes("Signature"),
	"Bun.FileSystemRouter": () => typeof new Bun.FileSystemRouter({ dir, style: "nextjs" }).routes === "object",
	"Bun.Transpiler": () => new Bun.Transpiler({ loader: "ts" }).transformSync("let a: number = 1").includes("let a = 1"),
	"Bun.build": async () => {
		writeFileSync(join(dir, "entry.js"), "console.log(1)");
		return (await Bun.build({ entrypoints: [join(dir, "entry.js")] })).success;
	},
	"BUN_BE_BUN=1 script.js": () => {
		writeFileSync(join(dir, "script.js"), 'process.stdout.write(require("node:crypto").createHash("sha256").update(process.argv[2]).digest("hex"))');
		const { stdout } = spawnSync(process.execPath, ["./script.js", "abc"], { cwd: dir, env: { ...process.env, BUN_BE_BUN: "1" } });
		return String(stdout).startsWith("ba7816bf");
	},
	"BUN_BE_BUN=1 install": () => {
		mkdirSync(join(dir, "dep"));
		writeFileSync(join(dir, "dep", "package.json"), '{"name": "dep", "version": "1.2.3"}');
		writeFileSync(join(dir, "package.json"), '{"name": "root", "dependencies": {"dep": "file:./dep"}}');
		const { status, stderr } = spawnSync(process.execPath, ["install"], { cwd: dir, env: { ...process.env, BUN_BE_BUN: "1" } });
		if (status !== 0) throw new Error(String(stderr).trim());
		return JSON.parse(readFileSync(join(dir, "node_modules", "dep", "package.json"), "utf8")).version === "1.2.3";
	},
};

export default async function () {
	const failed = [];
	for (const [name, check] of Object.entries(checks)) {
		try {
			if (!(await check())) failed.push(`${name} (another result)`);
		} catch (error) {
			failed.push(`${name} (${String(error?.message ?? error).slice(0, 80)})`);
		}
	}
	rmSync(dir, { recursive: true, force: true });
	console.log(failed.length ? `runtime-apis failed: ${failed.join(", ")}` : `runtime-apis: ${Object.keys(checks).length} work`);
	process.exit(failed.length ? 1 : 0);
}
