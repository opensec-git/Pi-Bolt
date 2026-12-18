import { createRequire } from "node:module";
import type lockfileType from "proper-lockfile";
import { isBunBinary } from "../config.ts";

let cachedLockfile: typeof lockfileType | undefined;

/**
 * Lazily load `proper-lockfile` on first lock acquisition so startup and read-only
 * paths never evaluate `graceful-fs`, `retry`, or `signal-exit` eagerly.
 */
export function getLockfile(): typeof lockfileType {
	if (cachedLockfile === undefined) {
		if (isBunBinary) {
			cachedLockfile = require("proper-lockfile") as typeof lockfileType;
		} else {
			cachedLockfile = createRequire(import.meta.url)("proper-lockfile") as typeof lockfileType;
		}
	}
	return cachedLockfile;
}
