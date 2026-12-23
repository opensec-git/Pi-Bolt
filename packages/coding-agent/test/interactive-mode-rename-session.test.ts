import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

// Upstream #10966: the open session kept its old name after a rename in the session list.
describe("renaming from the session list", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-rename-"));
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	function savedSession(name: string): SessionManager {
		const manager = SessionManager.create(dir, dir);
		manager.appendSessionInfo(name);
		manager.appendMessage({ role: "user", content: "hi", timestamp: 1 });
		manager.appendMessage(fauxAssistantMessage("hello"));
		return manager;
	}

	it("renames the open session through the session itself, and others in their file", () => {
		const open = savedSession("before");
		const other = savedSession("other");
		const setSessionName = vi.fn((name: string) => open.appendSessionInfo(name));
		const ui = Object.assign(Object.create(InteractiveMode.prototype), {
			runtimeHost: { session: { sessionManager: open, setSessionName } },
		});
		const rename = Reflect.get(InteractiveMode.prototype, "renameSavedSession");
		const [openFile, otherFile] = [open.getSessionFile(), other.getSessionFile()];
		if (!openFile || !otherFile) throw new Error("expected saved sessions");

		rename.call(ui, openFile, " after ");
		expect(open.getSessionName()).toBe("after");
		expect(SessionManager.open(openFile).getSessionName()).toBe("after");

		rename.call(ui, otherFile, "renamed");
		expect(setSessionName).toHaveBeenCalledTimes(1);
		expect(SessionManager.open(otherFile).getSessionName()).toBe("renamed");
	});
});
