import { accessSync, constants } from "fs";
import { access as fsAccess, readFile as fsReadFile, writeFile as fsWriteFile } from "fs/promises";
import type { Static } from "typebox";
import { splitBom } from "../../utils/text.ts";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { processHeapBytes, runtimeFullCollection } from "../idle-gc.ts";
import {
	accessErrorText,
	applyEditsAfterBom,
	applyReplacementsToOriginal,
	decodeFileForEdit,
	type Edit,
	generateEditDiff,
	normalizeToLF,
	releaseFuzzyMatchCache,
} from "./edit-diff.ts";
import { withFileMutationQueues } from "./file-mutation-queue.ts";
import { findFile, readCandidates } from "./path-utils.ts";
import { type EditRenderState, editRenderers } from "./renderers/edit.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { editSchema } from "./tool-schemas.generated.ts";

export const editToolSystemPromptContribution = {
	snippet: "Make precise file edits with exact text replacement, including multiple disjoint edits in one call",
	guidelines: [
		"Use edit for targeted changes. Batch changes to one file in a single call.",
		"Each edits[].oldText must exactly and uniquely match the original file. Keep matches short and non-overlapping; merge nearby changes without including large unchanged regions.",
	],
} as const;

export type EditToolInput = Static<typeof editSchema>;
type LegacyEditToolInput = EditToolInput & {
	oldText?: unknown;
	newText?: unknown;
};

type SingleEditInput = { oldText: string; newText: string };

function isSingleEditInput(value: unknown): value is SingleEditInput {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return false;
	}

	const edit = value as Record<string, unknown>;
	return typeof edit.oldText === "string" && typeof edit.newText === "string";
}

export interface EditToolDetails {
	/** Display-oriented diff of the changes made */
	diff: string;
	/** Standard unified patch of the changes made */
	patch: string;
	/** Line number of the first change in the new file (for editor navigation) */
	firstChangedLine?: number;
}

/**
 * Pluggable operations for the edit tool.
 * Override these to delegate file editing to remote systems (for example SSH).
 */
export interface EditOperations {
	/** Read file contents as a Buffer */
	readFile: (absolutePath: string) => Promise<Buffer>;
	/** Write content to a file */
	writeFile: (absolutePath: string, content: string) => Promise<void>;
	/**
	 * Check if file is readable and writable (throw if not). Reject with an error whose `code` is `ENOENT` for a path
	 * that names nothing: only then does the tool try the path's other spellings (Unicode spaces, macOS screenshot names).
	 */
	access: (absolutePath: string) => Promise<void>;
}

const defaultEditOperations: EditOperations = {
	readFile: (path) => fsReadFile(path),
	writeFile: (path, content) => fsWriteFile(path, content, "utf-8"),
	access: (path) => fsAccess(path, constants.R_OK | constants.W_OK),
};

export interface EditToolOptions {
	/** Custom operations for file editing. Default: local filesystem */
	operations?: EditOperations;
}

function parseEditsJson(raw: string): SingleEditInput[] | undefined {
	try {
		const parsed: unknown = JSON.parse(raw);
		if (Array.isArray(parsed)) {
			const result: SingleEditInput[] = [];
			for (let i = 0; i < parsed.length; i++) {
				const item = parsed[i];
				if (!isSingleEditInput(item)) return undefined;
				result.push({ oldText: String(item.oldText), newText: String(item.newText) });
			}
			return result;
		}
		if (isSingleEditInput(parsed)) {
			return [{ oldText: String(parsed.oldText), newText: String(parsed.newText) }];
		}
	} catch {}
	return undefined;
}

function prepareEditArguments(input: unknown): EditToolInput {
	if (!input || typeof input !== "object") {
		return input as EditToolInput;
	}

	let args = input as Record<string, unknown>;

	// Some models (Opus 4.6, GLM-5.1) send edits as a JSON string instead of an array.
	// Others send a single edit object instead of a one-element edits array.
	// Never mutate `input` in place so the transcript keeps the exact arguments the model sent (#13117).
	if (typeof args.edits === "string") {
		const parsedEdits = parseEditsJson(args.edits);
		if (parsedEdits !== undefined) {
			args = { ...args, edits: parsedEdits };
		}
	} else if (isSingleEditInput(args.edits)) {
		args = { ...args, edits: [{ oldText: String(args.edits.oldText), newText: String(args.edits.newText) }] };
	}

	const legacy = args as LegacyEditToolInput;
	if (typeof legacy.oldText !== "string" || typeof legacy.newText !== "string") {
		return args as EditToolInput;
	}

	const supplied: unknown = legacy.edits;
	const noEdits = supplied === undefined || supplied === null || (typeof supplied === "string" && !supplied.trim());
	// Edits that cannot be read stay for validation to reject the call: the top-level edit is never made without them.
	if (!noEdits && !Array.isArray(supplied)) return args as EditToolInput;
	const edits = noEdits ? [] : [...legacy.edits];
	edits.push({ oldText: legacy.oldText, newText: legacy.newText });
	const { oldText: _oldText, newText: _newText, ...rest } = legacy;
	return { ...rest, edits } as EditToolInput;
}

function validateEditInput(input: EditToolInput): { path: string; edits: Edit[] } {
	if (!Array.isArray(input.edits) || input.edits.length === 0) {
		throw new Error("Edit tool input is invalid. edits must contain at least one replacement.");
	}
	return { path: input.path, edits: input.edits };
}

/** The default operations' access check without a trip to the thread pool. */
async function localAccess(absolutePath: string): Promise<void> {
	accessSync(absolutePath, constants.R_OK | constants.W_OK);
}

// Large edits can finish back to back before Bun reclaims their temporary strings and buffers.
const LARGE_EDIT_BYTES = 1024 * 1024;
const LARGE_EDIT_HEAP_GROWTH = 128 * 1024 * 1024;

export function createEditToolDefinition(
	cwd: string,
	options?: EditToolOptions,
): ToolDefinition<typeof editSchema, EditToolDetails | undefined, EditRenderState> {
	const ops = options?.operations ?? defaultEditOperations;
	let largeEditHeapFloor: number | undefined;
	return {
		name: "edit",
		label: "edit",
		description:
			"Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.",
		promptSnippet: editToolSystemPromptContribution.snippet,
		promptGuidelines: [...editToolSystemPromptContribution.guidelines],
		parameters: editSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		// Later calls of the same message see the edited file (upstream #11950).
		executionMode: "sequential",
		renderShell: "self",
		prepareArguments: prepareEditArguments,
		async execute(_toolCallId, input: EditToolInput, signal?: AbortSignal, _onUpdate?, ctx?: ExtensionContext) {
			const { path, edits } = validateEditInput(input);
			const candidates = readCandidates(path, ctx?.cwd || cwd);

			// Queued on every place the path may name, in request order: the lookup runs inside, so an edit and a
			// later write of one file never swap, and other files' mutations don't wait for it.
			return withFileMutationQueues(
				candidates.map((candidate) => candidate.absolutePath),
				async () => {
					// Do not reject from an abort event listener here: that would release the
					// mutation queue while an in-flight filesystem operation may still finish.
					// Checking signal.aborted after each await observes the same aborts while
					// keeping the queue locked until the current operation has settled.
					const throwIfAborted = (): void => {
						if (signal?.aborted) throw new Error("Operation aborted");
					};

					throwIfAborted();

					// Find the file and check it exists and is writable. Messages and the patch name the spelling found.
					const lookup = await findFile(
						candidates,
						ops === defaultEditOperations ? localAccess : (candidate) => ops.access(candidate),
						options?.operations ? "custom" : "local",
						signal,
					);
					throwIfAborted();
					const { spelling: shown, absolutePath } = lookup.candidate;
					if (lookup.kind === "failed")
						throw new Error(`Could not edit file: ${shown}. ${accessErrorText(lookup.error)}.`);

					// Read the file.
					const buffer = await ops.readFile(absolutePath);
					throwIfAborted();
					if (buffer.byteLength >= LARGE_EDIT_BYTES) {
						const collect = runtimeFullCollection();
						if (collect) {
							const heap = processHeapBytes();
							largeEditHeapFloor = Math.min(largeEditHeapFloor ?? heap, heap);
							if (heap - largeEditHeapFloor >= LARGE_EDIT_HEAP_GROWTH) {
								// Previous edits have finished using their intermediate text. Collect before decoding the next file.
								collect();
								largeEditHeapFloor = processHeapBytes();
							}
						}
					}
					const rawContent = decodeFileForEdit(buffer, shown);
					throwIfAborted();

					// The file keeps its BOM, whether or not the edits include it.
					const { bom, text: content } = splitBom(rawContent);
					const normalizedContent = normalizeToLF(content);
					const { baseContent, newContent, replacements } = applyEditsAfterBom(
						bom,
						normalizedContent,
						edits,
						shown,
					);
					// Diff before writing, so diff computation cannot fail after the write.
					const editDiff = generateEditDiff(shown, baseContent, newContent, replacements);
					throwIfAborted();

					// Splice into the original text, so untouched lines keep their line endings. Without any CR
					// the original is the normalized text, and the normalized result is already final.
					const finalContent =
						bom +
						(content === normalizedContent ? newContent : applyReplacementsToOriginal(content, replacements));
					try {
						await ops.writeFile(absolutePath, finalContent);
					} catch (error) {
						// (A full disk, a file size limit: the file is cut off by then. Its old contents fit before.)
						if (ops === defaultEditOperations) await fsWriteFile(absolutePath, buffer).catch(() => {});
						throw error;
					}
					releaseFuzzyMatchCache(normalizedContent);
					throwIfAborted();

					return {
						content: [
							{
								type: "text",
								text: `Successfully replaced ${edits.length} block(s) in ${shown}.`,
							},
						],
						details: editDiff,
					};
				},
			);
		},
		...editRenderers,
	};
}

export function createEditTool(cwd: string, options?: EditToolOptions): TypeBoxAgentTool<typeof editSchema> {
	return wrapToolDefinition(createEditToolDefinition(cwd, options));
}
