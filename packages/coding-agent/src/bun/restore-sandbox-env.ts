/**
 * Workaround for https://github.com/oven-sh/bun/issues/27802
 *
 * Bun compiled binaries have an empty `process.env` when running inside
 * sandbox environments (e.g. nono on Linux/macOS). On Linux we can recover
 * the environment from `/proc/self/environ`.
 *
 * Keep this in sync with getBunSandboxEnvValue() in
 * packages/ai/src/utils/provider-env.ts. The ai package duplicates the lookup
 * for direct consumers that do not go through this coding-agent entrypoint.
 */

/**
 * Restore environment variables from `/proc/self/environ` when running
 * inside a sandbox where Bun's `process.env` is empty.
 */
export function restoreSandboxEnv(): void {
	if (process.platform !== "linux" || !process.versions?.bun) return;

	// If process.env already has entries, nothing to fix.
	if (Object.prototype.propertyIsEnumerable.call(process.env, "PATH") || Object.keys(process.env).length > 0) return;

	try {
		const fs =
			typeof process.getBuiltinModule === "function"
				? (process.getBuiltinModule("node:fs") as typeof import("node:fs") | undefined)
				: undefined;
		if (!fs) return;
		const data = fs.readFileSync("/proc/self/environ", "utf-8");
		for (const entry of data.split("\0")) {
			const idx = entry.indexOf("=");
			if (idx > 0) {
				process.env[entry.slice(0, idx)] = entry.slice(idx + 1);
			}
		}
	} catch {
		// /proc/self/environ may not be readable; ignore.
	}
}
