import { mkdtempSync, readFileSync, rmSync, statSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOutputFile, OutputFile, writeOutputFile } from "../src/utils/output-files.ts";

describe("OutputFile", () => {
	const dirs: string[] = [];
	const scratch = () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-output-file-"));
		dirs.push(dir);
		return dir;
	};
	afterEach(() => {
		vi.unstubAllEnvs();
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it("goes to a new directory when the process's own was removed", async () => {
		const temp = scratch();
		for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, temp);
		const first = await writeOutputFile("a", ".txt", "one");
		expect(dirname(await writeOutputFile("a", ".txt", "two"))).toBe(dirname(first));
		rmSync(dirname(first), { recursive: true });
		const file = createOutputFile("b", ".log");
		file.write("three");
		expect(file.close()).toEqual({ kind: "saved", path: file.path });
		expect(readFileSync(file.path, "utf-8")).toBe("three");
		expect(dirname(await writeOutputFile("a", ".txt", "four"))).toBe(dirname(file.path));
		expect(dirname(dirname(file.path))).toBe(temp);
	});

	it("writes what it is given, in order, readable only by the user", () => {
		const path = join(scratch(), "out.log");
		const file = new OutputFile(path);
		file.write("one\n");
		file.write(Buffer.from("two\n"));
		file.write("€\n");
		file.close();
		expect(readFileSync(path, "utf-8")).toBe("one\ntwo\n€\n");
		expect(statSync(path).mode & 0o777).toBe(0o600);
	});

	it("stops at its size limit with a note", () => {
		const path = join(scratch(), "out.log");
		const file = new OutputFile(path, 10);
		file.write("12345678");
		expect(file.capped).toBe(false);
		file.write("abcdef");
		expect(file.capped).toBe(true);
		file.write("more");
		file.close();
		expect(readFileSync(path, "utf-8")).toBe("12345678ab\n[Output beyond 10 bytes was not saved]\n");
	});

	it("counts UTF-8 bytes across string and buffer writes, including a cap inside a character", () => {
		const path = join(scratch(), "out.log");
		const file = new OutputFile(path, 8);
		file.write("😀");
		file.write(Buffer.from("!"));
		file.write("😀");
		file.close();
		expect(readFileSync(path)).toEqual(
			Buffer.concat([Buffer.from("😀!😀").subarray(0, 8), Buffer.from("\n[Output beyond 8 bytes was not saved]\n")]),
		);
	});

	it("does not open a path that exists, and reports that on close instead of on write", () => {
		const path = join(scratch(), "out.log");
		new OutputFile(path).close();
		const file = new OutputFile(path);
		expect(file.opened).toBe(false);
		expect(file.failed).toBe(true);
		expect(() => file.write("ignored")).not.toThrow();
		expect(file.close()).toEqual({ kind: "failed", error: expect.stringContaining("EEXIST") });
		expect(readFileSync(path, "utf-8")).toBe("");
	});
});
