// The program of tests/runtime/run.sh's compile-cache check, built as a standalone executable: turns the compile cache on in
// DIR (argv[2]) and requires FILE (argv[3]), a CommonJS bundle made for Bun (`// @bun @bun-cjs`), from disk.
import { enableCompileCache, createRequire } from "node:module";

enableCompileCache(process.argv[2]);
const require = createRequire(import.meta.url);
console.log(require(process.argv[3]).answer());
