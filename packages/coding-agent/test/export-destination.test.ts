import {
	existsSync,
	linkSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exportFromFile, exportSessionToHtml } from "../src/core/export-html/index.ts";
import { exportSessionToJsonl } from "../src/core/session-export.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { userMsg } from "./utilities.ts";

describe("where a session is exported to", () => {
	let dir: string;
	let session: SessionManager;
	let file: string;

	beforeEach(() => {
		initTheme("dark");
		dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-export-to-")));
		session = SessionManager.create(dir, dir);
		const first = session.appendMessage(userMsg("first"));
		session.appendMessage(userMsg("left out by a JSONL export"));
		session.branch(first);
		session.appendMessage(userMsg("second"));
		file = session.getSessionFile()!;
	});

	afterEach(() => {
		session.close();
		rmSync(dir, { recursive: true, force: true });
	});

	/** Tries each way to export to `outputPath`; the messages of those that were refused. */
	async function refusals(outputPath: string): Promise<string[]> {
		const messages: string[] = [];
		for (const run of [
			async () => exportSessionToJsonl(session, outputPath),
			() => exportSessionToHtml(session, undefined, outputPath),
			() => exportFromFile(file, outputPath),
		]) {
			await run().catch((error: Error) => messages.push(error.message));
		}
		return messages;
	}

	it("refuses the session file under any of its names", async () => {
		const names = [file, relative(process.cwd(), file)];
		if (process.platform !== "win32") {
			const symbolic = join(dir, "symbolic.html");
			symlinkSync(file, symbolic);
			const linkedFolder = join(dir, "folder");
			symlinkSync(dir, linkedFolder);
			names.push(symbolic, join(linkedFolder, basename(file)));
		}
		const hard = join(dir, "hard.jsonl");
		linkSync(file, hard);
		names.push(hard);
		const otherCase = join(dir, basename(file).toUpperCase());
		if (existsSync(otherCase)) names.push(otherCase);
		const before = readFileSync(file);
		for (const name of names) {
			const messages = await refusals(name);
			expect(messages, name).toHaveLength(3);
			for (const message of messages) expect(message).toContain("Cannot export to the session file itself");
			expect(readFileSync(file).equals(before), name).toBe(true);
		}
	});

	it("refuses the path of a session that has no file yet", () => {
		const empty = SessionManager.create(dir, dir);
		const path = empty.getSessionFile()!;
		expect(() => exportSessionToJsonl(empty, path)).toThrow("Cannot export to the session file itself");
		empty.appendMessage(userMsg("kept"));
		expect(SessionManager.open(path).getEntries()).toHaveLength(1);
	});

	it("overwrites any other file", async () => {
		const other = join(dir, "other.html");
		writeFileSync(other, "old");
		expect(await refusals(other)).toEqual([]);
		expect(readFileSync(other, "utf8")).toContain("<!DOCTYPE html>");
	});

	it("exports a session file of an older version without changing it", async () => {
		const timestamp = "2026-01-01T00:00:00.000Z";
		const old = join(dir, "old.jsonl");
		const text = `${[
			{ type: "session", version: 2, id: "old", timestamp, cwd: dir },
			{ type: "message", id: "e1", parentId: null, timestamp, message: userMsg("kept") },
		]
			.map((line) => JSON.stringify(line))
			.join("\n")}\n{"type":"message","id":"partial"`;
		writeFileSync(old, text, { mode: 0o444 });
		const { mtimeMs } = statSync(old);
		const names = readdirSync(dir);

		await expect(exportFromFile(old, join(dir, "missing", "out.html"))).rejects.toThrow("ENOENT");
		expect(readdirSync(dir)).toEqual(names);
		const html = readFileSync(await exportFromFile(old, join(dir, "out.html")), "utf8");
		const data = /<script id="session-data" type="application\/json">([^<]*)</.exec(html)?.[1] ?? "";
		expect(JSON.parse(Buffer.from(data, "base64").toString("utf8"))).toMatchObject({
			header: { id: "old", version: 3 },
			entries: [{ id: "e1" }],
			leafId: "e1",
		});
		expect(readFileSync(old, "utf8")).toBe(text);
		expect(statSync(old).mtimeMs).toBe(mtimeMs);
	});

	it("reports a file that is no session", async () => {
		const other = join(dir, "other.jsonl");
		writeFileSync(other, '{"not":"a session"}\n');
		await expect(exportFromFile(other, join(dir, "out.html"))).rejects.toThrow("is not a valid");
	});
});
