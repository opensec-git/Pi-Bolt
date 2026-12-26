import { readdir as fsReaddir, stat as fsStat } from "node:fs/promises";
import nodePath from "path";
import type { Static } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { nativeByteScans } from "../native-byte-scans.ts";
import { existing, findExisting, localEntry, lookupFailure, pathExists, readCandidates } from "./path-utils.ts";
import { lsRenderers } from "./renderers/ls.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { lsSchema } from "./tool-schemas.generated.ts";
import { DEFAULT_MAX_BYTES, formatSize, type TruncationResult, truncateHead, truncationDetails } from "./truncate.ts";

export const lsToolSystemPromptContribution = {
	snippet: "List directory contents",
	guidelines: [],
} as const;

export type LsToolInput = Static<typeof lsSchema>;

const DEFAULT_LIMIT = 500;

export interface LsToolDetails {
	truncation?: TruncationResult;
	entryLimitReached?: number;
}

/**
 * Pluggable operations for the ls tool.
 * Override these to delegate directory listing to remote systems (for example SSH).
 */
export interface LsOperations {
	/** Check if path exists */
	exists: (absolutePath: string) => Promise<boolean> | boolean;
	/** Get file or directory stats. Throws if not found. */
	stat: (absolutePath: string) => Promise<{ isDirectory: () => boolean }> | { isDirectory: () => boolean };
	/** Read directory entries */
	readdir: (absolutePath: string) => Promise<string[]> | string[];
}

const defaultLsOperations: LsOperations = {
	exists: pathExists,
	stat: fsStat,
	readdir: fsReaddir,
};

/** A directory entry, and whether it is a directory when its type is known without a stat. */
interface LsEntry {
	name: string;
	/** The name in lower case, the sort key, computed once instead of in every comparison. */
	key: string;
	/** Undefined for symbolic links (a stat follows them, and drops broken ones) and for entries of unknown type. */
	isDirectory: boolean | undefined;
	/** True when native fstatat already confirmed the entry cannot be stat-ed (e.g. broken symlink or chmod 0444). */
	unstatable?: boolean;
}

let lsNameCollator: Intl.Collator | undefined;
function getLsNameCollator(): Intl.Collator {
	lsNameCollator ??= new Intl.Collator();
	return lsNameCollator;
}

/**
 * The entries of `dirPath`. On the local filesystem one readdir also gives each entry's type, so only symbolic links and
 * entries of unknown type need a stat to tell whether they are directories: a stat per entry, awaited one after the
 * other, took 44-79 ms for a folder of 1,161 entries.
 */
async function readEntries(
	ops: LsOperations,
	dirPath: string,
): Promise<{ entries: LsEntry[]; typesPreconfirmed: boolean }> {
	const entries: LsEntry[] = [];
	if (ops !== defaultLsOperations) {
		const names = await ops.readdir(dirPath);
		for (let i = 0; i < names.length; i++) {
			const name = String(names[i]!);
			entries.push({ name, key: name.toLowerCase(), isDirectory: undefined });
		}
		return { entries, typesPreconfirmed: false };
	}
	const nativeReadDirLs = nativeByteScans()?.readDirLs;
	if (nativeReadDirLs) {
		const res = nativeReadDirLs(dirPath, 1024);
		if (res !== null) {
			if (res.errorCode !== undefined) {
				const err = new Error(res.errorMessage) as NodeJS.ErrnoException;
				err.code = res.errorCode;
				throw err;
			}
			const kinds = res.kinds;
			if (kinds.length > 0) {
				const names = Buffer.from(res.namesBuf.buffer, res.namesBuf.byteOffset, res.namesBuf.byteLength)
					.toString("utf8")
					.split("\0");
				for (let i = 0; i < kinds.length; i++) {
					const name = names[i]!;
					const k = kinds[i]!;
					entries.push({
						name,
						key: name.toLowerCase(),
						isDirectory: k === 1 ? true : k === 0 ? false : undefined,
						unstatable: k === 2 ? true : undefined,
					});
				}
			}
			return { entries, typesPreconfirmed: true };
		}
	}
	const dirents = await fsReaddir(dirPath, { withFileTypes: true });
	for (let i = 0; i < dirents.length; i++) {
		const dirent = dirents[i]!;
		const name = String(dirent.name);
		entries.push({
			name,
			key: name.toLowerCase(),
			// A symbolic link's dirent is neither a file nor a directory.
			isDirectory: dirent.isDirectory() ? true : dirent.isFile() ? false : undefined,
		});
	}
	return { entries, typesPreconfirmed: false };
}

export interface LsToolOptions {
	/** Custom operations for directory listing. Default: local filesystem */
	operations?: LsOperations;
}

export function createLsToolDefinition(
	cwd: string,
	options?: LsToolOptions,
): ToolDefinition<typeof lsSchema, LsToolDetails | undefined> {
	const ops = options?.operations ?? defaultLsOperations;
	return {
		name: "ls",
		label: "ls",
		description: `List directory contents. Returns entries sorted alphabetically, with '/' suffix for directories. Includes dotfiles. Output is truncated to ${DEFAULT_LIMIT} entries or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first).`,
		promptSnippet: lsToolSystemPromptContribution.snippet,
		parameters: lsSchema,
		async execute(
			_toolCallId,
			{ path, limit }: { path?: string; limit?: number },
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		) {
			return new Promise((resolve, reject) => {
				if (signal?.aborted) {
					reject(new Error("Operation aborted"));
					return;
				}

				const onAbort = () => reject(new Error("Operation aborted"));
				signal?.addEventListener("abort", onAbort, { once: true });

				(async () => {
					try {
						const lookup = await findExisting(
							readCandidates(path || ".", ctx?.cwd || cwd),
							options?.operations ? existing((candidate) => ops.exists(candidate)) : localEntry,
							signal,
						);
						// The abort listener rejected already; nothing more is asked.
						if (signal?.aborted) return;
						if (lookup.kind === "failed") {
							reject(lookupFailure(lookup.candidate, lookup.error));
							return;
						}
						const dirPath = lookup.candidate.absolutePath;
						// A limit of 0 would list nothing and report "(empty directory)", so it means 1.
						const effectiveLimit = Math.max(1, Math.floor(limit ?? DEFAULT_LIMIT));

						if (lookup.kind === "missing") {
							reject(new Error(`Path not found: ${dirPath}`));
							return;
						}

						// Read directory entries (on local fs, readdir directly distinguishes ENOENT/ENOTDIR without 2 pre-syscalls).
						let entries: LsEntry[];
						let typesConfirmed = false;
						if (ops === defaultLsOperations) {
							try {
								const loaded = await readEntries(ops, dirPath);
								entries = loaded.entries;
								typesConfirmed = loaded.typesPreconfirmed;
							} catch (e: any) {
								const code = e?.code;
								if (code === "ENOENT") {
									reject(new Error(`Path not found: ${dirPath}`));
								} else if (code === "ENOTDIR") {
									reject(new Error(`Not a directory: ${dirPath}`));
								} else {
									reject(new Error(`Cannot read directory: ${e.message}`));
								}
								return;
							}
						} else {
							// Check if path exists, unless the lookup's probe was that check.
							const checked = lookup.kind === "found" && lookup.answer === "exists";
							if (!checked && !(await ops.exists(dirPath))) {
								reject(new Error(`Path not found: ${dirPath}`));
								return;
							}
							if (signal?.aborted) return;

							// Check if path is a directory.
							const stat = await ops.stat(dirPath);
							if (signal?.aborted) return;
							if (!stat.isDirectory()) {
								reject(new Error(`Not a directory: ${dirPath}`));
								return;
							}

							try {
								const loaded = await readEntries(ops, dirPath);
								entries = loaded.entries;
								typesConfirmed = loaded.typesPreconfirmed;
							} catch (e: any) {
								reject(new Error(`Cannot read directory: ${e.message}`));
								return;
							}
						}

						// Sort alphabetically, case-insensitive.
						if (signal?.aborted) return;
						const collator = getLsNameCollator();
						entries.sort((a, b) => collator.compare(a.key, b.key));

						// Format entries with directory indicators.
						const results: string[] = [];
						// One more listable entry proves truncation. A broken link after the limit does not.
						const maxResults = effectiveLimit + 1;
						// Whether a stat has confirmed that the entries' own types can be used. Until then every entry is
						// stat-ed: in a folder that can be read but not searched, readdir works and every stat fails, and
						// those entries are skipped.
						const STAT_BATCH_SIZE = 32;
						for (let i = 0; i < entries.length && results.length < maxResults; i++) {
							// The abort listener rejected already; no more entries are asked about.
							if (signal?.aborted) return;
							const entry = entries[i]!;
							if (entry.unstatable) {
								continue;
							}

							if (entry.isDirectory !== undefined && typesConfirmed) {
								results.push(entry.isDirectory ? `${entry.name}/` : entry.name);
								continue;
							}

							// Batch consecutive unknown/symlink entries (e.g. node_modules/.bin) in parallel waves.
							if (entry.isDirectory === undefined) {
								const remaining = maxResults - results.length;
								const batchEnd = Math.min(entries.length, i + Math.min(STAT_BATCH_SIZE, remaining));
								let end = i + 1;
								while (end < batchEnd && entries[end]!.isDirectory === undefined && !entries[end]!.unstatable)
									end++;
								if (end - i > 1) {
									const stats = await Promise.all(
										entries.slice(i, end).map(async (item) => {
											if (signal?.aborted) return undefined;
											try {
												const s = await ops.stat(nodePath.join(dirPath, item.name));
												return s.isDirectory() ? `${item.name}/` : item.name;
											} catch {
												return undefined;
											}
										}),
									);
									for (let j = 0; j < stats.length; j++) {
										const formatted = stats[j];
										if (formatted !== undefined) results.push(formatted);
									}
									i = end - 1;
									continue;
								}
							}

							let isDirectory: boolean;
							try {
								isDirectory = (await ops.stat(nodePath.join(dirPath, entry.name))).isDirectory();
							} catch {
								// Skip entries we cannot stat.
								continue;
							}
							if (entry.isDirectory !== undefined) typesConfirmed = true;
							results.push(isDirectory ? `${entry.name}/` : entry.name);
						}

						if (results.length === 0) {
							resolve({ content: [{ type: "text", text: "(empty directory)" }], details: undefined });
							return;
						}

						const entryLimitReached = results.length > effectiveLimit;
						if (entryLimitReached) results.length = effectiveLimit;
						const rawOutput = results.join("\n");
						// Fast path: max 3 UTF-8 bytes per UTF-16 code unit, so short listings can never exceed DEFAULT_MAX_BYTES.
						let output: string;
						let truncation: TruncationResult | undefined;
						if (rawOutput.length * 3 <= DEFAULT_MAX_BYTES) {
							output = rawOutput;
						} else {
							// Apply byte truncation. There is no separate line limit because entry count is already capped.
							const res = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
							output = res.content;
							if (res.truncated) truncation = res;
						}
						const details: LsToolDetails = {};
						// Build actionable notices for truncation and entry limits.
						const notices: string[] = [];
						if (entryLimitReached) {
							notices.push(`${effectiveLimit} entries limit reached. Use limit=${effectiveLimit * 2} for more`);
							details.entryLimitReached = effectiveLimit;
						}
						if (truncation) {
							notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
							details.truncation = truncationDetails(truncation);
						}
						if (notices.length > 0) {
							output += `\n\n[${notices.join(". ")}]`;
						}

						resolve({
							content: [{ type: "text", text: output }],
							details: Object.keys(details).length > 0 ? details : undefined,
						});
					} catch (e: any) {
						reject(e);
					} finally {
						signal?.removeEventListener("abort", onAbort);
					}
				})();
			});
		},
		...lsRenderers,
	};
}

export function createLsTool(cwd: string, options?: LsToolOptions): TypeBoxAgentTool<typeof lsSchema> {
	return wrapToolDefinition(createLsToolDefinition(cwd, options));
}
