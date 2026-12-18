import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

/**
 * A compiled `WebAssembly.Module` of `quickjs-wasi/quickjs.wasm`. Typed opaquely because the Node
 * type definitions do not declare the WebAssembly globals (they live in the DOM lib).
 */
export type CodemodeWasmModule = object;

interface WebAssemblyGlobal {
	compile(bytes: Uint8Array): Promise<CodemodeWasmModule>;
}

const modules = new Map<string, Promise<CodemodeWasmModule>>();

declare const PI_BUN_BINARY: boolean | undefined;

/**
 * Read and compile the QuickJS wasm once per path. `path` defaults to the file in the installed
 * `quickjs-wasi` package; pass it when that file lives elsewhere, for example embedded in a Bun
 * compiled executable. A failed load is retried on the next call.
 */
export function loadQuickJSWasm(path?: string): Promise<CodemodeWasmModule> {
	let resolved: string;
	if (path !== undefined) {
		resolved = path;
	} else if (typeof PI_BUN_BINARY === "boolean" && PI_BUN_BINARY) {
		return Promise.reject(new Error("QuickJS wasm path was not configured in compiled binary"));
	} else {
		resolved = createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm");
	}
	let module = modules.get(resolved);
	if (!module) {
		const { WebAssembly } = globalThis as unknown as { WebAssembly: WebAssemblyGlobal };
		module = readFile(resolved)
			.then((bytes) => WebAssembly.compile(bytes))
			.catch((error: unknown) => {
				modules.delete(resolved);
				throw error;
			});
		modules.set(resolved, module);
	}
	return module;
}
