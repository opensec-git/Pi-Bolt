import { closeSync, openSync, readSync } from "node:fs";
import { basename } from "node:path";
import { isLocalPath, resolvePath } from "../../utils/paths.ts";

/**
 * Whether `path` is the extension Herdr's Pi integration installs (`herdr integration install pi`). Pi-Bolt's built-in
 * Herdr extension takes its place.
 */
export function isHerdrPiIntegration(path: string): boolean {
	if (basename(path) !== "herdr-agent-state.ts") return false;
	let head = "";
	try {
		const fd = openSync(path, "r");
		try {
			const buffer = Buffer.alloc(512);
			head = buffer.toString("utf8", 0, readSync(fd, buffer, 0, buffer.length, 0));
		} finally {
			closeSync(fd);
		}
	} catch {
		return false;
	}
	return head.startsWith("// installed by herdr") && /^\/\/ HERDR_INTEGRATION_ID=pi$/m.test(head);
}

const HERDR_BUILTIN_EXTENSION = "builtin:herdr";

/**
 * Whether an explicit CLI extension path names Herdr's installed Pi integration file, resolved against `cwd` as the
 * resource loader will resolve it.
 */
function isIntegrationExtensionPath(path: string, cwd: string): boolean {
	return isLocalPath(path) && isHerdrPiIntegration(resolvePath(path, cwd, { normalizeUnicodeSpaces: true }));
}

/**
 * Treat an explicit `-e` path to Herdr's Pi integration file as a request for the integration Pi-Bolt replaces it with:
 * map the path to `builtin:herdr` and turn on `--herdr-pi` reporting, so `--no-extensions` still loads the built-in
 * reporter that takes the place of the skipped file. Given `--herdr-pi`, keep `builtin:herdr` in the explicit paths so
 * `--no-extensions` does not turn it off either. Callers apply this only for Pi-Bolt builds and inside a Herdr pane.
 */
export function applyHerdrPiExtensionArgs(
	extensions: readonly string[] | undefined,
	cwd: string,
	herdrPi: boolean,
): { extensions: string[] | undefined; herdrPi: boolean } {
	let requested = herdrPi;
	const mapped = [...(extensions ?? [])];
	for (let i = 0; i < mapped.length; i++) {
		if (!isIntegrationExtensionPath(mapped[i], cwd)) continue;
		mapped[i] = HERDR_BUILTIN_EXTENSION;
		requested = true;
	}
	if (!requested) {
		return { extensions: extensions === undefined ? undefined : mapped, herdrPi: false };
	}
	if (!mapped.includes(HERDR_BUILTIN_EXTENSION)) mapped.push(HERDR_BUILTIN_EXTENSION);
	return { extensions: mapped, herdrPi: true };
}
