import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createLsTool } from "../src/core/tools/ls.ts";

describe("ls with custom operations", () => {
	const dir = resolve(tmpdir());

	it.each(["directory", "first entry"])("stops asking for entries when aborted at the %s", async (when) => {
		const controller = new AbortController();
		const checked: string[] = [];
		const tool = createLsTool(dir, {
			operations: {
				exists: () => true,
				readdir: () => {
					checked.push("list");
					return ["a", "b", "c"];
				},
				stat: (path) => {
					checked.push(path === dir ? "directory" : basename(path));
					if (path !== dir || when === "directory") controller.abort();
					return { isDirectory: () => path === dir };
				},
			},
		});
		await expect(tool.execute("ls", {}, controller.signal)).rejects.toThrow("Operation aborted");
		await new Promise((resolve) => setImmediate(resolve));
		expect(checked).toEqual(when === "directory" ? ["directory"] : ["directory", "list", "a"]);
	});

	it("reports the limit only when another entry can be listed", async () => {
		const names = ["a", "b", "c"];
		const tool = createLsTool(dir, {
			operations: {
				exists: () => true,
				readdir: () => names,
				stat: (path) => {
					if (path !== dir && ["b", "c"].includes(basename(path))) throw new Error("Entry disappeared");
					return { isDirectory: () => path === dir };
				},
			},
		});
		const exact = await tool.execute("ls", { limit: 1 });
		expect(exact.content).toEqual([{ type: "text", text: "a" }]);
		expect(exact.details).toBeUndefined();
		names.push("d");
		const over = await tool.execute("ls", { limit: 1 });
		expect(over.details).toEqual({ entryLimitReached: 1 });
	});
});
