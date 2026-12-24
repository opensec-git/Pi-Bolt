import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APP_NAME, CONFIG_DIR_NAME, ENV_AGENT_DIR } from "../src/config.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { formatResumeCommand, getProgramResumeCommand } from "../src/modes/interactive/interactive-mode.ts";

const tempDirs: string[] = [];
const originalStdoutIsTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
const originalAgentDir = process.env[ENV_AGENT_DIR];

beforeEach(() => {
	delete process.env[ENV_AGENT_DIR];
});

afterEach(() => {
	if (originalAgentDir === undefined) {
		delete process.env[ENV_AGENT_DIR];
	} else {
		process.env[ENV_AGENT_DIR] = originalAgentDir;
	}
	if (originalStdoutIsTTY) {
		Object.defineProperty(process.stdout, "isTTY", originalStdoutIsTTY);
	} else {
		Reflect.deleteProperty(process.stdout, "isTTY");
	}

	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function setStdoutIsTTY(value: boolean): void {
	Object.defineProperty(process.stdout, "isTTY", { configurable: true, value });
}

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-format-resume-command-"));
	tempDirs.push(dir);
	return dir;
}

function createTempFile(): string {
	// Named as pi names the file of a new session.
	const file = join(createTempDir(), "2026-01-01T00-00-00-000Z_test-session.jsonl");
	writeFileSync(file, "\n");
	return file;
}

function createSessionManager(options: {
	persisted?: boolean;
	sessionFile?: string;
	sessionId?: string;
	sessionDir?: string;
	customSessionDir?: string;
	cwd?: string;
}): SessionManager {
	return {
		isPersisted: () => options.persisted ?? true,
		getSessionFile: () => options.sessionFile,
		getSessionId: () => options.sessionId ?? "0197f6e4-4cf9-7f44-a2d8-f8f7f49ee9d3",
		// By default the session file is in the session directory, as for sessions pi created.
		getSessionDir: () => options.sessionDir ?? (options.sessionFile && dirname(options.sessionFile)),
		getCustomSessionDir: () => options.customSessionDir,
		getCwd: () => options.cwd ?? process.cwd(),
	} as unknown as SessionManager;
}

describe("formatResumeCommand", () => {
	it("returns a session resume command for default session dirs", () => {
		setStdoutIsTTY(true);
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({ sessionFile, sessionId: "test-session" });

		expect(formatResumeCommand(sessionManager)).toBe(`${APP_NAME} --session test-session`);
	});

	it("includes unquoted safe session dirs for non-default session dirs", () => {
		setStdoutIsTTY(true);
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({
			sessionFile,
			sessionId: "test-session",
			customSessionDir: "/tmp/custom-pi-sessions",
		});

		expect(formatResumeCommand(sessionManager)).toBe(
			`${APP_NAME} --session-dir /tmp/custom-pi-sessions --session test-session`,
		);
	});

	it("quotes session dirs containing spaces", () => {
		setStdoutIsTTY(true);
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({
			sessionFile,
			sessionId: "test-session",
			customSessionDir: "/tmp/custom pi sessions",
		});

		expect(formatResumeCommand(sessionManager)).toBe(
			`${APP_NAME} --session-dir '/tmp/custom pi sessions' --session test-session`,
		);
	});

	it("quotes session dirs containing single quotes", () => {
		setStdoutIsTTY(true);
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({
			sessionFile,
			sessionId: "test-session",
			customSessionDir: "/tmp/custom pi's sessions",
		});

		expect(formatResumeCommand(sessionManager)).toBe(
			`${APP_NAME} --session-dir '/tmp/custom pi'\\''s sessions' --session test-session`,
		);
	});

	it("includes a non-default agent dir, which the environment would not carry to a resumed process", () => {
		setStdoutIsTTY(true);
		process.env[ENV_AGENT_DIR] = "/tmp/custom-pi-agent";
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({
			sessionFile,
			sessionId: "test-session",
			customSessionDir: "/tmp/custom-pi-agent/sessions",
		});

		expect(formatResumeCommand(sessionManager)).toBe(
			`${APP_NAME} --agent-dir /tmp/custom-pi-agent --session-dir /tmp/custom-pi-agent/sessions --session test-session`,
		);
	});

	it("leaves out an agent dir that names the default one", () => {
		setStdoutIsTTY(true);
		process.env[ENV_AGENT_DIR] = join(homedir(), CONFIG_DIR_NAME, "agent");
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({ sessionFile, sessionId: "test-session" });

		expect(formatResumeCommand(sessionManager)).toBe(`${APP_NAME} --session test-session`);
	});

	it("resumes a session file outside the session directory by its path", () => {
		setStdoutIsTTY(true);
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({ sessionFile, sessionDir: "/tmp/pi-sessions/--project--" });

		expect(formatResumeCommand(sessionManager)).toBe(`${APP_NAME} --session ${sessionFile}`);
	});

	it("returns undefined when stdout is not a TTY", () => {
		setStdoutIsTTY(false);
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({ sessionFile });

		expect(formatResumeCommand(sessionManager)).toBeUndefined();
	});

	it("returns undefined for in-memory sessions", () => {
		setStdoutIsTTY(true);
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({ persisted: false, sessionFile });

		expect(formatResumeCommand(sessionManager)).toBeUndefined();
	});

	it("returns undefined when the session file is missing", () => {
		setStdoutIsTTY(true);
		const sessionManager = createSessionManager({ sessionFile: "/tmp/pi-missing-session.jsonl" });

		expect(formatResumeCommand(sessionManager)).toBeUndefined();
	});

	it("returns undefined when the session file is not set", () => {
		setStdoutIsTTY(true);
		const sessionManager = createSessionManager({ sessionFile: undefined });

		expect(formatResumeCommand(sessionManager)).toBeUndefined();
	});
});

describe("getProgramResumeCommand", () => {
	it("appends the flags as typed after the session, in the session's directory", () => {
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({ sessionFile, sessionId: "test-session" });

		expect(getProgramResumeCommand(sessionManager, ["-t", "read", "-e", "./ext.ts"])).toEqual({
			argv: [APP_NAME, "--session", "test-session", "-t", "read", "-e", "./ext.ts"],
			cwd: process.cwd(),
		});
	});

	it("does not change the command printed on exit", () => {
		setStdoutIsTTY(true);
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({ sessionFile, sessionId: "test-session" });

		getProgramResumeCommand(sessionManager, ["-t", "read"]);

		expect(formatResumeCommand(sessionManager)).toBe(`${APP_NAME} --session test-session`);
	});

	it("is undefined when flags were typed in another directory than the session's", () => {
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({ sessionFile, cwd: "/tmp/other-project" });

		expect(getProgramResumeCommand(sessionManager, ["-e", "./ext.ts"])).toBeUndefined();
	});

	it("resumes a session from another directory when pi was started without flags", () => {
		const sessionFile = createTempFile();
		const sessionManager = createSessionManager({
			sessionFile,
			sessionId: "test-session",
			cwd: "/tmp/other-project",
		});

		expect(getProgramResumeCommand(sessionManager, [])).toEqual({
			argv: [APP_NAME, "--session", "test-session"],
			cwd: "/tmp/other-project",
		});
	});

	it("names the file of an imported copy, which has the ID of the original", () => {
		const cwd = createTempDir();
		const sessionDir = join(cwd, "sessions");
		const original = SessionManager.create(cwd, sessionDir, { id: "project" });
		original.appendMessage({ role: "user", content: "before export", timestamp: 1 });
		const copies = ["session-export.jsonl", `${basename(original.getSessionFile()!, ".jsonl")}-1.jsonl`].map(
			(name) => {
				const copy = join(sessionDir, name);
				copyFileSync(original.getSessionFile()!, copy);
				return copy;
			},
		);

		for (const copy of copies) {
			const session = SessionManager.open(copy, sessionDir);
			expect(getProgramResumeCommand(session, [])?.argv).toEqual([
				APP_NAME,
				"--session-dir",
				sessionDir,
				"--session",
				copy,
			]);
		}
		// The original is still found by its ID, whatever the copies are called.
		expect(getProgramResumeCommand(original, [])?.argv.at(-1)).toBe("project");
		copyFileSync(original.getSessionFile()!, join(sessionDir, "0-copy.jsonl"));
		expect(SessionManager.findById(cwd, "project", sessionDir)).toBe(original.getSessionFile());
	});

	it("names the file of a session whose ID reads as a path", () => {
		const cwd = createTempDir();
		const session = SessionManager.create(cwd, join(cwd, "sessions"), { id: "work.jsonl" });
		session.appendMessage({ role: "user", content: "hello", timestamp: 1 });

		expect(getProgramResumeCommand(session, [])?.argv.at(-1)).toBe(session.getSessionFile());
	});
});
