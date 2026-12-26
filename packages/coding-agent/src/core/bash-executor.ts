/**
 * Bash command execution with streaming support and cancellation.
 *
 * This module provides a unified bash execution implementation used by:
 * - AgentSession.executeBash() for interactive and RPC modes
 * - Direct calls from modes that need bash execution
 */

import { splitIncompleteAnsiSuffix, stripAnsi } from "../utils/ansi.ts";
import { createOutputFile, type OutputFile } from "../utils/output-files.ts";
import { sanitizeBinaryOutput } from "../utils/shell.ts";
import { isStdoutTakenOver, waitForRawStdoutBackpressure } from "./output-guard.ts";
import type { BashOperations } from "./tools/bash.ts";
import { DEFAULT_MAX_BYTES, sliceTail, truncateTail } from "./tools/truncate.ts";

// ============================================================================
// Types
// ============================================================================

export interface BashExecutorOptions {
	/** Callback for streaming output chunks (already sanitized) */
	onChunk?: (chunk: string) => void;
	/** AbortSignal for cancellation */
	signal?: AbortSignal;
}

export interface BashResult {
	/** Combined stdout + stderr output (sanitized, possibly truncated) */
	output: string;
	/** Process exit code (undefined if killed/cancelled) */
	exitCode: number | undefined;
	/** Whether the command was cancelled via signal */
	cancelled: boolean;
	/** Whether the output was truncated */
	truncated: boolean;
	/** Path to temp file containing full output (if output exceeded truncation threshold and the file could be saved) */
	fullOutputPath?: string;
	/** Why the full output could not be saved to a temp file (if output exceeded truncation threshold) */
	fullOutputError?: string;
}

// ============================================================================
// Implementation
// ============================================================================

/**
 * Execute a bash command using custom BashOperations.
 * Used for remote execution (SSH, containers, etc.).
 */
export async function executeBashWithOperations(
	command: string,
	cwd: string,
	operations: BashOperations,
	options?: BashExecutorOptions,
): Promise<BashResult> {
	// Rolling buffer of the last chunks: outputChunks[outputStart..] are kept, the ones before were dropped.
	let outputChunks: string[] = [];
	let outputStart = 0;
	let outputBytes = 0;
	const maxOutputBytes = DEFAULT_MAX_BYTES * 2;

	let tempFile: OutputFile | undefined;
	let totalBytes = 0;
	// Output after the command ended (from processes it left running) is not part of its result.
	let acceptingOutput = true;

	const ensureTempFile = () => {
		if (tempFile) {
			return;
		}
		tempFile = createOutputFile("pi-bash", ".log");
		for (let i = outputStart; i < outputChunks.length; i++) {
			tempFile.write(outputChunks[i]);
		}
	};

	const decoder = new TextDecoder();
	// Unfinished escape sequence at the end of the previous chunk, completed by the next chunk.
	let pendingAnsi = "";

	const appendText = (rawText: string) => {
		// Sanitize: strip ANSI, replace binary garbage, normalize newlines
		const stripped = sanitizeBinaryOutput(stripAnsi(rawText));
		const text = stripped.includes("\r") ? stripped.replace(/\r/g, "") : stripped;
		if (!text) {
			return;
		}

		// Start writing to temp file if exceeds threshold
		if (totalBytes > DEFAULT_MAX_BYTES) {
			ensureTempFile();
		}

		tempFile?.write(text);

		// Keep rolling buffer. Dropped chunks are skipped by index and compacted away now and then: shifting them off one
		// at a time moves the whole array each time, and a command printing many small chunks keeps many of them.
		// A chunk is dropped only when the ones after it hold `maxOutputBytes`, more than is shown. Of a chunk longer than
		// that (Bun reads up to 256 KB at once) only the end is kept.
		const kept = sliceTail(text, maxOutputBytes);
		outputChunks.push(kept);
		outputBytes += kept.length;
		while (outputBytes - outputChunks[outputStart].length >= maxOutputBytes) {
			outputBytes -= outputChunks[outputStart].length;
			// Release the text immediately. The array may hold another 1,024 slots before compaction.
			outputChunks[outputStart++] = "";
		}
		if (outputStart > 1024 && outputStart * 2 > outputChunks.length) {
			outputChunks = outputChunks.slice(outputStart);
			outputStart = 0;
		}

		// Stream to callback
		if (options?.onChunk) {
			options.onChunk(text);
		}
	};

	const onData = (data: Buffer) => {
		if (!acceptingOutput) {
			return;
		}
		totalBytes += data.length;
		const { complete, pending } = splitIncompleteAnsiSuffix(pendingAnsi + decoder.decode(data, { stream: true }));
		pendingAnsi = pending;
		appendText(complete);
	};

	const flushOutput = () => {
		const rest = pendingAnsi + decoder.decode();
		pendingAnsi = "";
		appendText(rest);
	};

	let exitCode: number | null = null;
	try {
		({ exitCode } = await operations.exec(command, cwd, {
			onData,
			signal: options?.signal,
			waitForOutputDrain: isStdoutTakenOver() ? waitForRawStdoutBackpressure : undefined,
		}));
	} catch (err) {
		// An aborted command still returns the output it produced so far
		if (!options?.signal?.aborted) {
			acceptingOutput = false;
			tempFile?.close();
			throw err;
		}
	}
	// The result is decided when the command ends: an abort or output after it must not change the result.
	acceptingOutput = false;
	const cancelled = options?.signal?.aborted ?? false;

	flushOutput();
	const fullOutput = outputChunks.slice(outputStart).join("");
	const truncationResult = truncateTail(fullOutput);
	if (truncationResult.truncated) {
		ensureTempFile();
	}
	// A failed file is dropped: the result keeps the in-memory tail without a path.
	const saved = tempFile?.close();
	const truncated = truncationResult.truncated;

	return {
		output: truncationResult.truncated ? truncationResult.content : fullOutput,
		exitCode: cancelled ? undefined : (exitCode ?? undefined),
		cancelled,
		truncated,
		fullOutputPath: saved?.kind === "saved" ? saved.path : undefined,
		// The file opens on raw bytes, before ANSI codes and carriage returns are stripped, so it can fail
		// for output that turns out not to be truncated; nothing is missing then.
		...(truncated && saved?.kind === "failed" ? { fullOutputError: saved.error } : {}),
	};
}
