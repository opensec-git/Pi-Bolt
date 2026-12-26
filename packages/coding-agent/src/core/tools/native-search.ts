/**
 * Pi-Bolt: the search behind the grep and find tools, in-process (grep.ts and find.ts use it in Pi-Bolt builds; Pi runs
 * ripgrep and fd, which it downloads when they are not installed). Compiled ahead of time with the rest of Pi, it starts no
 * process and needs nothing installed.
 *
 * It follows ripgrep's and fd's rules for what is searched: the ignore files (.gitignore in a git repository, or anywhere for
 * find, as Pi runs fd with --no-require-git outside one; .ignore, which decides over them; .git/info/exclude; git's global
 * excludes file, in every repository), the parent folders' up to the repository's root (outside one, up to the disk's), a
 * nested repository starting afresh (but for find outside a repository); a --glob matched against folders too; hidden files
 * searched; symbolic links not followed; binary files (with a NUL byte) skipped, but for UTF-16 text with a byte order mark;
 * find's smart case; and, as they do, a search ends at its limit without walking the rest of a large tree (walkInParts).
 * Unlike them it never looks inside .git, and it returns results in path order (within each part of the walk). Regular expressions are
 * JavaScript's, with ripgrep's forms that have a counterpart translated (translatePattern) and the others left to ripgrep;
 * like ripgrep, a match is within one line, and only "\n" ends one (a CRLF ending counts as the line's end too). An
 * expression is run only where it cannot take long (regex-work.ts); the lines it could take long on are reported instead
 * (`slowLines`), for the grep tool to search with ripgrep. Only the lines with one of the texts every match contains
 * (regex-literals.ts) are run through an expression; a large part of a walk is searched on worker threads (search-pool.ts);
 * and a walk that went to its end is kept for the next search of the same folder while nothing in it changed (keptWalks).
 */
import {
	closeSync,
	constants,
	type Dirent,
	existsSync,
	fstatSync,
	openSync,
	readSync,
	type Stats,
	statSync,
} from "node:fs";
import { type FileHandle, open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { isMainThread } from "node:worker_threads";
import { detachString } from "../../utils/text.ts";
import { collectSoon } from "../idle-gc.ts";
import { loadedNativeByteScans, type NativeGrepBatchResult, nativeByteScans } from "../native-byte-scans.ts";
import { exactLiterals, requiredLiterals } from "./regex-literals.ts";
import { parse, type RegexWork, regexWork, type Term } from "./regex-work.ts";
import type { SearchPool } from "./search-pool.ts";

// --- globs --------------------------------------------------------------------------------------------------------------

/**
 * The most patterns braces expand to. Each group multiplies them: `{a,b}` twenty times over is a million patterns, and every
 * entry of a walk is matched against each.
 */
const MAX_BRACE_EXPANSIONS = 1024;

/** Where the class that starts at `p[start]` (`[`) ends, just past its `]`; -1 when it has none. */
function classEnd(p: string, start: number): number {
	let i = start + 1;
	if (p[i] === "!" || p[i] === "^") i++;
	for (let first = true; i < p.length; i++, first = false) {
		if (p[i] === "]" && !first) return i + 1;
		if (p[i] === "\\") i++;
	}
	return -1;
}

/** The first range of a class's `members` that ends before it starts (`9-0`), as `matchClass` reads them. */
function reversedRange(members: string): [string, string] | undefined {
	const chars = [...members.replace(/^[!^]/, "")];
	for (let i = 0; i < chars.length; i++) {
		if (chars[i] === "\\" && i + 1 < chars.length) i++;
		const low = chars[i]!;
		if (chars[i + 1] !== "-" || i + 2 >= chars.length) continue;
		i += chars[i + 2] === "\\" && i + 3 < chars.length ? 3 : 2;
		const high = chars[i]!;
		if (low.codePointAt(0)! > high.codePointAt(0)!) return [low, high];
	}
	return undefined;
}

/** Why ripgrep and fd refuse `glob`, in their words; undefined for one they take. */
function globError(glob: string): string | undefined {
	let depth = 0;
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "\\") {
			if (++i === glob.length) return "dangling '\\'";
		} else if (c === "{") {
			depth++;
		} else if (c === "}") {
			if (--depth < 0) return "unopened alternate group; missing '{' (maybe escape '}' with '[}]'?)";
		} else if (c === "[") {
			const end = classEnd(glob, i) - 1;
			if (end < 0) return "unclosed character class; missing ']'";
			const range = reversedRange(glob.slice(i + 1, end));
			if (range) return `invalid range; '${range[0]}' > '${range[1]}'`;
			i = end;
		}
	}
	return depth > 0 ? "unclosed alternate group; missing '}' (maybe escape '{' with '[{]'?)" : undefined;
}

/** Throws ripgrep's and fd's error for a glob they refuse: with no match for it, the model would take the files as missing. */
function checkGlob(glob: string): void {
	const error = globError(glob);
	if (error) throw new Error(`error parsing glob '${glob}': ${error}`);
}

/**
 * `*.{ts,tsx}` -> `*.ts`, `*.tsx` (nested braces too), and `*.{ts}` -> `*.ts`; a pattern without braces as it is. A brace in
 * a class (`[{]`) is a plain character. As in ripgrep and fd, an empty alternative matches nothing (`*.{test.,}ts` ->
 * `*.test.ts`), and braces with no other (`{,}`) are left out. Throws when that is more than `limit` patterns.
 */
export function expandBraces(pattern: string, limit = MAX_BRACE_EXPANSIONS): string[] {
	if (limit < 1) throw new Error(`The glob's braces expand to too many patterns (at most ${MAX_BRACE_EXPANSIONS})`);
	let depth = 0;
	let open = -1;
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === "\\") {
			i++;
		} else if (c === "[") {
			i = Math.max(i, classEnd(pattern, i) - 1);
		} else if (c === "{") {
			if (depth === 0) open = i;
			depth++;
		} else if (c === "}" && depth > 0) {
			depth--;
			if (depth === 0) {
				const parts: string[] = [];
				let start = open + 1;
				let inner = 0;
				for (let j = open + 1; j < i; j++) {
					const d = pattern[j];
					if (d === "\\") j++;
					else if (d === "[") j = Math.max(j, classEnd(pattern, j) - 1);
					else if (d === "{") inner++;
					else if (d === "}") inner--;
					else if (d === "," && inner === 0) {
						parts.push(pattern.slice(start, j));
						start = j + 1;
					}
				}
				parts.push(pattern.slice(start, i));
				const head = pattern.slice(0, open);
				const tail = pattern.slice(i + 1);
				const expanded: string[] = [];
				const filled = parts.filter((part) => !/^[{},]*$/.test(part));
				for (const part of filled.length > 0 ? filled : [""]) {
					expanded.push(...expandBraces(`${head}${part}${tail}`, limit - expanded.length));
				}
				return expanded;
			}
		}
	}
	return [pattern];
}

/** Whether `c` is in the class that starts at `p[start]` (`[`); and where the class ends. */
function matchClass(p: string, start: number, c: string): { matched: boolean; end: number } | undefined {
	let i = start + 1;
	const negated = p[i] === "!" || p[i] === "^";
	if (negated) i++;
	let matched = false;
	let first = true;
	while (i < p.length && (p[i] !== "]" || first)) {
		first = false;
		let low = p[i];
		if (low === "\\" && i + 1 < p.length) low = p[++i];
		let high = low;
		if (p[i + 1] === "-" && i + 2 < p.length && p[i + 2] !== "]") {
			high = p[i + 2] === "\\" && i + 3 < p.length ? p[i + 3] : p[i + 2];
			i += p[i + 2] === "\\" ? 3 : 2;
		}
		if (c >= low && c <= high) matched = true;
		i++;
	}
	if (i >= p.length) return undefined; // (No closing bracket: the `[` is a plain character.)
	return { matched: matched !== negated, end: i + 1 };
}

// Each `*` tries every place it could end, and the parts after it again from each of those. On some patterns that takes
// exponential time: `*a*a*a*a*a*a*a*a*a*a*b` against 40 `a`s took 28 seconds. So a match runs in up to two ways:
// - `globFrom` tries every place. Its own `*` loop (one at most: it returns after it) makes at most one call per place in the
//   text; the parts after it run in `globFromCounted`, which pays for each `*` loop it starts out of `freeSteps`. When that
//   runs out, `outOfSteps` decides the match. Nearly every match ends long before that.
// - `globFromMarked`, used by `outOfSteps`, starts again and marks each place a `*` was tried from. A place tried before has
//   failed (success ends the match), so none is tried twice: time proportional to the pattern's length times the text's.
// The budget is not reset for each match, and the first `*` loop is not paid for: on a build without the JIT, the reset and
// the count in every call cost a search over a large tree 3% more instructions. The loops below are paid for at their
// start, with at least half the calls they can make, rather than call by call, for the same reason. They are separate
// functions, not one with a flag: the marking code in the first made common matches up to 15% slower.

/** What `globFromCounted` may spend before `outOfSteps` decides the match: about that many calls, twice that at most. */
const FREE_STEPS = 65536;
let freeSteps = FREE_STEPS;

/** Whether `s` from `si` on matches `p` from `pi` on: the start of a match (see above). */
function globFrom(p: string, pi: number, s: string, si: number): boolean {
	while (pi < p.length) {
		const c = p[pi];
		if (c === "*") {
			if (p[pi + 1] === "*") {
				const next = pi + 2;
				if (p[next] === "/") {
					// `**/`: no folder, or any number of them.
					if (globFromCounted(p, next + 1, s, si)) return true;
					for (let k = si; k < s.length; k++) {
						if (s[k] === "/" && globFromCounted(p, next + 1, s, k + 1)) return true;
					}
					return false;
				}
				// `**` otherwise: anything, across folders.
				for (let k = s.length; k >= si; k--) {
					if (globFromCounted(p, next, s, k)) return true;
				}
				return false;
			}
			// `*`: anything within one name.
			for (let k = si; ; k++) {
				if (globFromCounted(p, pi + 1, s, k)) return true;
				if (k >= s.length || s[k] === "/") return false;
			}
		}
		if (si >= s.length) return false;
		if (c === "?") {
			if (s[si] === "/") return false;
			pi++;
			si++;
			continue;
		}
		if (c === "[") {
			const result = s[si] === "/" ? undefined : matchClass(p, pi, s[si]);
			if (result) {
				if (!result.matched) return false;
				pi = result.end;
				si++;
				continue;
			}
			if (s[si] === "/") return false;
		}
		const literal = c === "\\" && pi + 1 < p.length ? p[++pi] : c;
		if (s[si] !== literal) return false;
		pi++;
		si++;
	}
	return si === s.length;
}

/** `globFrom` for the parts after a `*`, paying for each `*` loop it starts; `outOfSteps` decides when it runs out. */
function globFromCounted(p: string, pi: number, s: string, si: number): boolean {
	while (pi < p.length) {
		const c = p[pi];
		if (c === "*") {
			freeSteps -= s.length;
			if (freeSteps < 0) return outOfSteps(p, s);
			if (p[pi + 1] === "*") {
				const next = pi + 2;
				if (p[next] === "/") {
					// `**/`: no folder, or any number of them.
					if (globFromCounted(p, next + 1, s, si)) return true;
					for (let k = si; k < s.length; k++) {
						if (s[k] === "/" && globFromCounted(p, next + 1, s, k + 1)) return true;
					}
					return false;
				}
				// `**` otherwise: anything, across folders.
				for (let k = s.length; k >= si; k--) {
					if (globFromCounted(p, next, s, k)) return true;
				}
				return false;
			}
			// `*`: anything within one name.
			for (let k = si; ; k++) {
				if (globFromCounted(p, pi + 1, s, k)) return true;
				if (k >= s.length || s[k] === "/") return false;
			}
		}
		if (si >= s.length) return false;
		if (c === "?") {
			if (s[si] === "/") return false;
			pi++;
			si++;
			continue;
		}
		if (c === "[") {
			const result = s[si] === "/" ? undefined : matchClass(p, pi, s[si]);
			if (result) {
				if (!result.matched) return false;
				pi = result.end;
				si++;
				continue;
			}
			if (s[si] === "/") return false;
		}
		const literal = c === "\\" && pi + 1 < p.length ? p[++pi] : c;
		if (s[si] !== literal) return false;
		pi++;
		si++;
	}
	return si === s.length;
}

/** The last match `outOfSteps` found no match for: the loops of that match still running end at once. */
const noMatch = { pattern: "", text: "" };

/**
 * Whether `s` matches `p`, decided with `globMatchMarked` once `freeSteps` runs out; the budget starts again. The loops still
 * running in `globFrom` and `globFromCounted` then end: on a match, with it; otherwise each `*` they start gets false. (The
 * matches before this one may have used up the budget: a common match that runs out is decided the same way.)
 */
function outOfSteps(p: string, s: string): boolean {
	if (p === noMatch.pattern && s === noMatch.text) return false;
	freeSteps = FREE_STEPS;
	if (globMatchMarked(p, s)) return true;
	noMatch.pattern = p;
	noMatch.text = s;
	return false;
}

/**
 * The places each `*` has been tried from in the current marked match: `marks[pi * width + si] === stamp` once the `*` at
 * `p[pi]` has been tried from `s[si]` on (for a `**` followed by `/`, row `pi + 1` holds the slashes tried from). One table
 * serves every match (a match is synchronous and never starts another); a new stamp clears it.
 */
const tried = { marks: new Uint32Array(0), stamp: 0, width: 0 };

/** Whether the `*` at `p[pi]` was tried from `s[si]` on before in this match; marks it tried. */
function triedBefore(pi: number, si: number): boolean {
	const at = pi * tried.width + si;
	if (tried.marks[at] === tried.stamp) return true;
	tried.marks[at] = tried.stamp;
	return false;
}

/**
 * `globFrom` without the limit, never trying a `*` twice from the same place. (A `*` is reached only from the parts before it,
 * so while a later part runs, the one loop of this `*` still going is the caller's, which has not reached the places after
 * its own: a marked place is one whose loop ended, in failure.) Each `*` loop goes forward, so that a marked place stands for
 * every place after it too.
 */
function globFromMarked(p: string, pi: number, s: string, si: number): boolean {
	while (pi < p.length) {
		const c = p[pi];
		if (c === "*") {
			if (p[pi + 1] === "*") {
				const next = pi + 2;
				if (p[next] === "/") {
					// `**/`: no folder, or any number of them.
					if (triedBefore(pi, si)) return false;
					if (globFromMarked(p, next + 1, s, si)) return true;
					for (let k = si; k < s.length; k++) {
						if (s[k] !== "/") continue;
						if (triedBefore(pi + 1, k)) return false;
						if (globFromMarked(p, next + 1, s, k + 1)) return true;
					}
					return false;
				}
				// `**` otherwise: anything, across folders.
				if (next === p.length) return true;
				for (let k = si; k <= s.length; k++) {
					if (triedBefore(pi, k)) return false;
					if (globFromMarked(p, next, s, k)) return true;
				}
				return false;
			}
			// `*`: anything within one name.
			for (let k = si; ; k++) {
				if (triedBefore(pi, k)) return false;
				if (globFromMarked(p, pi + 1, s, k)) return true;
				if (k >= s.length || s[k] === "/") return false;
			}
		}
		if (si >= s.length) return false;
		if (c === "?") {
			if (s[si] === "/") return false;
			pi++;
			si++;
			continue;
		}
		if (c === "[") {
			const result = s[si] === "/" ? undefined : matchClass(p, pi, s[si]);
			if (result) {
				if (!result.matched) return false;
				pi = result.end;
				si++;
				continue;
			}
			if (s[si] === "/") return false;
		}
		const literal = c === "\\" && pi + 1 < p.length ? p[++pi] : c;
		if (s[si] !== literal) return false;
		pi++;
		si++;
	}
	return si === s.length;
}

/** `globFromMarked` from the start, with the table made ready. */
function globMatchMarked(pattern: string, text: string): boolean {
	tried.width = text.length + 1;
	const size = (pattern.length + 1) * tried.width;
	if (tried.marks.length < size) {
		tried.marks = new Uint32Array(Math.max(size, 2 * tried.marks.length));
		tried.stamp = 0;
	} else if (tried.stamp === 0xffffffff) {
		tried.marks.fill(0);
		tried.stamp = 0;
	}
	tried.stamp++;
	return globFromMarked(pattern, 0, text, 0);
}

/** Whether `text` (a path with `/`) matches the glob `pattern`: `*`, `?` and `[...]` within a name, `**` across them. */
export function globMatch(pattern: string, text: string): boolean {
	return globFrom(pattern, 0, text, 0);
}

const GLOB_META = /[*?[\\]/;

/** `glob` with each `**` that is not a whole name of its path (`src/**.ts`) as the `*` that it is in ripgrep and fd. */
function starsWithinNames(glob: string): string {
	return glob
		.split("/")
		.map((name) =>
			name === "**" ? name : name.replace(/(\\.)|\*{2,}/g, (_stars, escaped?: string) => escaped ?? "*"),
		)
		.join("/");
}

/**
 * `globMatch` for one pattern, as a function: the common shapes (a name, `*.ext`, `prefix*`, `**` then a name) without the general
 * matcher. Every entry of a walk is checked against every ignore rule, and on a build without the JIT this is most of its time.
 */
export function compileGlob(glob: string): (text: string) => boolean {
	if (!GLOB_META.test(glob)) return (text) => text === glob;
	const pattern = glob.includes("**") ? starsWithinNames(glob) : glob;
	if (pattern.startsWith("*") && !GLOB_META.test(pattern.slice(1)) && !pattern.includes("/")) {
		const suffix = pattern.slice(1);
		return (text) => text.endsWith(suffix) && text.indexOf("/") === -1;
	}
	if (pattern.endsWith("*") && !pattern.endsWith("**") && !GLOB_META.test(pattern.slice(0, -1))) {
		const prefix = pattern.slice(0, -1);
		return (text) => text.startsWith(prefix) && text.indexOf("/", prefix.length) === -1;
	}
	if (pattern.startsWith("**/") && !pattern.slice(3).includes("/")) {
		const name = compileGlob(pattern.slice(3));
		return (text) => name(text.slice(text.lastIndexOf("/") + 1));
	}
	const dstar = pattern.indexOf("/**/");
	if (dstar > 0 && !GLOB_META.test(pattern.slice(0, dstar))) {
		const prefixSlash = pattern.slice(0, dstar + 1);
		const rest = pattern.slice(dstar + 4);
		if (!rest.includes("/")) {
			const matchName = compileGlob(rest);
			return (text) => text.startsWith(prefixSlash) && matchName(text.slice(text.lastIndexOf("/") + 1));
		}
	}
	if (pattern.endsWith("/**") && !GLOB_META.test(pattern.slice(0, -3))) {
		const prefixSlash = pattern.slice(0, -2);
		return (text) => text.startsWith(prefixSlash);
	}
	return (text) => globFrom(pattern, 0, text, 0);
}

/** Extract the literal directory prefix before the first glob metacharacter, or undefined if none. */
function extractStaticDirPrefix(pattern: string): string | undefined {
	let firstMeta = pattern.length;
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern.charCodeAt(i);
		// '*', '?', '[', '\\'
		if (c === 42 || c === 63 || c === 91 || c === 92) {
			firstMeta = i;
			break;
		}
	}
	const prefixPart = pattern.slice(0, firstMeta);
	if (firstMeta === pattern.length) {
		const trimmed = prefixPart.replace(/\/+$/, "");
		return trimmed.length > 0 ? trimmed : undefined;
	}
	const lastSlash = prefixPart.lastIndexOf("/");
	if (lastSlash <= 0) return undefined;
	return prefixPart.slice(0, lastSlash);
}

/**
 * Directory pruning predicate for anchored path globs (e.g. `packages/coding-agent/src/**\/*.ts`).
 * Skips any directory that is neither an ancestor of, equal to, nor inside any static prefix.
 */
function buildPrefixSkipDir(
	expandedPatterns: readonly string[],
	anyCase: boolean,
): { skipDir: (rel: string) => boolean; key: string } | undefined {
	if (expandedPatterns.length === 0) return undefined;
	const rawPrefixes: string[] = [];
	for (let i = 0; i < expandedPatterns.length; i++) {
		const p = extractStaticDirPrefix(expandedPatterns[i]!);
		if (!p) return undefined;
		const normalized = anyCase ? p.toLowerCase() : p;
		if (!rawPrefixes.includes(normalized)) rawPrefixes.push(normalized);
	}
	if (rawPrefixes.length === 1) {
		const prefix = rawPrefixes[0]!;
		const prefixSlash = `${prefix}/`;
		const prefixLen = prefix.length;
		return {
			key: `p:${prefix}${anyCase ? "\x01i" : ""}`,
			skipDir: (rel: string) => {
				const r = anyCase ? rel.toLowerCase() : rel;
				if (r === prefix || r.startsWith(prefixSlash)) return false;
				if (r.length < prefixLen && prefix.charCodeAt(r.length) === 47 && prefix.startsWith(r)) return false;
				return true;
			},
		};
	}
	const prefixesSlash = rawPrefixes.map((p) => `${p}/`);
	return {
		key: `p:${rawPrefixes.join("\x02")}${anyCase ? "\x01i" : ""}`,
		skipDir: (rel: string) => {
			const r = anyCase ? rel.toLowerCase() : rel;
			for (let i = 0; i < rawPrefixes.length; i++) {
				const prefix = rawPrefixes[i]!;
				if (r === prefix || r.startsWith(prefixesSlash[i]!)) return false;
				if (r.length < prefix.length && prefix.charCodeAt(r.length) === 47 && prefix.startsWith(r)) return false;
			}
			return true;
		},
	};
}

function packPathsNul(paths: readonly string[]): Buffer {
	if (paths.length === 0) return Buffer.alloc(0);
	return Buffer.from(`${paths.join("\0")}\0`, "utf8");
}

// --- ignore files -------------------------------------------------------------------------------------------------------

interface IgnoreRule {
	/** The folder of the file it is from, relative to the walk's top folder ("" for the top). */
	base: string;
	/** Precomputed `base + "/"` when `base !== ""`, avoiding per-entry string allocations in `lastMatch`. */
	baseSlash: string;
	pattern: string;
	matches: (text: string) => boolean;
	negate: boolean;
	dirOnly: boolean;
	/** Matched against the path below `base`, not against the name alone. */
	anchored: boolean;
}

/** The patterns of an ignore file's glob: as in ripgrep and fd, its braces expanded (`*.{log,tmp}`), and none for one they refuse. */
function ignorePatterns(glob: string): string[] {
	if (!/[[{}\\]/.test(glob)) return [glob];
	if (globError(glob)) return [];
	try {
		return expandBraces(glob);
	} catch {
		return []; // (Too many patterns.)
	}
}

/** The rules of a .gitignore-style file (gitignore(5)). */
export function parseIgnoreFile(text: string, base: string): IgnoreRule[] {
	const rules: IgnoreRule[] = [];
	const baseSlash = base === "" ? "" : `${base}/`;
	// (A byte order mark, which Windows editors write, is not part of the first pattern.)
	for (const raw of (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r?\n/)) {
		let line = raw.endsWith("\\ ") ? raw : raw.trimEnd();
		if (!line || line.startsWith("#")) continue;
		let negate = false;
		if (line.startsWith("!")) {
			negate = true;
			line = line.slice(1);
		} else if (line.startsWith("\\!") || line.startsWith("\\#")) {
			line = line.slice(1);
		}
		const dirOnly = line.endsWith("/");
		if (dirOnly) line = line.slice(0, -1);
		if (!line) continue;
		const anchored = line.includes("/");
		if (line.startsWith("/")) line = line.slice(1);
		for (const pattern of ignorePatterns(line)) {
			rules.push({ base, baseSlash, pattern, matches: compileGlob(pattern), negate, dirOnly, anchored });
		}
	}
	return rules;
}

/** Whether the rules ignore the entry at `rel` (relative to the top folder): the last rule that matches decides. */
function isIgnored(rules: readonly IgnoreRule[], index: RuleIndex, rel: string, name: string, isDir: boolean): boolean {
	// The last rule that matches, among those that can: by name, by path, by the name's last character, and the others.
	let last = index.byName.size > 0 ? lastMatch(rules, index.byName.get(name), rel, name, isDir) : -1;
	if (index.byPath.size > 0) last = Math.max(last, lastMatch(rules, index.byPath.get(rel), rel, name, isDir));
	if (index.byLastChar.size > 0) {
		last = Math.max(last, lastMatch(rules, index.byLastChar.get(name[name.length - 1]!), rel, name, isDir));
	}
	if (index.others.length > 0) last = Math.max(last, lastMatch(rules, index.others, rel, name, isDir));
	return last !== -1 && !rules[last]!.negate;
}

/**
 * The rules of a folder (its `RuleSets.all`) by what an entry has to be for them to match it: a name (`node_modules`), a
 * path below the top folder (`/vmlinux` in its .gitignore), a name's last character (`*.o`), or anything (`.*`, a class). The kernel's root .gitignore has 100 rules; an entry
 * is matched against the few that can match its name, not against each (a walk of the Linux tree took 200 ms of which most was
 * this matching).
 */
interface RuleIndex {
	byName: Map<string, number[]>;
	byPath: Map<string, number[]>;
	byLastChar: Map<string, number[]>;
	others: number[];
}

function addRuleIndex(map: Map<string, number[]>, key: string, ruleIdx: number): void {
	const list = map.get(key);
	if (list !== undefined) list.push(ruleIdx);
	else map.set(key, [ruleIdx]);
}

function getRuleIndex(ruleSet: RuleSets): RuleIndex {
	if (ruleSet.index !== undefined) return ruleSet.index;
	const rules = ruleSet.all;
	const index: RuleIndex = { byName: new Map(), byPath: new Map(), byLastChar: new Map(), others: [] };
	for (let k = 0; k < rules.length; k++) {
		const { pattern, anchored, base } = rules[k]!;
		if (!anchored && !GLOB_META.test(pattern)) {
			addRuleIndex(index.byName, pattern, k);
		} else if (anchored && base === "" && !GLOB_META.test(pattern)) {
			addRuleIndex(index.byPath, pattern, k);
		} else if (!anchored && pattern.length > 1 && !/[*?[\]\\]/.test(pattern.slice(-2))) {
			// (A name the rule matches ends with the rule's own last character, when that is a plain one: not a class's end
			// or an escaped character.)
			addRuleIndex(index.byLastChar, pattern[pattern.length - 1]!, k);
		} else {
			index.others.push(k);
		}
	}
	ruleSet.index = index;
	return index;
}

/** The last of `candidates` (indices of `rules`, in order) that matches the entry; -1 for none. */
function lastMatch(
	rules: readonly IgnoreRule[],
	candidates: readonly number[] | undefined,
	rel: string,
	name: string,
	isDir: boolean,
): number {
	if (!candidates) return -1;
	for (let k = candidates.length - 1; k >= 0; k--) {
		const rule = rules[candidates[k]];
		if (rule.dirOnly && !isDir) continue;
		let below: string;
		if (rule.base === "") below = rel;
		else if (rel.startsWith(rule.baseSlash)) below = rel.slice(rule.baseSlash.length);
		else continue;
		if (rule.matches(rule.anchored ? below : name)) return candidates[k];
	}
	return -1;
}

/** The most of an ignore file, git's config or a `.git` file that is read. */
const SMALL_FILE_BYTES = 4 * 1024 * 1024;

/**
 * The text of `file` if it is a regular file of at most SMALL_FILE_BYTES; otherwise (also a link to a device or a pipe, a
 * folder, a larger file) an error. Opened without blocking, so a pipe does not wait for a writer.
 */
function readSmallFile(file: string): string {
	const fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
	try {
		const stats = fstatSync(fd);
		if (!stats.isFile()) throw new Error(`${file} is not a regular file`);
		if (stats.size > SMALL_FILE_BYTES) throw new Error(`${file} is larger than ${SMALL_FILE_BYTES} bytes`);
		const buffer = Buffer.alloc(stats.size);
		let length = 0;
		while (length < buffer.length) {
			const read = readSync(fd, buffer, length, buffer.length - length, length);
			if (read === 0) break;
			length += read;
		}
		return buffer.toString("utf8", 0, length);
	} finally {
		closeSync(fd);
	}
}

const PARSED_RULES_CACHE_MAX = 256;
const parsedRulesCache = new Map<string, { stamp: string; rules: IgnoreRule[] }>();

/** An ignore file's rules: the kept list itself while the file is unchanged, for the caller to copy before adding to it. */
function readRules(file: string, base: string, knownStamp?: string): IgnoreRule[] {
	const stamp = knownStamp ?? stampOf(file);
	if (stamp === "-") return [];
	const cacheKey = `${file}\0${base}`;
	const cached = parsedRulesCache.get(cacheKey);
	if (cached && cached.stamp === stamp) {
		return cached.rules;
	}
	try {
		const rules = parseIgnoreFile(readSmallFile(file), base);
		if (stamp !== "?") {
			parsedRulesCache.delete(cacheKey);
			parsedRulesCache.set(cacheKey, { stamp, rules });
			if (parsedRulesCache.size > PARSED_RULES_CACHE_MAX) {
				const oldest = parsedRulesCache.keys().next().value;
				if (oldest !== undefined) parsedRulesCache.delete(oldest);
			}
		}
		return rules;
	} catch {
		return [];
	}
}

/** git's folder of configuration below the home folder: $XDG_CONFIG_HOME/git, or ~/.config/git. */
function gitConfigFolder(): string {
	return path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config"), "git");
}

/** git's configuration files of the user, the one that decides first. */
function gitConfigFiles(): string[] {
	return [path.join(homedir(), ".gitconfig"), path.join(gitConfigFolder(), "config")];
}

/** git's global excludes file: core.excludesFile, or $XDG_CONFIG_HOME/git/ignore. */
function globalExcludesFile(): string {
	for (const file of gitConfigFiles()) {
		try {
			const match = /^\s*excludesfile\s*=\s*(.+?)\s*$/im.exec(readSmallFile(file));
			if (match) {
				const value = match[1].replace(/^"(.*)"$/, "$1");
				return value.startsWith("~") ? path.join(homedir(), value.slice(1)) : value;
			}
		} catch {
			// (No such file: the next one, or git's default place.)
		}
	}
	return path.join(gitConfigFolder(), "ignore");
}

/**
 * The info/exclude file of the repository whose working folder is `dir`, as `git rev-parse --git-path info/exclude` finds it: in
 * `.git`, or, where `.git` is a file (a linked worktree, a submodule), in the folder it names, or in that one's common folder.
 * `stamps` gets the files that say where, as they decide which rules count.
 */
function excludeFileOf(dir: string, stamps: Map<string, string> | undefined): string {
	const dotGit = path.join(dir, ".git");
	try {
		if (statSync(dotGit).isDirectory()) return path.join(dotGit, "info", "exclude");
		stamps?.set(dotGit, stampOf(dotGit));
		const gitDir = /^gitdir:\s*(.+?)\s*$/m.exec(readSmallFile(dotGit))?.[1];
		if (!gitDir) return path.join(dotGit, "info", "exclude");
		const resolved = path.resolve(dir, gitDir);
		let common = resolved;
		const commonDir = path.join(resolved, "commondir");
		stamps?.set(commonDir, stampOf(commonDir));
		try {
			common = path.resolve(resolved, readSmallFile(commonDir).trim());
		} catch {
			// (A submodule's folder, or an older layout: its own info/exclude.)
		}
		return path.join(common, "info", "exclude");
	} catch {
		return path.join(dotGit, "info", "exclude");
	}
}

/** The git repository folder `dir` is in (where .git is), or undefined. */
function repositoryOf(dir: string): string | undefined {
	for (let current = dir; ; ) {
		if (existsSync(path.join(current, ".git"))) return current;
		const parent = path.dirname(current);
		if (parent === current) return undefined;
		current = parent;
	}
}

const toPosix = (p: string) => (path.sep === "\\" ? p.split("\\").join("/") : p);

// --- the walk -----------------------------------------------------------------------------------------------------------

export interface WalkEntry {
	/** Relative to the search folder, with `/`. */
	rel: string;
	abs: string;
	kind: "file" | "dir" | "symlink";
}

export interface WalkOptions {
	/** The folder to search (absolute). */
	root: string;
	/** Use git's ignore files only in a git repository (ripgrep), or anywhere (fd --no-require-git). */
	requireGit: boolean;
	/** Entries this takes are walked even when an ignore file leaves them out (ripgrep's --glob overrides them). */
	override?: (rel: string) => boolean;
	/** True when `override` matches every path (e.g. `*`, `**`), so ignore files cannot exclude anything. */
	overrideAll?: boolean;
	/** Folders this takes are not walked (ripgrep's --glob with `!`, which leaves out folders too). */
	skipDir?: (rel: string) => boolean;
	/**
	 * The entries returned (default: all). Folders are walked whether or not they are kept: what a search does not want is not
	 * held while the walk goes on (a walk through a whole disk finds millions of entries).
	 */
	keep?: (rel: string, kind: WalkEntry["kind"]) => boolean;
	/** Stop replaying a pre-sorted single-part kept walk once this many entries are kept (preserves path order). */
	maxKept?: number;
	/** Optional cache qualifier so globbed or prefix-pruned walks can reuse keptWalks safely. */
	cacheKey?: string;
	/** When false, callers (e.g. nativeFind) do not read `entry.abs`, skipping per-entry absolute path concatenation. */
	needAbs?: boolean;
	signal?: AbortSignal;
}

/**
 * The ignore rules in force in a folder, by where they are from. As in ripgrep and fd, a match in a .ignore file decides over
 * git's files, and git's own files (info/exclude, then the .gitignore files) over its global excludes file; within each, the
 * last rule that matches. `all` holds them in that order, so that the last rule of it that matches decides.
 */
interface RuleSets {
	global: IgnoreRule[];
	git: IgnoreRule[];
	ignore: IgnoreRule[];
	all: IgnoreRule[];
	index: RuleIndex | undefined;
}

function ruleSets(global: IgnoreRule[], git: IgnoreRule[], ignore: IgnoreRule[]): RuleSets {
	return { global, git, ignore, all: [...global, ...git, ...ignore], index: undefined };
}

interface DirTask {
	abs: string;
	rel: string;
	rules: RuleSets;
	git: boolean;
}

/**
 * The highest folder above `root` (not `root` itself) with one of `names` in it, outside a repository: ripgrep and fd read
 * the ignore files of every folder above the search folder.
 */
function highestWith(root: string, names: readonly string[]): string | undefined {
	let highest: string | undefined;
	for (let dir = path.dirname(root); ; dir = path.dirname(dir)) {
		if (names.some((name) => existsSync(path.join(dir, name)))) highest = dir;
		if (path.dirname(dir) === dir) return highest;
	}
}

/** Every entry below `root` that the ignore files leave in (and `keep` takes), in no particular order. */
export async function walk(options: WalkOptions): Promise<WalkEntry[]> {
	const entries: WalkEntry[] = [];
	for await (const part of walkInParts(options, Number.POSITIVE_INFINITY)) {
		for (const entry of part) entries.push(entry);
	}
	return entries;
}

/**
 * How many entries (of those the ignore files leave in) a walk goes through before it hands on what it kept: a search that
 * has its results then stops there, as ripgrep and fd stop at their limit. A tree within it is searched whole, in path
 * order. (Walking the whole tree first took 27 s for a grep with the default limit in a folder of a million files, where
 * ripgrep took 44 ms, and over two minutes for a find in a home folder, where fd took 0.2 s.)
 */
const WALK_PART_ENTRIES = 10_000;

interface SharedWalkBatch {
	rels: string[];
	kinds: number[];
	more: boolean;
}

class SharedWalk {
	readonly root: string;
	readonly key: string;
	readonly batches: SharedWalkBatch[] = [];
	done = false;
	cancelled = false;
	error: unknown;
	activeConsumers = 0;
	readonly createdAt = performance.now();
	/** What the walk has read so far; undefined once it is too large to keep. */
	recording: KeptWalk | undefined;
	private waiters: Array<() => void> = [];

	constructor(root: string, key: string) {
		this.root = root;
		this.key = key;
	}

	pushBatch(batch: SharedWalkBatch): void {
		this.batches.push(batch);
		this.wake();
	}

	finish(error?: unknown): void {
		if (error !== undefined) this.error = error;
		this.done = true;
		this.wake();
	}

	private wake(): void {
		if (this.waiters.length === 0) return;
		const list = this.waiters;
		this.waiters = [];
		const WAKE_CHUNK = 6;
		if (list.length <= WAKE_CHUNK) {
			for (let i = 0; i < list.length; i++) list[i]!();
			return;
		}
		// Stagger large concurrent fan-out wakeups (20-100 subagents) so RPC/TUI/SSE I/O stays responsive.
		const scheduleNext = typeof setImmediate === "function" ? setImmediate : (fn: () => void) => setTimeout(fn, 0);
		for (let i = 0; i < WAKE_CHUNK; i++) list[i]!();
		let offset = WAKE_CHUNK;
		const flushNext = () => {
			const end = Math.min(list.length, offset + WAKE_CHUNK);
			for (let i = offset; i < end; i++) list[i]!();
			offset = end;
			if (offset < list.length) scheduleNext(flushNext);
		};
		scheduleNext(flushNext);
	}

	waitForBatch(cursor: number, signal?: AbortSignal): Promise<void> {
		if (cursor < this.batches.length || this.done) {
			if (signal?.aborted) return Promise.reject(new Error("Operation aborted"));
			return Promise.resolve();
		}
		if (signal?.aborted) return Promise.reject(new Error("Operation aborted"));
		return new Promise<void>((resolve, reject) => {
			let settled = false;
			const onWake = () => {
				if (settled) return;
				settled = true;
				signal?.removeEventListener("abort", onAbort);
				resolve();
			};
			const onAbort = () => {
				if (settled) return;
				settled = true;
				const idx = this.waiters.indexOf(onWake);
				if (idx !== -1) this.waiters.splice(idx, 1);
				reject(new Error("Operation aborted"));
			};
			this.waiters.push(onWake);
			signal?.addEventListener("abort", onAbort, { once: true });
		});
	}
}

const inFlightWalks = new Map<string, SharedWalk>();

/** A change this long before a walk started may have a later time than its start: Linux takes file times from a coarser clock. */
const JOIN_SLACK_MS = process.platform === "linux" ? 10 : 1;

/**
 * Whether a search that started at `askedAt` can take the entries of `shared`: the walk began after it, or no folder or ignore
 * file changed since the walk read it.
 */
async function canJoin(shared: SharedWalk, askedAt: number): Promise<boolean> {
	const { recording } = shared;
	if (shared.createdAt < askedAt && recording && recording.folders.length > 0) {
		const startedAt = recording.startedAt + FOLDER_TIME_SLACK_MS - JOIN_SLACK_MS;
		if (!(await foldersUnchangedAsync({ ...recording, folders: [...recording.folders], startedAt }))) return false;
	}
	return !shared.cancelled;
}

async function* consumeSharedWalk(
	shared: SharedWalk,
	options: WalkOptions,
	partEntries: number,
	applySkipDir: boolean,
): AsyncGenerator<WalkEntry[]> {
	shared.activeConsumers++;
	const needAbs = options.needAbs !== false;
	const prefix = shared.root.endsWith(path.sep) ? shared.root : shared.root + path.sep;
	const skipDir = applySkipDir ? options.skipDir : undefined;
	const skipped = skipDir ? new Set<string>() : undefined;
	let part: WalkEntry[] = [];
	let walked = 0;
	let cursor = 0;
	try {
		for (;;) {
			if (options.signal?.aborted) throw new Error("Operation aborted");
			if (cursor >= shared.batches.length) {
				if (shared.done) break;
				await shared.waitForBatch(cursor, options.signal);
				if (cursor >= shared.batches.length) {
					if (shared.error !== undefined) throw shared.error;
					if (shared.done) break;
					continue;
				}
			}
			const batch = shared.batches[cursor++]!;
			const { rels, kinds, more } = batch;
			for (let k = 0; k < rels.length; k++) {
				const rel = rels[k]!;
				const kindCode = kinds[k]!;
				const kind = KINDS[kindCode]!;
				if (skipped !== undefined) {
					if (kindCode === 1) {
						if ((skipped.size > 0 && isUnderSkippedDir(rel, skipped)) || skipDir!(rel)) {
							skipped.add(rel);
							continue;
						}
					} else if (skipped.size > 0 && isUnderSkippedDir(rel, skipped)) {
						continue;
					}
				}
				walked++;
				if (!options.keep || options.keep(rel, kind)) {
					const abs = needAbs ? prefix + (path.sep === "/" ? rel : rel.replaceAll("/", path.sep)) : "";
					part.push({ rel, abs, kind });
				}
			}
			if (walked >= partEntries && more) {
				yield part;
				part = [];
				walked = 0;
			}
		}
		if (shared.error !== undefined) throw shared.error;
		yield part;
	} finally {
		shared.activeConsumers--;
		if (shared.activeConsumers === 0 && !shared.done) {
			shared.cancelled = true;
		}
	}
}

/**
 * `walk` a part at a time: what `keep` took, each time the walk has gone through `partEntries` more entries, and at its
 * end. Leaving the loop over it stops the walk.
 */
export async function* walkInParts(
	options: WalkOptions,
	partEntries: number = WALK_PART_ENTRIES,
): AsyncGenerator<WalkEntry[]> {
	const askedAt = performance.now();
	const root = path.resolve(options.root);
	const repository = repositoryOf(root);
	const git = repository !== undefined || !options.requireGit;
	// Paths are matched relative to the top folder: the repository's, whose ignore files above the search folder apply too;
	// outside one, the highest folder above with an ignore file (.ignore; .gitignore too where git's files count anywhere).
	const top = repository ?? highestWith(root, git ? [".ignore", ".gitignore"] : [".ignore"]) ?? root;
	const rootRel = toPosix(path.relative(top, root));
	// Inside a git repo, `git` and `nestedStartsAfresh` are identical regardless of `requireGit`, so grep and find share one walk.
	const effectiveGitKey = repository !== undefined ? "git" : String(options.requireGit);
	const baseKey = `${effectiveGitKey}\0${top}\0${root}`;
	// Negative globs and prefix-pruned walks (no `override`) can replay an existing plain keptWalk directly.
	if (!options.override && options.skipDir) {
		const baseKept = await keptWalkAsync(baseKey);
		if (baseKept) {
			yield* replayWalk(baseKept, options, partEntries);
			return;
		}
	}
	const key =
		!options.override && !options.skipDir
			? baseKey
			: options.cacheKey
				? `${baseKey}\0${options.cacheKey}`
				: undefined;
	const kept = key === undefined ? undefined : await keptWalkAsync(key);
	if (kept) {
		yield* replayWalk(kept, options, partEntries);
		return;
	}
	// Coalesce concurrent walks of the same folder tree (e.g. 20-100 parallel subagents searching the same repo).
	if (!options.override && key !== undefined) {
		for (const sharedKey of options.skipDir ? [baseKey, key] : [key]) {
			for (let refused: SharedWalk | undefined; ; ) {
				const inFlight = inFlightWalks.get(sharedKey);
				if (!inFlight || inFlight === refused) break;
				// (Its last consumer can leave in the tick between the check and here, which cancels it.)
				if ((await canJoin(inFlight, askedAt)) && !inFlight.cancelled) {
					yield* consumeSharedWalk(inFlight, options, partEntries, sharedKey !== key);
					return;
				}
				refused = inFlight;
			}
		}
		const shared = new SharedWalk(root, key);
		inFlightWalks.set(key, shared);
		const firstWalk = !walkedBefore(key);
		const producerSkipDir = options.skipDir;
		void (async () => {
			let recording: KeptWalk | undefined = {
				root,
				paths: [],
				kinds: [],
				entries: undefined,
				batches: [],
				stamps: new Map(),
				folders: [],
				foldersBuf: undefined,
				folderStamps: undefined,
				startedAt: Date.now(),
				bytes: 0,
				usedAt: 0,
			};
			shared.recording = recording;
			try {
				const read = (file: string, base: string) => {
					const stamp = stampOf(file);
					recording?.stamps.set(file, stamp);
					return readRules(file, base, stamp);
				};
				let globalRules: IgnoreRule[] | undefined;
				const globalExcludes = () => {
					for (const file of gitConfigFiles()) recording?.stamps.set(file, stampOf(file));
					globalRules ??= read(globalExcludesFile(), "");
					return globalRules;
				};
				const gitRules = repository ? [...read(excludeFileOf(repository, recording?.stamps), "")] : [];
				const ignoreRules: IgnoreRule[] = [];
				let dir = top;
				for (const segment of rootRel ? rootRel.split("/") : []) {
					const base = toPosix(path.relative(top, dir));
					if (git) gitRules.push(...read(path.join(dir, ".gitignore"), base));
					ignoreRules.push(...read(path.join(dir, ".ignore"), base));
					dir = path.join(dir, segment);
				}
				const rules = ruleSets(git ? globalExcludes() : [], gitRules, ignoreRules);
				const nestedStartsAfresh = options.requireGit || repository !== undefined;
				const nativeScans = nativeByteScans();
				const nativeReadDirsPackedAsync = nativeScans?.readDirsBatchPackedAsync;
				const nativeReadDirsPacked = nativeScans?.readDirsBatchPacked;
				const nativeReadDirs = nativeScans?.readDirsBatch;
				const pending: DirTask[] = [{ abs: root, rel: "", rules, git }];
				let pendingHead = 0;

				const visitJs = async (task: DirTask, batchRels: string[], batchKinds: number[]): Promise<DirTask[]> => {
					recording?.folders.push(task.abs);
					let dirents: Dirent[];
					try {
						dirents = await readdir(task.abs, { withFileTypes: true });
					} catch {
						return [];
					}
					let { rules: taskRules, git: taskGit } = task;
					let hasGit = false;
					let hasGitignore = false;
					let hasIgnore = false;
					for (let i = 0; i < dirents.length; i++) {
						const name = dirents[i]!.name;
						if (name.charCodeAt(0) === 46) {
							if (name === ".git") hasGit = true;
							else if (name === ".gitignore") hasGitignore = true;
							else if (name === ".ignore") hasIgnore = true;
						}
					}
					const topRel = (rel: string) => (rootRel ? (rel ? `${rootRel}/${rel}` : rootRel) : rel);
					const base = topRel(task.rel);
					if (task.rel !== "" && hasGit) {
						const outer = nestedStartsAfresh ? [] : taskRules.git;
						const exclude = read(excludeFileOf(task.abs, recording?.stamps), base);
						taskRules = ruleSets(
							taskGit ? taskRules.global : globalExcludes(),
							[...outer, ...exclude],
							taskRules.ignore,
						);
						taskGit = true;
					}
					const gitignore = taskGit && hasGitignore ? read(path.join(task.abs, ".gitignore"), base) : [];
					const ignore = hasIgnore ? read(path.join(task.abs, ".ignore"), base) : [];
					if (gitignore.length > 0 || ignore.length > 0) {
						taskRules = ruleSets(
							taskRules.global,
							[...taskRules.git, ...gitignore],
							[...taskRules.ignore, ...ignore],
						);
					}
					const ruleIndex = taskRules.all.length > 0 ? getRuleIndex(taskRules) : undefined;
					const dirPrefix = task.abs.endsWith(path.sep) ? task.abs : task.abs + path.sep;
					const relPrefix = task.rel ? `${task.rel}/` : "";
					const subdirs: DirTask[] = [];
					for (let i = 0; i < dirents.length; i++) {
						const dirent = dirents[i]!;
						const name = dirent.name;
						if (name === ".git") continue;
						const kindCode = dirent.isDirectory() ? 1 : dirent.isSymbolicLink() ? 2 : dirent.isFile() ? 0 : -1;
						if (kindCode === -1) continue;
						const rel = relPrefix.length > 0 ? relPrefix + name : name;
						if (
							ruleIndex !== undefined &&
							isIgnored(taskRules.all, ruleIndex, topRel(rel), name, kindCode === 1)
						) {
							continue;
						}
						if (kindCode === 1 && producerSkipDir?.(rel)) continue;
						batchRels.push(rel);
						batchKinds.push(kindCode);
						if (recording) {
							recording.kinds.push(kindCode);
							recording.bytes += KEPT_ENTRY_BYTES + 2 * (rel.length + dirPrefix.length + name.length);
						}
						if (kindCode === 1) {
							subdirs.push({ abs: dirPrefix + name, rel, rules: taskRules, git: taskGit });
						}
					}
					return subdirs;
				};

				const hasNativeReadDirs =
					nativeReadDirsPackedAsync !== undefined ||
					nativeReadDirsPacked !== undefined ||
					nativeReadDirs !== undefined;
				const walkBatchSize = hasNativeReadDirs ? 256 : 64;
				while (pendingHead < pending.length && !shared.cancelled) {
					const batchEnd = Math.min(pending.length, pendingHead + walkBatchSize);
					const batch = pending.slice(pendingHead, batchEnd);
					pendingHead = batchEnd;
					if (pendingHead >= 1024 && pendingHead * 2 >= pending.length) {
						pending.splice(0, pendingHead);
						pendingHead = 0;
					}
					const batchRels: string[] = [];
					const batchKinds: number[] = [];
					let handledNatively = false;
					if (
						nativeReadDirsPackedAsync !== undefined ||
						nativeReadDirsPacked !== undefined ||
						nativeReadDirs !== undefined
					) {
						const dirPaths: string[] = [];
						for (let b = 0; b < batch.length; b++) dirPaths.push(batch[b]!.abs);
						let names: string[] | undefined;
						let kinds: Uint8Array | undefined;
						let offsets: Uint32Array | undefined;
						let dirFlags: Uint8Array | undefined;
						if (nativeReadDirsPackedAsync !== undefined) {
							const packedRes = await nativeReadDirsPackedAsync(packPathsNul(dirPaths));
							if (shared.cancelled) break;
							if (packedRes !== null) {
								kinds = packedRes.kinds;
								offsets = packedRes.offsets;
								dirFlags = packedRes.dirFlags;
								names =
									packedRes.kinds.length === 0
										? []
										: Buffer.from(
												packedRes.namesBuf.buffer,
												packedRes.namesBuf.byteOffset,
												packedRes.namesBuf.byteLength,
											)
												.toString("utf8")
												.split("\0");
							}
						} else if (nativeReadDirsPacked !== undefined) {
							const packedRes = nativeReadDirsPacked(packPathsNul(dirPaths));
							if (packedRes !== null) {
								kinds = packedRes.kinds;
								offsets = packedRes.offsets;
								dirFlags = packedRes.dirFlags;
								names =
									packedRes.kinds.length === 0
										? []
										: Buffer.from(
												packedRes.namesBuf.buffer,
												packedRes.namesBuf.byteOffset,
												packedRes.namesBuf.byteLength,
											)
												.toString("utf8")
												.split("\0");
							}
						} else if (nativeReadDirs !== undefined) {
							const res = nativeReadDirs(dirPaths);
							if (res !== null) {
								names = res.names;
								kinds = res.kinds;
								offsets = res.offsets;
							}
						}
						if (names !== undefined && kinds !== undefined && offsets !== undefined) {
							handledNatively = true;
							for (let b = 0; b < batch.length; b++) {
								const task = batch[b]!;
								recording?.folders.push(task.abs);
								const start = offsets[b]!;
								const end = offsets[b + 1]!;
								if (start === end) continue;
								let { rules: taskRules, git: taskGit } = task;
								let hasGit = false;
								let hasGitignore = false;
								let hasIgnore = false;
								if (dirFlags !== undefined) {
									const df = dirFlags[b]!;
									hasGit = (df & 1) !== 0;
									hasGitignore = (df & 2) !== 0;
									hasIgnore = (df & 4) !== 0;
								} else {
									for (let i = start; i < end; i++) {
										const name = names[i]!;
										if (name.charCodeAt(0) === 46) {
											if (name === ".git") hasGit = true;
											else if (name === ".gitignore") hasGitignore = true;
											else if (name === ".ignore") hasIgnore = true;
										}
									}
								}
								const topRel = (rel: string) => (rootRel ? (rel ? `${rootRel}/${rel}` : rootRel) : rel);
								const base = topRel(task.rel);
								if (task.rel !== "" && hasGit) {
									const outer = nestedStartsAfresh ? [] : taskRules.git;
									const exclude = read(excludeFileOf(task.abs, recording?.stamps), base);
									taskRules = ruleSets(
										taskGit ? taskRules.global : globalExcludes(),
										[...outer, ...exclude],
										taskRules.ignore,
									);
									taskGit = true;
								}
								const gitignore = taskGit && hasGitignore ? read(path.join(task.abs, ".gitignore"), base) : [];
								const ignore = hasIgnore ? read(path.join(task.abs, ".ignore"), base) : [];
								if (gitignore.length > 0 || ignore.length > 0) {
									taskRules = ruleSets(
										taskRules.global,
										[...taskRules.git, ...gitignore],
										[...taskRules.ignore, ...ignore],
									);
								}
								const ruleIndex = taskRules.all.length > 0 ? getRuleIndex(taskRules) : undefined;
								const dirPrefix = task.abs.endsWith(path.sep) ? task.abs : task.abs + path.sep;
								const relPrefix = task.rel ? `${task.rel}/` : "";
								for (let i = start; i < end; i++) {
									const name = names[i]!;
									if (name === ".git") continue;
									const kindCode = kinds[i]!;
									if (kindCode > 2) continue;
									const rel = relPrefix.length > 0 ? relPrefix + name : name;
									if (
										ruleIndex !== undefined &&
										isIgnored(taskRules.all, ruleIndex, topRel(rel), name, kindCode === 1)
									) {
										continue;
									}
									if (kindCode === 1 && producerSkipDir?.(rel)) continue;
									batchRels.push(rel);
									batchKinds.push(kindCode);
									if (recording) {
										recording.kinds.push(kindCode);
										recording.bytes += KEPT_ENTRY_BYTES + 2 * (rel.length + dirPrefix.length + name.length);
									}
									if (kindCode === 1) {
										pending.push({ abs: dirPrefix + name, rel, rules: taskRules, git: taskGit });
									}
								}
							}
						}
					}
					if (!handledNatively) {
						const found = await Promise.all(batch.map((task) => visitJs(task, batchRels, batchKinds)));
						if (shared.cancelled) break;
						for (let i = 0; i < found.length; i++) {
							const subdirs = found[i]!;
							for (let j = 0; j < subdirs.length; j++) pending.push(subdirs[j]!);
						}
					}
					const hasMore = pendingHead < pending.length;
					if (recording) {
						recording.paths.push(batchRels.join("\0"));
						recording.batches.push({ end: recording.kinds.length, more: hasMore });
						if (
							recording.bytes > MAX_KEPT_BYTES ||
							(firstWalk && recording.kinds.length > FIRST_WALK_KEPT_ENTRIES)
						) {
							recording = undefined;
							shared.recording = undefined;
						}
					}
					shared.pushBatch({ rels: batchRels, kinds: batchKinds, more: hasMore });
				}
				if (inFlightWalks.get(key) === shared) inFlightWalks.delete(key);
				if (!shared.cancelled && recording) keepWalk(key, recording);
				shared.finish();
			} catch (err) {
				if (inFlightWalks.get(key) === shared) inFlightWalks.delete(key);
				shared.finish(err);
			}
		})();
		yield* consumeSharedWalk(shared, options, partEntries, false);
		return;
	}
	// Fallback direct walk for override globs (e.g. positive `--glob '*.ts'`): still record into keptWalks when cacheable.
	const firstWalk = key === undefined ? false : !walkedBefore(key);
	let recording: KeptWalk | undefined =
		key === undefined
			? undefined
			: {
					root,
					paths: [],
					kinds: [],
					entries: undefined,
					batches: [],
					stamps: new Map(),
					folders: [],
					foldersBuf: undefined,
					folderStamps: undefined,
					startedAt: Date.now(),
					bytes: 0,
					usedAt: 0,
				};
	const read = (file: string, base: string) => {
		const stamp = stampOf(file);
		recording?.stamps.set(file, stamp);
		return readRules(file, base, stamp);
	};
	// git's global excludes file counts in every repository, nested ones too, and anywhere where git's files do (find).
	let globalRules: IgnoreRule[] | undefined;
	const globalExcludes = () => {
		// (git's config files name it.)
		for (const file of gitConfigFiles()) recording?.stamps.set(file, stampOf(file));
		globalRules ??= read(globalExcludesFile(), "");
		return globalRules;
	};
	const skipIgnore = options.overrideAll === true;
	const gitRules = !skipIgnore && repository ? [...read(excludeFileOf(repository, recording?.stamps), "")] : [];
	const ignoreRules: IgnoreRule[] = [];
	// The ignore files of the folders from the top folder down to the search folder's parent.
	if (!skipIgnore) {
		let dir = top;
		for (const segment of rootRel ? rootRel.split("/") : []) {
			const base = toPosix(path.relative(top, dir));
			if (git) gitRules.push(...read(path.join(dir, ".gitignore"), base));
			ignoreRules.push(...read(path.join(dir, ".ignore"), base));
			dir = path.join(dir, segment);
		}
	}
	const rules = skipIgnore ? ruleSets([], [], []) : ruleSets(git ? globalExcludes() : [], gitRules, ignoreRules);
	// fd outside a repository (Pi runs it with --no-require-git there) keeps the .gitignore files above a nested repository
	// in force inside it; ripgrep, and fd in a repository, start afresh in a nested one.
	const nestedStartsAfresh = options.requireGit || repository !== undefined;

	let entries: WalkEntry[] = [];
	let walked = 0;
	// The paths of the entries of this batch of folders, for the recording (see KeptWalk.paths).
	let batchPaths: string[] = [];
	const visit = async (task: DirTask): Promise<DirTask[]> => {
		// (Not stamped now: a stat of every folder on this thread cost as much as the rest of the walk. See keptWalk.)
		recording?.folders.push(task.abs);
		let dirents: Dirent[];
		try {
			dirents = await readdir(task.abs, { withFileTypes: true });
		} catch {
			return []; // (Unreadable: passed over, as ripgrep and fd do.)
		}
		let { rules: taskRules, git: taskGit } = task;
		if (!skipIgnore) {
			let hasGit = false;
			let hasGitignore = false;
			let hasIgnore = false;
			for (let i = 0; i < dirents.length; i++) {
				const name = dirents[i]!.name;
				if (name.charCodeAt(0) === 46) {
					if (name === ".git") hasGit = true;
					else if (name === ".gitignore") hasGitignore = true;
					else if (name === ".ignore") hasIgnore = true;
				}
			}
			const base = rootRel ? (task.rel ? `${rootRel}/${task.rel}` : rootRel) : task.rel;
			if (task.rel !== "" && hasGit) {
				// A repository of its own: the git rules of the one around it stop here (see nestedStartsAfresh).
				const outer = nestedStartsAfresh ? [] : taskRules.git;
				const exclude = read(excludeFileOf(task.abs, recording?.stamps), base);
				taskRules = ruleSets(
					taskGit ? taskRules.global : globalExcludes(),
					[...outer, ...exclude],
					taskRules.ignore,
				);
				taskGit = true;
			}
			const gitignore = taskGit && hasGitignore ? read(path.join(task.abs, ".gitignore"), base) : [];
			const ignore = hasIgnore ? read(path.join(task.abs, ".ignore"), base) : [];
			if (gitignore.length > 0 || ignore.length > 0) {
				taskRules = ruleSets(taskRules.global, [...taskRules.git, ...gitignore], [...taskRules.ignore, ...ignore]);
			}
		}

		const ruleIndex = !skipIgnore && taskRules.all.length > 0 ? getRuleIndex(taskRules) : undefined;
		const topRel = (rel: string) => (rootRel ? (rel ? `${rootRel}/${rel}` : rootRel) : rel);
		const dirPrefix = task.abs.endsWith(path.sep) ? task.abs : task.abs + path.sep;
		const relPrefix = task.rel ? `${task.rel}/` : "";
		const needAbs = options.needAbs !== false;
		const subdirs: DirTask[] = [];
		for (let i = 0; i < dirents.length; i++) {
			const dirent = dirents[i]!;
			const name = dirent.name;
			if (name === ".git") continue;
			const kind = dirent.isDirectory()
				? "dir"
				: dirent.isSymbolicLink()
					? "symlink"
					: dirent.isFile()
						? "file"
						: undefined;
			if (!kind) continue;
			const rel = relPrefix.length > 0 ? relPrefix + name : name;
			if (ruleIndex !== undefined && isIgnored(taskRules.all, ruleIndex, topRel(rel), name, kind === "dir")) {
				if (!options.override?.(rel)) continue;
			}
			if (kind === "dir" && options.skipDir?.(rel)) continue;
			walked++;
			const kept = !options.keep || options.keep(rel, kind);
			let abs: string | undefined;
			if (kept) {
				abs = needAbs ? dirPrefix + name : "";
				entries.push({ rel, abs, kind });
			}
			if (recording) {
				batchPaths.push(rel);
				recording.kinds.push(KIND_CODES[kind]);
				recording.bytes += KEPT_ENTRY_BYTES + 2 * (rel.length + dirPrefix.length + name.length);
			}
			if (kind === "dir") {
				if (!abs) abs = dirPrefix + name;
				subdirs.push({ abs, rel, rules: taskRules, git: taskGit });
			}
		}
		return subdirs;
	};

	// Several folders at once: reading a folder waits on the disk, not on the processor.
	const nativeScans = nativeByteScans();
	const nativeReadDirsPackedAsync = nativeScans?.readDirsBatchPackedAsync;
	const nativeReadDirsPacked = nativeScans?.readDirsBatchPacked;
	const nativeReadDirs = nativeScans?.readDirsBatch;
	const needAbs = options.needAbs !== false;
	const hasNativeReadDirs =
		nativeReadDirsPackedAsync !== undefined || nativeReadDirsPacked !== undefined || nativeReadDirs !== undefined;
	const walkBatchSize = hasNativeReadDirs ? 256 : 64;
	const pending: DirTask[] = [{ abs: root, rel: "", rules, git }];
	let pendingHead = 0;
	while (pendingHead < pending.length) {
		if (options.signal?.aborted) throw new Error("Operation aborted");
		const batchEnd = Math.min(pending.length, pendingHead + walkBatchSize);
		const batch = pending.slice(pendingHead, batchEnd);
		pendingHead = batchEnd;
		if (pendingHead >= 1024 && pendingHead * 2 >= pending.length) {
			pending.splice(0, pendingHead);
			pendingHead = 0;
		}
		let handledNatively = false;
		if (
			nativeReadDirsPackedAsync !== undefined ||
			nativeReadDirsPacked !== undefined ||
			nativeReadDirs !== undefined
		) {
			const dirPaths: string[] = [];
			for (let b = 0; b < batch.length; b++) dirPaths.push(batch[b]!.abs);
			let names: string[] | undefined;
			let kinds: Uint8Array | undefined;
			let offsets: Uint32Array | undefined;
			let dirFlags: Uint8Array | undefined;
			if (nativeReadDirsPackedAsync !== undefined) {
				const packedRes = await nativeReadDirsPackedAsync(packPathsNul(dirPaths));
				if (options.signal?.aborted) throw new Error("Operation aborted");
				if (packedRes !== null) {
					kinds = packedRes.kinds;
					offsets = packedRes.offsets;
					dirFlags = packedRes.dirFlags;
					names =
						packedRes.kinds.length === 0
							? []
							: Buffer.from(
									packedRes.namesBuf.buffer,
									packedRes.namesBuf.byteOffset,
									packedRes.namesBuf.byteLength,
								)
									.toString("utf8")
									.split("\0");
				}
			} else if (nativeReadDirsPacked !== undefined) {
				const packedRes = nativeReadDirsPacked(packPathsNul(dirPaths));
				if (packedRes !== null) {
					kinds = packedRes.kinds;
					offsets = packedRes.offsets;
					dirFlags = packedRes.dirFlags;
					names =
						packedRes.kinds.length === 0
							? []
							: Buffer.from(
									packedRes.namesBuf.buffer,
									packedRes.namesBuf.byteOffset,
									packedRes.namesBuf.byteLength,
								)
									.toString("utf8")
									.split("\0");
				}
			} else if (nativeReadDirs !== undefined) {
				const res = nativeReadDirs(dirPaths);
				if (res !== null) {
					names = res.names;
					kinds = res.kinds;
					offsets = res.offsets;
				}
			}
			if (names !== undefined && kinds !== undefined && offsets !== undefined) {
				handledNatively = true;
				for (let b = 0; b < batch.length; b++) {
					const task = batch[b]!;
					recording?.folders.push(task.abs);
					const start = offsets[b]!;
					const end = offsets[b + 1]!;
					if (start === end) continue;
					let { rules: taskRules, git: taskGit } = task;
					if (!skipIgnore) {
						let hasGit = false;
						let hasGitignore = false;
						let hasIgnore = false;
						if (dirFlags !== undefined) {
							const df = dirFlags[b]!;
							hasGit = (df & 1) !== 0;
							hasGitignore = (df & 2) !== 0;
							hasIgnore = (df & 4) !== 0;
						} else {
							for (let i = start; i < end; i++) {
								const name = names[i]!;
								if (name.charCodeAt(0) === 46) {
									if (name === ".git") hasGit = true;
									else if (name === ".gitignore") hasGitignore = true;
									else if (name === ".ignore") hasIgnore = true;
								}
							}
						}
						const base = rootRel ? (task.rel ? `${rootRel}/${task.rel}` : rootRel) : task.rel;
						if (task.rel !== "" && hasGit) {
							const outer = nestedStartsAfresh ? [] : taskRules.git;
							const exclude = read(excludeFileOf(task.abs, recording?.stamps), base);
							taskRules = ruleSets(
								taskGit ? taskRules.global : globalExcludes(),
								[...outer, ...exclude],
								taskRules.ignore,
							);
							taskGit = true;
						}
						const gitignore = taskGit && hasGitignore ? read(path.join(task.abs, ".gitignore"), base) : [];
						const ignore = hasIgnore ? read(path.join(task.abs, ".ignore"), base) : [];
						if (gitignore.length > 0 || ignore.length > 0) {
							taskRules = ruleSets(
								taskRules.global,
								[...taskRules.git, ...gitignore],
								[...taskRules.ignore, ...ignore],
							);
						}
					}
					const topRel = (rel: string) => (rootRel ? (rel ? `${rootRel}/${rel}` : rootRel) : rel);
					const ruleIndex = !skipIgnore && taskRules.all.length > 0 ? getRuleIndex(taskRules) : undefined;
					const dirPrefix = task.abs.endsWith(path.sep) ? task.abs : task.abs + path.sep;
					const relPrefix = task.rel ? `${task.rel}/` : "";
					for (let i = start; i < end; i++) {
						const name = names[i]!;
						if (name === ".git") continue;
						const kindCode = kinds[i]!;
						const kind = KINDS[kindCode];
						if (!kind) continue;
						const rel = relPrefix.length > 0 ? relPrefix + name : name;
						if (
							ruleIndex !== undefined &&
							isIgnored(taskRules.all, ruleIndex, topRel(rel), name, kindCode === 1)
						) {
							if (!options.override?.(rel)) continue;
						}
						if (kindCode === 1 && options.skipDir?.(rel)) continue;
						walked++;
						const kept = !options.keep || options.keep(rel, kind);
						let abs: string | undefined;
						if (kept) {
							abs = needAbs ? dirPrefix + name : "";
							entries.push({ rel, abs, kind });
						}
						if (recording) {
							batchPaths.push(rel);
							recording.kinds.push(kindCode);
							recording.bytes += KEPT_ENTRY_BYTES + 2 * (rel.length + dirPrefix.length + name.length);
						}
						if (kindCode === 1) {
							if (!abs) abs = dirPrefix + name;
							pending.push({ abs, rel, rules: taskRules, git: taskGit });
						}
					}
				}
			}
		}
		if (!handledNatively) {
			const found = await Promise.all(batch.map(visit));
			for (let i = 0; i < found.length; i++) {
				const subdirs = found[i]!;
				for (let j = 0; j < subdirs.length; j++) pending.push(subdirs[j]!);
			}
		}
		const hasMore = pendingHead < pending.length;
		if (recording) {
			recording.paths.push(batchPaths.join("\0"));
			batchPaths = [];
			recording.batches.push({ end: recording.kinds.length, more: hasMore });
			if (recording.bytes > MAX_KEPT_BYTES || (firstWalk && recording.kinds.length > FIRST_WALK_KEPT_ENTRIES)) {
				recording = undefined;
			}
		}
		if (walked >= partEntries && hasMore) {
			const part = entries;
			entries = [];
			walked = 0;
			yield part;
		}
	}
	if (recording && key !== undefined) keepWalk(key, recording);
	yield entries;
}

// --- walks kept for the next search ---------------------------------------------------------------------------------------

/**
 * A walk that went to its end, kept so that the later walks of the same folder (an agent searches the same tree again and
 * again: 59% of the searches in 1,096 sessions of agents were of a folder searched before in the session) are answered from it,
 * without reading the folders or matching their entries against the ignore files. It is answered from only while every folder
 * walked and every ignore file read (or looked for) is as it was: a file or folder added, removed or renamed changes its
 * folder's time; an edit of an ignore file, its own. Edits of the files searched change neither, and need not: the walk only
 * lists them.
 *
 * The folders are not stamped while they are walked: a stat of each on the main thread made a walk that is never used again
 * (a single search of a large tree) 15% slower. The first time the walk is to be used, every folder is stamped, and the walk
 * is used only if none of them changed after it started (FOLDER_TIME_SLACK_MS before it, as a timestamp may be coarse): the
 * folders were then as it read them. Later uses compare the stamps, as for the ignore files.
 *
 * Keeping a walk costs time too, which a search made once does not win back: keeping every entry's object made a single
 * find in a large tree (41,000 entries, never searched again) 6% slower, by the work of the collector on objects that live
 * on. So the entries are kept as a few long strings while the walk goes on, made into WalkEntry objects the first time the
 * walk is used, and a first walk of a folder is kept only up to FIRST_WALK_KEPT_ENTRIES entries; a larger one is kept by
 * the next walk of the folder.
 *
 * Kept walks take memory (the Linux kernel's walk, 100,000 entries: 36 MiB; `bytes` estimates it within 10%): all of them
 * together at most MAX_KEPT_BYTES (the least recently used go first), and they are let go after KEPT_WALK_IDLE_MS without a search, and when the last session ends
 * (releaseSearchMemory).
 */
interface KeptWalk {
	/** The search folder (absolute). */
	root: string;
	/**
	 * The paths (`rel`) of the entries the walk found (the ignore files leave them in), in the order it found them: those of
	 * each batch joined by NUL, which no name has. Emptied once `entries` are made from them.
	 */
	paths: string[];
	/** Each entry's kind (KIND_CODES). */
	kinds: number[];
	/** The entries, made from `paths` and `kinds` the first time the walk is used (keptEntries). */
	entries: WalkEntry[] | undefined;
	/** After each batch of folders: how many entries had been found, and whether there were folders left to walk. */
	batches: Array<{ end: number; more: boolean }>;
	/** Each ignore file read or looked for, and what stat said of it (stampOf) before it was read. */
	stamps: Map<string, string>;
	/** Each folder walked. */
	folders: string[];
	/** Packed NUL-terminated UTF-8 buffer of `folders` for zero-marshalling native stamp checks. */
	foldersBuf: Buffer | undefined;
	/** Each folder's mtime, ctime, size and inode, from the first use (see above); undefined before it. */
	folderStamps: Float64Array | undefined;
	/** The check of the folders under way. */
	checkingStamps?: Promise<boolean>;
	/** The check after it, not begun yet: shared by the searches that ask for one until it begins. */
	nextCheck?: Promise<boolean>;
	/** True when `entries` was sorted once in place for single-batch replay fast paths. */
	sorted?: boolean;
	/** Lazily pre-sorted copy of `entries` for single-part replays (avoids sorting 50-100x across concurrent subagents). */
	sortedEntries?: WalkEntry[];
	/** When the walk started (Date.now()), before it read a folder. */
	startedAt: number;
	/** About how much memory it holds. */
	bytes: number;
	usedAt: number;
}

/** Kept walks by requireGit, top folder and search folder; the least recently used first. */
const keptWalks = new Map<string, KeptWalk>();
/** How many searches were answered from a kept walk (keptWalkStats). */
let keptWalkReplays = 0;

/** What an entry of a kept walk holds besides its two paths (taken at two bytes a character): the object and string headers. */
const KEPT_ENTRY_BYTES = 120;
/** The most memory a kept walk, and all of them together, hold (`bytes`: one walk of the Linux kernel takes 38 MiB). */
const MAX_KEPT_BYTES = 48 * 1024 * 1024;
/** How many walks are kept. */
const MAX_KEPT_WALKS = 4;
/** Kept walks are let go after this long without a search (the search workers end sooner: search-pool.ts). */
const KEPT_WALK_IDLE_MS = 30_000;
/**
 * A folder changed less than this before a walk started is taken as changed after it: file timestamps can be coarser than
 * the clock (Linux takes them from a clock that lags by up to a tick; FAT keeps two seconds).
 */
const FOLDER_TIME_SLACK_MS = 3_000;

let keptWalksTimer: ReturnType<typeof setTimeout> | undefined;

/** The most entries of a folder's first walk that is kept (see KeptWalk). */
const FIRST_WALK_KEPT_ENTRIES = 100_000;

/** The keys of the last folders walked (walkedBefore), the least recently walked first. */
const walkedFolders = new Set<string>();
/** How many keys walkedFolders holds. */
const MAX_WALKED_FOLDERS = 64;

/** Whether the folder of `key` was walked before; notes that it was. */
function walkedBefore(key: string): boolean {
	const before = walkedFolders.delete(key);
	walkedFolders.add(key);
	if (walkedFolders.size > MAX_WALKED_FOLDERS) walkedFolders.delete(walkedFolders.values().next().value as string);
	return before;
}

/** An entry's kind as KeptWalk.kinds holds it, and back. */
const KIND_CODES: Record<WalkEntry["kind"], number> = { file: 0, dir: 1, symlink: 2 };
const KINDS: readonly WalkEntry["kind"][] = ["file", "dir", "symlink"];

/** The entries of a kept walk, made from its paths the first time (see KeptWalk). */
function keptEntries(walk: KeptWalk): WalkEntry[] {
	if (walk.entries) return walk.entries;
	// (As the walk made them: path.join of the folder and the name, the folder's path already resolved.)
	const prefix = walk.root.endsWith(path.sep) ? walk.root : walk.root + path.sep;
	const entries: WalkEntry[] = [];
	let start = 0;
	for (let batch = 0; batch < walk.batches.length; batch++) {
		const { end } = walk.batches[batch];
		if (end === start) continue;
		for (const rel of walk.paths[batch].split("\0")) {
			const abs = prefix + (path.sep === "/" ? rel : rel.replaceAll("/", path.sep));
			entries.push({ rel, abs, kind: KINDS[walk.kinds[entries.length]] });
		}
		start = end;
	}
	walk.entries = entries;
	if (walk.batches.length <= 1) {
		entries.sort(byPath);
		walk.sorted = true;
	}
	walk.paths = [];
	walk.kinds = [];
	return entries;
}

const sortedWalkParts = new WeakSet<WalkEntry[]>();

/** What stat says of `file` that changes when it, or a folder's list of entries, does; "-" if there is none. */
function stampOf(file: string): string {
	try {
		const stats = statSync(file, { throwIfNoEntry: false });
		return stats ? `${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}:${stats.ino}` : "-";
	} catch {
		return "?";
	}
}

/** Async version of keptWalk: off-main-thread native folder & ignore-file stamp verification with in-flight coalescing. */
async function keptWalkAsync(key: string): Promise<KeptWalk | undefined> {
	const walk = keptWalks.get(key);
	if (!walk) return undefined;
	const unchanged = await foldersUnchangedAsync(walk);
	if (!unchanged) {
		if (keptWalks.get(key) === walk) keptWalks.delete(key);
		return undefined;
	}
	if (keptWalks.get(key) === walk) {
		keptWalks.delete(key);
		walk.usedAt = Date.now();
		keptWalks.set(key, walk);
	} else {
		walk.usedAt = Date.now();
	}
	keptWalkReplays++;
	return walk;
}

const STAT_NO_THROW = { throwIfNoEntry: false } as const;

/** Below this many folders a kept walk is checked on the main thread. */
const SYNC_CHECKED_FOLDERS = 64;

function ignoreFilesUnchanged(walk: KeptWalk): boolean {
	for (const [file, stamp] of walk.stamps) {
		if (stampOf(file) !== stamp) return false;
	}
	return true;
}

/**
 * Whether no ignore file or folder of `walk` changed since it was read. Searches that start together share a check; one that
 * starts while a check runs waits for the next, as a change made in between may be in a folder the first has passed.
 */
function foldersUnchangedAsync(walk: KeptWalk): Promise<boolean> {
	// A few folders take less time to check here (about 2 us each) than a trip to the thread pool does.
	if (walk.folders.length < SYNC_CHECKED_FOLDERS) {
		return Promise.resolve(ignoreFilesUnchanged(walk) && foldersUnchanged(walk));
	}
	if (walk.nextCheck === undefined) {
		const begin = () => {
			walk.nextCheck = undefined;
			return ignoreFilesUnchanged(walk) && checkFolders(walk);
		};
		walk.nextCheck = (walk.checkingStamps ?? Promise.resolve(true)).then(begin, begin);
	}
	return walk.nextCheck;
}

/** `foldersUnchanged` off the main thread. */
function checkFolders(walk: KeptWalk): Promise<boolean> {
	const { folders } = walk;
	const nativeCheckStampsAsync = nativeByteScans()?.checkFolderStampsAsync;
	if (nativeCheckStampsAsync === undefined) {
		const first = walk.folderStamps === undefined;
		const stamps = walk.folderStamps ?? new Float64Array(4 * folders.length);
		const changedBefore = walk.startedAt - FOLDER_TIME_SLACK_MS;
		const check = (async (): Promise<boolean> => {
			const concurrency = 32;
			let next = 0;
			let unchanged = true;
			const worker = async (): Promise<void> => {
				while (unchanged) {
					const k = next++;
					if (k >= folders.length) return;
					let stats: Stats;
					try {
						stats = await stat(folders[k]!);
					} catch {
						unchanged = false;
						return;
					}
					if (!stats.isDirectory()) {
						unchanged = false;
						return;
					}
					const mtimeMs = Number(stats.mtimeMs);
					const ctimeMs = Number(stats.ctimeMs);
					const size = Number(stats.size);
					const ino = Number(stats.ino);
					const at = 4 * k;
					if (first) {
						if (!(mtimeMs < changedBefore && ctimeMs < changedBefore)) {
							unchanged = false;
							return;
						}
						stamps[at] = mtimeMs;
						stamps[at + 1] = ctimeMs;
						stamps[at + 2] = size;
						stamps[at + 3] = ino;
					} else if (
						stamps[at] !== mtimeMs ||
						stamps[at + 1] !== ctimeMs ||
						stamps[at + 2] !== size ||
						stamps[at + 3] !== ino
					) {
						unchanged = false;
						return;
					}
				}
			};
			const runners = Array.from({ length: Math.min(concurrency, folders.length) }, () => worker());
			await Promise.all(runners);
			if (unchanged) walk.folderStamps = stamps;
			return unchanged;
		})().finally(() => {
			if (walk.checkingStamps === check) walk.checkingStamps = undefined;
		});
		walk.checkingStamps = check;
		return check;
	}
	const first = walk.folderStamps === undefined;
	const stamps = walk.folderStamps ?? new Float64Array(4 * folders.length);
	const changedBefore = walk.startedAt - FOLDER_TIME_SLACK_MS;
	if (!walk.foldersBuf) walk.foldersBuf = packPathsNul(folders);
	const check = nativeCheckStampsAsync(walk.foldersBuf, stamps, first, changedBefore)
		.then((unchanged) => {
			if (unchanged) walk.folderStamps = stamps;
			return unchanged;
		})
		.finally(() => {
			if (walk.checkingStamps === check) walk.checkingStamps = undefined;
		});
	walk.checkingStamps = check;
	return check;
}

/** Whether no folder of `walk` changed since it was read; stamps them the first time (see KeptWalk). */
function foldersUnchanged(walk: KeptWalk): boolean {
	const { folders } = walk;
	const first = walk.folderStamps === undefined;
	const stamps = walk.folderStamps ?? new Float64Array(4 * folders.length);
	const changedBefore = walk.startedAt - FOLDER_TIME_SLACK_MS;
	const nativeCheckStamps = nativeByteScans()?.checkFolderStamps;
	if (nativeCheckStamps !== undefined) {
		if (!walk.foldersBuf) walk.foldersBuf = packPathsNul(folders);
		if (!nativeCheckStamps(walk.foldersBuf, stamps, first, changedBefore)) return false;
		walk.folderStamps = stamps;
		return true;
	}
	for (let k = 0; k < folders.length; k++) {
		let stats: Stats | undefined;
		try {
			stats = statSync(folders[k]!, STAT_NO_THROW);
		} catch {
			return false;
		}
		if (!stats?.isDirectory()) return false;
		const mtimeMs = Number(stats.mtimeMs);
		const ctimeMs = Number(stats.ctimeMs);
		const size = Number(stats.size);
		const ino = Number(stats.ino);
		const at = 4 * k;
		if (first) {
			if (!(mtimeMs < changedBefore && ctimeMs < changedBefore)) return false;
			stamps[at] = mtimeMs;
			stamps[at + 1] = ctimeMs;
			stamps[at + 2] = size;
			stamps[at + 3] = ino;
		} else if (
			stamps[at] !== mtimeMs ||
			stamps[at + 1] !== ctimeMs ||
			stamps[at + 2] !== size ||
			stamps[at + 3] !== ino
		) {
			return false;
		}
	}
	walk.folderStamps = stamps;
	return true;
}

function keepWalk(key: string, walk: KeptWalk): void {
	const prefixMarker = key.indexOf("\0p:");
	if (prefixMarker !== -1) {
		const baseKey = key.slice(0, prefixMarker);
		const existingBase = keptWalks.get(baseKey);
		if (existingBase !== undefined) {
			// Base full walk already answers every prefix-pruned query under it; don't thrash the 4-slot LRU.
			existingBase.usedAt = Date.now();
			keptWalks.delete(baseKey);
			keptWalks.set(baseKey, existingBase);
			return;
		}
	} else {
		// Full base walk subsumes any narrower prefix-pruned walks for the same root.
		const prefixHead = `${key}\0p:`;
		for (const existingKey of [...keptWalks.keys()]) {
			if (existingKey.startsWith(prefixHead)) keptWalks.delete(existingKey);
		}
	}
	walk.usedAt = Date.now();
	keptWalks.delete(key);
	keptWalks.set(key, walk);
	let total = 0;
	for (const other of keptWalks.values()) total += other.bytes;
	// The walks of other globs go first, as every other search of a folder uses its walk without one; and where that one and
	// this glob's do not fit together, this one is not kept.
	const isGlob = (other: string) => other.includes("\0g:");
	const others = [...keptWalks.keys()].filter((other) => other !== key);
	const order = others.filter(isGlob);
	if (isGlob(key) && total > MAX_KEPT_BYTES && keptWalks.has(key.slice(0, key.indexOf("\0g:")))) order.push(key);
	for (const other of [...order, ...others]) {
		if (keptWalks.size <= MAX_KEPT_WALKS && total <= MAX_KEPT_BYTES) break;
		total -= keptWalks.get(other)?.bytes ?? 0;
		keptWalks.delete(other);
	}
	keptWalksTimer ??= scheduleKeptWalksRelease(KEPT_WALK_IDLE_MS);
}

/** A timer that lets go of the walks not used for KEPT_WALK_IDLE_MS; it does not keep the process alive. */
function scheduleKeptWalksRelease(delayMs: number): ReturnType<typeof setTimeout> {
	const timer = setTimeout(() => {
		keptWalksTimer = undefined;
		const now = Date.now();
		let next = Number.POSITIVE_INFINITY;
		for (const [key, walk] of keptWalks) {
			const idle = now - walk.usedAt;
			if (idle >= KEPT_WALK_IDLE_MS) {
				keptWalks.delete(key);
			} else {
				next = Math.min(next, KEPT_WALK_IDLE_MS - idle);
			}
		}
		if (keptWalks.size > 0) keptWalksTimer = scheduleKeptWalksRelease(next);
		// (The last let go: a collection returns their memory while Pi is idle, where nothing else would start one.)
		else {
			nativeByteScans()?.clearFileCache?.();
			collectSoon();
		}
	}, delayMs);
	timer.unref?.();
	return timer;
}

/** How many walks are kept, about how much memory they hold, and how many searches were answered from one. For tests. */
export function keptWalkStats(): { walks: number; bytes: number; replays: number } {
	let bytes = 0;
	for (const walk of keptWalks.values()) bytes += walk.bytes;
	return { walks: keptWalks.size, bytes, replays: keptWalkReplays };
}

let fileCacheTimer: ReturnType<typeof setTimeout> | undefined;

/** Ensure the macOS native file cache is cleared after search inactivity even when no walk was kept. */
function touchFileCacheIdleTimer(): void {
	if (process.platform !== "darwin") return;
	if (fileCacheTimer !== undefined) clearTimeout(fileCacheTimer);
	fileCacheTimer = setTimeout(() => {
		fileCacheTimer = undefined;
		if (keptWalks.size === 0) {
			nativeByteScans()?.clearFileCache?.();
			collectSoon();
		}
	}, KEPT_WALK_IDLE_MS);
	fileCacheTimer.unref?.();
}

/** Lets go of the kept walks (the last session ended). */
export function releaseKeptWalks(): void {
	clearTimeout(keptWalksTimer);
	keptWalksTimer = undefined;
	clearTimeout(fileCacheTimer);
	fileCacheTimer = undefined;
	keptWalks.clear();
	inFlightWalks.clear();
	walkedFolders.clear();
	parsedRulesCache.clear();
	// (Every session end gets here, most after no search: loading the addon to clear it cost more than the rest of the exit.)
	loadedNativeByteScans()?.clearFileCache?.();
}

function isUnderSkippedDir(rel: string, skipped: Set<string>): boolean {
	let slash = rel.indexOf("/");
	while (slash !== -1) {
		if (skipped.has(rel.slice(0, slash))) return true;
		slash = rel.indexOf("/", slash + 1);
	}
	return false;
}

let activeReplayWalks = 0;
const yieldMacrotask = () =>
	new Promise<void>((resolve) => {
		if (typeof setImmediate === "function") setImmediate(resolve);
		else setTimeout(resolve, 0);
	});

/** `walkInParts` from a kept walk: the same entries in the same parts as the walk it kept. */
async function* replayWalk(walk: KeptWalk, options: WalkOptions, partEntries: number): AsyncGenerator<WalkEntry[]> {
	activeReplayWalks++;
	try {
		const entries = keptEntries(walk);
		const skipDir = options.skipDir;
		const skipped = skipDir ? new Set<string>() : undefined;
		// Single-part fast path: when all entries fit in one part, reuse one pre-sorted array across all concurrent callers.
		if (entries.length <= partEntries) {
			if (options.signal?.aborted) throw new Error("Operation aborted");
			let sorted = walk.sortedEntries;
			if (!sorted) {
				sorted = walk.sorted ? entries : entries.slice().sort(byPath);
				walk.sortedEntries = sorted;
			}
			const part: WalkEntry[] = [];
			const maxKept = options.maxKept;
			for (let k = 0; k < sorted.length; k++) {
				if (activeReplayWalks > 1 && k > 0 && (k & 2047) === 0) {
					await yieldMacrotask();
					if (options.signal?.aborted) throw new Error("Operation aborted");
				}
				const entry = sorted[k]!;
				if (skipped !== undefined) {
					if (entry.kind === "dir") {
						if ((skipped.size > 0 && isUnderSkippedDir(entry.rel, skipped)) || skipDir!(entry.rel)) {
							skipped.add(entry.rel);
							continue;
						}
					} else if (skipped.size > 0 && isUnderSkippedDir(entry.rel, skipped)) {
						continue;
					}
				}
				if (!options.keep || options.keep(entry.rel, entry.kind)) {
					part.push(entry);
					if (maxKept !== undefined && part.length >= maxKept) break;
				}
			}
			sortedWalkParts.add(part);
			yield part;
			return;
		}
		let part: WalkEntry[] = [];
		let walked = 0;
		let start = 0;
		let processed = 0;
		for (const { end, more } of walk.batches) {
			if (options.signal?.aborted) throw new Error("Operation aborted");
			for (let k = start; k < end; k++) {
				if (activeReplayWalks > 1 && processed > 0 && (processed & 2047) === 0) {
					await yieldMacrotask();
					if (options.signal?.aborted) throw new Error("Operation aborted");
				}
				processed++;
				const entry = entries[k]!;
				if (skipped !== undefined) {
					if (entry.kind === "dir") {
						if ((skipped.size > 0 && isUnderSkippedDir(entry.rel, skipped)) || skipDir!(entry.rel)) {
							skipped.add(entry.rel);
							continue;
						}
					} else if (skipped.size > 0 && isUnderSkippedDir(entry.rel, skipped)) {
						continue;
					}
				}
				walked++;
				if (!options.keep || options.keep(entry.rel, entry.kind)) part.push(entry);
			}
			start = end;
			if (walked >= partEntries && more) {
				yield part;
				part = [];
				walked = 0;
			}
		}
		if (walk.sorted && walk.batches.length <= 1) sortedWalkParts.add(part);
		yield part;
	} finally {
		activeReplayWalks--;
	}
}

const byPath = (a: WalkEntry, b: WalkEntry) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);

// --- find ---------------------------------------------------------------------------------------------------------------

export interface NativeFindOptions {
	root: string;
	/**
	 * The glob, as the find tool takes it: without a `/` matched against the name; with one against the path below the
	 * search folder (anchored there, like grep's glob: #12066), or against the absolute path when it is absolute.
	 */
	pattern: string;
	limit: number;
	signal?: AbortSignal;
	/** How many entries the walk goes through at a time (default: WALK_PART_ENTRIES). */
	walkPartEntries?: number;
}

/**
 * The entries that match, folders with a trailing `/`, at most `limit`: in path order, within the parts of the walk it took
 * to find `limit` (walkInParts). As fd's smart case, a pattern without capital letters matches names in any case.
 */
export async function nativeFind(options: NativeFindOptions): Promise<string[]> {
	// A leading "./" is the search folder itself (#12020). An empty pattern matches every name, as for fd.
	const pattern = options.pattern.replace(/^(?:\.\/)+/, "") || "*";
	const fullPath = pattern.includes("/");
	const rootPrefix =
		fullPath && path.isAbsolute(pattern) ? `${options.root.split(path.sep).join("/").replace(/\/+$/, "")}/` : "";
	checkGlob(pattern);
	const expanded = expandBraces(pattern);
	const patterns = expanded.map(compileGlob);
	// (A pattern without letters is the same in either case: no subject is lowered for it.)
	const anyCase = pattern === pattern.toLowerCase() && pattern !== pattern.toUpperCase();
	const prefixPruning = fullPath && !rootPrefix ? buildPrefixSkipDir(expanded, anyCase) : undefined;
	const keep =
		patterns.length === 1
			? (() => {
					const singleMatch = patterns[0]!;
					return (rel: string) => {
						const name = fullPath ? (rootPrefix ? rootPrefix + rel : rel) : rel.slice(rel.lastIndexOf("/") + 1);
						return singleMatch(anyCase ? name.toLowerCase() : name);
					};
				})()
			: (rel: string) => {
					const name = fullPath ? (rootPrefix ? rootPrefix + rel : rel) : rel.slice(rel.lastIndexOf("/") + 1);
					const subject = anyCase ? name.toLowerCase() : name;
					for (let i = 0; i < patterns.length; i++) {
						if (patterns[i]!(subject)) return true;
					}
					return false;
				};
	const found: WalkEntry[] = [];
	const walkOptions: WalkOptions = {
		root: options.root,
		requireGit: false,
		skipDir: prefixPruning?.skipDir,
		cacheKey: prefixPruning?.key,
		keep,
		maxKept: options.limit,
		needAbs: false,
		signal: options.signal,
	};
	let partsCount = 0;
	let singlePart: WalkEntry[] | undefined;
	for await (const part of walkInParts(walkOptions, options.walkPartEntries)) {
		partsCount++;
		singlePart = partsCount === 1 ? part : undefined;
		for (const entry of part) found.push(entry);
		if (found.length >= options.limit) break;
	}
	if (singlePart === undefined || !sortedWalkParts.has(singlePart)) {
		found.sort(byPath);
	}
	const count = Math.min(found.length, Math.max(0, options.limit));
	const out: string[] = [];
	for (let i = 0; i < count; i++) {
		const entry = found[i]!;
		out.push(entry.kind === "dir" ? `${entry.rel}/` : entry.rel);
	}
	return out;
}

// --- grep ---------------------------------------------------------------------------------------------------------------

export interface NativeGrepMatch {
	filePath: string;
	lineNumber: number;
	/** The matching line, without its line break, cut to `keepChars`. */
	lineText: string;
}

export interface NativeGrepOptions {
	/** A folder or a file (absolute). */
	root: string;
	isDirectory: boolean;
	pattern: string;
	ignoreCase?: boolean;
	literal?: boolean;
	/** A glob of the files to search, as ripgrep's --glob: against the name, or with a `/` the path; `!` excludes. */
	glob?: string;
	limit: number;
	/** Characters of a long line kept (the tool cuts them shorter still). */
	keepChars: number;
	signal?: AbortSignal;
	/**
	 * A line the expression could take too long on (regex-work.ts) ends the search ("stop", the default: the caller searches
	 * with ripgrep instead), or is passed over and reported ("skip").
	 */
	slowLines?: "stop" | "skip";
	/** Files larger than this are read a piece at a time, of `pieceBytes` (defaults: WHOLE_FILE_BYTES, PIECE_BYTES). */
	wholeFileBytes?: number;
	pieceBytes?: number;
	/** How many entries the walk goes through at a time (default: WALK_PART_ENTRIES). */
	walkPartEntries?: number;
	/** How a file named on its own that has NUL bytes is searched (default: NAMED_FILE_NULS, this platform's ripgrep's). */
	namedFileNuls?: NamedFileNuls;
	/**
	 * The search workers a large part of the walk is searched on (search-pool.ts), asked for only when there is one; undefined
	 * (or none given): in-process.
	 */
	workers?: () => SearchPool | undefined;
	/** The fewest files of a part of the walk that is searched on the workers (default: PARALLEL_MIN_FILES). */
	parallelMinFiles?: number;
	/**
	 * How many files, and for how long at most, the search goes on in-process before it starts workers, when none runs yet
	 * (defaults: IN_PROCESS_FILES, IN_PROCESS_MS).
	 */
	inProcessFiles?: number;
	inProcessMs?: number;
	/** Optional number of context lines before/after each match to extract directly from in-memory whole files. */
	context?: number;
}

/** A line of a file. */
export interface NativeGrepLine {
	filePath: string;
	lineNumber: number;
}

export interface NativeGrepResult {
	matches: NativeGrepMatch[];
	/** Whether the limit stopped the search. */
	limitReached: boolean;
	/**
	 * The lines the expression was not run on, as it could take too long on them: the first SLOW_LINES_KEPT of them (with
	 * `slowLines: "stop"`, the one the search stopped at).
	 */
	slowLines: NativeGrepLine[];
	/** How many lines were passed over in all. */
	slowLineCount: number;
	/** Pre-extracted context lines (for whole files <= wholeFileBytes) keyed by filePath -> (lineNumber -> lineText). */
	contextLines?: Map<string, Map<number, string>>;
}

/** How many of the lines passed over are named. */
const SLOW_LINES_KEPT = 20;

/**
 * A ripgrep (Rust) regular expression as JavaScript's: (?i), (?P<name>...), \x{...}/\u{...} code points, POSIX classes
 * (`[[:space:]]`), `\<` and `\>`, and a `]` first in a class, the forms that differ and are common. `ripgrepOnly` names a
 * form that has no JavaScript counterpart here and that JavaScript would take in another meaning or refuse (`\p{L}`, which
 * without the u flag is the text "p{L}"; an inline flag group; a class inside a class): only ripgrep searches for it.
 */
export function translatePattern(pattern: string): { source: string; ignoreCase: boolean; ripgrepOnly?: string } {
	let source = pattern;
	let ignoreCase = false;
	if (source.startsWith("(?i)")) {
		ignoreCase = true;
		source = source.slice(4);
	}
	source = source.replace(/\(\?P</g, "(?<");
	// `\x{1F600}`, `\u{65}` and `\U00000041`, a code point (in JavaScript without the u flag, `\u{65}` is 65 u's): as \uXXXX,
	// or two for a code point past U+FFFF. (An escaped backslash before it is left alone.)
	source = source.replace(
		/(?<!\\)((?:\\\\)*)\\(?:[xuU]\{([0-9A-Fa-f]+)\}|U([0-9A-Fa-f]{8}))/g,
		(match, slashes: string, braced: string | undefined, plain: string | undefined) => {
			const codePoint = Number.parseInt(braced ?? plain ?? "", 16);
			// (Not a character: left for `translateForms` to refuse.)
			if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return match;
			const units = String.fromCodePoint(codePoint);
			const escaped = [...Array(units.length).keys()]
				.map((k) => `\\u${units.charCodeAt(k).toString(16).padStart(4, "0")}`)
				.join("");
			return `${slashes}${units.length > 1 ? `(?:${escaped})` : escaped}`;
		},
	);
	if (!/[.[\\({\n\ud800-\udbff]/.test(source)) return { source, ignoreCase };
	return { ...translateForms(source), ignoreCase };
}

/** ripgrep's POSIX classes, of ASCII characters as there, as the inside of a JavaScript class. */
const POSIX_CLASSES: Record<string, string> = {
	alnum: "0-9A-Za-z",
	alpha: "A-Za-z",
	ascii: "\\x00-\\x7F",
	blank: "\\t ",
	cntrl: "\\x00-\\x1F\\x7F",
	digit: "0-9",
	graph: "!-~",
	lower: "a-z",
	print: " -~",
	punct: "!-/:-@\\[-`{-~",
	space: "\\t\\n\\v\\f\\r ",
	upper: "A-Z",
	word: "0-9A-Za-z_",
	xdigit: "0-9A-Fa-f",
};

/** A character that `\b` next to it makes `\<` or `\>`: a plain word character, not made optional. */
const isWordChar = (c: string | undefined) => c !== undefined && /^[0-9A-Za-z_]$/.test(c);

/** Letters that after a backslash mean nothing to ripgrep, which refuses them. (`\c` and `\k` have a meaning in JavaScript.) */
const NO_ESCAPE = /[CEFGHIJKLMNOQRTVXYZeghijlmoqy]/;

/** What `\x` and `\u` need after the backslash. (`\U` and the forms in braces are translated by then.) */
const HEX_ESCAPE = /^(?:x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4})/;

/** As ripgrep, which refuses a pattern with a line break too: it would find nothing, or only its other alternatives. */
const LINE_BREAK_ERROR =
	"the pattern has a line break, and grep matches within one line: search for the text of one line";

/** A character past U+FFFF: itself, or as translatePattern writes its code point. */
const SURROGATE_PAIR = /^(?:[\uD800-\uDBFF][\uDC00-\uDFFF]|\(\?:\\ud[89ab][0-9a-f]{2}\\ud[c-f][0-9a-f]{2}\))/;

/** `translatePattern`'s pass over classes, escapes and groups. */
function translateForms(source: string): { source: string; ripgrepOnly?: string } {
	let out = "";
	let ripgrepOnly: string | undefined;
	// Where the class being read starts its members (after `[` and a `^`); -1 outside a class.
	let classFrom = -1;
	// Where that class starts in `out`, and its members past U+FFFF: two units each in JavaScript, so alternatives beside it.
	let classOut = 0;
	let pairs: string[] = [];
	for (let i = 0; i < source.length; i++) {
		const c = source[i];
		const next = source[i + 1];
		const pair = classFrom === -1 ? null : SURROGATE_PAIR.exec(source.slice(i, i + 16));
		if (pair) {
			const after = i + pair[0].length;
			const range =
				(source[i - 1] === "-" && i - 1 > classFrom) || (source[after] === "-" && source[after + 1] !== "]");
			if (range || source[classFrom - 1] === "^") ripgrepOnly ??= "a range or negated class past U+FFFF";
			pairs.push(pair[0]);
			i = after - 1;
			continue;
		}
		if (classFrom === -1 && /^[\ud800-\udbff][\udc00-\udfff][*+?{]/.test(source.slice(i, i + 3))) {
			// (Repeated: in JavaScript that would be its second unit only.)
			out += `(?:${source.slice(i, i + 2)})`;
			i++;
			continue;
		}
		if (classFrom === -1 && (c === "\n" || (c === "\\" && next === "n"))) throw new Error(LINE_BREAK_ERROR);
		if (c === "\\") {
			if (next === "p" || next === "P") ripgrepOnly ??= `\\${next}`;
			else if (classFrom === -1 && (next === "A" || next === "z")) ripgrepOnly ??= `\\${next}`;
			else if (classFrom === -1 && next === "b" && source[i + 2] === "{") ripgrepOnly ??= "\\b{...}";
			if (classFrom === -1 && next === "<") {
				// The start of a word: a word character after a place that is not one.
				const plain = isWordChar(source[i + 2]) && !"?*{".includes(source[i + 3] ?? "");
				out += plain ? "\\b" : "\\b(?=\\w)";
			} else if (classFrom === -1 && next === ">") {
				const plain = isWordChar(out[out.length - 1]) && out[out.length - 2] !== "\\";
				out += plain ? "\\b" : "\\b(?<=\\w)";
			} else if (next !== undefined && NO_ESCAPE.test(next)) {
				// (`\Z`, `\h`: in JavaScript the letter itself, a search for another text.)
				throw new Error(`regex parse error: unrecognized escape sequence \\${next}`);
			} else if (next !== undefined && "xuU".includes(next) && !HEX_ESCAPE.test(source.slice(i + 1, i + 6))) {
				// (`\xQ1`: in JavaScript the text "xQ1".)
				throw new Error(`regex parse error: \\${next} needs the hexadecimal number of a character`);
			} else if (next === "a") {
				out += "\\x07";
			} else {
				out += c + (next ?? "");
			}
			i++;
			continue;
		}
		if (classFrom !== -1) {
			if (c === "]" && i > classFrom) {
				classFrom = -1;
				if (pairs.length > 0) {
					const others = out.slice(classOut);
					out = `${out.slice(0, classOut)}(?:${others === "[" ? "" : `${others}]|`}${pairs.join("|")})`;
					pairs = [];
					continue;
				}
			} else if (c === "]") {
				// (First in a class it is a member, as in ripgrep: in JavaScript `[]` would end the class.)
				out += "\\]";
				continue;
			} else if (c === "[") {
				const posix = /^\[:(\^?)([a-z]+):\]/.exec(source.slice(i));
				const members = posix && !posix[1] ? POSIX_CLASSES[posix[2]] : undefined;
				if (posix && members) {
					out += members;
					i += posix[0].length - 1;
					continue;
				}
				ripgrepOnly ??= posix ? `[:${posix[1]}${posix[2]}:]` : "a class inside a class";
			} else if ((c === "&" || c === "~" || c === "-") && next === c) {
				ripgrepOnly ??= `${c}${c} in a class`;
			}
			out += c;
			continue;
		}
		if (c === "[") {
			classFrom = next === "^" ? i + 2 : i + 1;
			classOut = out.length;
			out += next === "^" ? "[^" : "[";
			if (next === "^") i++;
			continue;
		}
		if (c === "{" && /^\{,\d+\}/.test(source.slice(i, i + 12))) {
			// (`x{,3}`: in JavaScript the text "x{,3}".)
			throw new Error("regex parse error: a repetition needs its lower bound: {0,n}");
		}
		if (c === "(" && next === "?" && !/^\(\?(?:[:=!]|<[=!]|<[A-Za-z_])/.test(source.slice(i))) {
			ripgrepOnly ??= "an inline flag group";
		}
		// Only LF ends a line in ripgrep. JavaScript's dot also excludes CR, U+2028 and U+2029.
		out += c === "." ? "[^\\n]" : c;
	}
	return ripgrepOnly ? { source, ripgrepOnly } : { source: out };
}

/**
 * The form of `pattern` (not a literal) that only ripgrep searches for (`translatePattern`), or undefined: the grep tool
 * then searches with ripgrep, as Pi does.
 */
export function ripgrepOnlySyntax(pattern: string): string | undefined {
	return translatePattern(pattern).ripgrepOnly;
}

const NEWLINE = 10;

/** Counts the line breaks in `buffer` from `from` up to `to`. */
function countLines(buffer: Buffer, from: number, to: number): number {
	let count = 0;
	for (let at = buffer.indexOf(NEWLINE, from); at !== -1 && at < to; at = buffer.indexOf(NEWLINE, at + 1)) count++;
	return count;
}

function countLinesIn(text: string, from: number, to: number): number {
	let count = 0;
	for (let at = text.indexOf("\n", from); at !== -1 && at < to; at = text.indexOf("\n", at + 1)) count++;
	return count;
}

function stripCr(line: string): string {
	return line.endsWith("\r") ? line.slice(0, -1) : line;
}

/** Monotonic millisecond clock typed explicitly as `number` so AOT loop deadline checks stay unboxed. */
function nowMs(): number {
	return Number(performance.now());
}

/**
 * The rest of a search that ran past its turn's end (`deadline`, a `performance.now()` time): call it, in a later turn, to go
 * on where it stopped.
 */
type SearchRest = (deadline: number) => SearchRest | undefined;

/** What a search does with a line its expression could take too long on (regex-work.ts): throws, or notes it. */
type SlowLine = (filePath: string, lineNumber: number) => void;

interface Matcher {
	/** Bytes every matching file has one of (a fast check before anything else). */
	prefilters?: Buffer[];
	/** Lowercase ASCII bytes every matching file has one of under ignoreCase (used by native C/SIMD prefilter). */
	icasePrefilters?: Buffer[];
	/** True when any hit of `prefilters`/`icasePrefilters` is an exact match (eligible for single-pass native C grepFiles). */
	pureLiteral?: true;
	/** Fast precheck before NUL scanning for ignoreCase searches where `prefilters` is undefined. */
	hasMatch?: (buffer: Buffer) => boolean;
	/**
	 * Searches whole lines: a file, or a part of one that ends with a line break; `firstLine` is the number of its first. A
	 * regular expression can take long on a line (the engine backtracks), so a search that has to run one checks the time
	 * after each line it tries and stops after `deadline`, returning what is left of it; and does not run it where its work
	 * could pass REGEX_WORK_BUDGET, calling `slow` for that line.
	 */
	search(
		buffer: Buffer,
		filePath: string,
		budget: number,
		keepChars: number,
		out: NativeGrepMatch[],
		firstLine: number,
		deadline: number,
		slow: SlowLine,
	): SearchRest | undefined;
}

const isAscii = (text: string) => /^[\x00-\x7f]*$/.test(text);

/** Find a non-letter byte in a lower-case ASCII needle to halve case-insensitive memchr passes (1 vs 2). */
function nonLetterPivot(needle: Buffer): number {
	for (let i = 0; i < needle.length; i++) {
		const b = needle[i]!;
		if (b < 97 || b > 122) return i;
	}
	return -1;
}

/** Where `needle` (lower case, ASCII) is in `buffer` from `from` on, letters in either case; -1 if nowhere. */
function indexOfIgnoringCase(buffer: Buffer, needle: Buffer, from: number, pivotIdx = -2): number {
	const needleLen = needle.length;
	if (needleLen === 0) return from < buffer.length ? from : -1;
	if (from + needleLen > buffer.length) return -1;
	const pIdx = pivotIdx === -2 ? nonLetterPivot(needle) : pivotIdx;
	if (pIdx >= 0) {
		const pivot = needle[pIdx]!;
		let at = buffer.indexOf(pivot, from + pIdx);
		const maxStart = buffer.length - needleLen;
		while (at !== -1) {
			const start = at - pIdx;
			if (start > maxStart) return -1;
			let k = 0;
			for (; k < needleLen; k++) {
				if (k === pIdx) continue;
				let c = buffer[start + k]!;
				if (c >= 65 && c <= 90) c += 32;
				if (c !== needle[k]) break;
			}
			if (k === needleLen) return start;
			at = buffer.indexOf(pivot, at + 1);
		}
		return -1;
	}
	const first = needle[0]!;
	const firstUpper = first >= 97 && first <= 122 ? first - 32 : first;
	let lower = buffer.indexOf(first, from);
	let upper = firstUpper === first ? -1 : buffer.indexOf(firstUpper, from);
	while (lower !== -1 || upper !== -1) {
		const at = upper === -1 || (lower !== -1 && lower < upper) ? lower : upper;
		if (at + needleLen > buffer.length) return -1;
		let k = 1;
		for (; k < needleLen; k++) {
			let c = buffer[at + k]!;
			if (c >= 65 && c <= 90) c += 32;
			if (c !== needle[k]) break;
		}
		if (k === needleLen) return at;
		if (at === lower) lower = buffer.indexOf(first, at + 1);
		else upper = buffer.indexOf(firstUpper, at + 1);
	}
	return -1;
}

/** Whether `buffer` has one of `needles`. */
function hasAny(buffer: Buffer, needles: Buffer[]): boolean {
	for (let i = 0; i < needles.length; i++) if (buffer.indexOf(needles[i]!) !== -1) return true;
	return false;
}

function hasAnyIgnoringCase(buffer: Buffer, needles: Buffer[], pivots: number[]): boolean {
	for (let i = 0; i < needles.length; i++) {
		if (indexOfIgnoringCase(buffer, needles[i]!, 0, pivots[i]!) !== -1) return true;
	}
	return false;
}

/**
 * `next` for `searchLines` with several needles: where the first of them is from `from` on. Each needle's next place is kept
 * and looked for again only once `from` has passed it, so that a buffer is searched about once for each needle.
 */
function firstOfAny(
	buffer: Buffer,
	needles: Buffer[],
	indexOf: (buffer: Buffer, needle: Buffer, from: number, pivot?: number) => number,
	pivots?: readonly number[],
): (from: number) => number {
	// (-2: not looked for yet; -1: none after the last place looked from.)
	const places = new Array<number>(needles.length).fill(-2);
	return (from) => {
		let first = -1;
		for (let k = 0; k < needles.length; k++) {
			let at = places[k];
			if (at !== -1 && at < from) {
				at = indexOf(buffer, needles[k]!, from, pivots?.[k]);
				places[k] = at;
			}
			if (at !== -1 && (first === -1 || at < first)) first = at;
		}
		return first;
	};
}

/** A word's characters in ripgrep's `\w` and `\b`, as the inside of a class of an expression with the u flag. */
const WORD_CHARS = "\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\u200c\\u200d";
const UNICODE_FORMS: Record<string, string> = {
	d: "\\p{Nd}",
	D: "\\P{Nd}",
	s: "\\p{White_Space}",
	S: "\\P{White_Space}",
	w: `[${WORD_CHARS}]`,
	W: `[^${WORD_CHARS}]`,
	b: `(?:(?<=[${WORD_CHARS}])(?![${WORD_CHARS}])|(?<![${WORD_CHARS}])(?=[${WORD_CHARS}]))`,
	// Between surrogate halves, neither side matches a word. Require a whole non-word character or the end.
	B: `(?:(?<=[${WORD_CHARS}])(?=[${WORD_CHARS}])|(?<![${WORD_CHARS}])(?=[^${WORD_CHARS}]|$))`,
};

/** An expression for the flag `flag`, and whether it differs only for a line with an emoji. */
interface UnicodeForm {
	source: string;
	flag: "u" | "v";
	onlyLongChars: boolean;
}

/** The class that starts at `source[start]` (`[`), for the v flag with words of any script; and where its `]` is. */
function unicodeSet(source: string, start: number): { out: string; end: number } {
	let out = "[";
	let i = start + 1;
	if (source[i] === "^") {
		out += "^";
		i++;
	}
	// Whether a `-` here is a character: at the class's ends, and next to a class such as `\w`.
	let plainDash = true;
	for (; i < source.length && source[i] !== "]"; i++) {
		const c = source[i];
		if (c === "-" && !plainDash && source[i + 1] !== "]" && !/^\\[wWdDsS]/.test(source.slice(i + 1, i + 3))) {
			out += c;
			continue;
		}
		const char = c === "\\" ? (source[++i] ?? "") : c;
		const escaped = c === "\\" && /[0-9A-Za-z]/.test(char);
		plainDash = escaped && "wWdDsS".includes(char);
		if (plainDash) out += char === "w" ? WORD_CHARS : UNICODE_FORMS[char];
		else if (escaped) out += `\\${char}`;
		// (Signs have a meaning of their own in the v flag's classes.)
		else out += /[!-/:-@[-`{-~]/.test(char) ? `\\x${char.charCodeAt(0).toString(16)}` : char;
	}
	return { out: `${out}]`, end: i };
}

/** A character beyond U+FFFF (an emoji, for example), which is two for an expression without the u flag. */
const LONG_CHAR = /[\ud800-\udfff]/;

/**
 * `source` for the u flag, with ripgrep's Unicode word boundaries, words, decimal digits and whitespace. JavaScript's
 * `\w` and `\d` know only ASCII, and `\s` includes U+FEFF but omits U+0085. An expression without these forms but with
 * a class such as `[^x]` or an emoji of its own differs only for a line with a character past U+FFFF (`onlyLongChars`).
 * Undefined for other expressions. With a `\W` in a class it is for the v flag (`sets`), which has classes within classes.
 */
function unicodeWords(source: string, sets = false): UnicodeForm | undefined {
	let anyChar = LONG_CHAR.test(source);
	if (!anyChar && !/\\[wWbBdDsS]|\.|\[\^/.test(source)) return undefined;
	let out = "";
	let inClass = false;
	let unicodeClasses = false;
	for (let i = 0; i < source.length; i++) {
		const c = source[i];
		if (c === "\\") {
			const next = source[++i] ?? "";
			if (inClass ? /[wdDsS]/.test(next) : next in UNICODE_FORMS) {
				unicodeClasses = true;
				out += inClass && next === "w" ? WORD_CHARS : UNICODE_FORMS[next];
				// (`[\w-.]`: with the u flag the `-` has to be escaped.)
				if (inClass && source[i + 1] === "-" && source[i + 2] !== "]") {
					out += "\\-";
					i++;
				}
			} else if (inClass && next === "W") {
				return unicodeWords(source, true);
			} else {
				// (With the u flag only signs of the syntax may be escaped: `\"` is refused.)
				out += /[0-9A-Za-z^$\\.*+?()[\]{}|/]/.test(next) || (inClass && next === "-") ? c + next : next;
			}
		} else if (inClass) {
			if (c === "]") inClass = false;
			out += c;
		} else if (c === "[" && sets) {
			const set = unicodeSet(source, i);
			out += set.out;
			i = set.end;
		} else if (c === "[") {
			inClass = true;
			if (source[i + 1] === "^") anyChar = true;
			out += c;
		} else if (c === "{") {
			const count = /^\{\d+(?:,\d*)?\}/.exec(source.slice(i))?.[0];
			out += count ?? "\\{";
			if (count) i += count.length - 1;
		} else {
			if (c === ".") anyChar = true;
			out += c === "}" || c === "]" ? `\\${c}` : c;
		}
	}
	if (sets) return { source: out, flag: "v", onlyLongChars: false };
	return unicodeClasses || anyChar ? { source: out, flag: "u", onlyLongChars: !unicodeClasses } : undefined;
}

/** A regular expression's test of one line, and its bound (regex-work.ts). */
interface LineTest {
	test: (line: string) => boolean;
	/** The test of `text`, which has characters outside ASCII, where it can differ (`unicodeWords`); compiled at its first use. */
	unicodeTest?: (text: string) => (line: string) => boolean;
	/** Whether the expression has words of any script (`unicodeWords`), for its bound on such a text. */
	anyScript: boolean;
	work: RegexWork;
	slow: SlowLine;
}

/** How many pieces of a line too long for its expression are tried for a match (`matchInPieces`). */
const PIECES_TRIED = 4;
/** The largest piece tried. */
const PIECE_CHARS = 64 * 1024;

/**
 * Whether `line` has a match of `test`, or is too long for it (regex-work.ts). The first parts of a long line are tried
 * before the line's own bound is found (`work.fits`), which takes about as long as a run of the expression over it.
 * `anyScript`: `test` has words of any script, and the line characters outside ASCII.
 */
function lineVerdict(
	line: string,
	test: (line: string) => boolean,
	work: RegexWork,
	anyScript: boolean,
): "match" | "none" | "slow" {
	if (work.fitsByCounts(line)) return test(line) ? "match" : "none";
	if (matchInPieces(line, test, work, anyScript)) return "match";
	if (!work.fits(line, anyScript)) return "slow";
	return test(line) ? "match" : "none";
}

/**
 * Whether `line`, which `work` does not fit from its counts alone, has a match of `test` within one of its first pieces: as large as the expression
 * fits (halved until it does), each overlapping the one before by half. Only for an expression a match of which within a part
 * of the line is one in the line (`work.local`); false when none of the pieces has one, which does not tell whether the line
 * has. A match usually comes early: in a minified file, `import .* from` has a match within the first "import"s of a line
 * that is too long for it as a whole.
 */
function matchInPieces(line: string, test: (line: string) => boolean, work: RegexWork, anyScript: boolean): boolean {
	if (!work.local) return false;
	let size = PIECE_CHARS;
	let at = 0;
	for (let tried = 0; tried < PIECES_TRIED && at < line.length; ) {
		// (Without half a character past U+FFFF at its ends, which would be a character of its own.)
		const from = isLowHalf(line, at) ? at + 1 : at;
		const piece = line.slice(from, isLowHalf(line, at + size) ? at + size - 1 : at + size);
		if (!work.fits(piece, anyScript)) {
			if (size === 1) return false;
			size >>= 1;
			continue;
		}
		tried++;
		if (test(piece)) return true;
		if (at + size >= line.length) return false;
		at += Math.max(1, size >> 1);
	}
	return false;
}

/** Whether the character at `i` is the second half of one past U+FFFF. */
function isLowHalf(text: string, i: number): boolean {
	const code = text.charCodeAt(i);
	return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * The lines that `next` finds a candidate in (the start of an occurrence of what every match contains), and that `test`, when
 * given, takes. Only those lines are decoded and run through a regular expression; a line it could take too long on is passed
 * to `test.slow` instead.
 */
function searchLines(
	buffer: Buffer,
	next: (from: number) => number,
	test: LineTest | undefined,
	filePath: string,
	budget: number,
	keepChars: number,
	out: NativeGrepMatch[],
	firstLine: number,
	deadline: number,
): SearchRest | undefined {
	let line = firstLine;
	let counted = 0;
	let found = 0;
	let at = next(0);
	const maxKeepBytes = keepChars * 4;
	const run = (currentDeadline: number): SearchRest | undefined => {
		let checked = 0;
		while (at !== -1 && found < budget) {
			const start = at === 0 ? 0 : buffer.lastIndexOf(NEWLINE, at - 1) + 1;
			let end = buffer.indexOf(NEWLINE, at);
			if (end === -1) end = buffer.length;
			// (A long line is decoded whole only when an expression has to see all of it.)
			const sliceEnd = test !== undefined ? end : end - start > maxKeepBytes ? start + maxKeepBytes : end;
			const text = String(buffer.toString("utf8", start, sliceEnd));
			let verdict: "match" | "none" | "slow" = "match";
			if (test !== undefined) {
				// (Fewer characters than bytes: some are outside ASCII.)
				const beyondAscii = text.length !== end - start;
				const run = test.unicodeTest !== undefined && beyondAscii ? test.unicodeTest(text) : test.test;
				verdict = lineVerdict(text, run, test.work, test.anyScript && beyondAscii);
			}
			if (verdict !== "none") {
				line += countLines(buffer, counted, start);
				counted = start;
				if (verdict === "slow") {
					test?.slow(filePath, line);
				} else {
					out.push({
						filePath,
						lineNumber: line,
						lineText: stripCr(text.length > keepChars ? text.slice(0, keepChars) : text),
					});
					found++;
				}
			}
			if (end >= buffer.length) break;
			at = next(end + 1);
			if (test !== undefined && (++checked >= 16 || text.length > 256)) {
				checked = 0;
				if (nowMs() > currentDeadline) return run;
			}
		}
		return undefined;
	};
	return run(deadline);
}

/** A literal: its bytes, or with `ignoreCase` (ASCII) its letters in either case. */
function literalMatcher(pattern: string, ignoreCase: boolean): Matcher {
	if (ignoreCase) {
		const needle = Buffer.from(pattern.toLowerCase(), "utf8");
		const pivot = nonLetterPivot(needle);
		return {
			icasePrefilters: needle.length > 0 ? [needle] : undefined,
			pureLiteral: needle.length > 0 ? true : undefined,
			hasMatch: needle.length > 0 ? (buffer) => indexOfIgnoringCase(buffer, needle, 0, pivot) !== -1 : undefined,
			search: (buffer, filePath, budget, keepChars, out, firstLine, deadline) =>
				searchLines(
					buffer,
					(from) => indexOfIgnoringCase(buffer, needle, from, pivot),
					undefined,
					filePath,
					budget,
					keepChars,
					out,
					firstLine,
					deadline,
				),
		};
	}
	const needle = Buffer.from(pattern, "utf8");
	return {
		prefilters: needle.length > 0 ? [needle] : undefined,
		pureLiteral: needle.length > 0 ? true : undefined,
		search: (buffer, filePath, budget, keepChars, out, firstLine, deadline) =>
			searchLines(
				buffer,
				(from) => (needle.length > 0 ? buffer.indexOf(needle, from) : from < buffer.length ? from : -1),
				undefined,
				filePath,
				budget,
				keepChars,
				out,
				firstLine,
				deadline,
			),
	};
}

/** Finite alternation of exact literals: direct multi-needle byte search without RegExp compilation or regexWork. */
function multiLiteralMatcher(literals: string[], ignoreCase: boolean): Matcher {
	const needles: Buffer[] = [];
	const pivots: number[] = [];
	for (let i = 0; i < literals.length; i++) {
		const buf = Buffer.from(ignoreCase ? literals[i]!.toLowerCase() : literals[i]!, "utf8");
		needles.push(buf);
		if (ignoreCase) pivots.push(nonLetterPivot(buf));
	}
	if (ignoreCase) {
		return {
			icasePrefilters: needles,
			pureLiteral: true,
			hasMatch: (buffer) => hasAnyIgnoringCase(buffer, needles, pivots),
			search: (buffer, filePath, budget, keepChars, out, firstLine, deadline) =>
				searchLines(
					buffer,
					firstOfAny(buffer, needles, indexOfIgnoringCase, pivots),
					undefined,
					filePath,
					budget,
					keepChars,
					out,
					firstLine,
					deadline,
				),
		};
	}
	const indexOf = (buffer: Buffer, needle: Buffer, from: number) => buffer.indexOf(needle, from);
	return {
		prefilters: needles,
		pureLiteral: true,
		search: (buffer, filePath, budget, keepChars, out, firstLine, deadline) =>
			searchLines(
				buffer,
				firstOfAny(buffer, needles, indexOf),
				undefined,
				filePath,
				budget,
				keepChars,
				out,
				firstLine,
				deadline,
			),
	};
}

function regexMatcher(source: string, ignoreCase: boolean, parsedAlternatives?: Term[][] | undefined): Matcher {
	let flags = ignoreCase ? "i" : "";
	const unicodeForm = unicodeWords(source);
	// One line at a time, without the m flag: in it `^` and `$` also match after and before a CR (and U+2028, U+2029),
	// where for ripgrep, as here, only "\n" ends a line. A line's CRLF ending counts as its end too (ripgrep's --crlf):
	// `bar$` finds "bar\r\n", and `^$` the empty lines of a file with CRLF line endings, not all of them.
	let one: RegExp;
	try {
		one = new RegExp(source, flags);
	} catch (error) {
		throw new Error(`regex parse error: ${error instanceof Error ? error.message : String(error)}`);
	}
	const unicodeOne = () => {
		try {
			return unicodeForm === undefined ? undefined : new RegExp(unicodeForm.source, `${flags}${unicodeForm.flag}`);
		} catch {
			return undefined; // (A form the flag does not take: ASCII words.)
		}
	};
	const anchored = /[$^]/.test(source);
	const testOf = (expression: RegExp) =>
		anchored
			? (line: string) => expression.test(line) || (line.endsWith("\r") && expression.test(line.slice(0, -1)))
			: (line: string) => expression.test(line);
	// An expression with text outside ASCII of its own (`\bмир\b`) is run with words of any script everywhere.
	const ownText = unicodeForm?.onlyLongChars ? LONG_CHAR : /[^\x00-\x7f]/;
	const beyondAscii = ownText.test(source) ? unicodeOne() : undefined;
	if (beyondAscii) {
		one = beyondAscii;
		flags = one.flags;
	}
	const test = testOf(one);
	let unicode: ((line: string) => boolean) | undefined;
	const unicodeTest =
		unicodeForm === undefined || beyondAscii
			? undefined
			: (text: string) => {
					if (unicodeForm.onlyLongChars && !LONG_CHAR.test(text)) return test;
					unicode ??= testOf(unicodeOne() ?? one);
					return unicode;
				};
	const anyScript = unicodeForm !== undefined && !unicodeForm.onlyLongChars;
	const work = regexWork(source, ignoreCase, parsedAlternatives);
	// Texts every match contains one of: only the lines that have one are run through the expression.
	const literals = requiredLiterals(source, ignoreCase, parsedAlternatives);
	if (literals) {
		const needles = literals.map((literal) => Buffer.from(literal, "utf8"));
		const pivots = ignoreCase ? needles.map(nonLetterPivot) : [];
		const indexOf = ignoreCase
			? indexOfIgnoringCase
			: (buffer: Buffer, needle: Buffer, from: number) => buffer.indexOf(needle, from);
		return {
			prefilters: ignoreCase ? undefined : needles,
			icasePrefilters: ignoreCase ? needles : undefined,
			hasMatch: ignoreCase ? (buffer) => hasAnyIgnoringCase(buffer, needles, pivots) : undefined,
			search: (buffer, filePath, budget, keepChars, out, firstLine, deadline, slow) =>
				searchLines(
					buffer,
					needles.length === 1
						? (from) =>
								ignoreCase
									? indexOfIgnoringCase(buffer, needles[0]!, from, pivots[0]!)
									: buffer.indexOf(needles[0]!, from)
						: firstOfAny(buffer, needles, indexOf, ignoreCase ? pivots : undefined),
					{ test, unicodeTest, anyScript, work, slow },
					filePath,
					budget,
					keepChars,
					out,
					firstLine,
					deadline,
				),
		};
	}
	// A window of lines at a time: an expression run over the whole text tries every place in it within one call, which a
	// backtracking expression can make take minutes with no chance to stop it. A match is within one line as before
	// (ripgrep's rule); only lookbehind and lookahead do not see past a window's first and last lines. A window the
	// expression could take too long on is halved, down to a line, and a line it could take too long on is passed to `slow`.
	const all = new RegExp(one.source, `${flags}gm`);
	// For a window with characters outside ASCII, with words of any script; compiled at its first use.
	let unicodeAll: RegExp | undefined;
	return {
		search(buffer, filePath, budget, keepChars, out, firstLine, deadline, slow) {
			let found = 0;
			// The window: its bytes `from` up to `to` (just past a line break, or the end), as text; at least `windowBytes`
			// of them, unless the end comes first.
			let from = 0;
			let to = 0;
			let text = "";
			let windowBytes = WINDOW_BYTES;
			// Where the search of the window goes on (-1: the next window).
			let lastIndex = -1;
			// What the window is searched with, and its lines one at a time.
			let expression = all;
			let lineTest = test;
			// Line numbers, counted only up to the matches: `line` is that of `counted` in the window (-1: not counted yet),
			// `knownLine` that of the byte `knownAt`.
			let line = -1;
			let counted = 0;
			let knownLine = firstLine;
			let knownAt = 0;
			// The number of the line at `from`.
			const lineAtFrom = () => {
				knownLine += countLines(buffer, knownAt, from);
				knownAt = from;
				return knownLine;
			};
			const run = (currentDeadline: number): SearchRest | undefined => {
				let stepCount = 0;
				while (found < budget) {
					if (lastIndex === -1) {
						if (to >= buffer.length) return undefined;
						from = to;
						const lastBreak =
							from + windowBytes < buffer.length ? buffer.indexOf(NEWLINE, from + windowBytes - 1) : -1;
						to = lastBreak === -1 ? buffer.length : lastBreak + 1;
						text = String(buffer.toString("utf8", from, to));
						line = -1;
						if (!work.fitsByCounts(text)) {
							const firstBreak = text.indexOf("\n");
							if (firstBreak !== -1 && firstBreak < text.length - 1) {
								// (More than a line: again, with half of it.)
								windowBytes = Math.max(1, Math.floor(Math.min(windowBytes, to - from) / 2));
								to = from;
								if (nowMs() > currentDeadline) return run;
								continue;
							}
							// (The line alone: `text` up to its line break, if it has one.)
							const lineEnd = text.endsWith("\n") ? text.length - 1 : text.length;
							const beyondAscii = text.length !== to - from;
							const verdict = lineVerdict(
								text.slice(0, lineEnd),
								unicodeTest !== undefined && beyondAscii ? unicodeTest(text) : test,
								work,
								anyScript && beyondAscii,
							);
							if (verdict !== "none") {
								if (verdict === "match") {
									const rawLine = stripCr(text.slice(0, Math.min(lineEnd, keepChars)));
									out.push({
										filePath,
										lineNumber: lineAtFrom(),
										lineText:
											text.length >= 2048 && rawLine.length < text.length ? detachString(rawLine) : rawLine,
									});
									found++;
								} else {
									slow(filePath, lineAtFrom());
								}
							}
							if (nowMs() > currentDeadline) return run;
							continue;
						}
						windowBytes = Math.min(WINDOW_BYTES, windowBytes * 2);
						lastIndex = 0;
						lineTest = unicodeTest !== undefined && text.length !== to - from ? unicodeTest(text) : test;
						if (lineTest !== test) {
							if (unicodeAll === undefined) {
								const words = unicodeOne() ?? one;
								unicodeAll = new RegExp(words.source, `${words.flags}gm`);
							}
							expression = unicodeAll;
						} else {
							expression = all;
						}
					}
					expression.lastIndex = lastIndex;
					const match = expression.lastIndex <= text.length ? expression.exec(text) : null;
					// (An empty match after the window's last line break: that is the next window's first line.)
					if (!match || (match.index === text.length && match.index > 0 && text[match.index - 1] === "\n")) {
						lastIndex = -1;
					} else {
						const at = match.index;
						const start = at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;
						let end = text.indexOf("\n", at);
						if (end === -1) end = text.length;
						// Within one line, as ripgrep matches: a match that runs past it counts if the line alone has one. So
						// does one of an expression with `^` or `$`, which the m flag the window is searched with lets match at a
						// CR too. A line that has none is passed over whole: each place in it tried again would test it again.
						const pastLine = at + match[0].length > end || (at === end && end < text.length);
						if ((pastLine || anchored) && !lineTest(text.slice(start, end))) {
							lastIndex = end + 1;
						} else {
							if (line === -1) {
								line = lineAtFrom();
								counted = 0;
							}
							line += countLinesIn(text, counted, start);
							counted = start;
							const rawLine = stripCr(text.slice(start, Math.min(end, start + keepChars)));
							out.push({
								filePath,
								lineNumber: line,
								lineText: text.length >= 2048 && rawLine.length < text.length ? detachString(rawLine) : rawLine,
							});
							found++;
							lastIndex = end + 1;
						}
					}
					if (++stepCount >= 16) {
						stepCount = 0;
						if (nowMs() > currentDeadline) return run;
					}
				}
				return undefined;
			};
			return run(deadline);
		},
	};
}

/**
 * The files a --glob takes: one glob, `!` before it to leave those out; against the name, or with a `/` the path. As in
 * ripgrep, it is matched against folders too: a folder it takes is walked, and a file it takes searched, even if an ignore
 * file leaves them out (`include`); with `!`, a folder it matches is not walked (`skipDir`).
 */
function globFilter(glob: string | undefined): {
	take: (rel: string) => boolean;
	include?: (rel: string) => boolean;
	overrideAll?: boolean;
	skipDir?: (rel: string) => boolean;
	cacheKey?: string;
} {
	if (!glob) return { take: () => true };
	const exclude = glob.startsWith("!");
	// (`!dist/`: folders only, which are not walked.)
	const foldersOnly = exclude && glob.length > 2 && glob.endsWith("/");
	const pattern = exclude ? glob.slice(1, foldersOnly ? -1 : undefined) : glob;
	const fullPath = pattern.includes("/");
	const normalized = pattern.startsWith("/") ? pattern.slice(1) : pattern;
	if (!exclude && ((!fullPath && normalized === "*") || normalized === "**" || normalized === "**/*")) {
		const always = () => true;
		return {
			take: always,
			include: always,
			overrideAll: true,
			cacheKey: `g:${glob}`,
		};
	}
	checkGlob(pattern);
	const expanded = expandBraces(normalized);
	const patterns = expanded.map(compileGlob);
	const matches = (rel: string) => {
		const subject = fullPath ? rel : rel.slice(rel.lastIndexOf("/") + 1);
		return patterns.some((matchesPattern) => matchesPattern(subject));
	};
	if (exclude) {
		return { take: foldersOnly ? () => true : (rel) => !matches(rel), skipDir: matches, cacheKey: `g:${glob}` };
	}
	const prefixPruning = fullPath ? buildPrefixSkipDir(expanded, false) : undefined;
	return {
		take: matches,
		include: matches,
		skipDir: prefixPruning?.skipDir,
		cacheKey: `g:${glob}`,
	};
}

/** How much of a file an expression without a literal is run over at once (whole lines). */
const WINDOW_BYTES = 16 * 1024;

/** Parts of a walk with fewer files are searched in-process: sending them to search workers would cost more than it saves. */
const PARALLEL_MIN_FILES = 256;

/**
 * How many files, and for how long at most, a grep searches in-process before it starts search workers (when none runs
 * yet). Starting four takes about 12 ms of CPU each (Linux); a grep for `function` with a limit of 100 in a folder of
 * packages found its matches in 128 files. A count, not only a time: on macOS, where opening a file takes 50-200 us, and
 * on a busy machine, the same 128 files took longer than any time short enough to stand for the workers' start.
 */
const IN_PROCESS_FILES = 256;
const IN_PROCESS_MS = 100;

/**
 * How many files are read at once at most, and how many are asked for their size ahead of being read. Both are asked for half
 * of that at a time: a request on its own wakes a worker thread, and its answer the main thread; a batch keeps them busy.
 * (With a request per file and 32 files read at once, grep over 20,000 small files took 10-20% longer.)
 */
const READ_AHEAD = isMainThread ? 64 : 16;
const STAT_AHEAD = isMainThread ? 256 : 64;
const MAX_READ_AHEAD_BYTES = 8 * 1024 * 1024;

/** How long grep searches before the rest of Pi (the screen, the Escape that aborts the search) has a turn. */
const TURN_MS = 50;

/** grep's turns: it searches for TURN_MS, then lets the event loop run; and stops when it is aborted. */
class Turns {
	/** When this turn ends (`performance.now()`). */
	deadline = 0;
	private readonly signal: AbortSignal | undefined;

	constructor(signal: AbortSignal | undefined) {
		this.signal = signal;
		this.deadline = nowMs() + TURN_MS;
	}

	/** Whether `check` has something to do: this turn is over, or the search was aborted. */
	due(): boolean {
		return nowMs() > this.deadline || this.signal?.aborted === true;
	}

	/** Throws if the search was aborted; when this turn is over, lets the event loop run first. */
	async check(): Promise<void> {
		if (nowMs() > this.deadline) {
			await new Promise<void>((resolve) => setTimeout(resolve, 0));
			this.deadline = nowMs() + TURN_MS;
		}
		if (this.signal?.aborted) throw new Error("Operation aborted");
	}

	/** The rest of a search that ran past this turn's end, over as many turns as it takes. */
	async finish(rest: SearchRest): Promise<void> {
		for (let next: SearchRest | undefined = rest; next; next = next(this.deadline)) await this.check();
	}
}

/**
 * Files up to this size are read whole; a larger one a piece at a time (`searchInPieces`). Reading every file whole let a
 * search through large files (a virtual disk, a model's weights, a long log) hold all of them in memory at once: gigabytes,
 * read at the disk's speed. At most READ_AHEAD files of this size are in memory now (128 MB), and one piece of a larger one.
 */
const WHOLE_FILE_BYTES = 2 * 1024 * 1024;
/** The largest UTF-16 file searched: it is read whole, as it is searched decoded. */
const UTF16_FILE_BYTES = 64 * 1024 * 1024;
/** What a larger file is read in. */
const PIECE_BYTES = 1024 * 1024;

/**
 * `matcher.search` over a file read a piece at a time, with the outcome of a search of the file read whole: each piece is
 * searched up to its last line break and the rest goes with the next, so a match is within a line as before; and a file with
 * a NUL byte anywhere (binary) has no matches, so it is read to its end, or to its first NUL byte. Undefined for a binary
 * file or one that could not be read. A file named on its own is searched whole instead (`binary`, NAMED_FILE_NULS). Memory: a piece, and the line a piece ends inside of.
 *
 * Its speed is that of a search of the file read whole: one buffer, read into again (the start of a line a piece ends inside
 * of is moved to its front); and line breaks are counted only up to the last piece that can have a match, as a file read
 * whole counts them only up to its matches: a piece without the matcher's prefilter is not counted, and when a later piece
 * has it, the pieces since are read again and counted then.
 *
 * "utf16" for a file that starts with a UTF-16 byte order mark: its bytes are not the text to search.
 */
async function searchInPieces(
	file: string,
	matcher: Matcher,
	budget: number,
	keepChars: number,
	pieceBytes: number,
	turns: Turns,
	slow: SlowLine,
	binary: Binary,
): Promise<NativeGrepMatch[] | "utf16" | undefined> {
	let handle: FileHandle;
	try {
		// (Without blocking: what was a file when it was found may be a pipe by now.)
		handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
	} catch {
		return undefined;
	}
	// The read of the next piece, started while this one is searched (-1: it failed).
	let next: Promise<number> | undefined;
	try {
		if (!(await handle.stat()).isFile()) return undefined;
		const found: NativeGrepMatch[] = [];
		// `buffer` holds the file from `bufferAt` on: up to `kept`, the start of a line no piece so far has ended; the next
		// piece is read after it, from `readAt`. The next piece is read into `spare` while this one is searched, after the
		// rest of the line it ends inside of, and the two change places.
		let buffer: Buffer = Buffer.allocUnsafe(pieceBytes);
		let spare: Buffer | undefined;
		let kept = 0;
		let bufferAt = 0;
		let readAt = 0;
		// The line at `countedAt` is number `line`.
		let countedAt = 0;
		let line = 1;
		let again: Buffer | undefined;
		for (;;) {
			if (turns.due()) await turns.check();
			let bytesRead: number;
			if (next) {
				bytesRead = await next;
				next = undefined;
				if (bytesRead === -1) return undefined;
			} else {
				if (buffer.length - kept < pieceBytes) {
					const larger = Buffer.allocUnsafe(Math.max(kept + pieceBytes, 2 * buffer.length));
					buffer.copy(larger, 0, 0, kept);
					buffer = larger;
				}
				try {
					({ bytesRead } = await handle.read(buffer, kept, pieceBytes, readAt));
				} catch {
					return undefined;
				}
			}
			// An abort during a read must stop the next read, even when this one finishes the search.
			if (turns.due()) await turns.check();
			const filled = kept + bytesRead;
			// A short first read can split the two bytes of the mark.
			if (bufferAt === 0 && kept < 2 && filled >= 2) {
				const mark = buffer.readUInt16BE(0);
				if (mark === 0xfffe || mark === 0xfeff) return "utf16";
			}
			readAt += bytesRead;
			if (binary === "skip" && buffer.subarray(kept, filled).indexOf(0) !== -1) return undefined; // (Binary.)
			if (binary === "nulIsLineBreak") nulsToLineBreaks(buffer.subarray(kept, filled));
			const end = bytesRead === 0;
			// The lines this piece ends: up to its last line break; at the end of the file, the last line, if it has no break.
			// (Looked for in the piece only: what was kept has none, and a long line would be searched again for each piece.)
			const lastBreak = end ? -1 : buffer.subarray(kept, filled).lastIndexOf(NEWLINE);
			const upTo = end ? filled : lastBreak === -1 ? 0 : kept + lastBreak + 1;
			if (!end && upTo === 0) {
				kept = filled;
				continue;
			}
			const lines = buffer.subarray(0, upTo);
			if (!end) {
				const rest = filled - upTo;
				if (!spare || spare.length < rest + pieceBytes) spare = Buffer.allocUnsafe(rest + pieceBytes + (rest >> 1));
				buffer.copy(spare, 0, upTo, filled);
				next = handle.read(spare, rest, pieceBytes, readAt).then(
					(result) => result.bytesRead,
					() => -1,
				);
				kept = rest;
			}
			// (Not the nothing after a last line break: as in a file read whole, there is no line there.)
			if (lines.length > 0 && found.length < budget && (!matcher.prefilters || hasAny(lines, matcher.prefilters))) {
				while (countedAt < bufferAt) {
					if (turns.due()) await turns.check();
					again ??= Buffer.allocUnsafe(pieceBytes);
					let count: number;
					try {
						({ bytesRead: count } = await handle.read(
							again,
							0,
							Math.min(again.length, bufferAt - countedAt),
							countedAt,
						));
					} catch {
						return undefined;
					}
					if (count === 0) return undefined; // (Cut short since: as a file that could not be read.)
					if (binary === "nulIsLineBreak") nulsToLineBreaks(again.subarray(0, count));
					line += countLines(again, 0, count);
					countedAt += count;
				}
				// (A UTF-8 byte order mark is left out, as in a file read whole: withoutByteOrderMark.)
				const bom = bufferAt === 0 && lines[0] === 0xef && lines[1] === 0xbb && lines[2] === 0xbf ? 3 : 0;
				const rest = matcher.search(
					bom > 0 ? lines.subarray(bom) : lines,
					file,
					budget - found.length,
					keepChars,
					found,
					line,
					turns.deadline,
					slow,
				);
				if (rest) await turns.finish(rest);
				if (!end && found.length < budget) {
					line += countLines(lines, 0, upTo);
					countedAt += upTo;
				}
			}
			// (Where a NUL byte does not make a file binary, the rest of it changes nothing once there are enough matches.)
			if (end || (binary !== "skip" && found.length >= budget)) return found;
			bufferAt += upTo;
			[buffer, spare] = [spare ?? buffer, buffer];
		}
	} finally {
		await next;
		await handle.close().catch(() => {});
	}
}

/** A file's contents; for a file too large to read whole, its size; undefined for one that is not searched. */
type Contents = Buffer | number | undefined;

/** Thrown to end a search at its first slow line (`slowLines: "stop"`). */
class StopAtSlowLine {}

/** What a grep searches for: its pattern, as the tool takes it. */
export interface GrepPattern {
	pattern: string;
	ignoreCase?: boolean;
	literal?: boolean;
}

const MAX_MATCHER_CACHE = 64;
const matcherCache = new Map<string, Matcher>();

/** The matcher of a pattern; throws for an expression that does not parse or that only ripgrep has. */
function createMatcher(spec: GrepPattern): Matcher {
	const key = `${spec.literal ? 1 : 0}\0${spec.ignoreCase ? 1 : 0}\0${spec.pattern}`;
	const cached = matcherCache.get(key);
	if (cached !== undefined) return cached;
	let matcher: Matcher;
	if (spec.literal) {
		if (/\n[\s\S]/.test(spec.pattern)) throw new Error(LINE_BREAK_ERROR);
		matcher =
			spec.ignoreCase && !isAscii(spec.pattern)
				? regexMatcher(spec.pattern.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"), true)
				: literalMatcher(spec.pattern, Boolean(spec.ignoreCase));
	} else {
		const { source, ignoreCase, ripgrepOnly } = translatePattern(spec.pattern);
		if (ripgrepOnly) {
			throw new Error(
				`regex parse error: ${ripgrepOnly} is ripgrep's syntax, which the built-in search does not have, and ripgrep (rg) is not available`,
			);
		}
		const effectiveIgnoreCase = Boolean(spec.ignoreCase) || ignoreCase;
		const parsed = parse(source);
		const exact = parsed !== undefined ? exactLiterals(parsed, effectiveIgnoreCase) : undefined;
		if (exact !== undefined) {
			matcher =
				exact.length === 1
					? literalMatcher(exact[0]!, effectiveIgnoreCase)
					: multiLiteralMatcher(exact, effectiveIgnoreCase);
		} else {
			matcher = regexMatcher(source, effectiveIgnoreCase, parsed);
		}
	}
	if (matcherCache.size >= MAX_MATCHER_CACHE) matcherCache.clear();
	matcherCache.set(key, matcher);
	return matcher;
}

/** Extract merged `[line - context, line + context]` context lines directly from an already-loaded whole-file Buffer. */
function extractContextFromBuffer(
	contents: Buffer,
	matches: NativeGrepMatch[],
	startIndex: number,
	context: number,
	keepChars: number,
): Map<number, string> {
	const ranges: Array<[number, number]> = [];
	for (let i = startIndex; i < matches.length; i++) {
		const lineNumber = matches[i]!.lineNumber;
		const from = lineNumber > context ? lineNumber - context : 1;
		const to = lineNumber + context;
		const last = ranges.length > 0 ? ranges[ranges.length - 1] : undefined;
		if (last !== undefined && from <= last[1] + 1) {
			if (to > last[1]) last[1] = to;
		} else {
			ranges.push([from, to]);
		}
	}
	const lines = new Map<number, string>();
	if (ranges.length === 0) return lines;
	const lastLine = ranges[ranges.length - 1]![1];
	const maxKeepBytes = keepChars * 4;
	const len = contents.length;
	let lineNumber = 1;
	let rangeIndex = 0;
	let pos = 0;
	while (pos < len && lineNumber <= lastLine) {
		while (rangeIndex < ranges.length && ranges[rangeIndex]![1] < lineNumber) rangeIndex++;
		if (rangeIndex >= ranges.length) break;
		const nl = contents.indexOf(NEWLINE, pos);
		const end = nl === -1 ? len : nl;
		if (ranges[rangeIndex]![0] <= lineNumber) {
			const sliceEnd = end - pos > maxKeepBytes ? pos + maxKeepBytes : end;
			const text = String(contents.toString("utf8", pos, sliceEnd));
			lines.set(lineNumber, stripCr(text.length > keepChars ? text.slice(0, keepChars) : text));
		}
		lineNumber++;
		if (nl === -1) break;
		pos = nl + 1;
	}
	return lines;
}

interface PendingFilterQuery {
	files: readonly string[];
	needles: Uint8Array[];
	ignoreCase: boolean;
	wholeFileBytes: number;
	/** After this many candidates the rest of the files may be left unread; 0: none may. */
	enough: number;
	resolve: (filtered: FilteredFiles | null) => void;
}

/** The files among the first `scanned` that may have a match. */
interface FilteredFiles {
	candidates: string[];
	scanned: number;
}

/** The most files of one native pass while other searches run, whose passes read all their files. */
const SHARED_CHUNK_FILES = 2048;
/** The candidates after which a pass stops, at first; then as many as were searched without filling the limit. */
const ENOUGH_CANDIDATES = 32;
/** A pass over at most this many files reads them all: another pass would take longer than the files it could leave out. */
const SMALL_BATCH_FILES = 1024;

const DEFAULT_MAX_COALESCED_FILTER_QUERIES = 64;
const pendingFilterQueries: PendingFilterQuery[] = [];
let filterBatchInFlight = false;
let filterDrainScheduled = false;

function hasNonAsciiNeedle(needles: readonly Uint8Array[]): boolean {
	for (let k = 0; k < needles.length; k++) {
		const n = needles[k]!;
		for (let j = 0; j < n.length; j++) {
			if (n[j]! >= 0x80) return true;
		}
	}
	return false;
}

function hasLineBreakOrNulNeedle(needles: readonly Uint8Array[]): boolean {
	for (let k = 0; k < needles.length; k++) {
		const n = needles[k]!;
		for (let j = 0; j < n.length; j++) {
			const b = n[j]!;
			if (b === 10 || b === 0) return true;
		}
	}
	return false;
}

let activeNativeGreps = 0;

/**
 * Apply a packed NativeGrepBatchResult in strict ascending file order, running JS `searchFiles` on any
 * fallback files (> wholeFileBytes or UTF-16) at their exact position. Returns true if `options.limit` was reached.
 */
async function applyNativeGrepBatch(
	batch: readonly string[],
	res: NativeGrepBatchResult,
	matcher: Matcher,
	matches: NativeGrepMatch[],
	slow: SlowLine,
	options: NativeGrepOptions,
	contextLines: Map<string, Map<number, string>> | undefined,
): Promise<boolean> {
	const { fileIndices, lineNumbers, recordFlags, textOffsets, textBuf, fallbackIndices } = res;
	const numRecs = fileIndices.length;
	const numFb = fallbackIndices.length;
	if (numRecs === 0 && numFb === 0) return false;
	const textNode =
		textBuf.byteLength > 0 ? Buffer.from(textBuf.buffer, textBuf.byteOffset, textBuf.byteLength) : undefined;
	const keepChars = options.keepChars;
	const limit = options.limit;
	const contextCount = options.context && options.context > 0 ? options.context : 0;

	const decodeRec = (idx: number): string => {
		const off = textOffsets[idx]!;
		const end = textOffsets[idx + 1]!;
		if (off === end || textNode === undefined) return "";
		const raw = textNode.toString("utf8", off, end);
		if ((recordFlags[idx]! & 2) !== 0) {
			return stripCr(raw.length > keepChars ? raw.slice(0, keepChars) : raw);
		}
		return raw;
	};

	let r = 0;
	let fb = 0;
	while (r < numRecs || fb < numFb) {
		if (matches.length >= limit) return true;
		const nextRecFile = r < numRecs ? fileIndices[r]! : 0xffffffff;
		const nextFbFile = fb < numFb ? fallbackIndices[fb]! : 0xffffffff;
		if (nextFbFile < nextRecFile) {
			const searched = await searchFiles(
				[batch[nextFbFile]!],
				matcher,
				matches,
				slow,
				"skip",
				options,
				"async",
				undefined,
				Number.POSITIVE_INFINITY,
				contextLines,
			);
			fb++;
			if (searched.limitReached || matches.length >= limit) return true;
			continue;
		}
		const fileIdx = nextRecFile;
		const filePath = batch[fileIdx]!;
		let fileCtx: Map<number, string> | undefined;
		let lastKeptLine = -1;
		while (r < numRecs && fileIndices[r] === fileIdx) {
			const isContext = (recordFlags[r]! & 1) !== 0;
			const lineNumber = lineNumbers[r]!;
			if (!isContext && matches.length < limit) {
				const lineText = decodeRec(r);
				matches.push({ filePath, lineNumber, lineText });
				lastKeptLine = lineNumber;
				if (contextLines !== undefined) {
					if (fileCtx === undefined) {
						fileCtx = contextLines.get(filePath);
						if (fileCtx === undefined) {
							fileCtx = new Map<number, string>();
							contextLines.set(filePath, fileCtx);
						}
					}
					fileCtx.set(lineNumber, lineText);
				}
			} else if (
				contextLines !== undefined &&
				contextCount > 0 &&
				(matches.length < limit || (lastKeptLine !== -1 && lineNumber <= lastKeptLine + contextCount))
			) {
				if (fileCtx === undefined) {
					fileCtx = contextLines.get(filePath);
					if (fileCtx === undefined) {
						fileCtx = new Map<number, string>();
						contextLines.set(filePath, fileCtx);
					}
				}
				fileCtx.set(lineNumber, decodeRec(r));
			}
			r++;
		}
		if (matches.length >= limit) return true;
	}
	return res.limitReached && numFb === 0;
}

function resolveSingleFilterFlags(files: readonly string[], flags: Uint8Array | null): FilteredFiles | null {
	if (flags === null) return null;
	const candidates: string[] = [];
	for (let i = 0; i < flags.length; i++) {
		if (flags[i] !== 0) candidates.push(files[i]!);
	}
	return { candidates, scanned: flags.length };
}

function drainFilterQueue(): void {
	filterDrainScheduled = false;
	if (filterBatchInFlight || pendingFilterQueries.length === 0) return;
	const nativeScans = nativeByteScans();
	const nativeFilterAsync = nativeScans?.filterFilesAsync;
	const nativeFilterMultiAsync = nativeScans?.filterFilesMultiAsync;
	if (!nativeFilterAsync) {
		while (pendingFilterQueries.length > 0) pendingFilterQueries.shift()!.resolve(null);
		return;
	}
	filterBatchInFlight = true;
	const maxCoalesced = nativeFilterMultiAsync
		? (nativeScans?.maxMultiQueries ?? DEFAULT_MAX_COALESCED_FILTER_QUERIES)
		: 1;
	const maskWords = maxCoalesced >>> 5;
	const targetWholeFileBytes = pendingFilterQueries[0]!.wholeFileBytes;
	const wave: PendingFilterQuery[] = [];
	for (let i = 0; i < pendingFilterQueries.length && wave.length < maxCoalesced; ) {
		if (pendingFilterQueries[i]!.wholeFileBytes === targetWholeFileBytes) {
			wave.push(pendingFilterQueries[i]!);
			pendingFilterQueries.splice(i, 1);
		} else {
			i++;
		}
	}

	const finish = () => {
		filterBatchInFlight = false;
		if (pendingFilterQueries.length > 0) drainFilterQueue();
	};

	if (wave.length === 1 || !nativeFilterMultiAsync) {
		const q = wave[0]!;
		nativeFilterAsync(packPathsNul(q.files), q.needles, q.ignoreCase, q.wholeFileBytes, q.enough)
			.then(
				(flags) => q.resolve(resolveSingleFilterFlags(q.files, flags)),
				() => q.resolve(null),
			)
			.finally(finish);
		return;
	}

	// Coalesce 2..128 waiting grep queries into ONE native multi-query pass: each unique file is opened/read once.
	const uniquePaths: string[] = [];
	const pathToIdx = new Map<string, number>();
	const refToIndices = new Map<readonly string[], Int32Array>();
	const queryFileIndices: Int32Array[] = new Array(wave.length);
	for (let q = 0; q < wave.length; q++) {
		const files = wave[q]!.files;
		let idxs = refToIndices.get(files);
		if (idxs === undefined) {
			idxs = new Int32Array(files.length);
			for (let i = 0; i < files.length; i++) {
				const file = files[i]!;
				let idx = pathToIdx.get(file);
				if (idx === undefined) {
					idx = uniquePaths.length;
					pathToIdx.set(file, idx);
					uniquePaths.push(file);
				}
				idxs[i] = idx;
			}
			refToIndices.set(files, idxs);
		}
		queryFileIndices[q] = idxs;
	}
	const fileMasks = new Uint32Array(uniquePaths.length * maskWords);
	const queryNeedles: Uint8Array[][] = new Array(wave.length);
	const queryIgnoreCase = new Uint8Array(wave.length);
	for (let q = 0; q < wave.length; q++) {
		const idxs = queryFileIndices[q]!;
		const wordOffset = q >>> 5;
		const bit = (1 << (q & 31)) >>> 0;
		for (let i = 0; i < idxs.length; i++) {
			fileMasks[idxs[i]! * maskWords + wordOffset] |= bit;
		}
		queryNeedles[q] = wave[q]!.needles;
		queryIgnoreCase[q] = wave[q]!.ignoreCase ? 1 : 0;
	}

	const scheduleNext = typeof setImmediate === "function" ? setImmediate : (fn: () => void) => setTimeout(fn, 0);
	const resolveChunk = (outMasks: Uint32Array | null, start: number, end: number) => {
		for (let q = start; q < end; q++) {
			if (outMasks === null) {
				wave[q]!.resolve(null);
				continue;
			}
			const files = wave[q]!.files;
			const idxs = queryFileIndices[q]!;
			const wordOffset = q >>> 5;
			const bit = (1 << (q & 31)) >>> 0;
			const candidates: string[] = [];
			for (let i = 0; i < files.length; i++) {
				if ((outMasks[idxs[i]! * maskWords + wordOffset]! & bit) !== 0) {
					candidates.push(files[i]!);
				}
			}
			wave[q]!.resolve({ candidates, scanned: files.length });
		}
	};

	const resolveWaveStaggered = (outMasks: Uint32Array | null) => {
		const RESOLVE_CHUNK = 8;
		if (wave.length <= RESOLVE_CHUNK) {
			resolveChunk(outMasks, 0, wave.length);
			return;
		}
		resolveChunk(outMasks, 0, RESOLVE_CHUNK);
		let offset = RESOLVE_CHUNK;
		const flushNext = () => {
			const end = Math.min(wave.length, offset + RESOLVE_CHUNK);
			resolveChunk(outMasks, offset, end);
			offset = end;
			if (offset < wave.length) scheduleNext(flushNext);
		};
		scheduleNext(flushNext);
	};

	nativeFilterMultiAsync(packPathsNul(uniquePaths), fileMasks, queryNeedles, queryIgnoreCase, targetWholeFileBytes)
		.then(
			(outMasks) => resolveWaveStaggered(outMasks),
			() => resolveWaveStaggered(null),
		)
		.finally(finish);
}

/**
 * Run native file prefiltering off the main thread. Microtask-coalesces bursts of concurrent subagents
 * arriving in the same turn so up to 128 queries share a single file-read pass via filterFilesMultiAsync
 * with zero added latency for a single agent.
 */
function runNativeFilterCoalesced(
	files: readonly string[],
	needles: Uint8Array[],
	ignoreCase: boolean,
	wholeFileBytes: number,
	enough: number,
): Promise<FilteredFiles | null> {
	if (ignoreCase && hasNonAsciiNeedle(needles)) return Promise.resolve(null);
	const nativeFilterAsync = nativeByteScans()?.filterFilesAsync;
	if (!nativeFilterAsync) return Promise.resolve(null);
	return new Promise<FilteredFiles | null>((resolve) => {
		pendingFilterQueries.push({ files, needles, ignoreCase, wholeFileBytes, enough, resolve });
		if (!filterBatchInFlight && !filterDrainScheduled) {
			filterDrainScheduled = true;
			queueMicrotask(drainFilterQueue);
		}
	});
}

/**
 * The lines that match, file by file in path order, at most `limit`; whether the limit stopped the search; and the lines the
 * expression was not run on.
 */
export async function nativeGrep(options: NativeGrepOptions): Promise<NativeGrepResult> {
	const matcher = createMatcher(options);
	activeNativeGreps++;
	touchFileCacheIdleTimer();
	const matches: NativeGrepMatch[] = [];
	const slowLines: NativeGrepLine[] = [];
	const contextLines = options.context && options.context > 0 ? new Map<string, Map<number, string>>() : undefined;
	const contextCount = options.context && options.context > 0 ? options.context : 0;
	let slowLineCount = 0;
	const slow: SlowLine = (filePath, lineNumber) => {
		slowLineCount++;
		if (slowLines.length < SLOW_LINES_KEPT) slowLines.push({ filePath, lineNumber });
		if (options.slowLines !== "skip") throw new StopAtSlowLine();
	};
	try {
		if (!options.isDirectory) {
			// A file named on its own is searched even with a NUL byte, as ripgrep searches it (NAMED_FILE_NULS).
			const nuls = options.namedFileNuls ?? NAMED_FILE_NULS;
			const { limitReached } = await searchFiles(
				[options.root],
				matcher,
				matches,
				slow,
				nuls,
				options,
				"async",
				undefined,
				Number.POSITIVE_INFINITY,
				contextLines,
			);
			return { matches, limitReached, slowLines, slowLineCount, contextLines };
		}
		// A part of the walk at a time, each in path order: the search ends at the limit without walking the rest.
		const { take, include, overrideAll, skipDir, cacheKey } = globFilter(options.glob);
		const keep = (rel: string, kind: WalkEntry["kind"]) => kind === "file" && take(rel);
		const walkOptions: WalkOptions = {
			root: options.root,
			requireGit: true,
			override: include,
			overrideAll,
			skipDir,
			cacheKey,
			keep,
			signal: options.signal,
		};
		const nativeScans = nativeByteScans();
		const nativeFilterAsync = nativeScans?.filterFilesAsync;
		const nativeFilter = nativeScans?.filterFiles;
		const nativeGrepAsync = nativeScans?.grepFilesAsync;
		const nativeGrepSync = nativeScans?.grepFiles;
		const nativeNeedles = matcher.prefilters ?? matcher.icasePrefilters;
		const nativeIgnoreCase = matcher.prefilters === undefined && matcher.icasePrefilters !== undefined;
		const wholeFileBytes = options.wholeFileBytes ?? WHOLE_FILE_BYTES;
		const canNativeFilter =
			(nativeFilterAsync !== undefined || nativeFilter !== undefined) &&
			nativeNeedles !== undefined &&
			nativeNeedles.length > 0 &&
			nativeNeedles.length <= 64;
		const canNativeGrep =
			matcher.pureLiteral === true &&
			wholeFileBytes > 0 &&
			nativeNeedles !== undefined &&
			nativeNeedles.length > 0 &&
			nativeNeedles.length <= 64 &&
			(!nativeIgnoreCase || !hasNonAsciiNeedle(nativeNeedles)) &&
			!hasLineBreakOrNulNeedle(nativeNeedles) &&
			(nativeGrepAsync !== undefined || nativeGrepSync !== undefined);
		for await (const part of walkInParts(walkOptions, options.walkPartEntries)) {
			if (!sortedWalkParts.has(part)) part.sort(byPath);
			let files: string[] = [];
			for (let i = 0; i < part.length; i++) files.push(part[i]!.abs);
			if (canNativeGrep && activeNativeGreps === 1 && files.length >= 8) {
				// Single-agent fast path: one C/SIMD pass opens, reads, searches, counts lines, and extracts matches + context.
				let pos = 0;
				let chunkSize = options.limit <= 200 ? 64 : 256;
				let fallbackToJs = false;
				while (pos < files.length) {
					if (options.signal?.aborted) throw new Error("Operation aborted");
					const remainingLimit = options.limit - matches.length;
					if (remainingLimit <= 0) {
						return { matches, limitReached: true, slowLines, slowLineCount, contextLines };
					}
					const end = Math.min(files.length, pos + chunkSize);
					const batch = pos === 0 && end === files.length ? files : files.slice(pos, end);
					const res =
						nativeGrepAsync !== undefined
							? await nativeGrepAsync(
									packPathsNul(batch),
									nativeNeedles,
									nativeIgnoreCase,
									wholeFileBytes,
									remainingLimit,
									options.keepChars,
									contextCount,
								)
							: nativeGrepSync!(
									packPathsNul(batch),
									nativeNeedles,
									nativeIgnoreCase,
									wholeFileBytes,
									remainingLimit,
									options.keepChars,
									contextCount,
								);
					if (options.signal?.aborted) throw new Error("Operation aborted");
					if (res === null) {
						files = pos === 0 ? files : files.slice(pos);
						fallbackToJs = true;
						break;
					}
					const limitReached = await applyNativeGrepBatch(
						batch,
						res,
						matcher,
						matches,
						slow,
						options,
						contextLines,
					);
					if (limitReached) {
						return { matches, limitReached: true, slowLines, slowLineCount, contextLines };
					}
					pos = end;
					// Only ramp aggressively to large chunks when no matches have been found yet (rare/full-repo
					// search). When matches are already accumulating, double conservatively so limit-bounded greps
					// do not overshoot and scan thousands of unneeded files.
					if (matches.length === 0) {
						if (chunkSize < 2048) chunkSize = 2048;
						else if (chunkSize < 16384) chunkSize = 16384;
					} else if (chunkSize < 2048) {
						chunkSize *= 2;
					}
				}
				if (!fallbackToJs) continue;
			}
			if (canNativeFilter && files.length >= 16) {
				let pos = 0;
				let chunkSize = options.limit <= 200 ? 64 : 256;
				let searchedCandidates = 0;
				let fallbackToJs = false;
				while (pos < files.length) {
					if (options.signal?.aborted) throw new Error("Operation aborted");
					// The chunks end after 256, 768, 1792 and 3840 files, then every 2048, while other searches run.
					if (activeNativeGreps > 1)
						chunkSize = pos < 256 ? Math.min(chunkSize, 256 - pos) : Math.min(SHARED_CHUNK_FILES, pos + 256);
					const end = Math.min(files.length, pos + chunkSize);
					const batch = pos === 0 && end === files.length ? files : files.slice(pos, end);
					let filtered: FilteredFiles | null;
					if (nativeFilterAsync !== undefined) {
						filtered = await runNativeFilterCoalesced(
							batch,
							nativeNeedles,
							nativeIgnoreCase,
							wholeFileBytes,
							batch.length <= SMALL_BATCH_FILES
								? 0
								: Math.min(SHARED_CHUNK_FILES, Math.max(ENOUGH_CANDIDATES, searchedCandidates)),
						);
						if (options.signal?.aborted) throw new Error("Operation aborted");
					} else {
						const flags = nativeFilter!(packPathsNul(batch), nativeNeedles, nativeIgnoreCase, wholeFileBytes);
						filtered = resolveSingleFilterFlags(batch, flags);
					}
					if (filtered === null) {
						files = pos === 0 ? files : files.slice(pos);
						fallbackToJs = true;
						break;
					}
					const { candidates, scanned } = filtered;
					if (candidates.length > 0) {
						let handledCandidates = false;
						if (canNativeGrep && candidates.length >= 4 && nativeGrepAsync !== undefined) {
							const remainingLimit = options.limit - matches.length;
							const res = await nativeGrepAsync(
								packPathsNul(candidates),
								nativeNeedles,
								nativeIgnoreCase,
								wholeFileBytes,
								remainingLimit,
								options.keepChars,
								contextCount,
							);
							if (options.signal?.aborted) throw new Error("Operation aborted");
							if (res !== null) {
								handledCandidates = true;
								const limitReached = await applyNativeGrepBatch(
									candidates,
									res,
									matcher,
									matches,
									slow,
									options,
									contextLines,
								);
								if (limitReached) {
									return { matches, limitReached: true, slowLines, slowLineCount, contextLines };
								}
							}
						}
						if (!handledCandidates) {
							const searched = await searchFiles(
								candidates,
								matcher,
								matches,
								slow,
								"skip",
								options,
								"async",
								undefined,
								Number.POSITIVE_INFINITY,
								contextLines,
							);
							if (searched.limitReached) {
								return { matches, limitReached: true, slowLines, slowLineCount, contextLines };
							}
						}
					}
					pos += scanned;
					searchedCandidates += candidates.length;
					// Large chunks only while nothing turns up; a pass that stopped early goes on in chunks no larger than 2048.
					if (scanned < batch.length) chunkSize = Math.min(chunkSize, SHARED_CHUNK_FILES);
					else if (chunkSize < 2048) chunkSize = matches.length === 0 ? 2048 : chunkSize * 2;
					else if (matches.length === 0 && candidates.length < 4 * ENOUGH_CANDIDATES) chunkSize = 16384;
				}
				if (!fallbackToJs) continue;
			}
			const pool =
				files.length >= (options.parallelMinFiles ?? PARALLEL_MIN_FILES) ? options.workers?.() : undefined;
			if (pool && pool.started === 0) {
				// No worker runs yet: the search goes on in-process for a moment first, as most end in their first files (a
				// limit of 100 matches of a common word), and starting the workers costs more than such a search.
				const until = nowMs() + (options.inProcessMs ?? IN_PROCESS_MS);
				const searched = await searchFiles(
					files.slice(0, options.inProcessFiles ?? IN_PROCESS_FILES),
					matcher,
					matches,
					slow,
					"skip",
					options,
					"async",
					undefined,
					until,
					contextLines,
				);
				if (searched.limitReached) return { matches, limitReached: true, slowLines, slowLineCount, contextLines };
				files = files.slice(searched.next);
			}
			const limitReached = pool
				? await searchInWorkers(pool, files, matches, slow, options, contextLines)
				: (
						await searchFiles(
							files,
							matcher,
							matches,
							slow,
							"skip",
							options,
							"async",
							undefined,
							Number.POSITIVE_INFINITY,
							contextLines,
						)
					).limitReached;
			if (limitReached) {
				return { matches, limitReached: true, slowLines, slowLineCount, contextLines };
			}
		}
		return { matches, limitReached: false, slowLines, slowLineCount, contextLines };
	} catch (error) {
		if (error instanceof StopAtSlowLine)
			return { matches, limitReached: false, slowLines, slowLineCount, contextLines };
		throw error;
	} finally {
		activeNativeGreps--;
	}
}

let utf16leDecoder: InstanceType<typeof TextDecoder> | undefined;
let utf16beDecoder: InstanceType<typeof TextDecoder> | undefined;

/**
 * A file's text as UTF-8 without a byte order mark, as ripgrep searches it: a UTF-8 one left out, and a file that starts
 * with a UTF-16 one decoded (a Windows tool's output, PowerShell's `>`); any other as it is. Line numbers stay the file's.
 */
export function withoutByteOrderMark(contents: Buffer): Buffer {
	const len = contents.length;
	if (len >= 3 && contents[0] === 0xef && contents[1] === 0xbb && contents[2] === 0xbf) return contents.subarray(3);
	if (len >= 2 && contents[0] === 0xff && contents[1] === 0xfe) {
		utf16leDecoder ??= new TextDecoder("utf-16le");
		return Buffer.from(utf16leDecoder.decode(contents.subarray(2)), "utf8");
	}
	if (len >= 2 && contents[0] === 0xfe && contents[1] === 0xff) {
		utf16beDecoder ??= new TextDecoder("utf-16be");
		return Buffer.from(utf16beDecoder.decode(contents.subarray(2)), "utf8");
	}
	return contents;
}

/**
 * What a search does with a file that has a NUL byte: passes it over as binary (a file found by the walk, as ripgrep), or
 * searches it (a file named on its own, as ripgrep: NAMED_FILE_NULS) with each NUL byte as a line break
 * (`nulsToLineBreaks`) or as a character of its line.
 */
type Binary = "skip" | NamedFileNuls;

/** How a file named on its own that has NUL bytes is searched (NAMED_FILE_NULS). */
export type NamedFileNuls = "nulIsLineBreak" | "nulIsText";

/**
 * How ripgrep, which Pi runs, searches a file named on its own that has NUL bytes. It maps such a file into memory where
 * it can, which it never does on macOS (grep-searcher's MmapChoice::open). A file it reads is searched with each NUL byte as
 * a line break, and its lines numbered so: on macOS, "needle" after "abc\0def\n" is on line 3, in "def needle". A mapped
 * one is searched as text, the NUL bytes characters of their lines: on Linux and Windows the same "needle" is on line 2,
 * in "abc\0def needle". (Checked with ripgrep 14.1.0 to 15.2.0, with --mmap and --no-mmap.)
 */
export const NAMED_FILE_NULS: NamedFileNuls = process.platform === "darwin" ? "nulIsLineBreak" : "nulIsText";

/**
 * Each NUL byte of `bytes` made a line break, in place: ripgrep searches a file named on its own that has NUL bytes so,
 * and numbers its lines so ("needle" after "abc\0def\n" is on line 3).
 */
export function nulsToLineBreaks(bytes: Buffer): void {
	for (let at = bytes.indexOf(0); at !== -1; at = bytes.indexOf(0, at + 1)) bytes[at] = NEWLINE;
}

/**
 * A file's contents read on this thread (`Contents`): open, size, read, close, into `scratch` (grown as needed, and used again
 * for the next file). Only for a search worker: a read that waits on a disk blocks the thread it is made on.
 */
function readWholeSync(file: string, wholeFileBytes: number, scratch: { buffer: Buffer }): Contents {
	let fd: number;
	try {
		// (Without blocking: what was a file when it was found may be a pipe by now.)
		fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
	} catch {
		return undefined;
	}
	try {
		const stats = fstatSync(fd);
		if (!stats.isFile()) return undefined;
		if (stats.size > wholeFileBytes) return stats.size;
		if (scratch.buffer.length < stats.size) {
			scratch.buffer = Buffer.allocUnsafe(Math.max(stats.size, SCRATCH_BYTES, 2 * scratch.buffer.length));
		}
		let length = 0;
		while (length < stats.size) {
			const read = readSync(fd, scratch.buffer, length, stats.size - length, length);
			if (read === 0) break;
			length += read;
		}
		return scratch.buffer.subarray(0, length);
	} catch {
		return undefined;
	} finally {
		closeSync(fd);
	}
}

/** The first size of the buffer a search worker reads files into. */
const SCRATCH_BYTES = 64 * 1024;

/**
 * How a search reads its files: on the thread pool, several at once (`async`: the main thread, which must not wait on a disk);
 * or, in a search worker, one at a time on its own thread while that is fast (`AdaptiveReads`), which costs a third of the CPU
 * time of a read on the thread pool (Linux, a warm page cache: 2-3 us a file against 6-8 us of promises and thread hops), and
 * on the thread pool from the first read that waited on a disk, or once reads take long on average: files not in the page
 * cache (where a read at a time on each of four workers took twice as long as 64 at once), and macOS, where opening a file
 * takes 50 us or more and a few at once take no longer.
 */
type Reading = "async" | AdaptiveReads;

/** A job's way of reading, which its chunks share: once a worker reads on the thread pool for a job, it goes on doing so. */
interface AdaptiveReads {
	synchronous: boolean;
	reads: number;
	time: number;
}

const IS_WIN32 = process.platform === "win32";
/** A read on a search worker's own thread that takes longer than this waited on a disk. */
const SLOW_SYNC_READ_MS = IS_WIN32 ? 2.0 : 0.5;
/** The average time of a read on a search worker's own thread past which it reads on the thread pool, from the first files. */
const SYNC_READ_AVERAGE_MS = IS_WIN32 ? 0.4 : 0.03;
const SYNC_READS_MEASURED = 8;

/** What `searchFiles` needs of a grep's options. */
interface SearchSettings {
	limit: number;
	keepChars: number;
	context?: number;
	signal?: AbortSignal;
	wholeFileBytes?: number;
	pieceBytes?: number;
}

/** Where `searchFiles` ended: whether the limit stopped it, and the first file it did not search (all searched: their count). */
interface FilesSearched {
	limitReached: boolean;
	next: number;
}

let activeSearchFilesCount = 0;

/**
 * Searches `files` in order into `matches`. `cancelled`, checked before each file, ends it early (a search worker's job that
 * is no longer wanted); so does `until` (a `performance.now()` time) once it has passed.
 */
async function searchFiles(
	files: string[],
	matcher: Matcher,
	matches: NativeGrepMatch[],
	slow: SlowLine,
	binary: Binary,
	settings: SearchSettings,
	reading: Reading = "async",
	cancelled?: () => boolean,
	until = Number.POSITIVE_INFINITY,
	contextLines?: Map<string, Map<number, string>>,
): Promise<FilesSearched> {
	activeSearchFilesCount++;
	const adaptive = reading === "async" ? undefined : reading;
	const wholeFileBytes = settings.wholeFileBytes ?? WHOLE_FILE_BYTES;
	const contextCount = settings.context && settings.context > 0 ? settings.context : 0;
	const skip = () => undefined;
	// The files' sizes, then their contents: `sizes[i]` and `reads[i]` for the files from `index` on, as far as they have been
	// asked for. Only regular files are read: a device or a pipe (a search of one path names what it likes) would be read
	// without end, or wait.
	const sizes: (Promise<Stats | undefined> | undefined)[] = [];
	const reads: (Promise<Contents> | undefined)[] = [];
	const reservedSizes: number[] = [];
	let sized = 0;
	let requested = 0;
	const turns = new Turns(settings.signal);
	const scratch = { buffer: Buffer.allocUnsafe(0) };
	let bufferedBytes = 0;
	let finished = false;
	let wakeReaders: (() => void)[] | undefined;
	const releaseBufferedBytes = (bytes: number) => {
		if (bytes <= 0) return;
		bufferedBytes = Math.max(0, bufferedBytes - bytes);
		if (wakeReaders && bufferedBytes < MAX_READ_AHEAD_BYTES) {
			const pending = wakeReaders;
			wakeReaders = undefined;
			for (let w = 0; w < pending.length; w++) pending[w]!();
		}
	};
	let currentIndex = 0;
	const readWithBackpressure = async (slot: number, file: string, size: number): Promise<Contents> => {
		while (!finished && slot > currentIndex && bufferedBytes >= MAX_READ_AHEAD_BYTES) {
			await new Promise<void>((resolve) => {
				wakeReaders ??= [];
				wakeReaders.push(resolve);
			});
		}
		if (finished) return undefined;
		bufferedBytes += size;
		reservedSizes[slot] = size;
		const data = await readFile(file).catch(skip);
		if (finished || !data) {
			reservedSizes[slot] = 0;
			releaseBufferedBytes(size);
			return undefined;
		}
		return data;
	};
	try {
		for (let index = 0; index < files.length; index++) {
			currentIndex = index;
			if (wakeReaders) {
				const pending = wakeReaders;
				wakeReaders = undefined;
				for (let w = 0; w < pending.length; w++) pending[w]!();
			}
			if (turns.due()) await turns.check();
			if (cancelled?.() || (index > 0 && nowMs() > until)) return { limitReached: false, next: index };
			let contents: Contents;
			let trackedBytes = 0;
			if (adaptive?.synchronous) {
				const start = nowMs();
				contents = readWholeSync(files[index]!, wholeFileBytes, scratch);
				const took = nowMs() - start;
				adaptive.time += took;
				adaptive.reads++;
				if (
					took > SLOW_SYNC_READ_MS ||
					(adaptive.reads >= SYNC_READS_MEASURED && adaptive.time > SYNC_READ_AVERAGE_MS * adaptive.reads)
				) {
					adaptive.synchronous = false;
					sized = requested = index + 1;
				}
			} else {
				const concurrency = activeSearchFilesCount > 1 ? activeSearchFilesCount : 1;
				const effStatAhead = Math.max(8, Math.floor(STAT_AHEAD / concurrency));
				const effReadAhead = Math.max(4, Math.floor(READ_AHEAD / concurrency));
				if (sized <= index + (effStatAhead >>> 1)) {
					for (const end = Math.min(files.length, index + effStatAhead); sized < end; sized++) {
						sizes[sized] = stat(files[sized]!).catch(skip);
					}
				}
				if (
					requested <= index ||
					(requested <= index + (effReadAhead >>> 1) && bufferedBytes < MAX_READ_AHEAD_BYTES)
				) {
					const maxEnd = Math.min(files.length, index + effReadAhead);
					for (; requested < maxEnd; requested++) {
						const slot = requested;
						const file = files[slot]!;
						reads[slot] = (sizes[slot] ?? stat(file).catch(skip)).then((stats): Contents | Promise<Contents> => {
							if (finished || !stats?.isFile()) return undefined;
							const size = Number(stats.size);
							if (size > wholeFileBytes) return size;
							if (slot > currentIndex && bufferedBytes >= MAX_READ_AHEAD_BYTES) {
								return readWithBackpressure(slot, file, size);
							}
							bufferedBytes += size;
							reservedSizes[slot] = size;
							return readFile(file).then(
								(data) => {
									if (finished) {
										reservedSizes[slot] = 0;
										releaseBufferedBytes(size);
										return undefined;
									}
									return data;
								},
								() => {
									reservedSizes[slot] = 0;
									releaseBufferedBytes(size);
									return undefined;
								},
							);
						});
						sizes[slot] = undefined;
					}
				}
				contents = await reads[index];
				if (settings.signal?.aborted) throw new Error("Operation aborted");
				reads[index] = undefined; // (Done with it: let it go.)
				trackedBytes = reservedSizes[index] ?? 0;
				reservedSizes[index] = 0;
			}
			try {
				if (typeof contents === "number") {
					const file = files[index]!;
					const budget = settings.limit - matches.length;
					const pieceBytes = settings.pieceBytes ?? PIECE_BYTES;
					const found = await searchInPieces(
						file,
						matcher,
						budget,
						settings.keepChars,
						pieceBytes,
						turns,
						slow,
						binary,
					);
					if (turns.due()) await turns.check();
					if (found === "utf16") {
						contents = contents <= UTF16_FILE_BYTES ? await readFile(file).catch(skip) : undefined;
						if (turns.due()) await turns.check();
					} else if (found) for (const match of found) matches.push(match);
				}
				if (typeof contents !== "number") {
					if (!contents || contents.length === 0) continue;
					const b0 = contents[0];
					if (b0 === 0xef || b0 === 0xff || b0 === 0xfe) {
						contents = withoutByteOrderMark(contents);
					}
					if (matcher.prefilters !== undefined) {
						if (!hasAny(contents, matcher.prefilters)) continue;
					} else if (matcher.hasMatch !== undefined) {
						if (!matcher.hasMatch(contents)) continue;
					}
					if (binary !== "nulIsText" && contents.indexOf(0) !== -1) {
						if (binary === "skip") continue; // (Binary.)
						nulsToLineBreaks(contents);
					}
					const beforeCount = matches.length;
					const budget = settings.limit - beforeCount;
					const rest = matcher.search(
						contents,
						files[index]!,
						budget,
						settings.keepChars,
						matches,
						1,
						turns.deadline,
						slow,
					);
					if (rest) await turns.finish(rest);
					if (contextCount > 0 && contextLines !== undefined && matches.length > beforeCount) {
						contextLines.set(
							files[index]!,
							extractContextFromBuffer(contents, matches, beforeCount, contextCount, settings.keepChars),
						);
					}
				}
			} finally {
				releaseBufferedBytes(trackedBytes);
			}
			if (matches.length >= settings.limit) return { limitReached: true, next: index + 1 };
		}
		return { limitReached: false, next: files.length };
	} finally {
		activeSearchFilesCount--;
		finished = true;
		if (wakeReaders) {
			const pending = wakeReaders;
			wakeReaders = undefined;
			for (let w = 0; w < pending.length; w++) pending[w]!();
		}
	}
}

// --- search workers -----------------------------------------------------------------------------------------------------

/** A part of a grep's files for a search worker (search-pool.ts): searched as `searchFiles` searches them in-process. */
export interface ChunkRequest {
	job: number;
	chunk: number;
	files: string[];
	pattern: GrepPattern;
	/** The most matches wanted from these files: the grep's limit, less what the files before them are known to have. */
	limit: number;
	keepChars: number;
	context?: number;
	slowLines: "stop" | "skip";
	wholeFileBytes?: number;
	pieceBytes?: number;
}

/**
 * What a search worker found in a chunk, in the order of its files: its matches, and the lines the expression could take too
 * long on, each with the number of matches found before it (at a slow line with `slowLines: "stop"` it ends).
 */
export interface ChunkResult {
	job: number;
	chunk: number;
	matches: NativeGrepMatch[];
	slowLines: Array<NativeGrepLine & { after: number }>;
	/** Pre-extracted context lines for matched whole files in this chunk. */
	contextLines?: Array<[string, Array<[number, string]>]>;
	/** The error the search of the chunk ended with: its other results are not to be used. */
	error?: string;
}

/** The matcher and the way of reading of the last job a search worker had: a job's chunks share them. */
let lastJob: { job: number; matcher: Matcher; reads: AdaptiveReads } | undefined;

/**
 * A search worker's search of a chunk (search-worker.ts), reading its files as `reading` says (default: the job's
 * `AdaptiveReads`); `cancelled` ends it early, with what it found so far.
 */
export async function searchChunk(
	request: ChunkRequest,
	cancelled: () => boolean,
	reading?: "async",
): Promise<ChunkResult> {
	const result: ChunkResult = { job: request.job, chunk: request.chunk, matches: [], slowLines: [] };
	const slow: SlowLine = (filePath, lineNumber) => {
		result.slowLines.push({ filePath, lineNumber, after: result.matches.length });
		if (request.slowLines !== "skip") throw new StopAtSlowLine();
	};
	const chunkContext = request.context && request.context > 0 ? new Map<string, Map<number, string>>() : undefined;
	try {
		if (lastJob?.job !== request.job) {
			const reads = { synchronous: true, reads: 0, time: 0 };
			lastJob = { job: request.job, matcher: createMatcher(request.pattern), reads };
		}
		const reads = reading ?? lastJob.reads;
		await searchFiles(
			request.files,
			lastJob.matcher,
			result.matches,
			slow,
			"skip",
			request,
			reads,
			cancelled,
			Number.POSITIVE_INFINITY,
			chunkContext,
		);
		if (chunkContext !== undefined && chunkContext.size > 0) {
			const serialized: Array<[string, Array<[number, string]>]> = [];
			for (const [filePath, map] of chunkContext) {
				serialized.push([filePath, [...map.entries()]]);
			}
			result.contextLines = serialized;
		}
	} catch (error) {
		if (!(error instanceof StopAtSlowLine)) result.error = error instanceof Error ? error.message : String(error);
	}
	return result;
}

/**
 * `searchFiles` for a part of a walk, on the search workers: the same matches, limit and slow lines, the chunks' results taken
 * in their order (search-pool.ts). Whether the limit stopped the search.
 */
async function searchInWorkers(
	pool: SearchPool,
	files: string[],
	matches: NativeGrepMatch[],
	slow: SlowLine,
	options: NativeGrepOptions,
	contextLines?: Map<string, Map<number, string>>,
): Promise<boolean> {
	const template = {
		pattern: { pattern: options.pattern, ignoreCase: options.ignoreCase, literal: options.literal },
		keepChars: options.keepChars,
		context: options.context,
		slowLines: options.slowLines ?? "stop",
		wholeFileBytes: options.wholeFileBytes,
		pieceBytes: options.pieceBytes,
	};
	const inProcess = (request: ChunkRequest) => searchChunk(request, () => false, "async");
	for await (const result of pool.search(
		files,
		template,
		() => options.limit - matches.length,
		inProcess,
		options.signal,
	)) {
		if (contextLines !== undefined && result.contextLines !== undefined) {
			for (let c = 0; c < result.contextLines.length; c++) {
				const entry = result.contextLines[c]!;
				contextLines.set(entry[0], new Map(entry[1]));
			}
		}
		let taken = 0;
		// Matches up to `until` of the chunk's; whether that reached the limit.
		const take = (until: number) => {
			for (; taken < until; taken++) {
				matches.push(result.matches[taken]!);
				if (matches.length >= options.limit) return true;
			}
			return false;
		};
		for (const line of result.slowLines) {
			if (take(line.after)) return true;
			slow(line.filePath, line.lineNumber);
		}
		if (take(result.matches.length)) return true;
	}
	return false;
}
