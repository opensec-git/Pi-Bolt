import { getGraphemeSegmenter, getWordSegmenter, isWhitespaceChar, PUNCTUATION_REGEX } from "./utils.ts";

/**
 * Options for word navigation functions.
 * When omitted, uses the default Intl.Segmenter word segmentation.
 */
export interface WordNavigationOptions {
	/** Custom segmenter returning word segments for the given text. */
	segment?: (text: string) => Iterable<Intl.SegmentData>;
	/** Predicate identifying atomic segments that should be treated as single units (e.g. paste markers). */
	isAtomicSegment?: (segment: string) => boolean;
	/** Grapheme lookup respecting the same atomic boundaries as the word segmenter. */
	graphemeContaining?: (text: string, index: number) => Intl.SegmentData | undefined;
}

// A word boundary can lie inside a grapheme, e.g. between an Arabic number sign and punctuation.
function alignBoundary(text: string, cursor: number, forward: boolean, options?: WordNavigationOptions): number {
	if (cursor <= 0 || cursor >= text.length || text.charCodeAt(cursor - 1) < 0x80) return cursor;
	const prev = options?.graphemeContaining
		? options.graphemeContaining(text, cursor - 1)
		: getGraphemeSegmenter()
				.segment(text)
				.containing(cursor - 1);
	if (!prev || prev.index + prev.segment.length <= cursor) return cursor;
	return forward ? prev.index + prev.segment.length : prev.index;
}

/**
 * Find the cursor position after moving one word backward from `cursor` in `text`.
 * Skips trailing whitespace, then stops at the next word/punctuation boundary.
 *
 * Pure function - does not mutate any state.
 */
export function findWordBackward(text: string, cursor: number, options?: WordNavigationOptions): number {
	if (cursor <= 0) return 0;

	const textBeforeCursor = text.slice(0, cursor);
	const segmentFn = options?.segment;
	const isAtomic = options?.isAtomicSegment;
	const segments = segmentFn ? [...segmentFn(textBeforeCursor)] : [...getWordSegmenter().segment(textBeforeCursor)];
	let newCursor = cursor;

	// A word can itself contain a space, e.g. a number grouped with narrow no-break spaces.
	while (
		segments.length > 0 &&
		!segments[segments.length - 1]?.isWordLike &&
		!isAtomic?.(segments[segments.length - 1]?.segment || "") &&
		isWhitespaceChar(segments[segments.length - 1]?.segment || "")
	) {
		newCursor -= segments.pop()?.segment.length || 0;
	}

	if (segments.length === 0) return newCursor;

	const last = segments[segments.length - 1]!;

	if (isAtomic?.(last.segment)) {
		// Skip one atomic segment.
		newCursor -= last.segment.length;
	} else if (last.isWordLike) {
		// Skip inside one word-like segment, preserving ASCII punctuation boundaries.
		const segment = last.segment;
		const matches = [...segment.matchAll(new RegExp(PUNCTUATION_REGEX, "g"))];
		if (matches.length <= 0) {
			newCursor -= segment.length;
		} else {
			const lastMatch = matches[matches.length - 1]!;
			const punctuation = getGraphemeSegmenter().segment(segment).containing(lastMatch.index)!;
			const after = punctuation.index + punctuation.segment.length;
			// A Hebrew word can include a final apostrophe. Move over it if we are already at its end.
			newCursor -= after === segment.length ? punctuation.segment.length : segment.length - after;
		}
	} else {
		// Skip non-word non-whitespace run (punctuation)
		while (
			segments.length > 0 &&
			!isAtomic?.(segments[segments.length - 1]?.segment || "") &&
			!segments[segments.length - 1]?.isWordLike &&
			!isWhitespaceChar(segments[segments.length - 1]?.segment || "")
		) {
			newCursor -= segments.pop()?.segment.length || 0;
		}
	}

	return alignBoundary(text, newCursor, false, options);
}

/**
 * Find the cursor position after moving one word forward from `cursor` in `text`.
 * Skips leading whitespace, then stops at the next word/punctuation boundary.
 *
 * Pure function - does not mutate any state.
 */
export function findWordForward(text: string, cursor: number, options?: WordNavigationOptions): number {
	if (cursor >= text.length) return text.length;

	const textAfterCursor = text.slice(cursor);
	const segmentFn = options?.segment;
	const isAtomic = options?.isAtomicSegment;
	const segments = segmentFn ? segmentFn(textAfterCursor) : getWordSegmenter().segment(textAfterCursor);
	const iterator = segments[Symbol.iterator]();
	let next = iterator.next();
	let newCursor = cursor;

	// Skip leading whitespace
	while (
		!next.done &&
		!next.value.isWordLike &&
		!isAtomic?.(next.value.segment) &&
		isWhitespaceChar(next.value.segment)
	) {
		newCursor += next.value.segment.length;
		next = iterator.next();
	}

	if (next.done) return newCursor;

	if (isAtomic?.(next.value.segment)) {
		// Skip one atomic segment.
		newCursor += next.value.segment.length;
	} else if (next.value.isWordLike) {
		// Skip inside one word-like segment, preserving ASCII punctuation boundaries.
		newCursor += PUNCTUATION_REGEX.exec(next.value.segment)?.index ?? next.value.segment.length;
	} else {
		// Skip non-word non-whitespace run (punctuation)
		while (
			!next.done &&
			!isAtomic?.(next.value.segment) &&
			!next.value.isWordLike &&
			!isWhitespaceChar(next.value.segment)
		) {
			newCursor += next.value.segment.length;
			next = iterator.next();
		}
	}

	return alignBoundary(text, newCursor, true, options);
}
