import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { canonicalizePath, pathsEqual, resolvePath } from "../utils/paths.ts";
import { CURRENT_SESSION_VERSION, type SessionHeader, type SessionManager } from "./session-manager.ts";

type TrailingEntries = (parentId: string | null, timestamp: string) => readonly object[];

/**
 * Throws when an export to `outputPath` would overwrite the session file it is made from, also under another name (a
 * symbolic or hard link, other letter case where the file system ignores it).
 */
export function assertExportKeepsSession(outputPath: string, sessionFile: string | undefined): void {
	if (!sessionFile) return;
	const identity = (path: string) => statSync(path, { bigint: true, throwIfNoEntry: false });
	const output = identity(outputPath);
	const session = output && identity(sessionFile);
	// By path where there are no file numbers: a session whose file is not there (yet) still writes to that path.
	const same =
		output && session?.ino
			? output.dev === session.dev && output.ino === session.ino
			: pathsEqual(canonicalizePath(outputPath), canonicalizePath(sessionFile));
	if (same) throw new Error(`Cannot export to the session file itself: ${outputPath}`);
}

/** Serialize the current branch and optional export-only entries as JSONL. */
export function serializeSessionBranch(
	sessionManager: SessionManager,
	createTrailingEntries?: TrailingEntries,
): string {
	const timestamp = new Date().toISOString();
	const header: SessionHeader = {
		type: "session",
		version: CURRENT_SESSION_VERSION,
		id: sessionManager.getSessionId(),
		timestamp,
		cwd: sessionManager.getCwd(),
	};
	const entries: object[] = [header];
	let parentId: string | null = null;
	for (const entry of sessionManager.getBranch()) {
		entries.push({ ...entry, parentId });
		parentId = entry.id;
	}
	entries.push(...(createTrailingEntries?.(parentId, timestamp) ?? []));
	return `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}

/** Write the current session branch and optional export-only entries as JSONL. */
export function exportSessionToJsonl(
	sessionManager: SessionManager,
	outputPath?: string,
	createTrailingEntries?: TrailingEntries,
): string {
	const filePath = resolvePath(
		outputPath ?? `session-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`,
		process.cwd(),
	);
	assertExportKeepsSession(filePath, sessionManager.getSessionFile());
	const dir = dirname(filePath);
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
	writeFileSync(filePath, serializeSessionBranch(sessionManager, createTrailingEntries));
	return filePath;
}
