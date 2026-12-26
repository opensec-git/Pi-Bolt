import { ownedSlice } from "./text.ts";

function sliceDetachedIfSmall(text: string, start: number, end = text.length): string {
	const len = end - start;
	if (text.length >= 4096 && len > 0 && len * 4 < text.length) {
		return ownedSlice(text, start, end);
	}
	return text.slice(start, end);
}

/** One server-sent event: its `event:` field, its `data:` lines joined with "\n", and the lines it was made of. */
export interface ServerSentEvent {
	event: string | null;
	data: string;
	raw: string[];
}

/** What a server-sent event decoder keeps between reads. */
export interface SseDecoderState {
	event: string | null;
	data: string[];
	raw: string[];
	/** Remove a byte order mark from the start of every line, as decoding each line on its own does (the OpenAI SDK). */
	stripLineBom: boolean;
	/** The text after the last complete line. */
	rest: string;
	/** The last read ended with "\r": a "\n" at the start of the next one belongs to it. */
	skipLeadingNewline: boolean;
}

const EMPTY_RAW = Object.freeze([]) as unknown as string[];

class SseDecoderStateImpl implements SseDecoderState {
	event: string | null = null;
	data: string[] = [];
	raw: string[];
	stripLineBom: boolean;
	skipLeadingNewline = false;
	#fragments: string[] = [];
	#assignedRest = "";
	readonly #captureRaw: boolean;

	constructor(stripLineBom: boolean, captureRaw: boolean) {
		this.raw = captureRaw ? [] : EMPTY_RAW;
		this.stripLineBom = stripLineBom;
		this.#captureRaw = captureRaw;
	}

	get rest(): string {
		return this.#assignedRest || this.#fragments.join("");
	}

	set rest(text: string) {
		this.#fragments.length = 0;
		this.#assignedRest = text;
	}

	forEachText(text: string, final: boolean, onEvent: (event: ServerSentEvent) => boolean | undefined): boolean {
		let lineStart = 0;
		if (this.skipLeadingNewline && text.length > 0) {
			this.skipLeadingNewline = false;
			if (text.charCodeAt(0) === 0x0a) lineStart = 1;
		}
		const captureRaw = this.#captureRaw;
		const fragments = this.#fragments;
		const rest = this.#assignedRest;
		if (rest.length > 0) {
			text = rest + text.slice(lineStart);
			lineStart = 0;
			this.#assignedRest = "";
			fragments.length = 0;
		}
		let carriageReturn = text.indexOf("\r", lineStart);
		let newline = text.indexOf("\n", lineStart);
		while (carriageReturn !== -1 || newline !== -1) {
			const lineEnd =
				carriageReturn === -1 ? newline : newline === -1 ? carriageReturn : Math.min(carriageReturn, newline);
			let next = lineEnd + 1;
			if (lineEnd === carriageReturn) {
				if (newline === next) next += 1;
				else if (next === text.length) this.skipLeadingNewline = !final;
			}
			const event = decodeSseLine(text.slice(lineStart, lineEnd), this, fragments, captureRaw);
			if (event && onEvent(event) === false) return false;
			lineStart = next;
			if (carriageReturn !== -1 && carriageReturn < next) carriageReturn = text.indexOf("\r", next);
			if (newline !== -1 && newline < next) newline = text.indexOf("\n", next);
		}

		if (final) {
			if (lineStart < text.length || fragments.length > 0) {
				const event = decodeSseLine(text.slice(lineStart), this, fragments, captureRaw);
				if (event && onEvent(event) === false) return false;
			}
			const trailingEvent = flushSseEvent(this, captureRaw);
			if (trailingEvent && onEvent(trailingEvent) === false) return false;
		} else if (lineStart < text.length) {
			this.#assignedRest = "";
			fragments.push(sliceDetachedIfSmall(text, lineStart));
		}
		return true;
	}

	forEachFields(
		text: string,
		final: boolean,
		onEvent: (event: string | null, data: string) => boolean | undefined,
	): boolean {
		let lineStart = 0;
		if (this.skipLeadingNewline && text.length > 0) {
			this.skipLeadingNewline = false;
			if (text.charCodeAt(0) === 0x0a) lineStart = 1;
		}
		const fragments = this.#fragments;
		const rest = this.#assignedRest;
		if (rest.length > 0) {
			text = rest + text.slice(lineStart);
			lineStart = 0;
			this.#assignedRest = "";
			fragments.length = 0;
		} else if (
			lineStart === 0 &&
			fragments.length === 0 &&
			this.event === null &&
			this.data.length === 0 &&
			text.length >= 7
		) {
			const len = text.length;
			if (
				text.charCodeAt(len - 1) === 0x0a &&
				text.charCodeAt(len - 2) === 0x0a &&
				text.charCodeAt(0) === 100 &&
				text.charCodeAt(1) === 97 &&
				text.charCodeAt(2) === 116 &&
				text.charCodeAt(3) === 97 &&
				text.charCodeAt(4) === 58
			) {
				const firstNl = text.indexOf("\n");
				if (firstNl === len - 2 && text.indexOf("\r") === -1) {
					const valStart = text.charCodeAt(5) === 32 ? 6 : 5;
					return onEvent(null, text.slice(valStart, firstNl)) !== false;
				}
			}
		}
		let carriageReturn = text.indexOf("\r", lineStart);
		let newline = text.indexOf("\n", lineStart);
		const stripBom = this.stripLineBom;
		while (carriageReturn !== -1 || newline !== -1) {
			const lineEnd =
				carriageReturn === -1 ? newline : newline === -1 ? carriageReturn : Math.min(carriageReturn, newline);
			let next = lineEnd + 1;
			if (lineEnd === carriageReturn) {
				if (newline === next) next += 1;
				else if (next === text.length) this.skipLeadingNewline = !final;
			}
			// Fast path: common single-line `data: {...}\n\n` (or `\r\n\r\n`) SSE event skips array push/pop & double dispatch.
			const fastStart =
				stripBom && lineStart < lineEnd && text.charCodeAt(lineStart) === 0xfeff ? lineStart + 1 : lineStart;
			if (
				fragments.length === 0 &&
				this.event === null &&
				this.data.length === 0 &&
				lineEnd - fastStart >= 5 &&
				text.charCodeAt(fastStart) === 100 && // 'd'
				text.charCodeAt(fastStart + 1) === 97 && // 'a'
				text.charCodeAt(fastStart + 2) === 116 && // 't'
				text.charCodeAt(fastStart + 3) === 97 && // 'a'
				text.charCodeAt(fastStart + 4) === 58 && // ':'
				next < text.length
			) {
				const nextChar = text.charCodeAt(next);
				if (
					nextChar === 0x0a ||
					(nextChar === 0x0d && next + 1 < text.length && text.charCodeAt(next + 1) === 0x0a)
				) {
					const valStart =
						fastStart + 5 < lineEnd && text.charCodeAt(fastStart + 5) === 32 ? fastStart + 6 : fastStart + 5;
					const afterBlank = nextChar === 0x0a ? next + 1 : next + 2;
					if (onEvent(null, text.slice(valStart, lineEnd)) === false) return false;
					lineStart = afterBlank;
					if (carriageReturn !== -1 && carriageReturn < afterBlank)
						carriageReturn = text.indexOf("\r", afterBlank);
					if (newline !== -1 && newline < afterBlank) newline = text.indexOf("\n", afterBlank);
					continue;
				}
			}
			// Fast path: 2-line `event: <name>\ndata: {...}\n\n` (Anthropic SSE) skips state.data push/join.
			if (
				fragments.length === 0 &&
				this.event === null &&
				this.data.length === 0 &&
				lineEnd - fastStart >= 6 &&
				text.charCodeAt(fastStart) === 101 && // 'e'
				text.charCodeAt(fastStart + 1) === 118 && // 'v'
				text.charCodeAt(fastStart + 2) === 101 && // 'e'
				text.charCodeAt(fastStart + 3) === 110 && // 'n'
				text.charCodeAt(fastStart + 4) === 116 && // 't'
				text.charCodeAt(fastStart + 5) === 58 && // ':'
				next < text.length
			) {
				const dataCr = carriageReturn !== -1 && carriageReturn < next ? text.indexOf("\r", next) : carriageReturn;
				const dataNl = newline !== -1 && newline < next ? text.indexOf("\n", next) : newline;
				const dataLineEnd =
					dataNl !== -1 && (dataCr === -1 || dataNl < dataCr) ? dataNl : dataCr !== -1 ? dataCr : -1;
				if (dataLineEnd !== -1 && dataLineEnd - next >= 5) {
					const dataNext =
						dataLineEnd === dataCr && dataNl === dataLineEnd + 1 ? dataLineEnd + 2 : dataLineEnd + 1;
					if (
						dataNext < text.length &&
						text.charCodeAt(next) === 100 && // 'd'
						text.charCodeAt(next + 1) === 97 && // 'a'
						text.charCodeAt(next + 2) === 116 && // 't'
						text.charCodeAt(next + 3) === 97 && // 'a'
						text.charCodeAt(next + 4) === 58 // ':'
					) {
						const blankChar = text.charCodeAt(dataNext);
						if (
							blankChar === 0x0a ||
							(blankChar === 0x0d && dataNext + 1 < text.length && text.charCodeAt(dataNext + 1) === 0x0a)
						) {
							const evStart =
								fastStart + 6 < lineEnd && text.charCodeAt(fastStart + 6) === 32
									? fastStart + 7
									: fastStart + 6;
							const valStart = next + 5 < dataLineEnd && text.charCodeAt(next + 5) === 32 ? next + 6 : next + 5;
							const afterBlank = blankChar === 0x0a ? dataNext + 1 : dataNext + 2;
							if (onEvent(text.slice(evStart, lineEnd), text.slice(valStart, dataLineEnd)) === false)
								return false;
							lineStart = afterBlank;
							carriageReturn = dataCr !== -1 && dataCr < afterBlank ? text.indexOf("\r", afterBlank) : dataCr;
							newline = dataNl !== -1 && dataNl < afterBlank ? text.indexOf("\n", afterBlank) : dataNl;
							continue;
						}
					}
				}
			}
			const flushed = decodeSseLineDataRange(text, lineStart, lineEnd, this, fragments);
			if (flushed !== null) {
				const eventName = this.event;
				this.event = null;
				if (onEvent(eventName, flushed) === false) return false;
			}
			lineStart = next;
			if (carriageReturn !== -1 && carriageReturn < next) carriageReturn = text.indexOf("\r", next);
			if (newline !== -1 && newline < next) newline = text.indexOf("\n", next);
		}

		if (final) {
			if (lineStart < text.length || fragments.length > 0) {
				const flushed = decodeSseLineDataRange(text, lineStart, text.length, this, fragments);
				if (flushed !== null) {
					const eventName = this.event;
					this.event = null;
					if (onEvent(eventName, flushed) === false) return false;
				}
			}
			if (this.event || this.data.length > 0) {
				const eventName = this.event;
				const data = this.data.length === 0 ? "" : this.data.length === 1 ? this.data[0]! : this.data.join("\n");
				this.event = null;
				this.data.length = 0;
				if (onEvent(eventName, data) === false) return false;
			} else {
				this.event = null;
			}
		} else if (lineStart < text.length) {
			this.#assignedRest = "";
			fragments.push(sliceDetachedIfSmall(text, lineStart));
		}
		return true;
	}

	get _fragments(): string[] {
		return this.#fragments;
	}

	get _captureRaw(): boolean {
		return this.#captureRaw;
	}

	get _assignedRest(): string {
		return this.#assignedRest;
	}

	appendFragment(tail: string): void {
		this.#assignedRest = "";
		this.#fragments.push(tail);
	}

	toJSON(): SseDecoderState {
		return {
			event: this.event,
			data: this.data,
			raw: this.raw,
			stripLineBom: this.stripLineBom,
			rest: this.rest,
			skipLeadingNewline: this.skipLeadingNewline,
		};
	}
}

/** A new decoder state for `decodeSseText`. */
export function createSseDecoder(options: { stripLineBom?: boolean; captureRaw?: boolean } = {}): SseDecoderState {
	return new SseDecoderStateImpl(options.stripLineBom ?? false, options.captureRaw ?? true);
}

function flushSseEvent(state: SseDecoderState, captureRaw: boolean): ServerSentEvent | null {
	if (!state.event && state.data.length === 0) {
		// An empty event name or comment lines of an event without data are not carried into the next event.
		state.event = null;
		if (captureRaw && state.raw.length > 0) state.raw = [];
		return null;
	}

	const event: ServerSentEvent = {
		event: state.event,
		data: state.data.length === 0 ? "" : state.data.length === 1 ? state.data[0]! : state.data.join("\n"),
		// Handed over rather than copied: the state gets a new array below.
		raw: captureRaw ? state.raw : EMPTY_RAW,
	};
	state.event = null;
	state.data.length = 0;
	if (captureRaw) state.raw = [];
	return event;
}

function decodeSseLineDataRange(
	text: string,
	lineStart: number,
	lineEnd: number,
	state: SseDecoderState,
	fragments: string[],
): string | null {
	if (fragments.length > 0) {
		fragments.push(text.slice(lineStart, lineEnd));
		const line = fragments.join("");
		fragments.length = 0;
		return decodeSseLineData(line, state);
	}
	if (state.stripLineBom && lineStart < lineEnd && text.charCodeAt(lineStart) === 0xfeff) {
		lineStart++;
	}
	if (lineStart >= lineEnd) {
		if (!state.event && state.data.length === 0) {
			state.event = null;
			return null;
		}
		const data = state.data.length === 0 ? "" : state.data.length === 1 ? state.data[0]! : state.data.join("\n");
		state.data.length = 0;
		return data;
	}
	const firstCode = text.charCodeAt(lineStart);
	if (firstCode === 58) {
		return null;
	}
	const rawColon = text.indexOf(":", lineStart);
	const delimiterIndex = rawColon === -1 || rawColon >= lineEnd ? -1 : rawColon;
	const fieldLen = (delimiterIndex === -1 ? lineEnd : delimiterIndex) - lineStart;
	if (
		fieldLen === 4 &&
		firstCode === 100 && // 'd'
		text.charCodeAt(lineStart + 1) === 97 && // 'a'
		text.charCodeAt(lineStart + 2) === 116 && // 't'
		text.charCodeAt(lineStart + 3) === 97 // 'a'
	) {
		if (delimiterIndex === -1) {
			state.data.push("");
		} else {
			let valueStart = delimiterIndex + 1;
			if (valueStart < lineEnd && text.charCodeAt(valueStart) === 32) valueStart++;
			state.data.push(sliceDetachedIfSmall(text, valueStart, lineEnd));
		}
	} else if (
		fieldLen === 5 &&
		firstCode === 101 && // 'e'
		text.charCodeAt(lineStart + 1) === 118 && // 'v'
		text.charCodeAt(lineStart + 2) === 101 && // 'e'
		text.charCodeAt(lineStart + 3) === 110 && // 'n'
		text.charCodeAt(lineStart + 4) === 116 // 't'
	) {
		if (delimiterIndex === -1) {
			state.event = "";
		} else {
			let valueStart = delimiterIndex + 1;
			if (valueStart < lineEnd && text.charCodeAt(valueStart) === 32) valueStart++;
			state.event = sliceDetachedIfSmall(text, valueStart, lineEnd);
		}
	}
	return null;
}

function decodeSseLineData(line: string, state: SseDecoderState): string | null {
	if (state.stripLineBom && line.charCodeAt(0) === 0xfeff) {
		line = line.slice(1);
	}
	if (line === "") {
		if (!state.event && state.data.length === 0) {
			state.event = null;
			return null;
		}
		const data = state.data.length === 0 ? "" : state.data.length === 1 ? state.data[0]! : state.data.join("\n");
		state.data.length = 0;
		return data;
	}
	if (line.charCodeAt(0) === 58) {
		return null;
	}
	const delimiterIndex = line.indexOf(":");
	const fieldName = delimiterIndex === -1 ? line : line.slice(0, delimiterIndex);
	let value = delimiterIndex === -1 ? "" : line.slice(delimiterIndex + 1);
	if (value.charCodeAt(0) === 32) {
		value = value.slice(1);
	}
	if (fieldName === "event") {
		state.event = value;
	} else if (fieldName === "data") {
		state.data.push(value);
	}
	return null;
}

function decodeSseLine(
	line: string,
	state: SseDecoderState,
	fragments: string[],
	captureRaw: boolean,
): ServerSentEvent | null {
	if (fragments.length > 0) {
		fragments.push(line);
		line = fragments.join("");
		fragments.length = 0;
	}
	if (state.stripLineBom && line.charCodeAt(0) === 0xfeff) {
		line = line.slice(1);
	}
	if (line === "") {
		return flushSseEvent(state, captureRaw);
	}

	if (captureRaw) state.raw.push(line);
	if (line.charCodeAt(0) === 58) {
		return null;
	}

	const delimiterIndex = line.indexOf(":");
	const fieldName = delimiterIndex === -1 ? line : line.slice(0, delimiterIndex);
	let value = delimiterIndex === -1 ? "" : line.slice(delimiterIndex + 1);
	if (value.charCodeAt(0) === 32) {
		value = value.slice(1);
	}

	if (fieldName === "event") {
		state.event = value;
	} else if (fieldName === "data") {
		state.data.push(value);
	}

	return null;
}

/**
 * Zero-allocation callback SSE decoder delivering `(event, data)` directly without constructing `ServerSentEvent` objects.
 * Only intended for decoders with `captureRaw: false`. Returning `false` stops decoding early.
 */
export function forEachSseEventFields(
	state: SseDecoderState,
	text: string,
	final: boolean,
	onEvent: (event: string | null, data: string) => boolean | undefined,
): boolean {
	if (state instanceof SseDecoderStateImpl) {
		return state.forEachFields(text, final, onEvent);
	}
	return forEachSseText(state, text, final, (sse) => onEvent(sse.event, sse.data));
}

/**
 * Callback-driven SSE text decoder avoiding sync generator frame & IteratorResult allocations on hot streams.
 * Returning `false` from `onEvent` stops decoding early.
 */
export function forEachSseText(
	state: SseDecoderState,
	text: string,
	final: boolean,
	onEvent: (event: ServerSentEvent) => boolean | undefined,
): boolean {
	if (state instanceof SseDecoderStateImpl) {
		return state.forEachText(text, final, onEvent);
	}
	let lineStart = 0;
	if (state.skipLeadingNewline && text.length > 0) {
		state.skipLeadingNewline = false;
		if (text.charCodeAt(0) === 0x0a) lineStart = 1;
	}
	const fragments: string[] = [];
	const rest = state.rest;
	if (rest.length > 0) {
		text = rest + text.slice(lineStart);
		lineStart = 0;
		state.rest = "";
	}
	let carriageReturn = text.indexOf("\r", lineStart);
	let newline = text.indexOf("\n", lineStart);
	while (carriageReturn !== -1 || newline !== -1) {
		const lineEnd =
			carriageReturn === -1 ? newline : newline === -1 ? carriageReturn : Math.min(carriageReturn, newline);
		let next = lineEnd + 1;
		if (lineEnd === carriageReturn) {
			if (newline === next) next += 1;
			else if (next === text.length) state.skipLeadingNewline = !final;
		}
		const event = decodeSseLine(text.slice(lineStart, lineEnd), state, fragments, true);
		if (event && onEvent(event) === false) return false;
		lineStart = next;
		if (carriageReturn !== -1 && carriageReturn < next) carriageReturn = text.indexOf("\r", next);
		if (newline !== -1 && newline < next) newline = text.indexOf("\n", next);
	}

	if (final) {
		if (lineStart < text.length) {
			const event = decodeSseLine(text.slice(lineStart), state, fragments, true);
			if (event && onEvent(event) === false) return false;
		}
		const trailingEvent = flushSseEvent(state, true);
		if (trailingEvent && onEvent(trailingEvent) === false) return false;
	} else if (lineStart < text.length) {
		state.rest = text.slice(lineStart);
	}
	return true;
}

/**
 * Decodes the next piece of text of a stream: yields the events that the complete lines in it finish and keeps the rest
 * for the next call. Lines end at "\r\n", "\r" or "\n"; a "\r" at the end ends its line at once, and a "\n" that starts
 * the next piece is then skipped. The next "\r" and "\n" are each searched for once per occurrence: searching the rest
 * of the buffer for both after every line, and slicing that rest off, made decoding a read quadratic in the number of
 * events it carried. Unfinished lines are joined only once, when a line ending or EOF arrives.
 *
 * With `final` (the end of the stream), the text after the last line end is decoded as a line, and an event that the
 * stream ends without a blank line after is yielded too.
 */
export function* decodeSseText(state: SseDecoderState, text: string, final: boolean): Generator<ServerSentEvent> {
	let lineStart = 0;
	if (state.skipLeadingNewline && text.length > 0) {
		state.skipLeadingNewline = false;
		if (text.charCodeAt(0) === 0x0a) lineStart = 1;
	}
	const impl = state instanceof SseDecoderStateImpl ? state : null;
	const captureRaw = impl !== null ? impl._captureRaw : true;
	const fragments = impl !== null ? impl._fragments : [];
	const rest = impl !== null ? impl._assignedRest : state.rest;
	if (rest.length > 0) {
		text = rest + text.slice(lineStart);
		lineStart = 0;
		state.rest = "";
	}
	let carriageReturn = text.indexOf("\r", lineStart);
	let newline = text.indexOf("\n", lineStart);
	while (carriageReturn !== -1 || newline !== -1) {
		const lineEnd =
			carriageReturn === -1 ? newline : newline === -1 ? carriageReturn : Math.min(carriageReturn, newline);
		let next = lineEnd + 1;
		if (lineEnd === carriageReturn) {
			if (newline === next) next += 1;
			else if (next === text.length) state.skipLeadingNewline = !final;
		}
		const event = decodeSseLine(text.slice(lineStart, lineEnd), state, fragments, captureRaw);
		if (event) {
			yield event;
		}
		lineStart = next;
		if (carriageReturn !== -1 && carriageReturn < next) carriageReturn = text.indexOf("\r", next);
		if (newline !== -1 && newline < next) newline = text.indexOf("\n", next);
	}

	if (final) {
		if (lineStart < text.length || fragments.length > 0) {
			const event = decodeSseLine(text.slice(lineStart), state, fragments, captureRaw);
			if (event) {
				yield event;
			}
		}
		const trailingEvent = flushSseEvent(state, captureRaw);
		if (trailingEvent) {
			yield trailingEvent;
		}
	} else if (lineStart < text.length) {
		const tail = text.slice(lineStart);
		if (impl !== null) {
			impl.appendFragment(tail);
		} else {
			state.rest = tail;
		}
	}
}

/**
 * Whether the data of an event that the stream ended without a blank line after is whole: "[DONE]", or text that `parse`
 * accepts. A connection that closes inside an event leaves only a part of it. A reader that leaves such an event out ends
 * as it does when the connection closes between two events. For the events of the end of a stream only (`final`, `end()`,
 * `endFields()`): data that does not parse in an event before that is malformed.
 */
export function isWholeSseData(data: string, parse: (data: string) => unknown = JSON.parse): boolean {
	if (data.trim() === "[DONE]") return true;
	try {
		parse(data);
		return true;
	} catch {
		return false;
	}
}

/**
 * Decodes server-sent events from a UTF-8 byte stream, a push at a time. Lines end with LF, CRLF or CR, and a blank
 * line ends an event; see `decodeSseText`.
 */
export class SseDecoder {
	private readonly decoder = new TextDecoder();
	private readonly state: SseDecoderState;

	constructor(options?: { stripLineBom?: boolean; captureRaw?: boolean }) {
		this.state = createSseDecoder(options);
	}

	/** Takes the next bytes and returns the events they complete. */
	push(bytes: Uint8Array): ServerSentEvent[] {
		const events: ServerSentEvent[] = [];
		forEachSseText(this.state, this.decoder.decode(bytes, { stream: true }), false, (event) => {
			events.push(event);
			return undefined;
		});
		return events;
	}

	/** Takes the next bytes and invokes `onEvent` directly without allocating ServerSentEvent objects or arrays. */
	pushFields(bytes: Uint8Array, onEvent: (event: string | null, data: string) => boolean | undefined): boolean {
		return forEachSseEventFields(this.state, this.decoder.decode(bytes, { stream: true }), false, onEvent);
	}

	/** Ends the stream and returns the remaining events, including a last one the stream ended without a blank line. */
	end(): ServerSentEvent[] {
		const events: ServerSentEvent[] = [];
		forEachSseText(this.state, this.decoder.decode(), true, (event) => {
			events.push(event);
			return undefined;
		});
		return events;
	}

	/** Ends the stream and invokes `onEvent` for any remaining event. */
	endFields(onEvent: (event: string | null, data: string) => boolean | undefined): boolean {
		return forEachSseEventFields(this.state, this.decoder.decode(), true, onEvent);
	}
}

/**
 * The server-sent events of a response body. The bytes are decoded as UTF-8 as they arrive and split into lines with
 * indexOf(), rather than searched for line ends one byte at a time. Once `signal` is aborted, the next read throws
 * "Request was aborted". When the iteration stops before the body ends (the consumer threw or returned), the body is
 * cancelled, which closes the connection instead of leaving the response open.
 */
export async function* iterateSseMessages(
	body: ReadableStream<Uint8Array>,
	options: { signal?: AbortSignal; captureRaw?: boolean } = {},
): AsyncGenerator<ServerSentEvent> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	const state = createSseDecoder({ captureRaw: options.captureRaw });
	const signal = options.signal;
	let finished = false;
	let cancellation: Promise<void> | undefined;
	const cancel = (): Promise<void> | undefined => {
		if (finished || cancellation) return cancellation;
		cancellation = reader.cancel();
		cancellation.catch(() => undefined);
		return cancellation;
	};
	const onAbort = () => {
		void cancel();
	};
	if (signal) {
		if (signal.aborted) onAbort();
		else signal.addEventListener("abort", onAbort, { once: true });
	}

	const batch: ServerSentEvent[] = [];
	const pushEvent = (event: ServerSentEvent): boolean | undefined => {
		batch.push(event);
		return undefined;
	};

	try {
		while (true) {
			if (signal?.aborted) {
				throw new Error("Request was aborted");
			}

			const { value, done } = await reader.read();
			if (signal?.aborted) {
				throw new Error("Request was aborted");
			}
			if (done) {
				finished = true;
				break;
			}

			batch.length = 0;
			forEachSseText(state, decoder.decode(value, { stream: true }), false, pushEvent);
			for (let i = 0; i < batch.length; i++) yield batch[i]!;
		}

		batch.length = 0;
		forEachSseText(state, decoder.decode(), true, pushEvent);
		for (let i = 0; i < batch.length; i++) yield batch[i]!;
	} finally {
		signal?.removeEventListener("abort", onAbort);
		try {
			if (!finished) {
				const pending = cancel();
				if (pending && !signal?.aborted) await pending.catch(() => undefined);
			}
		} finally {
			reader.releaseLock();
		}
	}
}
