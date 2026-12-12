// The texts every match of an expression contains one of (regex-literals.ts): what they are for the forms agents search
// with, and that a line without any of them never has a match (random expressions over random lines).
import { describe, expect, test } from "vitest";
import { requiredLiterals } from "../src/core/tools/regex-literals.ts";

describe("requiredLiterals", () => {
	test("alternations of names, as agents search for them", () => {
		// ("isProjectTrusted" has "ProjectTrusted", not "projectTrusted".)
		expect(requiredLiterals("loadMcpConfig|projectTrusted|isProjectTrusted", false)).toEqual([
			"loadMcpConfig",
			"projectTrusted",
			"isProjectTrusted",
		]);
		expect(requiredLiterals("Trusted|isProjectTrusted", false)).toEqual(["Trusted"]);
		expect(requiredLiterals("class Foo|enum class Foo|interface Foo", false)).toEqual(["class Foo", "interface Foo"]);
		expect(requiredLiterals('resync\\(\\)|\\.resync|getMessages|request\\("get_messages', false)).toEqual([
			"resync()",
			".resync",
			"getMessages",
			'request("get_messages',
		]);
		expect(requiredLiterals("TODO|FIXME|XXX", false)).toEqual(["TODO", "FIXME", "XXX"]);
	});

	test("a group's strings joined with the text around it", () => {
		expect(requiredLiterals("get(Foo|Bar)Baz", false)).toEqual(["getFooBaz", "getBarBaz"]);
		expect(requiredLiterals("^export (async )?function \\w+", false)).toEqual([
			"export function ",
			"export async function ",
		]);
		expect(requiredLiterals("(foo|bar)\\w+bazz", false)).toEqual(["bazz"]);
		expect(requiredLiterals("(foo|bar)\\w+", false)).toEqual(["foo", "bar"]);
		expect(requiredLiterals("(ab){2}c", false)).toEqual(["ababc"]);
		expect(requiredLiterals("x(abc)+y", false)).toEqual(["xabc"]);
		expect(requiredLiterals("xy(abc)+yz", false)).toEqual(["xyabc"]);
		expect(requiredLiterals("a(bc)+", false)).toEqual(["abc"]);
	});

	test("the best part of a sequence: long texts, then few", () => {
		expect(requiredLiterals("\\bcreate\\w+Tool\\(", false)).toEqual(["create"]);
		expect(requiredLiterals("ab.verylongname", false)).toEqual(["verylongname"]);
		expect(requiredLiterals("(alpha|beta)\\s+gamma", false)).toEqual(["gamma"]);
	});

	test("none when a match may have no text of three characters", () => {
		expect(requiredLiterals("foo|\\w+", false)).toBeUndefined();
		expect(requiredLiterals("ab|cd", false)).toBeUndefined();
		expect(requiredLiterals("foo|", false)).toBeUndefined();
		expect(requiredLiterals("(foo)?", false)).toBeUndefined();
		expect(requiredLiterals("(foo)*bar?", false)).toBeUndefined();
		expect(requiredLiterals("[abc]+", false)).toBeUndefined();
		expect(requiredLiterals("(?i)foo", false)).toBeUndefined();
		expect(requiredLiterals(Array.from({ length: 20 }, (_, k) => `name${k}x`).join("|"), false)).toBeUndefined();
	});

	test("case-insensitive: in lower case, and only ASCII", () => {
		expect(requiredLiterals("Deprecated|TODO", true)).toEqual(["deprecated", "todo"]);
		expect(requiredLiterals("straße", true)).toBeUndefined();
		expect(requiredLiterals("straße", false)).toEqual(["straße"]);
	});

	test("none with a character a byte search would not find as it is", () => {
		expect(requiredLiterals("abc\\x00def", false)).toBeUndefined();
		expect(requiredLiterals("abc\\ud83d", false)).toBeUndefined();
		expect(requiredLiterals("abc\\uFFFD", false)).toBeUndefined();
	});
});

describe("a line without any of the texts has no match", () => {
	// A small alphabet, so that random lines often have the texts and the expressions' matches.
	const atoms = ["a", "b", "c", "ab", "abc", "ba", ".", "\\w", "[ab]", "\\b", "^", "$", "(?=a)", "(?!b)"];
	const random = (seed: number) => () => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed / 0x80000000;
	};
	const pick = <T>(next: () => number, items: readonly T[]) => items[Math.floor(next() * items.length)];
	const expression = (next: () => number, depth: number): string => {
		const alternatives: string[] = [];
		const count = 1 + Math.floor(next() * 3);
		for (let k = 0; k < count; k++) {
			let sequence = "";
			const length = 1 + Math.floor(next() * 5);
			for (let j = 0; j < length; j++) {
				let atom = depth > 0 && next() < 0.25 ? `(${expression(next, depth - 1)})` : pick(next, atoms);
				if (!/^[\^$]|^\\b|^\(\?[=!]/.test(atom)) atom += pick(next, ["", "", "", "?", "*", "+", "{2}", "{1,3}"]);
				sequence += atom;
			}
			alternatives.push(sequence);
		}
		return alternatives.join("|");
	};

	test("random expressions over random lines", () => {
		const next = random(142);
		let checked = 0;
		for (let n = 0; n < 6000; n++) {
			const source = expression(next, 2);
			const ignoreCase = next() < 0.3;
			const literals = requiredLiterals(source, ignoreCase);
			if (!literals) continue;
			const regex = new RegExp(source, ignoreCase ? "i" : "");
			for (let k = 0; k < 40; k++) {
				let line = "";
				const length = Math.floor(next() * 8);
				for (let j = 0; j < length; j++)
					line += pick(next, ["a", "b", "c", "ab", "abc", "ba", "A", "AB", " ", "x"]);
				const subject = ignoreCase ? line.toLowerCase() : line;
				if (regex.test(line)) {
					checked++;
					expect(
						literals.some((literal) => subject.includes(literal)),
						`${source} on ${JSON.stringify(line)}`,
					).toBe(true);
				}
			}
		}
		expect(checked).toBeGreaterThan(1000);
	});
});
