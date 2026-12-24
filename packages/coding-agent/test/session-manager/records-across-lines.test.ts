import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadEntriesFromFile } from "../../src/core/session-manager.ts";

/** As Bun.JSONL: takes a record that spans lines. */
function parseChunk(chunk: Uint8Array) {
	const values: unknown[] = [];
	let text = "";
	for (const line of Buffer.from(chunk).toString("utf8").split("\n")) {
		text += line;
		if (text === "") continue;
		try {
			values.push(JSON.parse(text));
			text = "";
		} catch {}
	}
	const error = text === "" ? null : new SyntaxError("incomplete");
	return { values, read: chunk.length, done: error === null, error };
}

describe("a session file with a damaged line", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "damaged-session-"));
		vi.stubGlobal("Bun", { JSONL: { parseChunk } });
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		rmSync(dir, { recursive: true, force: true });
	});

	it("keeps a record between the parts of an interrupted one", () => {
		const header = '{"type":"session","version":3,"id":"s","timestamp":"2025-01-01T00:00:00Z","cwd":"/work"}';
		const user = '{"type":"message","id":"u","parentId":null,"message":{"role":"user","content":"hello"}}';
		const file = join(dir, "session.jsonl");
		writeFileSync(file, `${header}\n{"type":"custom","id":"c","data":\n${user}\n}\n`);
		expect(loadEntriesFromFile(file).map((entry) => entry.type)).toEqual(["session", "message"]);
		writeFileSync(file, `${header}\n${user}\n`);
		expect(loadEntriesFromFile(file).map((entry) => entry.type)).toEqual(["session", "message"]);
	});
});
