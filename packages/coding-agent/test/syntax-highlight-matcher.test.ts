// vitest: isolated (relies on which grammars are registered)
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import hljs from "highlight.js/lib/core.js";
import { expect, it } from "vitest";
import { EAGER_LANGUAGE_ALIASES, highlight } from "../src/utils/syntax-highlight.ts";

const CORPUS = join(import.meta.dirname, "fixtures", "highlight-corpus");

interface Union {
	lastIndex: number;
	exec(text: string): (RegExpExecArray & { rule?: { begin?: unknown }; type?: string; position?: number }) | null;
}

interface Mode {
	matcher?: { rules: unknown[]; getMatcher(first: number): Union };
	contains?: Mode[];
	starts?: Mode | null;
}

/** The modes of a compiled grammar, in the order they are found. */
function modesOf(grammar: object | undefined): Mode[] {
	const modes = new Set<Mode>();
	const pending: Mode[] = [grammar as Mode];
	while (pending.length > 0) {
		const mode = pending.pop()!;
		if (modes.has(mode)) continue;
		modes.add(mode);
		pending.push(...(mode.contains ?? []));
		if (mode.starts) pending.push(mode.starts);
	}
	return [...modes];
}

function matchesOf(union: Union, text: string): unknown[] {
	const found: unknown[] = [];
	union.lastIndex = 0;
	while (found.length < 150) {
		const match = union.exec(text);
		if (match === null) break;
		const { rule, type, position, index } = match;
		found.push({ keys: Object.keys(match), groups: [...match], type, position, index, begin: String(rule?.begin) });
		union.lastIndex = index + Math.max(1, match[0].length);
	}
	return found;
}

it("finds the matches highlight.js finds, in every mode of the common grammars", () => {
	const texts = readdirSync(CORPUS).map((file) => readFileSync(join(CORPUS, file), "utf8").slice(0, 150));
	const mixed = texts.join("\n");
	let compared = 0;
	for (const language of Object.keys(EAGER_LANGUAGE_ALIASES)) {
		highlight("a", { language });
		// The same grammar compiled by highlight.js alone: not used through highlight(), its matcher is highlight.js's own.
		const definition = (
			hljs.getLanguage(language) as unknown as { rawDefinition: Parameters<typeof hljs.registerLanguage>[1] }
		).rawDefinition;
		hljs.registerLanguage("reference", definition);
		hljs.highlight("a", { language: "reference" });
		const ours = modesOf(hljs.getLanguage(language));
		const theirs = modesOf(hljs.getLanguage("reference"));
		expect(ours.length).toBe(theirs.length);
		for (let i = 0; i < ours.length; i++) {
			if (ours[i]!.matcher === undefined || ours[i]!.matcher!.rules.length === 0) continue;
			const mine = ours[i]!.matcher!.getMatcher(0);
			const reference = theirs[i]!.matcher!.getMatcher(0);
			// (Some modes are compiled once, by the first grammar that has them, and are the same object in all.)
			if (i > 0 && mine.exec === reference.exec) continue;
			if (i === 0) expect([mine.exec.name, reference.exec.name], language).toEqual(["execRuleUnion", "exec"]);
			const found = matchesOf(mine, mixed);
			expect(found, `${language}, mode ${i}`).toEqual(matchesOf(reference, mixed));
			compared += found.length;
		}
	}
	expect(compared).toBeGreaterThan(20_000);
}, 30_000);
