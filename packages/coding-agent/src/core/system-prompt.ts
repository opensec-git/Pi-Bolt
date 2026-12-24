/**
 * System prompt construction and project context loading
 */

import { getSystemMessageText } from "@earendil-works/pi-ai";
import { getDocsPath, getExamplesPath, getReadmePath } from "../config.ts";
import { PIBOLT } from "../pi-bolt.ts";
import { formatSkillsForPrompt, type Skill } from "./skills.ts";

export interface BuildSystemPromptOptions {
	/** Custom system prompt (replaces the default prefix). */
	customPrompt?: string;
	/** Exact full prompt replacement set by a before_agent_start handler. */
	forceSystemPrompt?: string;
	/** Tools to include in prompt. Default: [read, bash, edit, write]. */
	selectedTools?: string[];
	/**
	 * Selected tools whose declarations requests leave out (`prepareLoadout` hidden declarations).
	 * They are reachable only through another tool, so the tool list and rules leave them out too.
	 */
	hiddenTools?: string[];
	/** Optional one-line tool snippets keyed by tool name. */
	toolSnippets?: Record<string, string>;
	/** Guideline bullets contributed by each tool, keyed by tool name. */
	toolGuidelines?: Record<string, string[]>;
	/** Additional guideline bullets appended to the default system prompt rules. */
	promptGuidelines?: string[];
	/** Text appended from user configuration before project context, skills, and cwd. */
	appendSystemPrompt?: string;
	/** Additional XML-wrapped prompt sections keyed by tag name. */
	sections?: Record<string, string>;
	/**
	 * Model the prompt is sent to, rendered as the `model` section. Agent sessions set it from the
	 * request's model, so it follows model switches.
	 */
	model?: SystemPromptModel;
	/** Working directory. */
	cwd: string;
	/** Pre-loaded context files. */
	contextFiles?: Array<{ path: string; content: string }>;
	/** Pre-loaded skills. */
	skills?: Skill[];
}

/** Identity of the model a system prompt is sent to. */
export interface SystemPromptModel {
	id: string;
	name: string;
	provider: string;
}

export type NormalizedBuildSystemPromptOptions = BuildSystemPromptOptions & {
	selectedTools: string[];
	hiddenTools: string[];
	toolSnippets: Record<string, string>;
	toolGuidelines: Record<string, string[]>;
	promptGuidelines: string[];
	appendSystemPrompt: string;
	sections: Record<string, string>;
	contextFiles: Array<{ path: string; content: string }>;
	skills: Skill[];
};

/**
 * Ordered system prompt sections, keyed by name. `preamble` is untagged text; every other
 * section is wrapped in a tag of the same name so the model can match later updates to it.
 * These become `SystemMessage.sections` in the transcript.
 */
export type SystemPromptSections = Record<string, string>;

const SYSTEM_PROMPT_SECTION_NAME = /^[a-z][a-z0-9_-]*$/;
/** Normalize prompt input into the mutable, collection-complete shape exposed to extensions. */
export function normalizeBuildSystemPromptOptions(input: BuildSystemPromptOptions): NormalizedBuildSystemPromptOptions {
	return {
		customPrompt: input.customPrompt,
		forceSystemPrompt: input.forceSystemPrompt,
		selectedTools: [...(input.selectedTools ?? ["read", "bash", "edit", "write"])],
		hiddenTools: [...(input.hiddenTools ?? [])],
		toolSnippets: { ...(input.toolSnippets ?? {}) },
		toolGuidelines: Object.fromEntries(
			Object.entries(input.toolGuidelines ?? {}).map(([name, guidelines]) => [name, [...guidelines]]),
		),
		promptGuidelines: [...(input.promptGuidelines ?? [])],
		appendSystemPrompt: input.appendSystemPrompt ?? "",
		sections: { ...(input.sections ?? {}) },
		model: input.model ? { ...input.model } : undefined,
		cwd: input.cwd,
		contextFiles: (input.contextFiles ?? []).map((file) => ({ ...file })),
		skills: (input.skills ?? []).map((skill) => ({ ...skill })),
	};
}

function renderProjectContext(contextFiles: Array<{ path: string; content: string }>): string {
	return [
		"Project-specific instructions and guidelines:",
		...contextFiles.map(
			({ path, content }) => `<project_instructions path="${path}">\n${content}\n</project_instructions>`,
		),
	].join("\n\n");
}

function buildRules(
	selectedTools: string[],
	toolGuidelines: Record<string, string[]>,
	promptGuidelines: string[],
): string {
	const rules: string[] = [];
	const seen = new Set<string>();
	const addRule = (rule: string): void => {
		const normalized = rule.trim();
		if (!normalized || seen.has(normalized)) return;
		seen.add(normalized);
		rules.push(normalized);
	};

	const hasBash = selectedTools.includes("bash");
	const hasPowerShell = selectedTools.includes("powershell");
	// (ffgrep and fffind: FFF's, which Pi-Bolt's defaults leave grep and find out for, settings-manager.ts.)
	const hasGrep = selectedTools.includes("grep") || selectedTools.includes("ffgrep");
	const hasFind = selectedTools.includes("find") || selectedTools.includes("fffind");
	const hasLs = selectedTools.includes("ls");

	if ((hasBash || hasPowerShell) && !hasGrep && !hasFind && !hasLs) {
		if (hasBash && hasPowerShell) {
			addRule("Use bash or PowerShell for file operations like listing, searching, and finding files");
		} else if (hasPowerShell) {
			addRule("Use PowerShell for file operations like listing, searching, and finding files");
		} else {
			addRule("Use bash for file operations like ls, rg, find");
		}
	}

	for (const name of selectedTools) {
		// (Own names only: a tool can be named like a property every object inherits, such as toString.)
		if (Object.hasOwn(toolGuidelines, name)) for (const rule of toolGuidelines[name]) addRule(rule);
	}
	for (const rule of promptGuidelines) addRule(rule);
	addRule("Be concise in your responses");
	addRule("Show file paths clearly when working with files");
	return rules.map((rule) => `- ${rule}`).join("\n");
}

function renderModel({ id, name, provider }: SystemPromptModel): string {
	const details = name === id ? `provider: ${provider}` : `id: ${id}, provider: ${provider}`;
	return `You are powered by the model ${name} (${details}).`;
}

/** The inputs `buildSystemPromptSections` read for its last result, copied, with the defaults applied. */
interface SectionsInput {
	customPrompt: string | undefined;
	selectedTools: string[];
	hiddenTools: string[];
	toolSnippets: Record<string, string>;
	toolGuidelines: Record<string, string[]>;
	promptGuidelines: string[];
	appendSystemPrompt: string;
	sections: Record<string, string>;
	model: SystemPromptModel | undefined;
	cwd: string;
	contextFiles: Array<{ path: string; content: string }>;
	/** Only the fields `formatSkillsForPrompt` reads. */
	skills: Array<Pick<Skill, "name" | "description" | "filePath" | "disableModelInvocation">>;
}

const DEFAULT_SELECTED_TOOLS = ["read", "bash", "edit", "write"];

interface SectionsCacheEntry {
	input: SectionsInput;
	sections: SystemPromptSections;
}

const MAX_SECTIONS_CACHE = 128;
const sectionsCache = new Map<string, SectionsCacheEntry>();

function sectionsFastKey(input: BuildSystemPromptOptions): string {
	const tools = input.selectedTools ?? DEFAULT_SELECTED_TOOLS;
	return `${input.cwd ?? ""}\u0000${input.customPrompt ?? ""}\u0000${input.model?.id ?? ""}\u0000${tools.length}\u0000${input.skills?.length ?? 0}`;
}

function sameArray<T>(left: readonly T[], right: readonly T[]): boolean {
	if (left.length !== right.length) return false;
	for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
	return true;
}

/** Same keys in the same order, each value equal by `same`. */
function sameRecord<T>(left: Record<string, T>, right: Record<string, T>, same: (a: T, b: T) => boolean): boolean {
	const leftKeys = Object.keys(left);
	const rightKeys = Object.keys(right);
	if (!sameArray(leftKeys, rightKeys)) return false;
	for (const key of leftKeys) if (!same(left[key], right[key])) return false;
	return true;
}

const sameValue = <T>(a: T, b: T): boolean => a === b;

function sameModel(left: SystemPromptModel | undefined, right: SystemPromptModel | undefined): boolean {
	if (left === undefined || right === undefined) return left === right;
	return left.id === right.id && left.name === right.name && left.provider === right.provider;
}

function sameSectionsInput(last: SectionsInput, input: BuildSystemPromptOptions): boolean {
	if (
		last.customPrompt !== input.customPrompt ||
		last.cwd !== input.cwd ||
		last.appendSystemPrompt !== (input.appendSystemPrompt ?? "") ||
		!sameArray(last.selectedTools, input.selectedTools ?? DEFAULT_SELECTED_TOOLS) ||
		!sameArray(last.hiddenTools, input.hiddenTools ?? []) ||
		!sameArray(last.promptGuidelines, input.promptGuidelines ?? []) ||
		!sameRecord(last.toolSnippets, input.toolSnippets ?? {}, sameValue) ||
		!sameRecord(last.toolGuidelines, input.toolGuidelines ?? {}, sameArray) ||
		!sameRecord(last.sections, input.sections ?? {}, sameValue) ||
		!sameModel(last.model, input.model)
	) {
		return false;
	}
	const contextFiles = input.contextFiles ?? [];
	if (last.contextFiles.length !== contextFiles.length) return false;
	for (let i = 0; i < contextFiles.length; i++) {
		const file = contextFiles[i];
		const lastFile = last.contextFiles[i];
		if (lastFile.path !== file.path || lastFile.content !== file.content) return false;
	}
	const skills = input.skills ?? [];
	if (last.skills.length !== skills.length) return false;
	for (let i = 0; i < skills.length; i++) {
		const skill = skills[i];
		const lastSkill = last.skills[i];
		if (
			lastSkill.name !== skill.name ||
			lastSkill.description !== skill.description ||
			lastSkill.filePath !== skill.filePath ||
			lastSkill.disableModelInvocation !== skill.disableModelInvocation
		) {
			return false;
		}
	}
	return true;
}

/**
 * Build the ordered, independently replaceable sections of the structured system prompt. The prompt is built again
 * before every model request, almost always from the same inputs: the last result is reused while they are equal
 * (compared by value), which also keeps the section strings the same objects, so comparing them with the replayed
 * transcript is cheap.
 */
export function buildSystemPromptSections(input: BuildSystemPromptOptions): SystemPromptSections {
	const fastKey = sectionsFastKey(input);
	const cached = sectionsCache.get(fastKey);
	if (cached !== undefined && sameSectionsInput(cached.input, input)) {
		sectionsCache.delete(fastKey);
		sectionsCache.set(fastKey, cached);
		return { ...cached.sections };
	}
	const options = normalizeBuildSystemPromptOptions(input);
	const sections = buildSystemPromptSectionsUncached(options);
	const entry: SectionsCacheEntry = {
		input: {
			customPrompt: options.customPrompt,
			selectedTools: options.selectedTools,
			hiddenTools: options.hiddenTools,
			toolSnippets: options.toolSnippets,
			toolGuidelines: options.toolGuidelines,
			promptGuidelines: options.promptGuidelines,
			appendSystemPrompt: options.appendSystemPrompt,
			sections: options.sections,
			model: options.model,
			cwd: options.cwd,
			contextFiles: options.contextFiles,
			skills: options.skills.map(({ name, description, filePath, disableModelInvocation }) => ({
				name,
				description,
				filePath,
				disableModelInvocation,
			})),
		},
		sections,
	};
	if (sectionsCache.has(fastKey)) {
		sectionsCache.delete(fastKey);
	} else if (sectionsCache.size >= MAX_SECTIONS_CACHE) {
		const oldest = sectionsCache.keys().next().value;
		if (oldest !== undefined) sectionsCache.delete(oldest);
	}
	sectionsCache.set(fastKey, entry);
	return { ...sections };
}

function buildSystemPromptSectionsUncached(
	options: ReturnType<typeof normalizeBuildSystemPromptOptions>,
): SystemPromptSections {
	const {
		customPrompt,
		selectedTools,
		hiddenTools,
		toolSnippets,
		toolGuidelines,
		promptGuidelines,
		appendSystemPrompt,
		sections: customSections,
		model,
		cwd,
		contextFiles,
		skills,
	} = options;

	for (const name of Object.keys(customSections)) {
		if (!SYSTEM_PROMPT_SECTION_NAME.test(name) || name === "preamble") {
			throw new Error(`Invalid system prompt section name: ${name}`);
		}
	}

	const declaredTools = selectedTools.filter((name) => !hiddenTools.includes(name));
	const promptSections: Record<string, string> = {};
	if (customPrompt) {
		promptSections.preamble = customPrompt;
	} else {
		promptSections.preamble = PIBOLT
			? "You are a coding assistant running inside Pi-Bolt, a build of pi (a coding agent harness) compiled ahead of time. Help users inspect files, run commands, and modify code."
			: "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.";
		const visibleTools = declaredTools.filter((name) => Object.hasOwn(toolSnippets, name) && !!toolSnippets[name]);
		const tools =
			visibleTools.length > 0 ? visibleTools.map((name) => `- ${name}: ${toolSnippets[name]}`).join("\n") : "(none)";
		promptSections.tools = `${tools}\n\nAdditional tools may be available.`;
		promptSections.rules = buildRules(declaredTools, toolGuidelines, promptGuidelines);
		promptSections.docs = `Pi documentation (read only when the user asks about the harness itself, its SDK, extensions, themes, skills, or TUI):
- Main documentation: ${getReadmePath()}
- Additional docs: ${getDocsPath()}
- Examples: ${getExamplesPath()} (extensions, custom tools, SDK)
- When reading pi docs or examples, resolve docs/... under Additional docs and examples/... under Examples, not the current working directory
- When asked about: extensions (docs/extensions.md, examples/extensions/), themes (docs/themes.md), skills (docs/skills.md), prompt templates (docs/prompt-templates.md), TUI components (docs/tui.md), keybindings (docs/keybindings.md), SDK integrations (docs/sdk.md), custom providers (docs/custom-provider.md), adding models (docs/models.md), packages (docs/packages.md), environment variables (docs/environment-variables.md), MCP servers (docs/mcp.md), codemode scripts and non-LLM models such as classifiers and image models (docs/codemode.md)
- Before implementing harness changes, read the relevant docs and examples in full, following related cross-references.${
			PIBOLT
				? "\n- This is Pi-Bolt: its command is `pi-bolt`, and it is updated with `pi-bolt update` (https://github.com/opensec-git/Pi-Bolt). The install and update commands in pi's README install pi itself, not Pi-Bolt: do not suggest them."
				: ""
		}`;
	}

	if (appendSystemPrompt) promptSections.addendum = appendSystemPrompt;
	if (contextFiles.length > 0) promptSections.project_context = renderProjectContext(contextFiles);
	// A hidden reader is still reachable through another tool, so skills stay but the hint names no tool.
	const readers = ["read", "bash"] as const;
	const skillFileReadTool =
		readers.find((tool) => declaredTools.includes(tool)) ??
		(readers.some((tool) => selectedTools.includes(tool)) ? "indirect" : undefined);
	if (skillFileReadTool && skills.length > 0) {
		const skillsPrompt = formatSkillsForPrompt(skills, skillFileReadTool).trim();
		if (skillsPrompt) promptSections.skills = skillsPrompt;
	}
	// Some models (Qwen4) reason far less on agent turns when the prompt does not name them.
	if (model) promptSections.model = renderModel(model);
	promptSections.cwd = cwd.replace(/\\/g, "/");
	for (const [name, content] of Object.entries(customSections)) {
		if (content) promptSections[name] = content;
	}

	const sections: SystemPromptSections = { preamble: promptSections.preamble };
	for (const [name, content] of Object.entries(promptSections)) {
		if (name !== "preamble") sections[name] = `<${name}>\n${content}\n</${name}>`;
	}
	return sections;
}

/**
 * The complete prompt state for `input`. A forced prompt is opaque and lives in `content`
 * with no sections; otherwise `content` is empty and the structured sections carry the prompt.
 */
export function buildSystemPromptState(input: BuildSystemPromptOptions): {
	content: string;
	sections?: SystemPromptSections;
} {
	if (input.forceSystemPrompt !== undefined) return { content: input.forceSystemPrompt };
	return { content: "", sections: buildSystemPromptSections(input) };
}

const renderedSectionsTextCache = new WeakMap<SystemPromptSections, string>();

/** Build the system prompt text, rendered exactly as the transcript's system message replays it. */
export function buildSystemPrompt(input: BuildSystemPromptOptions): string {
	const state = buildSystemPromptState(input);
	if (!state.sections) return state.content;
	const cached = renderedSectionsTextCache.get(state.sections);
	if (cached !== undefined) return cached;
	const text = getSystemMessageText({ role: "system", ...state, timestamp: 0 });
	renderedSectionsTextCache.set(state.sections, text);
	return text;
}

/**
 * Diff the sections the model currently has (replayed from the transcript, so never null)
 * against the desired ones. Returns a `SystemMessage.sections` patch, or undefined when
 * nothing changed.
 */
export function diffSystemPromptSections(
	previous: Record<string, string | null>,
	current: SystemPromptSections,
): Record<string, string | null> | undefined {
	const patch: Record<string, string | null> = {};
	for (const [name, text] of Object.entries(current)) {
		if (previous[name] !== text) patch[name] = text;
	}
	for (const name of Object.keys(previous)) {
		if (current[name] === undefined) patch[name] = null;
	}
	return Object.keys(patch).length > 0 ? patch : undefined;
}
