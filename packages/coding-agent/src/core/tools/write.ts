import { statSync } from "fs";
import { mkdir as fsMkdir, readFile as fsReadFile, writeFile as fsWriteFile } from "fs/promises";
import { dirname } from "path";
import type { Static } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { withFileMutationQueue } from "./file-mutation-queue.ts";
import { resolveToCwd } from "./path-utils.ts";
import { writeRenderers } from "./renderers/write.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { writeSchema } from "./tool-schemas.generated.ts";

export const writeToolSystemPromptContribution = {
	snippet: "Create or overwrite files",
	guidelines: ["Use write only for new files or complete rewrites."],
} as const;

export type WriteToolInput = Static<typeof writeSchema>;

/**
 * Pluggable operations for the write tool.
 * Override these to delegate file writing to remote systems (for example SSH).
 */
export interface WriteOperations {
	/** Write content to a file */
	writeFile: (absolutePath: string, content: string) => Promise<void>;
	/** Create directory recursively */
	mkdir: (dir: string) => Promise<void>;
}

const defaultWriteOperations: WriteOperations = {
	writeFile: (path, content) => fsWriteFile(path, content, "utf-8"),
	mkdir: (dir) => fsMkdir(dir, { recursive: true }).then(() => {}),
};

export interface WriteToolOptions {
	/** Custom operations for file writing. Default: local filesystem */
	operations?: WriteOperations;
}

/** Files over this size are overwritten without keeping their contents for a write that fails. */
const MAX_KEPT_BYTES = 64 * 1024 * 1024;

/** The contents of the regular file at `path`, or undefined where there is none to keep (or to read: a pipe would block). */
async function readForRestore(path: string): Promise<Buffer | undefined> {
	try {
		const stats = statSync(path, { throwIfNoEntry: false });
		if (!stats?.isFile() || stats.size === 0 || stats.size > MAX_KEPT_BYTES) return undefined;
		return await fsReadFile(path);
	} catch {
		return undefined;
	}
}

export function createWriteToolDefinition(
	cwd: string,
	options?: WriteToolOptions,
): ToolDefinition<typeof writeSchema, undefined> {
	const ops = options?.operations ?? defaultWriteOperations;
	return {
		name: "write",
		label: "write",
		description:
			"Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
		promptSnippet: writeToolSystemPromptContribution.snippet,
		promptGuidelines: [...writeToolSystemPromptContribution.guidelines],
		parameters: writeSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		// Later calls of the same message see the written file (upstream #11950).
		executionMode: "sequential",
		async execute(
			_toolCallId,
			{ path, content }: { path: string; content: string },
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		) {
			if ((process.platform === "win32" ? /[\\/]\.?$/ : /\/\.?$/).test(path)) {
				throw new Error(`Could not write file: ${path}. A path that ends with a slash names a folder.`);
			}
			const absolutePath = resolveToCwd(path, ctx?.cwd || cwd);
			const dir = dirname(absolutePath);
			return withFileMutationQueue(absolutePath, async () => {
				// Do not reject from an abort event listener here: that would release the
				// mutation queue while an in-flight filesystem operation may still finish.
				// Checking signal.aborted after each await observes the same aborts while
				// keeping the queue locked until the current operation has settled.
				const throwIfAborted = (): void => {
					if (signal?.aborted) throw new Error("Operation aborted");
				};

				throwIfAborted();
				if (ops === defaultWriteOperations) {
					const before = await readForRestore(absolutePath);
					throwIfAborted();
					// Fast path: write directly; only create parent directories on ENOENT/ENOTDIR.
					try {
						await fsWriteFile(absolutePath, content, "utf-8");
					} catch (error: unknown) {
						// (A full disk, a file size limit: the file is cut off by then. Its old contents fit before, and written in
						// place they keep its links, permissions and owner.)
						if (before) await fsWriteFile(absolutePath, before).catch(() => {});
						const code = error instanceof Error && "code" in error ? error.code : undefined;
						if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
						throwIfAborted();
						await fsMkdir(dir, { recursive: true });
						throwIfAborted();
						await fsWriteFile(absolutePath, content, "utf-8");
					}
				} else {
					// Create parent directories if needed.
					await ops.mkdir(dir);
					throwIfAborted();

					// Write the file contents.
					await ops.writeFile(absolutePath, content);
				}
				throwIfAborted();

				return {
					content: [{ type: "text", text: `Successfully wrote to ${path}` }],
					details: undefined,
				};
			});
		},
		...writeRenderers,
	};
}

export function createWriteTool(cwd: string, options?: WriteToolOptions): TypeBoxAgentTool<typeof writeSchema> {
	return wrapToolDefinition(createWriteToolDefinition(cwd, options));
}
