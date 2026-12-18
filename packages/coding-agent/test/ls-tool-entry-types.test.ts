import { execFileSync } from "child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { readdir, stat } from "fs/promises";
import { createRequire } from "module";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLsToolDefinition } from "../src/core/tools/ls.ts";
import { pathExists } from "../src/core/tools/path-utils.ts";

describe("ls tool entry types", () => {
	let dir: string;
	// Custom operations take the path that stats every entry, as the tool did before it used the entries' types.
	const statEveryEntry = () =>
		createLsToolDefinition(dir, { operations: { exists: pathExists, stat, readdir: (path) => readdir(path) } });

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-ls-types-"));
	});

	afterEach(() => {
		if (existsSync(join(dir, "unsearchable"))) chmodSync(join(dir, "unsearchable"), 0o755);
		rmSync(dir, { recursive: true, force: true });
	});

	async function run(tool: ReturnType<typeof createLsToolDefinition>, args: { path?: string; limit?: number }) {
		try {
			const result = await tool.execute("id", args, undefined, undefined, undefined as never);
			return { content: result.content, details: result.details };
		} catch (error) {
			return { error: (error as Error).message };
		}
	}

	it("lists what stat-ing every entry lists", async () => {
		mkdirSync(join(dir, "Folder"));
		mkdirSync(join(dir, ".hidden-dir"));
		writeFileSync(join(dir, "file.txt"), "x");
		writeFileSync(join(dir, ".dotfile"), "x");
		writeFileSync(join(dir, "été.md"), "x");
		writeFileSync(join(dir, "Zeta"), "x");
		writeFileSync(join(dir, "alpha"), "x");
		for (let i = 0; i < 30; i++) writeFileSync(join(dir, `n${i}`), "x");
		symlinkSync(join(dir, "Folder"), join(dir, "link-to-dir"));
		symlinkSync(join(dir, "file.txt"), join(dir, "link-to-file"));
		symlinkSync(join(dir, "missing"), join(dir, "broken-link"));
		symlinkSync(join(dir, "loop-b"), join(dir, "loop-a"));
		symlinkSync(join(dir, "loop-a"), join(dir, "loop-b"));
		if (process.platform !== "win32") execFileSync("mkfifo", [join(dir, "fifo")]);
		// Read but not searched: every stat in it fails, so it lists as empty.
		mkdirSync(join(dir, "unsearchable"));
		writeFileSync(join(dir, "unsearchable", "inside"), "x");
		mkdirSync(join(dir, "unsearchable", "sub"));
		chmodSync(join(dir, "unsearchable"), 0o444);

		for (const args of [{}, { limit: 5 }, { limit: 1 }, { path: "Folder" }, { path: "link-to-dir" }]) {
			expect(await run(createLsToolDefinition(dir), args), JSON.stringify(args)).toStrictEqual(
				await run(statEveryEntry(), args),
			);
		}
		const listing = await run(createLsToolDefinition(dir), {});
		expect(listing.content?.[0]).toMatchObject({ type: "text", text: expect.stringContaining("link-to-dir/\n") });
		expect(JSON.stringify(listing)).not.toContain("broken-link");

		if (process.platform !== "win32" && process.getuid?.() !== 0) {
			expect(await run(createLsToolDefinition(dir), { path: "unsearchable" })).toStrictEqual({
				content: [{ type: "text", text: "(empty directory)" }],
				details: undefined,
			});
		}
		expect(await run(createLsToolDefinition(dir), { path: "unsearchable" })).toStrictEqual(
			await run(statEveryEntry(), { path: "unsearchable" }),
		);
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"still lists entries when the first entry is a symlink into a locked directory",
		async () => {
			const lockedDir = join(dir, "locked");
			mkdirSync(lockedDir);
			writeFileSync(join(lockedDir, "secret.txt"), "x");
			const listedDir = join(dir, "listed");
			mkdirSync(listedDir);
			// Create symlink into locked dir FIRST so directory iteration encounters it first.
			symlinkSync(join(lockedDir, "secret.txt"), join(listedDir, "000-locked-link"));
			writeFileSync(join(listedDir, "visible.txt"), "ok");
			mkdirSync(join(listedDir, "visible-sub"));
			chmodSync(lockedDir, 0o000);

			try {
				const jsResult = await run(createLsToolDefinition(dir), { path: "listed" });
				const expected = await run(statEveryEntry(), { path: "listed" });
				expect(jsResult).toStrictEqual(expected);
				expect(jsResult.content?.[0]).toMatchObject({
					type: "text",
					text: expect.stringContaining("visible.txt"),
				});

				// Also exercise the native count-lines.c readDirLs directly when a C compiler and Node headers exist.
				const cSource = resolve(import.meta.dirname, "../../../scripts/lib/count-lines.c");
				const nodeInclude = resolve(process.execPath, "../../include/node");
				const includeDir = existsSync(join(nodeInclude, "node_api.h"))
					? nodeInclude
					: existsSync("/usr/include/node/node_api.h")
						? "/usr/include/node"
						: undefined;
				if (existsSync(cSource) && includeDir) {
					const addonPath = join(dir, "count-lines-test.node");
					const flags =
						process.platform === "darwin"
							? ["-shared", "-fPIC", "-O2", "-pthread", "-DNAPI_VERSION=8", "-undefined", "dynamic_lookup"]
							: ["-shared", "-fPIC", "-O2", "-pthread", "-DNAPI_VERSION=8"];
					execFileSync(process.env.CC || "cc", [...flags, `-I${includeDir}`, cSource, "-o", addonPath]);
					const addon = createRequire(import.meta.url)(addonPath) as {
						readDirLs?: (
							dirPath: string,
							maxEagerStats: number,
						) => { namesBuf?: Uint8Array; kinds?: Uint8Array; errorCode?: string } | null;
					};
					const nativeRes = addon.readDirLs?.(listedDir, 500);
					expect(nativeRes?.namesBuf).toBeDefined();
					expect(nativeRes?.kinds).toBeDefined();
					const names = Buffer.from(nativeRes!.namesBuf!).toString("utf8").split("\0");
					const kindByName = new Map(names.map((n, idx) => [n, nativeRes!.kinds![idx]]));
					expect(kindByName.get("000-locked-link")).toBe(2);
					expect(kindByName.get("visible.txt")).toBe(0);
					expect(kindByName.get("visible-sub")).toBe(1);
				}
			} finally {
				chmodSync(lockedDir, 0o755);
			}
		},
	);
});
