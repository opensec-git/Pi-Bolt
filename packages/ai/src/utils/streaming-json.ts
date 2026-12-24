/**
 * Incremental, tolerant parsing of JSON text that arrives in pieces, such as streamed tool-call arguments.
 *
 * `StreamingJsonParser.append()` reads each piece once, so a stream costs time and memory linear in its length, and
 * `snapshot()` returns the value of the text read so far. Snapshots are plain JSON values and never change once
 * returned: the parser copies the containers that are still open (the "open path") into every new snapshot and shares
 * completed containers and strings. The rules for incomplete text follow `parseStreamingJson()`:
 *
 * - An unterminated string shows the characters read so far; an unterminated escape is held back until complete.
 * - An unterminated container shows the members and elements read so far.
 * - A member whose key or value has not started is omitted.
 * - An unterminated literal shows its value once it is a prefix of `true`, `false` or `null`; an unterminated number
 *   shows its value when the digits read so far form a number (an exponent without digits is ignored).
 *
 * Malformed text is read leniently, the way `repairJson()` and `parseStreamingJson()` treat it: raw control characters
 * in strings are kept, an invalid escape such as `\d` stays literal text, missing commas and colons are tolerated,
 * values in invalid positions and unknown words are dropped, and text after the root value is ignored. The parser never
 * throws. Callers that need the exact value of the finished text parse it once, e.g. with `parseToolCallArguments()`.
 *
 * Differences from `parseStreamingJson()` on incomplete text: trailing whitespace inside an unterminated string is
 * kept (it was trimmed), a string that contains a raw control character or an invalid escape stays visible while it
 * streams (it was dropped until the document was complete), and `NaN` and `Infinity` words are dropped.
 *
 * `append()` also returns the changes the piece made, for a writer that keeps its own copy of the value and applies
 * them instead of re-assigning snapshots: `set` when a key, an array item or a finished value appears (a new string is
 * set once with its first text, a container empty), `append` when the piece extended an open string. Unterminated
 * numbers and literals are not reported until they end. A container nested more than 32 levels deep is reported as one
 * `set` of its whole value when it closes, so paths stay short.
 *
 * Cost: copying the open path costs its member and element count. Each `append()` earns copy credit proportional to its
 * length plus a constant; `snapshot()` spends it and returns the previous snapshot while the open path costs more than
 * the credit. So a document that keeps a very large container open (thousands of elements) shows a preview that lags
 * a little behind the text, and no input makes the total work grow faster than the text.
 */

import type { JsonValue, ToolCall } from "../types.ts";
import type { AssistantMessageEventStream } from "./event-stream.ts";
import { parseToolCallArguments } from "./json-parse.ts";
import { ownedSlice } from "./text.ts";

function sliceDetachedIfSmall(text: string, start: number, end = text.length): string {
	const len = end - start;
	if (text.length >= 4096 && len > 0 && len * 4 < text.length) {
		return ownedSlice(text, start, end);
	}
	return text.slice(start, end);
}

type JsonContainer = { [key: string]: JsonValue } | JsonValue[];

/** Where a value sits in its parent; absent for a value in an invalid position, which is read but dropped. */
type Slot =
	| { readonly kind: "root" }
	| { readonly kind: "member"; readonly key: string }
	| { readonly kind: "element"; readonly index: number };

/** A path from the root value: member keys and array indices. */
export type JsonPath = readonly (string | number)[];

/** One change a piece of text made to the value; see the module comment. */
export type JsonChange =
	| { readonly kind: "set"; readonly path: JsonPath; readonly value: JsonValue }
	| { readonly kind: "append"; readonly path: JsonPath; readonly text: string };

/** A change still being extended by the piece being read. */
type OpenChange =
	| { kind: "set"; readonly path: JsonPath; value: JsonValue }
	| { kind: "append"; readonly path: JsonPath; text: string };

/** An open object or array. Its `container` is never handed out while open; snapshots get copies. */
type Frame = {
	readonly container: JsonContainer;
	readonly slot: Slot | undefined;
	/** Where the container sits, when its changes are reported. */
	readonly path: JsonPath | undefined;
	/** Whether changes inside it are reported; when not, its whole value is reported as it closes. */
	readonly reportsInside: boolean;
	/** Members or elements; what a copy of the container costs. */
	size: number;
	/** Objects: the key read last, where the member value goes. */
	key: string | undefined;
	phase: "key" | "colon" | "value" | "comma";
};

/** An unterminated string. */
type OpenString = {
	readonly target: "key" | "value";
	readonly slot: Slot | undefined;
	text: string;
	/** Pending characters appended since the last snapshot/close, flushed once on snapshot to keep a 1-level rope. */
	pending: string;
	/** Escape read so far: "" for none, otherwise a backslash and up to five more characters. */
	escape: string;
	/** Where a value string sits, when its changes are reported. */
	readonly path: JsonPath | undefined;
	/** The change this string extends, while it is the newest change of the piece. */
	change: OpenChange | undefined;
};

// Changes are reported at most this deep, so a path costs O(1) to build.
const MAX_REPORTED_DEPTH = 32;

const ROOT_SLOT: Slot = { kind: "root" };
// Copy credit per append and per appended character. The floor keeps small documents fresh at every snapshot.
const CREDIT_PER_APPEND = 256;
const CREDIT_PER_CHARACTER = 8;
// An unterminated number longer than this is not shown until it ends, so `snapshot()` stays cheap.
const MAX_PENDING_SCALAR_LENGTH = 64;
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const NUMBER_WITHOUT_EXPONENT_DIGITS = /^(-?(?:0|[1-9]\d*)(?:\.\d+)?)[eE][+-]?$/;
const LITERALS: readonly [string, JsonValue][] = [
	["true", true],
	["false", false],
	["null", null],
];

/** Incremental, tolerant JSON parser; see the module comment for its rules and costs. */
export class StreamingJsonParser {
	#root: JsonValue | undefined = undefined;
	#done = false;
	readonly #stack: Frame[] = [];
	#string: OpenString | undefined = undefined;
	#scalar = "";
	#scalarSlot: Slot | undefined = undefined;
	/** Sum of `size + 1` over the open path: what a fresh snapshot copies. */
	#pathCost = 0;
	#credit = 0;
	#dirty = false;
	#snapshot: JsonValue | undefined = undefined;
	/** Changes of the piece being read. */
	#changes: OpenChange[] = [];
	readonly #reportChanges: boolean;
	/** The first backslash of the piece being read at or after a place already read: -1 for none, -2 not looked for yet. */
	#nextSlash = -2;

	/** Readers that only take snapshots can skip building a change list and paths for every piece. */
	constructor(options?: { reportChanges?: boolean }) {
		this.#reportChanges = options?.reportChanges ?? true;
	}

	/**
	 * Read the next piece of text; returns the changes it made, in order. Costs time linear in `text.length`.
	 */
	append(text: string): readonly JsonChange[] {
		this.#credit += CREDIT_PER_APPEND + CREDIT_PER_CHARACTER * text.length;
		if (this.#reportChanges) {
			this.#changes = [];
			if (this.#string !== undefined) this.#string.change = undefined;
		}
		this.#nextSlash = -2;
		let index = 0;
		while (index < text.length && !this.#done) {
			const open = this.#string;
			if (open !== undefined) index = this.#readString(open, text, index);
			else if (this.#scalar !== "") index = this.#readScalar(text, index);
			else this.#structural(text[index++]!);
		}
		return this.#changes;
	}

	/**
	 * The value of the text read so far: `undefined` before a value starts, otherwise a plain JSON value that never
	 * changes afterwards. Returns the previous snapshot while the text read since did not change the value, or while a
	 * fresh copy of the open path is not yet paid for (see the module comment).
	 */
	snapshot(): JsonValue | undefined {
		if (!this.#dirty) return this.#snapshot;
		const pending = this.#pendingScalar();
		const cost = this.#pathCost + (pending === undefined ? 0 : 1);
		if (cost > this.#credit) return this.#snapshot;
		this.#credit -= cost;
		const open = this.#string;
		if (open !== undefined && open.pending !== "") {
			open.text += open.pending;
			open.pending = "";
			if (open.target === "value") this.#place(open.slot, open.text);
		}
		this.#dirty = false;
		this.#snapshot = this.#copyOpenPath(pending);
		return this.#snapshot;
	}

	/** Read string characters from `start` until the string ends or the text does; returns the next index. */
	#readString(open: OpenString, text: string, start: number): number {
		let index = start;
		let dirty = false;
		const len = text.length;
		let nextQuote = -2;
		let nextSlash = this.#nextSlash;
		while (index < len) {
			if (open.escape !== "") {
				if (this.#continueEscape(open, text[index]!)) {
					dirty = true;
					index++;
					continue;
				}
				dirty = true;
				// Fall through to handle text[index] as a normal character.
			}
			if (nextQuote !== -1 && nextQuote < index) nextQuote = text.indexOf('"', index);
			if (nextSlash !== -1 && nextSlash < index) this.#nextSlash = nextSlash = text.indexOf("\\", index);
			if (nextQuote === -1 && nextSlash === -1) {
				if (index < len) {
					this.#appendStringDeferred(open, text.slice(index));
					dirty = true;
				}
				if (dirty && open.target === "value") this.#dirty = true;
				return len;
			}
			if (nextQuote !== -1 && (nextSlash === -1 || nextQuote < nextSlash)) {
				if (nextQuote > index) {
					this.#appendStringDeferred(open, text.slice(index, nextQuote));
					dirty = true;
				}
				if (dirty && open.target === "value") this.#dirty = true;
				this.#endString(open);
				return nextQuote + 1;
			}
			// nextSlash !== -1 and (nextQuote === -1 || nextSlash < nextQuote)
			if (nextSlash > index) {
				this.#appendStringDeferred(open, text.slice(index, nextSlash));
				dirty = true;
			}
			open.escape = "\\";
			index = nextSlash + 1;
		}
		if (dirty && open.target === "value") this.#dirty = true;
		return len;
	}

	/** Read number or literal characters from `start` up to the next delimiter; returns the delimiter's index. */
	#readScalar(text: string, start: number): number {
		let end = start;
		while (end < text.length && !isDelimiter(text[end]!)) end++;
		if (end > start) {
			this.#scalar += text.slice(start, end);
			if (this.#scalarSlot !== undefined) this.#dirty = true;
		}
		if (end < text.length) this.#endScalar();
		return end;
	}

	/** Handle one character outside strings. */
	#structural(char: string): void {
		switch (char) {
			case " ":
			case "\t":
			case "\n":
			case "\r":
				return;
			case '"':
				this.#startString();
				return;
			case "{":
			case "[":
				this.#openContainer(char === "{" ? {} : []);
				return;
			case "}":
			case "]":
				this.#closeContainer();
				return;
			case ":": {
				const frame = this.#stack.at(-1);
				if (frame !== undefined && !Array.isArray(frame.container) && frame.phase === "colon")
					frame.phase = "value";
				return;
			}
			case ",": {
				const frame = this.#stack.at(-1);
				if (frame !== undefined) frame.phase = Array.isArray(frame.container) ? "value" : "key";
				return;
			}
			default:
				this.#scalar = char;
				this.#scalarSlot = this.#valueSlot();
				if (this.#scalarSlot !== undefined) this.#dirty = true;
		}
	}

	/** Where a value starting now goes, or `undefined` when this position takes no value. */
	#valueSlot(): Slot | undefined {
		const frame = this.#stack.at(-1);
		if (frame === undefined) return this.#root === undefined ? ROOT_SLOT : undefined;
		if (Array.isArray(frame.container)) return { kind: "element", index: frame.container.length };
		// A missing colon is tolerated: `{"a" 1}` reads as `{"a": 1}`.
		if ((frame.phase === "value" || frame.phase === "colon") && frame.key !== undefined) {
			return { kind: "member", key: frame.key };
		}
		return undefined;
	}

	#startString(): void {
		const frame = this.#stack.at(-1);
		// A missing comma is tolerated: `{"a": 1 "b": 2}` reads the second member.
		if (
			frame !== undefined &&
			!Array.isArray(frame.container) &&
			(frame.phase === "key" || frame.phase === "comma")
		) {
			this.#string = {
				target: "key",
				slot: undefined,
				text: "",
				pending: "",
				escape: "",
				path: undefined,
				change: undefined,
			};
			return;
		}
		const slot = this.#valueSlot();
		const path = this.#reportedPath(slot);
		this.#string = { target: "value", slot, text: "", pending: "", escape: "", path, change: undefined };
		this.#place(slot, "");
		if (path !== undefined) this.#string.change = this.#report({ kind: "set", path, value: "" });
	}

	/** The path of a value at `slot` in the innermost open container, when its changes are reported. */
	#reportedPath(slot: Slot | undefined): JsonPath | undefined {
		if (!this.#reportChanges || slot === undefined) return undefined;
		if (slot.kind === "root") return [];
		const frame = this.#stack.at(-1)!;
		if (!frame.reportsInside) return undefined;
		return [...frame.path!, slot.kind === "member" ? slot.key : slot.index];
	}

	#report(change: OpenChange): OpenChange {
		this.#changes.push(change);
		return change;
	}

	/** Continue an escape with `char`; returns false when `char` is not part of it and must be read normally. */
	#continueEscape(open: OpenString, char: string): boolean {
		if (open.escape === "\\") {
			const decoded = SIMPLE_ESCAPES[char];
			if (decoded !== undefined) {
				open.escape = "";
				this.#appendString(open, decoded);
				return true;
			}
			if (char === "u") {
				open.escape = "\\u";
				return true;
			}
			// Invalid escape: keep the backslash as text and read the character normally, as repairJson() does.
			open.escape = "";
			this.#appendString(open, "\\");
			return false;
		}
		if (isHexDigit(char)) {
			open.escape += char;
			if (open.escape.length < 6) return true;
			const decoded = String.fromCharCode(Number.parseInt(open.escape.slice(2), 16));
			open.escape = "";
			this.#appendString(open, decoded);
			return true;
		}
		// `\u` without four hex digits: keep it as text and read the character normally, as repairJson() does.
		const literal = open.escape;
		open.escape = "";
		this.#appendString(open, literal);
		return false;
	}

	#appendStringDeferred(open: OpenString, text: string): void {
		open.pending += text;
		if (open.target !== "value" || open.path === undefined) return;
		const change = open.change;
		if (change !== undefined && this.#changes.at(-1) === change) {
			if (change.kind === "set") change.value = (change.value as string) + text;
			else change.text += text;
			return;
		}
		open.change = this.#report({ kind: "append", path: open.path, text });
	}

	#appendString(open: OpenString, text: string): void {
		this.#appendStringDeferred(open, text);
		if (open.target === "value") this.#dirty = true;
	}

	#endString(open: OpenString): void {
		if (open.pending !== "") {
			open.text += open.pending;
			open.pending = "";
		}
		this.#string = undefined;
		const frame = this.#stack.at(-1);
		if (open.target === "key") {
			if (frame === undefined) return;
			frame.key = open.text;
			frame.phase = "colon";
			return;
		}
		this.#place(open.slot, open.text);
		this.#valueEnded(frame);
	}

	#endScalar(): void {
		const token = this.#scalar;
		const slot = this.#scalarSlot;
		this.#scalar = "";
		this.#scalarSlot = undefined;
		const value = scalarValue(token);
		if (value !== undefined) {
			this.#place(slot, value);
			const path = this.#reportedPath(slot);
			if (path !== undefined) this.#report({ kind: "set", path, value });
		}
		this.#valueEnded(this.#stack.at(-1));
	}

	/** The value of the unterminated scalar at the end of the text, if it shows. */
	#pendingScalar(): { readonly slot: Slot; readonly value: JsonValue } | undefined {
		const slot = this.#scalarSlot;
		const token = this.#scalar;
		if (slot === undefined || token === "" || token.length > MAX_PENDING_SCALAR_LENGTH) return undefined;
		const value = pendingScalarValue(token);
		return value === undefined ? undefined : { slot, value };
	}

	#openContainer(container: JsonContainer): void {
		const slot = this.#valueSlot();
		const path = this.#reportedPath(slot);
		this.#place(slot, container);
		this.#stack.push({
			container,
			slot,
			path,
			reportsInside: path !== undefined && path.length < MAX_REPORTED_DEPTH,
			size: 0,
			key: undefined,
			phase: Array.isArray(container) ? "value" : "key",
		});
		this.#pathCost += 1;
		this.#dirty = true;
		// A fresh container: the working one keeps changing, and a change never does.
		if (path !== undefined) this.#report({ kind: "set", path, value: Array.isArray(container) ? [] : {} });
	}

	#closeContainer(): void {
		const frame = this.#stack.pop();
		// A stray closer outside any container is ignored.
		if (frame === undefined) return;
		this.#pathCost -= frame.size + 1;
		this.#dirty = true;
		// Too deep to report inside: the whole value, final now that it is closed.
		if (frame.path !== undefined && !frame.reportsInside) {
			this.#report({ kind: "set", path: frame.path, value: frame.container });
		}
		this.#valueEnded(this.#stack.at(-1));
	}

	/** A value in `frame`, or the root value when there is no frame, has ended. */
	#valueEnded(frame: Frame | undefined): void {
		if (frame === undefined) {
			// Text after the root value is ignored, but only once a root value exists.
			if (this.#root !== undefined) this.#done = true;
			return;
		}
		frame.phase = "comma";
	}

	/** Set the value at `slot` in the open path; nothing for a value in an invalid position. */
	#place(slot: Slot | undefined, value: JsonValue): void {
		if (slot === undefined) return;
		this.#dirty = true;
		if (slot.kind === "root") {
			this.#root = value;
			return;
		}
		const frame = this.#stack.at(-1)!;
		if (slot.kind === "element") {
			const elements = frame.container as JsonValue[];
			if (slot.index === elements.length) {
				frame.size++;
				this.#pathCost++;
			}
			elements[slot.index] = value;
			return;
		}
		const members = frame.container as { [key: string]: JsonValue };
		if (!Object.hasOwn(members, slot.key)) {
			frame.size++;
			this.#pathCost++;
		}
		setMember(members, slot.key, value);
	}

	/** A fresh snapshot: copies of the open containers, innermost first, each holding the copy of its open child. */
	#copyOpenPath(pending: { readonly slot: Slot; readonly value: JsonValue } | undefined): JsonValue | undefined {
		if (this.#stack.length === 0) return pending?.slot.kind === "root" ? pending.value : this.#root;
		let child: JsonValue | undefined;
		let childSlot: Slot | undefined;
		for (let depth = this.#stack.length - 1; depth >= 0; depth--) {
			const frame = this.#stack[depth]!;
			const copy: JsonContainer = Array.isArray(frame.container) ? frame.container.slice() : { ...frame.container };
			if (depth === this.#stack.length - 1 && pending !== undefined) setSlot(copy, pending.slot, pending.value);
			if (child !== undefined && childSlot !== undefined) setSlot(copy, childSlot, child);
			child = copy;
			childSlot = frame.slot;
		}
		// The outermost open container is the root unless it sits in an invalid position.
		return childSlot?.kind === "root" ? child : this.#root;
	}
}

// Bound the extra bookkeeping even for streams with a different piece size on every delta.
const MAX_PENDING_SIZE_RUNS = 32_768;

/**
 * The arguments of one streaming tool call: the raw text, for the one full parse when the call ends, and a
 * `StreamingJsonParser` for plain JSON previews. A caller that only needs raw deltas can skip the previews. If the
 * stream ends before the call does, its final message still gets the same partial value as a normal stream.
 */
export class ToolCallArgumentsStream {
	#parsedText = "";
	#pending = "";
	// Replay the original pieces on interruption to reproduce the preview parser's per-delta copy budget.
	// Runs of equal sizes (including any number of empty deltas) use one pair of numbers.
	#earlierRuns?: number[];
	#pieceSize = 0;
	#pieceCount = 0;
	#parser?: StreamingJsonParser;
	#snapshot: JsonValue | undefined = undefined;
	#arguments: ToolCall["arguments"] = {};
	readonly #rawDeltaStream?: AssistantMessageEventStream;
	readonly #throttledStream?: AssistantMessageEventStream;
	#lastPreviewAt = Number.NEGATIVE_INFINITY;
	#unregister?: () => void;

	constructor(stream?: AssistantMessageEventStream) {
		if (stream?.skipToolArgumentPreviews) this.#rawDeltaStream = stream;
		else if (stream?.coalesceTextDeltas) this.#throttledStream = stream;
	}

	/** The raw argument text received so far. */
	get text(): string {
		return this.#parsedText + this.#pending;
	}

	/** Append a piece of argument text; returns the partial arguments, a new object whenever they changed. */
	append(delta: string): ToolCall["arguments"] {
		if (this.#pieceCount) this.#partial();
		this.#parsedText += delta;
		this.#parsePiece(delta);
		return this.#arguments;
	}

	/** Append a provider delta, updating the ordinary arguments property when previews are enabled. */
	appendTo(block: ToolCall, delta: string): void {
		if (this.#rawDeltaStream) {
			this.#track(block, this.#rawDeltaStream);
			this.#queue(delta);
		} else if (this.#throttledStream) {
			this.#track(block, this.#throttledStream);
			const totalLen = this.#parsedText.length + this.#pending.length + delta.length;
			if (totalLen < 1024) {
				block.arguments = this.append(delta);
				this.#lastPreviewAt = performance.now();
				return;
			}
			this.#pending += delta;
			this.#pieceCount++;
			const now = performance.now();
			if (now - this.#lastPreviewAt >= 4) {
				this.#lastPreviewAt = now;
				this.#parsedText += this.#pending;
				const batch = this.#pending;
				this.#pending = "";
				this.#pieceCount = 0;
				this.#parsePiece(batch);
				block.arguments = this.#arguments;
			}
		} else {
			block.arguments = this.append(delta);
		}
	}

	/**
	 * Take the provider's complete argument text. When it continues the text so far, returns the missing piece as
	 * `delta`; otherwise starts over with `text`. Either way returns the partial arguments of `text`.
	 */
	replace(text: string): { readonly delta: string | undefined; readonly arguments: ToolCall["arguments"] } {
		return { delta: this.#replaceText(text), arguments: this.#partial() };
	}

	/** Replace a live block's text and return the missing suffix, if the previous text was a prefix. */
	replaceFor(block: ToolCall, text: string): string | undefined {
		const delta = this.#replaceText(text);
		if (this.#rawDeltaStream) this.#track(block, this.#rawDeltaStream);
		else block.arguments = this.#partial();
		return delta;
	}

	/** The final arguments: one full parse of the complete text, which reports malformed arguments. */
	finish(): Pick<ToolCall, "arguments" | "argumentsError"> {
		this.endPreview();
		return parseToolCallArguments(this.text);
	}

	/** The provider has supplied authoritative arguments or switched this call to another input format. */
	endPreview(): void {
		this.#unregister?.();
		this.#unregister = undefined;
	}

	#replaceText(text: string): string | undefined {
		if ((this.#pending === "" && text === this.#parsedText) || (this.#parsedText === "" && text === this.#pending)) {
			return "";
		}
		const previous = this.text;
		if (text.startsWith(previous)) {
			const delta = text.slice(previous.length);
			if (delta) {
				if (this.#throttledStream) {
					this.#pending += delta;
					this.#pieceCount++;
				} else {
					this.#queue(delta);
				}
			}
			return delta;
		}
		// If a consumer retained a preview, preserve identity even across two malformed, non-object roots.
		if (this.#parser) {
			this.#partial();
			this.#parser = new StreamingJsonParser({ reportChanges: false });
		}
		this.#parsedText = "";
		this.#pending = "";
		this.#earlierRuns = undefined;
		this.#pieceCount = 0;
		if (this.#throttledStream) {
			// One piece even when it is empty: the arguments shown so far are gone with the text they came from.
			this.#pending = text;
			this.#pieceCount = 1;
		} else {
			this.#queue(text);
		}
		return undefined;
	}

	#queue(delta: string): void {
		if (this.#pieceSize !== delta.length) {
			if (this.#earlierRuns?.length === 2 * MAX_PENDING_SIZE_RUNS) this.#partial();
			if (this.#pieceCount) {
				this.#earlierRuns ??= [];
				this.#earlierRuns.push(this.#pieceSize, this.#pieceCount);
			}
			this.#pieceSize = delta.length;
			this.#pieceCount = 0;
		}
		this.#pending += delta;
		this.#pieceCount++;
	}

	#track(block: ToolCall, stream: AssistantMessageEventStream): void {
		// A provider can terminate without toolcall_end, including with an error referring to a different message.
		this.#unregister ??= stream.onFinalize(() => {
			block.arguments = this.#partial();
			this.endPreview();
		});
	}

	#partial(): ToolCall["arguments"] {
		if (!this.#pieceCount) return this.#arguments;
		if (this.#throttledStream) {
			this.#earlierRuns = undefined;
			this.#parsedText += this.#pending;
			const batch = this.#pending;
			this.#pending = "";
			this.#pieceCount = 0;
			this.#parsePiece(batch);
			return this.#arguments;
		}
		let offset = 0;
		if (this.#earlierRuns) {
			for (let i = 0; i < this.#earlierRuns.length; i += 2) {
				offset = this.#readRun(offset, this.#earlierRuns[i]!, this.#earlierRuns[i + 1]!);
			}
			this.#earlierRuns = undefined;
		}
		this.#readRun(offset, this.#pieceSize, this.#pieceCount);
		this.#parsedText += this.#pending;
		this.#pending = "";
		this.#pieceCount = 0;
		return this.#arguments;
	}

	#readRun(offset: number, size: number, count: number): number {
		for (let i = 0; i < count; i++) {
			this.#parsePiece(sliceDetachedIfSmall(this.#pending, offset, offset + size));
			offset += size;
		}
		return offset;
	}

	#parsePiece(delta: string): void {
		this.#parser ??= new StreamingJsonParser({ reportChanges: false });
		this.#parser.append(delta);
		const snapshot = this.#parser.snapshot();
		if (snapshot === this.#snapshot) return;
		this.#snapshot = snapshot;
		// Tool arguments are an object; any other partial value shows as no arguments yet.
		this.#arguments =
			typeof snapshot === "object" && snapshot !== null && !Array.isArray(snapshot)
				? (snapshot as ToolCall["arguments"])
				: {};
	}
}

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
	'"': '"',
	"\\": "\\",
	"/": "/",
	b: "\b",
	f: "\f",
	n: "\n",
	r: "\r",
	t: "\t",
};

function isDelimiter(char: string): boolean {
	return (
		char === " " ||
		char === "\t" ||
		char === "\n" ||
		char === "\r" ||
		char === "," ||
		char === ":" ||
		char === "{" ||
		char === "}" ||
		char === "[" ||
		char === "]" ||
		char === '"'
	);
}

function isHexDigit(char: string): boolean {
	return (char >= "0" && char <= "9") || (char >= "a" && char <= "f") || (char >= "A" && char <= "F");
}

/** The value of a complete number or literal token; `undefined` for anything else, which is dropped. */
function scalarValue(token: string): JsonValue | undefined {
	for (const [literal, value] of LITERALS) if (token === literal) return value;
	return NUMBER.test(token) ? Number(token) : undefined;
}

/** The value an unterminated number or literal token shows. */
function pendingScalarValue(token: string): JsonValue | undefined {
	for (const [literal, value] of LITERALS) if (literal.startsWith(token)) return value;
	if (NUMBER.test(token)) return Number(token);
	const mantissa = NUMBER_WITHOUT_EXPONENT_DIGITS.exec(token);
	return mantissa === null ? undefined : Number(mantissa[1]);
}

function setSlot(container: JsonContainer, slot: Slot, value: JsonValue): void {
	if (slot.kind === "element") (container as JsonValue[])[slot.index] = value;
	else if (slot.kind === "member") setMember(container as { [key: string]: JsonValue }, slot.key, value);
}

function setMember(members: { [key: string]: JsonValue }, key: string, value: JsonValue): void {
	// `__proto__` must become an own member, as in JSON.parse(), not the prototype.
	if (key === "__proto__") {
		Object.defineProperty(members, key, { value, writable: true, enumerable: true, configurable: true });
	} else {
		members[key] = value;
	}
}
