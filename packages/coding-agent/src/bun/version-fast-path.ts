// `pi --version` (or -v) alone is answered here, before the rest of Pi is loaded: its modules' top-level code, which runs at
// every start, is two thirds of what that command costs. Anything else on the command line goes to main() as before.
declare const PI_VERSION: string | undefined;
declare const PIBOLT_BUILD: string | undefined;

const args = process.argv.slice(2);
if (typeof PI_VERSION === "string" && args.length === 1 && (args[0] === "--version" || args[0] === "-v")) {
	const rawBuild = typeof PIBOLT_BUILD === "string" ? PIBOLT_BUILD : undefined;
	if (rawBuild) {
		const parts = rawBuild.trim().split(/\s+/);
		const version = parts[0];
		const variant = parts[1];
		const jit = parts[2];
		if (version && variant && (jit === "jit-on" || jit === "jit-off")) {
			console.log(
				`${PI_VERSION} (Pi-Bolt ${version}, ${process.platform}-${variant}, JIT ${jit === "jit-on" ? "on" : "off"})`,
			);
			process.exit(0);
		}
	}
	console.log(PI_VERSION);
	process.exit(0);
}
