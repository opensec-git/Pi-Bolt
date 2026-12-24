import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { isBunBinary } from "../config.ts";

export interface NativeGrepBatchResult {
	fileIndices: Uint32Array;
	lineNumbers: Uint32Array;
	recordFlags: Uint8Array;
	textOffsets: Uint32Array;
	textBuf: Uint8Array;
	fallbackIndices: Uint32Array;
	limitReached: boolean;
}

type ByteScans = ((data: Uint8Array) => number) & {
	/** Offset of the first delimiter, control character, or incomplete/invalid JSON escape. */
	jsonStringBodyEnd?: (data: Uint8Array) => number;
	/** Parallel C/SIMD prefilter over file paths (string[] or NUL-terminated Uint8Array). */
	filterFiles?: (
		paths: string[] | Uint8Array,
		needles: Uint8Array[],
		ignoreCase: boolean,
		wholeFileBytes: number,
	) => Uint8Array | null;
	/** Parallel C stat verification for kept walk folders (returns false on any missing/changed folder). */
	checkFolderStamps?: (
		folders: string[] | Uint8Array,
		stamps: Float64Array,
		first: boolean,
		changedBeforeMs: number,
	) => boolean;
	/** Parallel C opendir/readdir batch returning packed names, kind codes (0=file,1=dir,2=symlink), and per-dir offsets. */
	readDirsBatch?: (dirs: string[] | Uint8Array) => { names: string[]; kinds: Uint8Array; offsets: Uint32Array } | null;
	/** Packed variant returning a single NUL-delimited UTF-8 Uint8Array of entry names to avoid per-entry N-API string creation. */
	readDirsBatchPacked?: (
		dirs: string[] | Uint8Array,
	) => { namesBuf: Uint8Array; kinds: Uint8Array; offsets: Uint32Array; dirFlags?: Uint8Array } | null;
	/**
	 * Off-main-thread async variant of filterFiles (keeps event loop responsive under concurrent subagents). Once `enough`
	 * files passed, no more are read: the flags are then those of the first files only.
	 */
	filterFilesAsync?: (
		paths: string[] | Uint8Array,
		needles: Uint8Array[],
		ignoreCase: boolean,
		wholeFileBytes: number,
		enough?: number,
	) => Promise<Uint8Array | null>;
	/**
	 * Coalesced off-main-thread multi-query prefilter (up to `maxMultiQueries`, 128 on current builds):
	 * opens and reads each unique file once and tests every requesting query's needles against it.
	 */
	filterFilesMultiAsync?: (
		paths: Uint8Array,
		fileMasks: Uint32Array,
		queryNeedles: Uint8Array[][],
		queryIgnoreCase: Uint8Array,
		wholeFileBytes: number,
	) => Promise<Uint32Array | null>;
	/** Maximum queries supported per filterFilesMultiAsync batch (128 -> 4 uint32 words/file, else 64 -> 2 words/file). */
	maxMultiQueries?: number;
	/** Off-main-thread async variant of checkFolderStamps. */
	checkFolderStampsAsync?: (
		folders: string[] | Uint8Array,
		stamps: Float64Array,
		first: boolean,
		changedBeforeMs: number,
	) => Promise<boolean>;
	/** Off-main-thread async variant of readDirsBatchPacked. */
	readDirsBatchPackedAsync?: (
		dirs: string[] | Uint8Array,
	) => Promise<{ namesBuf: Uint8Array; kinds: Uint8Array; offsets: Uint32Array; dirFlags?: Uint8Array } | null>;
	/** Single-pass parallel native literal/multi-literal grep returning packed matching + context lines. */
	grepFiles?: (
		paths: string[] | Uint8Array,
		needles: Uint8Array[],
		ignoreCase: boolean,
		wholeFileBytes: number,
		limit: number,
		keepChars: number,
		context: number,
	) => NativeGrepBatchResult | null;
	/** Off-main-thread async variant of grepFiles. */
	grepFilesAsync?: (
		paths: string[] | Uint8Array,
		needles: Uint8Array[],
		ignoreCase: boolean,
		wholeFileBytes: number,
		limit: number,
		keepChars: number,
		context: number,
	) => Promise<NativeGrepBatchResult | null>;
	/** Single-shot native directory listing for `ls` (getdents64 + fstatat, preserving symlinks/FIFOs/permissions). */
	readDirLs?: (
		dirPath: string,
		maxEagerStats?: number,
	) =>
		| { namesBuf: Uint8Array; kinds: Uint8Array; errorCode?: undefined; errorMessage?: undefined }
		| { errorCode: string; errorMessage: string; namesBuf?: undefined; kinds?: undefined }
		| null;
	/** 1-hop off-main-thread regular file reader for `read` (open(O_NOATIME) + fstat + read + close + SIMD newline count). */
	readFileSmallAsync?: (
		filePath: string,
		maxBytes: number,
		headLimitBytes?: number,
	) => Promise<
		| {
				status: "ok";
				data: Uint8Array;
				size: number;
				totalNewlines: number;
				firstLineBytes: number;
				truncatedToHead: boolean;
				endsWithNewline: boolean;
		  }
		| { status: "fallback" }
		| { status: "error"; code: string; message: string }
		| null
	>;
	/** Return unused glibc heap arenas to the OS on Linux (no-op on macOS/musl/Windows). */
	trimMemory?: () => boolean;
	/** Release any cached file contents held by the native search addon (macOS file-content cache). */
	clearFileCache?: () => void;
	/** Active SIMD dispatch level ("avx512bw", "avx2", "sse2", "neon", or "scalar"). */
	simdLevel?: string;
};

let cached: ByteScans | null | undefined;

/** The addon if nativeByteScans() has loaded it: for releasing what it holds, which is nothing before that. */
export function loadedNativeByteScans(): ByteScans | undefined {
	return cached ?? undefined;
}

/** Older packages export only the line counter. Source installs and packages without the addon use JS. */
export function nativeByteScans(): ByteScans | undefined {
	if (!isBunBinary) return undefined;
	if (cached === undefined) {
		try {
			const helper = createRequire(process.execPath)(join(dirname(process.execPath), "native", "count-lines.node"));
			cached = typeof helper === "function" ? helper : null;
		} catch {
			cached = null;
		}
	}
	return cached ?? undefined;
}
