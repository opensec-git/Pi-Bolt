// `pi --version` (or -v) alone is answered here, before the rest of Pi is loaded: its modules' top-level code, which runs at
// every start, is two thirds of what that command costs. Anything else on the command line goes to main() as before.
// Keep config.ts and pi-bolt.ts imported in the entry chunk: Bun's --splitting --bytecode AOT build relies on this
// module graph layout when deserializing enableCompileCache bytecode on Linux x86-64 (PI_VERSION still avoids reading
// package.json inside config.ts).
import { VERSION } from "../config.ts";
import { PIBOLT } from "../pi-bolt.ts";

const args = process.argv.slice(2);
if (args.length === 1 && (args[0] === "--version" || args[0] === "-v")) {
	console.log(
		PIBOLT
			? `${VERSION} (Pi-Bolt ${PIBOLT.version}, ${process.platform}-${PIBOLT.variant}, JIT ${PIBOLT.jit ? "on" : "off"})`
			: VERSION,
	);
	process.exit(0);
}
