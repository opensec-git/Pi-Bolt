/**
 * Pi-Bolt: the plain texts that every match of a regular expression contains one of, so that the in-process grep
 * (native-search.ts) finds the lines that can match with a byte search, and runs the expression on those lines only.
 *
 * An agent's search is mostly a name or a few names: `class Foo|enum Foo|interface Foo`, `loadConfig|projectTrusted`,
 * `export function \w+`. Without the texts, the expression runs over every line of every file (without the JIT, in the
 * regular-expression interpreter); with them, a file without any of them is passed over after a byte search, and in a file with
 * one, only that line is decoded and tested. Examples: `foo|bar` gives `foo`, `bar`; `get(Foo|Bar)Baz` gives `getFooBaz`,
 * `getBarBaz`; `needles?` gives `needle`; `a.b` and `x|\w+` give none (a match without a known text of three characters).
 */
import { parse, type Term } from "./regex-work.ts";

/** The fewest characters each text has: a shorter one is found almost everywhere and saves nothing. */
const MIN_LITERAL_CHARS = 3;

/** The most texts: each is a search over the file of its own. */
const MAX_LITERALS = 16;

/** The most strings an exact part (`(a|b)(c|d)`: four) is followed as, before it is cut into parts. */
const MAX_EXACT = 64;

/** The most repeats of an exact part followed as copies (`(ab){2}`); more, and it is followed as one copy. */
const MAX_COPIES = 4;

/**
 * Texts every match of `source` (JavaScript, without the u flag, as native-search.ts runs it) contains at least one of, as
 * few and as long as can be found; undefined when there are none of at least MIN_LITERAL_CHARS characters each (or more than
 * MAX_LITERALS). With `ignoreCase` they are in lower case, and only ASCII: without the u flag a letter outside ASCII matches
 * other letters (`k` and the Kelvin sign) that a byte search does not find.
 */
export function requiredLiterals(
	source: string,
	ignoreCase: boolean,
	parsedAlternatives?: Term[][] | undefined,
): string[] | undefined {
	const alternatives = parsedAlternatives ?? parse(source);
	if (!alternatives) return undefined;
	let literals = requiredOf(alternatives);
	if (!literals) return undefined;
	if (ignoreCase) {
		if (!literals.every((literal) => /^[\x00-\x7f]*$/.test(literal))) return undefined;
		literals = literals.map((literal) => literal.toLowerCase());
	}
	// A text that holds another of them adds nothing: a line with it has the other.
	literals = [...new Set(literals)].filter(
		(literal, index, all) =>
			!all.some((other, at) => at !== index && other.length < literal.length && literal.includes(other)),
	);
	if (literals.length === 0 || literals.length > MAX_LITERALS) return undefined;
	// (A NUL or a line break is not looked for: binary files and line ends are decided before the search; U+FFFD stands for bytes
	// that are not UTF-8, which a byte search for its own bytes does not find; a lone surrogate has no UTF-8 bytes.)
	if (literals.some((literal) => literal.length < MIN_LITERAL_CHARS || /[\0\n�\uD800-\uDFFF]/.test(literal))) {
		return undefined;
	}
	return literals;
}

/**
 * When `alternatives` matches ONLY a small finite set of plain literal strings (no anchors, lookarounds, character classes,
 * wildcards, backreferences, or unbounded repeats), returns that exact set so grep can bypass RegExp compilation and
 * per-line regex execution completely.
 */
export function exactLiterals(alternatives: Term[][], ignoreCase: boolean): string[] | undefined {
	const all: string[] = [];
	for (let a = 0; a < alternatives.length; a++) {
		const terms = alternatives[a]!;
		let strings: string[] | undefined = [""];
		for (let i = 0; i < terms.length; i++) {
			const inner = exactPureLiteral(terms[i]!);
			if (!inner) return undefined;
			strings = product(strings, inner);
			if (!strings) return undefined;
		}
		for (let j = 0; j < strings.length; j++) all.push(strings[j]!);
		if (all.length > MAX_EXACT) return undefined;
	}
	let literals = all;
	if (ignoreCase) {
		for (let i = 0; i < literals.length; i++) {
			if (!/^[\x00-\x7f]*$/.test(literals[i]!)) return undefined;
		}
		literals = literals.map((literal) => literal.toLowerCase());
	}
	literals = [...new Set(literals)].filter(
		(literal, index, list) =>
			!list.some((other, at) => at !== index && other.length < literal.length && literal.includes(other)),
	);
	if (literals.length === 0 || literals.length > MAX_LITERALS) return undefined;
	for (let i = 0; i < literals.length; i++) {
		const literal = literals[i]!;
		if (literal.length === 0 || /[\0\n\uFFFD\uD800-\uDFFF]/.test(literal)) return undefined;
	}
	return literals;
}

/** Strict subset of `exact()`: rejects anchors (`assert`) and lookarounds (`look`) which affect matchability. */
function exactPureLiteral(term: Term): string[] | undefined {
	switch (term.kind) {
		case "char":
			return [term.char];
		case "group": {
			const all: string[] = [];
			for (let a = 0; a < term.alternatives.length; a++) {
				const terms = term.alternatives[a]!;
				let strings: string[] | undefined = [""];
				for (let i = 0; i < terms.length; i++) {
					const inner = exactPureLiteral(terms[i]!);
					if (!inner) return undefined;
					strings = product(strings, inner);
					if (!strings) return undefined;
				}
				for (let j = 0; j < strings.length; j++) all.push(strings[j]!);
				if (all.length > MAX_EXACT) return undefined;
			}
			return [...new Set(all)];
		}
		case "repeat": {
			if (term.max > MAX_COPIES) return undefined;
			const inner = exactPureLiteral(term.term);
			if (!inner) return undefined;
			const all: string[] = term.min === 0 ? [""] : [];
			let copies: string[] | undefined = [""];
			for (let count = 1; count <= term.max; count++) {
				copies = product(copies, inner);
				if (!copies) return undefined;
				if (count >= term.min) {
					for (let j = 0; j < copies.length; j++) all.push(copies[j]!);
				}
				if (all.length > MAX_EXACT) return undefined;
			}
			return [...new Set(all)];
		}
		default:
			return undefined;
	}
}

/** The texts every match of one of `alternatives` contains one of: theirs together. */
function requiredOf(alternatives: Term[][]): string[] | undefined {
	const all: string[] = [];
	for (const terms of alternatives) {
		const literals = requiredOfSequence(terms);
		if (!literals) return undefined;
		all.push(...literals);
	}
	return all;
}

/**
 * The best set of texts that one of a sequence's parts guarantees. Parts that match a known string (`exact`) are joined into
 * blocks of the strings they match together, so that `get(Foo|Bar)Baz` is `getFooBaz` or `getBarBaz`; another part ends a
 * block, and may guarantee texts of its own (a group, a repeat of at least one).
 */
function requiredOfSequence(terms: Term[]): string[] | undefined {
	let best: string[] | undefined;
	const consider = (literals: string[] | undefined) => {
		if (literals && literals.length > 0 && !literals.includes("") && isBetter(literals, best)) best = literals;
	};
	let block: string[] = [""];
	for (const term of terms) {
		const strings = exact(term);
		if (strings) {
			const joined = product(block, strings);
			if (joined) {
				block = joined;
			} else {
				consider(block);
				block = strings;
			}
			continue;
		}
		const repeated = term.kind === "repeat" && term.min >= 1 ? exact(term.term) : undefined;
		if (repeated) {
			// (`x(abc)+y`: the first copy follows what is before, and what is after follows the last: "xabc", "abcy".)
			const joined = product(block, repeated);
			consider(joined ?? block);
			if (!joined) consider(repeated);
			block = repeated;
			continue;
		}
		consider(block);
		block = [""];
		consider(requiredOfTerm(term));
	}
	consider(block);
	return best;
}

/** What a part that is not `exact` guarantees: a group's texts; a repeat's of at least one, those of what it repeats. */
function requiredOfTerm(term: Term): string[] | undefined {
	if (term.kind === "group") return requiredOf(term.alternatives);
	if (term.kind === "repeat" && term.min >= 1) return exact(term.term) ?? requiredOfTerm(term.term);
	return undefined;
}

/**
 * The strings `term` matches, when they are known and few: a character; an anchor or a lookaround, which match no text; a
 * group of such parts; a repeat of one a few times. Undefined otherwise (a class, a repeat without a bound, a back reference).
 */
function exact(term: Term): string[] | undefined {
	switch (term.kind) {
		case "char":
			return [term.char];
		case "assert":
		case "look":
			return [""];
		case "group": {
			const all: string[] = [];
			for (const terms of term.alternatives) {
				let strings: string[] | undefined = [""];
				for (const part of terms) {
					const inner = exact(part);
					strings = inner && product(strings, inner);
					if (!strings) return undefined;
				}
				all.push(...strings);
				if (all.length > MAX_EXACT) return undefined;
			}
			return [...new Set(all)];
		}
		case "repeat": {
			if (term.max > MAX_COPIES) return undefined;
			const inner = exact(term.term);
			if (!inner) return undefined;
			const all: string[] = term.min === 0 ? [""] : [];
			let copies: string[] | undefined = [""];
			for (let count = 1; count <= term.max; count++) {
				copies = product(copies, inner);
				if (!copies) return undefined;
				if (count >= term.min) all.push(...copies);
				if (all.length > MAX_EXACT) return undefined;
			}
			return [...new Set(all)];
		}
		default:
			return undefined;
	}
}

/** Each of `heads` followed by each of `tails`; undefined when that is more than MAX_EXACT strings. */
function product(heads: string[], tails: string[]): string[] | undefined {
	if (heads.length * tails.length > MAX_EXACT) return undefined;
	const all: string[] = [];
	for (const head of heads) for (const tail of tails) all.push(head + tail);
	return all;
}

/**
 * Whether `literals` make a better search than `best`: a longer shortest text (up to 8 characters, past which a text is
 * about as rare), then fewer texts, then a longer shortest text.
 */
function isBetter(literals: string[], best: string[] | undefined): boolean {
	if (!best) return true;
	const shortest = Math.min(...literals.map((literal) => literal.length));
	const bestShortest = Math.min(...best.map((literal) => literal.length));
	const score = Math.min(shortest, 8);
	const bestScore = Math.min(bestShortest, 8);
	if (score !== bestScore) return score > bestScore;
	if (literals.length !== best.length) return literals.length < best.length;
	return shortest > bestShortest;
}
