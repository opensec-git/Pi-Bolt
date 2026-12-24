import {
	existsSync,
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
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadEntriesFromFile, SessionManager } from "../../src/core/session-manager.ts";
import { assistantMsg, readSessionFileRoles, userMsg } from "../utilities.ts";

// A session's first write and a migrated file's go through writeFileSync() on an open file.
const disk = vi.hoisted(() => ({ full: false }));
vi.mock("fs", async (original) => {
	const fs = await original<Record<string, unknown>>();
	const write = fs.writeFileSync as (...args: unknown[]) => void;
	return {
		...fs,
		writeFileSync: (...args: unknown[]) => {
			if (disk.full && typeof args[0] === "number") {
				throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
			}
			write(...args);
		},
	};
});

describe("a session file that cannot be read or written", () => {
	let dir: string;
	beforeEach(() => {
		dir = realpathSync(mkdtempSync(join(tmpdir(), "session-failed-writes-")));
	});
	afterEach(() => {
		disk.full = false;
		rmSync(dir, { recursive: true, force: true });
	});

	const old = () => {
		const file = join(dir, "old.jsonl");
		const timestamp = "2026-01-01T00:00:00.000Z";
		const lines = [
			{ type: "session", version: 2, id: "old", timestamp, cwd: dir },
			{ type: "message", id: "e1", parentId: null, timestamp, message: userMsg("kept") },
		];
		writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
		return file;
	};

	it("switching to a file that is no session keeps the session before", () => {
		const manager = SessionManager.create(dir, dir);
		manager.appendMessage(userMsg("one"));
		const file = manager.getSessionFile()!;
		const other = join(dir, "other.jsonl");
		writeFileSync(other, '{"not":"a session"}\n');
		expect(() => manager.setSessionFile(other)).toThrow("is not a valid");
		manager.appendMessage(assistantMsg("two"));
		expect(manager.getSessionFile()).toBe(file);
		expect(readSessionFileRoles(file)).toEqual(["session", "user", "assistant"]);
		expect(readFileSync(other, "utf8")).toBe('{"not":"a session"}\n');
	});

	it("switching to a file that cannot be written keeps the session before", () => {
		const manager = SessionManager.create(dir, dir);
		manager.appendMessage(userMsg("one"));
		const file = manager.getSessionFile()!;
		const id = manager.getSessionId();
		const empty = join(dir, "empty.jsonl");
		writeFileSync(empty, "");
		disk.full = true;
		for (const target of [old(), empty]) expect(() => manager.setSessionFile(target)).toThrow("ENOSPC");
		disk.full = false;
		expect(manager.getSessionId()).toBe(id);
		manager.appendMessage(assistantMsg("two"));
		expect(readSessionFileRoles(file)).toEqual(["session", "user", "assistant"]);
	});

	it("an older session stays whole when its new version cannot be written", () => {
		const file = old();
		const before = readFileSync(file, "utf8");
		disk.full = true;
		expect(() => SessionManager.open(file, dir)).toThrow("ENOSPC");
		disk.full = false;
		expect(readFileSync(file, "utf8")).toBe(before);
		expect(readdirSync(dir)).toEqual(["old.jsonl"]);
		SessionManager.open(file, dir);
		expect(loadEntriesFromFile(file)[0]).toMatchObject({ id: "old", version: 3 });
		expect(readSessionFileRoles(file)).toEqual(["session", "user"]);
		expect(readdirSync(dir)).toEqual(["old.jsonl"]);
	});

	it.skipIf(process.platform === "win32")(
		"an older session opened through a link is written where the link points",
		() => {
			const file = old();
			const link = join(dir, "links", "link.jsonl");
			mkdirSync(join(dir, "links"));
			symlinkSync(file, link);
			SessionManager.open(link, dir);
			expect(realpathSync(link)).toBe(file);
			expect(loadEntriesFromFile(file)[0]).toMatchObject({ version: 3 });
		},
	);

	it("a first write that failed does not stop the next one", () => {
		const manager = SessionManager.create(dir, dir);
		disk.full = true;
		expect(() => manager.appendMessage(userMsg("lost"))).toThrow("ENOSPC");
		expect(existsSync(manager.getSessionFile()!)).toBe(false);
		disk.full = false;
		manager.appendMessage(userMsg("one"));
		manager.appendMessage(assistantMsg("two"));
		expect(readSessionFileRoles(manager.getSessionFile()!)).toEqual(["session", "user", "assistant"]);
	});

	it("a branch that cannot be written keeps the session before", () => {
		const manager = SessionManager.create(dir, dir);
		const first = manager.appendMessage(userMsg("one"));
		manager.appendMessage(assistantMsg("two"));
		const file = manager.getSessionFile()!;
		const id = manager.getSessionId();
		disk.full = true;
		expect(() => manager.createBranchedSession(first)).toThrow("ENOSPC");
		disk.full = false;
		expect(manager.getSessionFile()).toBe(file);
		expect(manager.getSessionId()).toBe(id);
		manager.appendMessage(userMsg("three"));
		expect(readSessionFileRoles(file)).toEqual(["session", "user", "assistant", "user"]);
		expect(manager.buildSessionContext().messages).toHaveLength(3);
	});
});
