import { createRequire } from "node:module";
import { isBunBinary } from "../config.ts";

type ByteScans = ((data: Uint8Array) => number) & {
	/** Offset of the first delimiter, control character, or incomplete/invalid JSON escape. */
	jsonStringBodyEnd?: (data: Uint8Array) => number;
	/** Parallel C/SIMD prefilter over file paths: returns 1 for matching/fallback files and 0 for guaranteed skips. */
	filterFiles?: (
		paths: string[],
		needles: Uint8Array[],
		ignoreCase: boolean,
		wholeFileBytes: number,
	) => Uint8Array | null;
	/** Parallel C stat verification for kept walk folders (returns false on any missing/changed folder). */
	checkFolderStamps?: (folders: string[], stamps: Float64Array, first: boolean, changedBeforeMs: number) => boolean;
	/** Parallel C opendir/readdir batch returning packed names, kind codes (0=file,1=dir,2=symlink), and per-dir offsets. */
	readDirsBatch?: (dirs: string[]) => { names: string[]; kinds: Uint8Array; offsets: Uint32Array } | null;
};

let cached: ByteScans | null | undefined;

/** Older packages export only the line counter. Source installs and packages without the addon use JS. */
export function nativeByteScans(): ByteScans | undefined {
	if (!isBunBinary) return undefined;
	if (cached === undefined) {
		try {
			const helper = createRequire(process.execPath)("./native/count-lines.node");
			cached = typeof helper === "function" ? helper : null;
		} catch {
			cached = null;
		}
	}
	return cached ?? undefined;
}
