/**
 * StdinBuffer buffers input and emits complete sequences.
 *
 * This is necessary because stdin data events can arrive in partial chunks,
 * especially for escape sequences like mouse events. Without buffering,
 * partial sequences can be misinterpreted as regular keypresses.
 *
 * For example, the mouse SGR sequence `\x1b[<35;20;5m` might arrive as:
 * - Event 1: `\x1b`
 * - Event 2: `[<35`
 * - Event 3: `;20;5m`
 *
 * The buffer accumulates these until a complete sequence is detected.
 * Call the `process()` method to feed input data.
 *
 * Based on code from OpenTUI (https://github.com/anomalyco/opentui)
 * MIT License - Copyright (c) 2025 opentui
 */

import { EventEmitter } from "events";
import { isKittyProtocolActive, matchesKey } from "./keys.ts";

const ESC = "\x1b";
const DEFAULT_SEQUENCE_TIMEOUT_MS = 50;
const DEFAULT_ESCAPE_TIMEOUT_MS = 10;
const BRACKETED_PASTE_START = "\x1b[200~";
const BRACKETED_PASTE_END = "\x1b[201~";
// Upstream #11383: the end of a bracketed paste can be lost (another reader on the same tty took it, or the paste
// was cut short). A terminal writes a paste without pauses, so a paste that has had no input for this long has ended.
const PASTE_IDLE_TIMEOUT_MS = 1000;
// For this long after that, text with a line break in one read is still the rest of the paste, also after shorter pieces of it.
const PASTE_REST_TIMEOUT_MS = 5000;
// A recognized reply header waits for its terminator, also across network delays. If the terminator was lost, the
// buffered string is dropped after this much time without input, so later keys are read again.
const REPLY_TERMINATOR_TIMEOUT_MS = 10_000;
// Longer than any encoding of one key press, so a paste chunk is never parsed as a key.
const MAX_KEY_SEQUENCE_LENGTH = 32;
// Color and program-status OSC replies, XTVersion, and Kitty graphics replies.
// Until their header is complete, the input may be batched legacy Alt keystrokes.
const TERMINAL_REPLY_HEADER_PATTERN = /^\x1b(?:\](?:1[01];|4;\d{1,3};|7501;\?)|P>\||_G(?:[a-z]=\d+,)*[a-z]=\d+;)/;

// The start of an SGR mouse report, of a private CSI reply (device attributes, modes, keyboard flags) or of the reply with
// the size of a character cell, which no key press begins with (`6;` starts Page Down with a modifier, too, which comes in
// one piece). A slow connection or a busy process can bring its rest much later than DEFAULT_SEQUENCE_TIMEOUT_MS; read on
// its own, the rest would be typed into the prompt.
const REPORT_START_PATTERN = /^\x1b\[(?:[<?]\d|6;)[\d;$]*$/;
// A report comes in one write: one whose rest has not come for this long is dropped.
const REPORT_TIMEOUT_MS = 1000;
const BROKEN_SGR_MOUSE = /\x1b\[<\d[\d;]*(?=[^\d;Mm])/y;

function isControlString(data: string): boolean {
	return data.startsWith(`${ESC}]`) || data.startsWith(`${ESC}P`) || data.startsWith(`${ESC}_`);
}

const SGR_MOUSE = /\x1b\[<\d+;\d+;\d+[Mm]/y;

function parseUnmodifiedKittyPrintableCodepoint(sequence: string): number | undefined {
	const match = sequence.match(/^\x1b\[(\d+)(?::\d*)?(?::\d+)?u$/);
	if (!match) return undefined;

	const codepoint = parseInt(match[1]!, 10);
	return codepoint >= 32 ? codepoint : undefined;
}

function extractCompleteSequences(buffer: string): { sequences: string[]; remainder: string } {
	const sequences: string[] = [];
	let pos = 0;

	while (pos < buffer.length) {
		if (buffer[pos] !== ESC) {
			const code = buffer.charCodeAt(pos);
			if (code >= 0xd800 && code <= 0xdbff) {
				if (pos + 1 >= buffer.length) break;
				const next = buffer.charCodeAt(pos + 1);
				if (next >= 0xdc00 && next <= 0xdfff) {
					sequences.push(buffer.slice(pos, pos + 2));
					pos += 2;
					continue;
				}
			}
			sequences.push(buffer[pos++]!);
			continue;
		}
		const kind = buffer[pos + 1];
		if (kind === undefined) break;
		let end = pos + 2;
		if (kind === "[") {
			if (buffer[end] === "M") {
				end = pos + 6; // X10 mouse embeds three raw bytes, even when they look like a key.
			} else if (buffer[end] === "<") {
				SGR_MOUSE.lastIndex = pos;
				if (!SGR_MOUSE.test(buffer)) {
					// Something else came instead of the report's rest: that is read, and the start is dropped.
					BROKEN_SGR_MOUSE.lastIndex = pos;
					if (!BROKEN_SGR_MOUSE.test(buffer)) break;
					pos = BROKEN_SGR_MOUSE.lastIndex;
					continue;
				}
				end = SGR_MOUSE.lastIndex;
			} else if (buffer[end] === "[") {
				// Function keys of the Linux console (`[[A`) and Page Up/Down of old terminals (`[[5~`).
				const next = buffer[end + 1];
				if (next === undefined) break;
				if (next >= "A" && next <= "E") end += 2;
				else if (next === "5" || next === "6") {
					if (end + 2 === buffer.length) break;
					end += buffer[end + 2] === "~" ? 3 : 1;
				} else end++;
			} else if (buffer[end + 1] === "$" && "235678".includes(buffer[end]!)) {
				end += 2; // Shift with an editing key in rxvt.
			} else {
				while (end < buffer.length) {
					const code = buffer.charCodeAt(end);
					if (code >= 0x40 && code <= 0x7e) break;
					if (code < 0x20 && buffer[pos + 2] === "?") break;
					end++;
				}
				if (buffer.charCodeAt(end) < 0x20) {
					pos = end; // A reply cut short by a key.
					continue;
				}
				end++;
			}
		} else if (kind === "]" || kind === "P" || kind === "_") {
			// A recognized terminal reply can be cancelled. Legacy Alt keys that share
			// these prefixes retain their timeout and do not consume a following key.
			const reply = TERMINAL_REPLY_HEADER_PATTERN.test(pos === 0 ? buffer : buffer.slice(pos));
			let cancelled = false;
			for (; end < buffer.length; end++) {
				const char = buffer[end];
				if (reply && (char === "\x18" || char === "\x1a")) {
					end++;
					cancelled = true;
					break;
				}
				if (char === ESC) {
					if (buffer[end + 1] === "\\") {
						end++; // include both bytes of ST
						break;
					}
					if (reply && end + 1 < buffer.length) {
						cancelled = true; // parse the new ESC on the next iteration
						break;
					}
				}
				if (kind === "]" && char === "\x07") break;
			}
			if (cancelled) {
				pos = end;
				continue;
			}
			end++;
		} else if (kind === "O") {
			end++; // SS3
		} else if (kind === ESC) {
			// WezTerm can split Escape and its Kitty release right after the second ESC. In legacy mode
			// the same two bytes alone are Ctrl+Alt+[ and must still be delivered immediately.
			if (end === buffer.length && isKittyProtocolActive()) break;
			if (end < buffer.length && "[]OP_".includes(buffer[end]!)) end--;
		}
		if (end > buffer.length) break;
		sequences.push(buffer.slice(pos, end));
		pos = end;
	}
	if (pos < buffer.length) return { sequences, remainder: buffer.slice(pos) };

	return { sequences, remainder: "" };
}

export type StdinBufferOptions = {
	/**
	 * Maximum time to wait for an incomplete keyboard or mouse sequence
	 * (default: 50ms). Strings with a recognized terminal reply header wait for
	 * their terminator instead (up to 10 s without input, or until Ctrl+C), so
	 * delayed replies cannot become keypresses. Ambiguous legacy Alt-key input
	 * still uses this timeout.
	 */
	timeout?: number;
	/**
	 * Maximum time to wait after a lone ESC before treating it as Escape
	 * (default: 10ms). Increase for high-latency Alt+key input (SSH).
	 */
	escapeTimeout?: number;
};

export type StdinBufferEventMap = {
	data: [string];
	paste: [string];
};

/**
 * Buffers stdin input and emits complete sequences via the 'data' event.
 * Handles partial escape sequences that arrive across multiple chunks.
 */
export class StdinBuffer extends EventEmitter<StdinBufferEventMap> {
	private buffer: string = "";
	private timeout: ReturnType<typeof setTimeout> | null = null;
	private readonly timeoutMs: number;
	private readonly escapeTimeoutMs: number;
	private pasteMode: boolean = false;
	/**
	 * The paste so far, as it came in, and its last characters, which the end sequence may begin in. A paste comes in
	 * chunks of a few kilobytes: joining it and searching all of it for the end with each chunk took seconds for a paste
	 * of megabytes.
	 */
	private pasteChunks: string[] = [];
	private pasteTail: string = "";
	/** The last paste ended for want of input (PASTE_IDLE_TIMEOUT_MS): its rest may still come, after a stalled connection. */
	private pasteTimedOut: boolean = false;
	/** Runs for PASTE_REST_TIMEOUT_MS after a paste timed out. */
	private pasteRestTimer: ReturnType<typeof setTimeout> | undefined;
	private pendingKittyPrintableCodepoint: number | undefined;

	constructor(options: StdinBufferOptions = {}) {
		super();
		this.timeoutMs = options.timeout ?? DEFAULT_SEQUENCE_TIMEOUT_MS;
		this.escapeTimeoutMs = options.escapeTimeout ?? DEFAULT_ESCAPE_TIMEOUT_MS;
	}

	public process(data: string | Buffer): void {
		// Clear any pending timeout
		if (this.timeout) {
			clearTimeout(this.timeout);
			this.timeout = null;
		}

		// Handle high-byte conversion (for compatibility with parseKeypress)
		// If buffer has single byte > 127, convert to ESC + (byte - 128)
		let str: string;
		if (Buffer.isBuffer(data)) {
			if (data.length === 1 && data[0]! > 127) {
				const byte = data[0]! - 128;
				str = `\x1b${String.fromCharCode(byte)}`;
			} else {
				str = data.toString();
			}
		} else {
			str = data;
		}

		if (str.length === 0 && this.buffer.length === 0) {
			this.emitDataSequence("");
			return;
		}

		// Upstream #11383: Ctrl+C always reaches the app. It ends a paste whose end sequence has not come, and drops a
		// terminal reply whose terminator has not come; otherwise both would take it in as content. A paste or a reply
		// never comes as a read that holds only Ctrl+C. This is not a key binding: the key is passed on, not handled.
		if (
			(this.pasteMode || (this.buffer.length > 0 && TERMINAL_REPLY_HEADER_PATTERN.test(this.buffer))) &&
			str.length <= MAX_KEY_SEQUENCE_LENGTH &&
			matchesKey(str, "ctrl+c")
		) {
			if (this.pasteMode) {
				this.endUnterminatedPaste();
			} else {
				this.buffer = "";
			}
		}

		if (this.pasteTimedOut && str.length > 0) {
			const end = str.indexOf(BRACKETED_PASTE_END);
			const start = str.indexOf(BRACKETED_PASTE_START);
			const resting = this.pasteRestTimer !== undefined;
			// (A line break alone is the Enter key. Other short reads are keys, or pieces of the paste that keys give as well.)
			const rest = str[0] !== ESC && str.length > 1;
			if (!resting || end !== -1 || start !== -1 || str === "\r" || str === "\n") this.clearPasteTimedOut();
			if (end === 0) {
				str = str.slice(BRACKETED_PASTE_END.length);
				if (str.length === 0) return;
			} else if (
				// (Read as keys, the rest of the paste would be typed, and its first line break would submit it.)
				end !== -1
					? start === -1 || end < start
					: rest && (str.length > MAX_KEY_SEQUENCE_LENGTH || (resting && /[\r\n]/.test(str)))
			) {
				this.clearPasteTimedOut();
				this.pasteMode = true;
			}
		}

		this.buffer += str;

		if (this.pasteMode) {
			const chunk = this.buffer;
			this.buffer = "";
			this.continuePaste(chunk);
			return;
		}

		const startIndex = this.buffer.indexOf(BRACKETED_PASTE_START);
		if (startIndex !== -1) {
			if (startIndex > 0) {
				const beforePaste = this.buffer.slice(0, startIndex);
				const result = extractCompleteSequences(beforePaste);
				for (const sequence of result.sequences) {
					this.emitDataSequence(sequence);
				}
				// The paste starts its own sequence, so a preceding Escape is a complete key.
				if (result.remainder === ESC || result.remainder === ESC + ESC) this.emitDataSequence(result.remainder);
			}

			this.pendingKittyPrintableCodepoint = undefined;
			const chunk = this.buffer.slice(startIndex + BRACKETED_PASTE_START.length);
			this.pasteMode = true;
			this.buffer = "";
			this.continuePaste(chunk);
			return;
		}

		const result = extractCompleteSequences(this.buffer);
		this.buffer = result.remainder;

		for (const sequence of result.sequences) {
			this.emitDataSequence(sequence);
		}

		if (this.buffer.length > 0) {
			// Only a recognizable reply header establishes a delimited string.
			// Flushing it would turn a delayed tail into text and an OSC's BEL
			// terminator into Ctrl+G (the external editor shortcut). Other input,
			// including Alt+] followed by text, must retain bounded recovery.
			if (TERMINAL_REPLY_HEADER_PATTERN.test(this.buffer)) {
				if (this.buffer.length > 65_536) {
					this.buffer = "";
					return;
				}
				this.timeout = setTimeout(() => {
					this.timeout = null;
					this.buffer = "";
				}, REPLY_TERMINATOR_TIMEOUT_MS);
				return;
			}
			if (REPORT_START_PATTERN.test(this.buffer)) {
				this.timeout = setTimeout(() => {
					this.timeout = null;
					this.buffer = "";
				}, REPORT_TIMEOUT_MS);
				return;
			}
			const timeoutMs = this.buffer === ESC ? this.escapeTimeoutMs : this.timeoutMs;
			this.timeout = setTimeout(() => {
				const flushed = this.flush();

				for (const sequence of flushed) {
					if (sequence.length > 2 && isControlString(sequence)) {
						// Recover the Alt key and reparse its tail so batched text,
						// Enter, and control keys are not swallowed as one event.
						this.emitDataSequence(sequence.slice(0, 2));
						this.process(sequence.slice(2));
					} else {
						this.emitDataSequence(sequence);
					}
				}
			}, timeoutMs);
		}
	}

	/** Add a chunk to the paste, and emit the paste once its end sequence has come. */
	private continuePaste(chunk: string): void {
		const window = this.pasteTail + chunk;
		const end = window.indexOf(BRACKETED_PASTE_END);
		if (end === -1) {
			this.pasteChunks.push(chunk);
			this.pasteTail = window.slice(-(BRACKETED_PASTE_END.length - 1));
			// process() clears the timer on every chunk, so this measures the time since the last one.
			this.timeout = setTimeout(() => {
				this.timeout = null;
				this.endUnterminatedPaste();
				this.pasteTimedOut = true;
				this.pasteRestTimer = setTimeout(() => {
					this.pasteRestTimer = undefined;
				}, PASTE_REST_TIMEOUT_MS);
			}, PASTE_IDLE_TIMEOUT_MS);
			return;
		}
		const inChunk = end - this.pasteTail.length;
		if (inChunk > 0) this.pasteChunks.push(chunk.slice(0, inChunk));
		let pastedContent = this.pasteChunks.join("");
		// The delimiter can start in an earlier chunk, leaving up to five bytes to trim.
		if (inChunk < 0) pastedContent = pastedContent.slice(0, inChunk);
		const remaining = chunk.slice(inChunk + BRACKETED_PASTE_END.length);
		this.pasteChunks = [];
		this.pasteTail = "";

		this.pasteMode = false;
		this.pendingKittyPrintableCodepoint = undefined;

		this.emit("paste", pastedContent);

		if (remaining.length > 0) {
			this.process(remaining);
		}
	}

	private clearPasteTimedOut(): void {
		this.pasteTimedOut = false;
		if (this.pasteRestTimer) clearTimeout(this.pasteRestTimer);
		this.pasteRestTimer = undefined;
	}

	/** End a paste whose end sequence never came, and emit what came of it as the paste. */
	private endUnterminatedPaste(): void {
		if (this.timeout) {
			clearTimeout(this.timeout);
			this.timeout = null;
		}
		const pastedContent = this.pasteChunks.join("");
		this.pasteChunks = [];
		this.pasteTail = "";
		this.pasteMode = false;
		this.pendingKittyPrintableCodepoint = undefined;
		if (pastedContent.length > 0) this.emit("paste", pastedContent);
	}

	private emitDataSequence(sequence: string): void {
		const rawCodepoint =
			sequence.length === 1 ||
			(sequence.length === 2 && sequence.charCodeAt(0) >= 0xd800 && sequence.charCodeAt(0) <= 0xdbff)
				? sequence.codePointAt(0)
				: undefined;
		if (rawCodepoint !== undefined && rawCodepoint === this.pendingKittyPrintableCodepoint) {
			this.pendingKittyPrintableCodepoint = undefined;
			return;
		}

		this.pendingKittyPrintableCodepoint = sequence.startsWith("\x1b[")
			? parseUnmodifiedKittyPrintableCodepoint(sequence)
			: undefined;
		this.emit("data", sequence);
	}

	flush(): string[] {
		if (this.timeout) {
			clearTimeout(this.timeout);
			this.timeout = null;
		}

		if (this.buffer.length === 0) {
			return [];
		}

		const sequences = [this.buffer];
		this.buffer = "";
		this.pendingKittyPrintableCodepoint = undefined;
		return sequences;
	}

	clear(): void {
		if (this.timeout) {
			clearTimeout(this.timeout);
			this.timeout = null;
		}
		this.buffer = "";
		this.pasteMode = false;
		this.clearPasteTimedOut();
		this.pasteChunks = [];
		this.pasteTail = "";
		this.pendingKittyPrintableCodepoint = undefined;
	}

	getBuffer(): string {
		return this.buffer;
	}

	destroy(): void {
		this.clear();
	}
}
