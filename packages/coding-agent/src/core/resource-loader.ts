import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { detectCapabilities, getTerminalColorMode, type TerminalColorMode } from "@earendil-works/pi-tui";
import { COMMAND_NAME, CONFIG_DIR_NAME } from "../config.ts";
import { loadThemeFromPath, type Theme } from "../modes/interactive/theme/theme.ts";
import { chalk } from "../utils/lazy-packages.ts";
import type { ResourceDiagnostic } from "./diagnostics.ts";

export type { ResourceCollision, ResourceDiagnostic } from "./diagnostics.ts";

import { PIBOLT } from "../pi-bolt.ts";
import {
	canonicalizePath,
	createParentLookup,
	isLocalPath,
	isPathWithin,
	pathsEqual,
	readDirentsByName,
	resolvePath,
} from "../utils/paths.ts";
import { stripBom } from "../utils/text.ts";
import { createEventBus, type EventBus } from "./event-bus.ts";
import {
	clearExtensionCache,
	createExtensionRuntime,
	loadExtensionFromFactory,
	loadExtensionsCached,
	withdrawExtension,
} from "./extensions/loader.ts";
import type {
	Extension,
	ExtensionFactory,
	ExtensionRuntime,
	InlineExtension,
	LoadExtensionsResult,
} from "./extensions/types.ts";
import { findGitPaths } from "./footer-data-provider.ts";
import {
	DefaultPackageManager,
	type PackageCommandOutput,
	type PackageInstallFailure,
	type PathMetadata,
	type ProgressCallback,
	type ResolvedResource,
} from "./package-manager.ts";
import {
	listPromptTemplates,
	loadPromptTemplateFiles,
	type PromptTemplate,
	type PromptTemplateFile,
	type PromptTemplateListing,
} from "./prompt-templates.ts";
import { ResourcePathKeys } from "./resource-path-keys.ts";
import { SettingsManager } from "./settings-manager.ts";
import type { Skill } from "./skills.ts";
import { loadSkills } from "./skills.ts";
import {
	BUILTIN_PATH_PREFIX,
	createSourceInfo,
	getResourcePathKey,
	getSyntheticPathSource,
	isSyntheticPath,
	type SourceInfo,
} from "./source-info.ts";
import { resetTimings } from "./timings.ts";

// Pi-Bolt shares Pi's agent directory, so a package installed for one runtime is loaded by the other too.
const TOOL_CONFLICT_HINT =
	". Two packages provide this tool: exclude one with pi-bolt remove --pi-bolt <source>" +
	" (add --local for a project package; https://github.com/opensec-git/Pi-Bolt#pi-and-pi-bolt-side-by-side)";

export interface ResourceExtensionPaths {
	skillPaths?: Array<{ path: string; metadata: PathMetadata }>;
	promptPaths?: Array<{ path: string; metadata: PathMetadata }>;
	themePaths?: Array<{ path: string; metadata: PathMetadata }>;
}

export interface ResourceLoaderReloadOptions {
	resolveProjectTrust?: (input: { extensionsResult: LoadExtensionsResult }) => Promise<boolean>;
}

const HOST_PROVIDED_EXTENSION_PACKAGES = new Set([
	"@earendil-works/pi-agent-core",
	"@earendil-works/pi-ai",
	"@earendil-works/pi-coding-agent",
	"@earendil-works/pi-tui",
	"@mariozechner/pi-agent-core",
	"@mariozechner/pi-ai",
	"@mariozechner/pi-coding-agent",
	"@mariozechner/pi-tui",
	"@sinclair/typebox",
	"typebox",
]);

const extensionPackageWarningCache = new Map<
	string,
	{ mtimeMs: number; ctimeMs: number; size: number; ino: number; warning: string | null }
>();

export function clearResourceCaches(): void {
	extensionPackageWarningCache.clear();
	contextDirCache.clear();
	contextDirCacheChars = 0;
}

/**
 * Fails when the package.json of an extension package cannot be parsed. With `running`, for the reload of a session whose
 * extensions have already ended, that is a warning as well, or the session would be left without any.
 */
function collectExtensionPackageWarnings(
	extensionPaths: string[],
	metadataByPath: Map<string, PathMetadata>,
	running: boolean,
): Array<{ path: string; warning: string }> {
	const warnings: Array<{ path: string; warning: string }> = [];
	const packageRoots = new Set(
		extensionPaths
			.map((extensionPath) => metadataByPath.get(extensionPath)?.packageRoot)
			.filter((packageRoot): packageRoot is string => packageRoot !== undefined),
	);
	for (const packageRoot of packageRoots) {
		const packageJsonPath = join(packageRoot, "package.json");
		let stats: ReturnType<typeof statSync>;
		try {
			stats = statSync(packageJsonPath);
		} catch {
			continue;
		}
		const cached = extensionPackageWarningCache.get(packageJsonPath);
		if (
			cached &&
			cached.mtimeMs === Number(stats.mtimeMs) &&
			cached.ctimeMs === Number(stats.ctimeMs) &&
			cached.size === Number(stats.size) &&
			cached.ino === Number(stats.ino)
		) {
			if (cached.warning !== null) warnings.push({ path: packageJsonPath, warning: cached.warning });
			continue;
		}
		let dependencies: unknown;
		try {
			const manifest: unknown = JSON.parse(stripBom(readFileSync(packageJsonPath, "utf-8")));
			if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
				throw new SyntaxError("Expected package.json to contain an object");
			}
			dependencies = "dependencies" in manifest ? manifest.dependencies : undefined;
		} catch (error) {
			if (!running) throw error;
			const message = error instanceof Error ? error.message : String(error);
			warnings.push({ path: packageJsonPath, warning: `Cannot read the package manifest: ${message}` });
			continue;
		}
		let warning: string | null = null;
		if (typeof dependencies === "object" && dependencies !== null && !Array.isArray(dependencies)) {
			const hostDependencies = Object.keys(dependencies)
				.filter((name) => HOST_PROVIDED_EXTENSION_PACKAGES.has(name))
				.sort();
			if (hostDependencies.length > 0) {
				warning = `Host-provided extension packages must be declared in peerDependencies with a "*" range, not dependencies: ${hostDependencies.join(", ")}. Installed copies can bypass the extension loader and create duplicate runtime modules.`;
			}
		}
		if (extensionPackageWarningCache.size > 256) extensionPackageWarningCache.clear();
		extensionPackageWarningCache.set(packageJsonPath, {
			mtimeMs: Number(stats.mtimeMs),
			ctimeMs: Number(stats.ctimeMs),
			size: Number(stats.size),
			ino: Number(stats.ino),
			warning,
		});
		if (warning !== null) warnings.push({ path: packageJsonPath, warning });
	}
	return warnings;
}

/** Describe a package that was skipped because it could not be installed, including how to drop it. */
function describePackageInstallFailure(failure: PackageInstallFailure): string {
	const hint =
		failure.scope === "temporary"
			? "Check the source and try again."
			: `Run "${COMMAND_NAME} remove ${failure.source}${failure.scope === "project" ? " --local" : ""}" to remove it from settings.json.`;
	return `failed to install (${failure.message}). ${hint}`;
}

/** One-line startup warning for a package that could not be installed. */
export function formatPackageInstallWarning(failure: PackageInstallFailure): string {
	return `Extension package "${failure.source}": ${describePackageInstallFailure(failure)}`;
}

function collectPackageInstallWarnings(
	...failures: Array<PackageInstallFailure[] | undefined>
): Array<{ path: string; warning: string }> {
	return failures.flatMap((entries) =>
		(entries ?? []).map((failure) => ({ path: failure.source, warning: describePackageInstallFailure(failure) })),
	);
}

function mergeExtensionWarnings(
	result: LoadExtensionsResult,
	warnings: Array<{ path: string; warning: string }>,
): void {
	// The two passes can repeat a diagnostic. One extension can also report several distinct issues.
	const all = [...(result.warnings ?? []), ...warnings];
	result.warnings = [...new Map(all.map((item) => [JSON.stringify([item.path, item.warning]), item])).values()];
}

type BuiltinExtension = Exclude<InlineExtension, ExtensionFactory>;

/** Built-in extensions supply the code of `builtin:<name>` extension paths (see `InlineExtension`). */
export function isBuiltinExtension(input: InlineExtension): input is BuiltinExtension {
	return typeof input !== "function" && input.builtin === true;
}

/** Undo the discarded factories' registrations before binding the runner. The first remaining default wins. */
function retainExtensions(
	extensions: Extension[],
	runtime: ExtensionRuntime,
	keep: (extension: Extension) => boolean,
): Extension[] {
	const retained = extensions.filter((extension) => {
		if (keep(extension)) return true;
		withdrawExtension(extension);
		return false;
	});
	if (retained.length !== extensions.length) {
		for (const extension of retained) {
			for (const flag of extension.flags.values()) {
				if (flag.default !== undefined && !runtime.flagValues.has(flag.name)) {
					runtime.flagValues.set(flag.name, flag.default);
				}
			}
		}
	}
	return retained;
}

/**
 * Leave out replaceable extensions (see `InlineExtension`) that share a tool, command, or flag name
 * with another extension. For example, a third-party MCP extension that registers `/mcp` replaces
 * the built-in MCP extension instead of both connecting the same servers.
 */
function omitReplacedExtensions(
	extensions: Extension[],
	runtime: ExtensionRuntime,
	warnings?: Array<{ path: string; warning: string }>,
): Extension[] {
	const names = (extension: Extension) => [
		...[...extension.tools.keys()].map((name) => `tool:${name}`),
		...[...extension.commands.keys()].map((name) => `command:${name}`),
		...[...extension.flags.keys()].map((name) => `flag:${name}`),
	];
	const taken = new Map(
		extensions
			.filter((extension) => !extension.replaceable)
			.flatMap((extension) => names(extension).map((name) => [name, extension] as const)),
	);
	return retainExtensions(extensions, runtime, (extension) => {
		if (!extension.replaceable) return true;
		const replacement = names(extension)
			.map((name) => ({ name, extension: taken.get(name) }))
			.find((value): value is { name: string; extension: Extension } => value.extension !== undefined);
		if (!replacement) return true;
		if (extension.path.startsWith(BUILTIN_PATH_PREFIX)) {
			const builtinName = extension.path.slice(BUILTIN_PATH_PREFIX.length);
			const [kind, rawName] = replacement.name.split(":", 2);
			const registeredName = kind === "command" ? `/${rawName}` : kind === "flag" ? `--${rawName}` : rawName;
			warnings?.push({
				path: extension.path,
				warning: `Extension ${replacement.extension.path} registers ${kind} \`${registeredName}\`, so built-in extension \`${builtinName}\` was not loaded. To use \`${builtinName}\`, run \`${COMMAND_NAME} config\` and make sure it is enabled under Built-in extensions, then disable or remove the existing extension. We recommend only having one or the other loaded at a time.`,
			});
		}
		return false;
	});
}

export interface ResourceLoader {
	getExtensions(): LoadExtensionsResult;
	getSkills(): { skills: Skill[]; diagnostics: ResourceDiagnostic[] };
	getPrompts(): { prompts: PromptTemplate[]; diagnostics: ResourceDiagnostic[] };
	/**
	 * The prompt templates' names, files and sources, for a listing drawn before anything needs their content: getPrompts'
	 * result once it has loaded them (`loaded`), otherwise what loading them is expected to give without reading a file
	 * (it differs only for a file that cannot be read or parsed).
	 */
	getPromptFiles?(): { prompts: PromptTemplateFile[]; diagnostics: ResourceDiagnostic[]; loaded: boolean };
	getThemes(): { themes: Theme[]; diagnostics: ResourceDiagnostic[] };
	getAgentsFiles(): { agentsFiles: Array<{ path: string; content: string }> };
	getSystemPrompt(): string | undefined;
	getSystemPromptSource(): { path: string } | undefined;
	getAppendSystemPrompt(): string[];
	getAppendSystemPromptSources(): Array<{ path: string }>;
	extendResources(paths: ResourceExtensionPaths): void;
	reload(options?: ResourceLoaderReloadOptions): Promise<void>;
}

function resolvePromptInput(input: string | undefined, description: string): string | undefined {
	if (!input) {
		return undefined;
	}

	if (existsSync(input)) {
		try {
			return stripBom(readFileSync(input, "utf-8"));
		} catch (error) {
			console.error(chalk.yellow(`Warning: Could not read ${description} file ${input}: ${error}`));
			return input;
		}
	}

	return input;
}

const CONTEXT_FILE_CANDIDATES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

interface CachedContextDir {
	dirMtimeMs: number;
	dirCtimeMs: number;
	dirIno: number;
	file: {
		path: string;
		content: string;
		mtimeMs: number;
		ctimeMs: number;
		size: number;
		ino: number;
	} | null;
}

const MAX_CONTEXT_DIR_CACHE = 64;
const MAX_CONTEXT_DIR_CACHE_CHARS = 2 * 1024 * 1024;
const CONTEXT_DIR_CACHE_SETTLE_MS = 1000;
const contextDirCache = new Map<string, CachedContextDir>();
let contextDirCacheChars = 0;

function evictContextDirEntry(dir: string): void {
	const existing = contextDirCache.get(dir);
	if (!existing) return;
	if (existing.file) contextDirCacheChars -= existing.file.content.length;
	contextDirCache.delete(dir);
}

function loadContextFileFromDir(dir: string): { path: string; content: string } | null {
	let dirStats: ReturnType<typeof statSync> | undefined;
	try {
		dirStats = statSync(dir, { throwIfNoEntry: false });
	} catch {
		return null;
	}
	if (!dirStats?.isDirectory()) return null;

	const dirMtimeMs = Number(dirStats.mtimeMs);
	const dirCtimeMs = Number(dirStats.ctimeMs);
	const dirIno = Number(dirStats.ino);
	const cached = contextDirCache.get(dir);
	if (
		cached !== undefined &&
		cached.dirMtimeMs === dirMtimeMs &&
		cached.dirCtimeMs === dirCtimeMs &&
		cached.dirIno === dirIno
	) {
		if (cached.file === null) {
			contextDirCache.delete(dir);
			contextDirCache.set(dir, cached);
			return null;
		}
		try {
			const fstats = statSync(cached.file.path, { throwIfNoEntry: false });
			if (
				fstats?.isFile() &&
				Number(fstats.mtimeMs) === cached.file.mtimeMs &&
				Number(fstats.ctimeMs) === cached.file.ctimeMs &&
				Number(fstats.size) === cached.file.size &&
				Number(fstats.ino) === cached.file.ino
			) {
				contextDirCache.delete(dir);
				contextDirCache.set(dir, cached);
				return { path: cached.file.path, content: cached.file.content };
			}
		} catch {
			// Fall through to full scan
		}
	}

	let found: CachedContextDir["file"] = null;
	let hadReadError = false;
	let hadSymlink = false;
	for (const filename of CONTEXT_FILE_CANDIDATES) {
		const filePath = join(dir, filename);
		try {
			const lstats = lstatSync(filePath, { throwIfNoEntry: false });
			if (!lstats) continue;
			if (lstats.isSymbolicLink()) hadSymlink = true;
			const stats = lstats.isSymbolicLink() ? statSync(filePath, { throwIfNoEntry: false }) : lstats;
			if (!stats?.isFile()) {
				continue;
			}
			const content = stripBom(readFileSync(filePath, "utf-8"));
			found = {
				path: filePath,
				content,
				mtimeMs: Number(stats.mtimeMs),
				ctimeMs: Number(stats.ctimeMs),
				size: Number(stats.size),
				ino: Number(stats.ino),
			};
			break;
		} catch (error) {
			hadReadError = true;
			console.error(chalk.yellow(`Warning: Could not read ${filePath}: ${error}`));
		}
	}
	const now = Date.now();
	const canCache =
		!hadReadError &&
		!hadSymlink &&
		now - dirMtimeMs >= CONTEXT_DIR_CACHE_SETTLE_MS &&
		(found === null ||
			(now - found.mtimeMs >= CONTEXT_DIR_CACHE_SETTLE_MS && found.content.length <= MAX_CONTEXT_DIR_CACHE_CHARS));
	if (canCache) {
		evictContextDirEntry(dir);
		const addChars = found ? found.content.length : 0;
		while (
			contextDirCache.size >= MAX_CONTEXT_DIR_CACHE ||
			(contextDirCache.size > 0 && contextDirCacheChars + addChars > MAX_CONTEXT_DIR_CACHE_CHARS)
		) {
			const oldest = contextDirCache.keys().next().value;
			if (oldest === undefined) break;
			evictContextDirEntry(oldest);
		}
		contextDirCache.set(dir, { dirMtimeMs, dirCtimeMs, dirIno, file: found });
		contextDirCacheChars += addChars;
	} else {
		evictContextDirEntry(dir);
	}
	return found ? { path: found.path, content: found.content } : null;
}

/**
 * The main repo's context file that a nested linked worktree's own copy shadows: both
 * occupy the same logical repository scope, so loading both applies that context twice. Returns
 * undefined when nothing is shadowed, leaving normal ancestor inheritance alone.
 *
 * Returned canonicalized (realpath), because `git worktree add` writes the `.git`
 * file's `gitdir:` target in realpath form while cwd may still be symlinked
 * (macOS `/tmp` -> `/private/tmp`).
 */
function findShadowedContextFile(cwd: string): string | undefined {
	const gitPaths = findGitPaths(cwd);
	if (!gitPaths) return undefined;
	// Fast path for an ordinary repo (not a linked worktree): commonGitDir is `<repoDir>/.git`.
	if (dirname(gitPaths.commonGitDir) === gitPaths.repoDir) return undefined;
	const commonGitDir = canonicalizePath(gitPaths.commonGitDir);
	const worktreeRoot = canonicalizePath(gitPaths.repoDir);
	const mainRepoRoot = dirname(commonGitDir);
	// False for an ordinary repo, where the two are the same dir, and for a sibling
	// worktree (`git worktree add ../feat`), whose main repo is not an ancestor.
	if (!isPathWithin(mainRepoRoot, worktreeRoot) || pathsEqual(worktreeRoot, mainRepoRoot)) return undefined;
	// dirname of the common git dir is the main worktree root only when that dir is
	// itself checked out from the same repo. In a bare layout (`proj/.bare` +
	// `proj/main`) it is just the directory holding `.bare`, which tracks nothing; a
	// submodule's gitdir has no `commondir`, so it lands under `.git/modules`.
	if (!pathsEqual(canonicalizePath(join(mainRepoRoot, ".git")), commonGitDir)) return undefined;
	const worktreeContextFile = loadContextFileFromDir(worktreeRoot);
	return worktreeContextFile ? join(mainRepoRoot, basename(worktreeContextFile.path)) : undefined;
}

export function loadProjectContextFiles(options: {
	cwd: string;
	agentDir: string;
}): Array<{ path: string; content: string }> {
	const resolvedCwd = resolvePath(options.cwd);
	const resolvedAgentDir = resolvePath(options.agentDir);

	const contextFiles: Array<{ path: string; content: string }> = [];
	// Keyed by real path and platform casing: the agent dir can name an ancestor's
	// file through a symlink or, on Windows, in different casing (`C:\Temp\demo`
	// vs `C:\Temp\Demo`), and the same file must be injected only once.
	const seenPathKeys = new Set<string>();

	const globalContext = loadContextFileFromDir(resolvedAgentDir);
	if (globalContext) {
		contextFiles.push(globalContext);
		seenPathKeys.add(getResourcePathKey(globalContext.path));
	}

	const ancestorContextFiles: Array<{ path: string; content: string }> = [];

	const shadowedContextFile = findShadowedContextFile(resolvedCwd);
	let currentDir = resolvedCwd;

	while (true) {
		const contextFile = loadContextFileFromDir(currentDir);
		// Compare the directory's real path, not the file's: a worktree AGENTS.md that
		// symlinks to the main repo's file resolves to the shadowed path itself.
		const isShadowed =
			shadowedContextFile !== undefined &&
			contextFile !== null &&
			pathsEqual(join(canonicalizePath(currentDir), basename(contextFile.path)), shadowedContextFile);
		if (contextFile && !isShadowed) {
			const pathKey = getResourcePathKey(contextFile.path);
			if (!seenPathKeys.has(pathKey)) {
				ancestorContextFiles.unshift(contextFile);
				seenPathKeys.add(pathKey);
			}
		}

		const parentDir = dirname(currentDir);
		if (parentDir === currentDir) break;
		currentDir = parentDir;
	}

	contextFiles.push(...ancestorContextFiles);

	return contextFiles;
}

export interface DefaultResourceLoaderOptions {
	cwd: string;
	agentDir: string;
	settingsManager?: SettingsManager;
	eventBus?: EventBus;
	/** Where git and npm output goes when packages are installed or refreshed. Default `inherit`. */
	packageCommandOutput?: PackageCommandOutput;
	/** Called when packages are installed or refreshed, e.g. to show `Installing npm:foo...`. */
	onPackageProgress?: ProgressCallback;
	additionalExtensionPaths?: string[];
	additionalSkillPaths?: string[];
	additionalPromptTemplatePaths?: string[];
	additionalThemePaths?: string[];
	extensionFactories?: InlineExtension[];
	noExtensions?: boolean;
	/** Built-in extensions not to load, by name (such as `mcp`), even when settings or `-e` enable them. */
	disabledBuiltinExtensions?: string[];
	noSkills?: boolean;
	noPromptTemplates?: boolean;
	noThemes?: boolean;
	noContextFiles?: boolean;
	systemPrompt?: string;
	appendSystemPrompt?: string[];
	extensionsOverride?: (base: LoadExtensionsResult) => LoadExtensionsResult;
	skillsOverride?: (base: { skills: Skill[]; diagnostics: ResourceDiagnostic[] }) => {
		skills: Skill[];
		diagnostics: ResourceDiagnostic[];
	};
	promptsOverride?: (base: { prompts: PromptTemplate[]; diagnostics: ResourceDiagnostic[] }) => {
		prompts: PromptTemplate[];
		diagnostics: ResourceDiagnostic[];
	};
	themesOverride?: (base: { themes: Theme[]; diagnostics: ResourceDiagnostic[] }) => {
		themes: Theme[];
		diagnostics: ResourceDiagnostic[];
	};
	agentsFilesOverride?: (base: { agentsFiles: Array<{ path: string; content: string }> }) => {
		agentsFiles: Array<{ path: string; content: string }>;
	};
	systemPromptOverride?: (base: string | undefined) => string | undefined;
	appendSystemPromptOverride?: (base: string[]) => string[];
}

export class DefaultResourceLoader implements ResourceLoader {
	private cwd: string;
	private agentDir: string;
	private settingsManager: SettingsManager;
	private eventBus: EventBus;
	private packageManager: DefaultPackageManager;
	private additionalExtensionPaths: string[];
	private additionalSkillPaths: string[];
	private additionalPromptTemplatePaths: string[];
	private additionalThemePaths: string[];
	private extensionFactories: InlineExtension[];
	private builtinExtensions: Map<string, BuiltinExtension>;
	private noExtensions: boolean;
	private disabledBuiltinExtensions: Set<string>;
	private noSkills: boolean;
	private noPromptTemplates: boolean;
	private noThemes: boolean;
	private noContextFiles: boolean;
	private systemPromptSource?: string;
	private appendSystemPromptSource?: string[];
	private extensionsOverride?: (base: LoadExtensionsResult) => LoadExtensionsResult;
	private skillsOverride?: (base: { skills: Skill[]; diagnostics: ResourceDiagnostic[] }) => {
		skills: Skill[];
		diagnostics: ResourceDiagnostic[];
	};
	private promptsOverride?: (base: { prompts: PromptTemplate[]; diagnostics: ResourceDiagnostic[] }) => {
		prompts: PromptTemplate[];
		diagnostics: ResourceDiagnostic[];
	};
	private themesOverride?: (base: { themes: Theme[]; diagnostics: ResourceDiagnostic[] }) => {
		themes: Theme[];
		diagnostics: ResourceDiagnostic[];
	};
	private agentsFilesOverride?: (base: { agentsFiles: Array<{ path: string; content: string }> }) => {
		agentsFiles: Array<{ path: string; content: string }>;
	};
	private systemPromptOverride?: (base: string | undefined) => string | undefined;
	private appendSystemPromptOverride?: (base: string[]) => string[];

	private extensionsResult: LoadExtensionsResult;
	private skills: Skill[];
	private skillDiagnostics: ResourceDiagnostic[];
	private prompts: PromptTemplate[];
	private promptDiagnostics: ResourceDiagnostic[];
	private themes: Theme[];
	private themeDiagnostics: ResourceDiagnostic[];
	private agentsFiles: Array<{ path: string; content: string }>;
	private systemPrompt?: string;
	private systemPromptSourcePath?: string;
	private appendSystemPrompt: string[];
	private appendSystemPromptSourcePaths: string[];
	private lastSkillPaths: string[];
	private extensionSkillSourceInfos: Map<string, SourceInfo>;
	private extensionPromptSourceInfos: Map<string, SourceInfo>;
	private extensionThemeSourceInfos: Map<string, SourceInfo>;
	private resourceMetadataByPath: Map<string, PathMetadata>;
	private lastPromptPaths: string[];
	/** The prompt templates are read at their first use (getPrompts), not by reload or extendResources. */
	private promptsPending: boolean;
	/** What getPromptFiles listed while the templates were pending: loading reads these files. */
	private promptListing?: PromptTemplateListing;
	/** The last pass was reload's, which reports explicit prompt paths that do not exist. */
	private reportMissingPromptPaths: boolean;
	/** Which of an extension's skill, prompt or theme paths a file comes from (findSourceInfoForPath). */
	private sourceInfoLookups = new WeakMap<
		Map<string, SourceInfo>,
		{ size: number; find: (path: string) => string | undefined }
	>();
	private lastThemePaths: string[];
	private loaded: boolean;

	constructor(options: DefaultResourceLoaderOptions) {
		this.cwd = resolvePath(options.cwd);
		this.agentDir = resolvePath(options.agentDir);
		this.settingsManager = options.settingsManager ?? SettingsManager.create(this.cwd, this.agentDir);
		this.eventBus = options.eventBus ?? createEventBus();
		const factories = options.extensionFactories ?? [];
		this.extensionFactories = factories.filter((input) => !isBuiltinExtension(input));
		this.builtinExtensions = new Map(factories.filter(isBuiltinExtension).map((input) => [input.name, input]));
		this.packageManager = new DefaultPackageManager({
			cwd: this.cwd,
			agentDir: this.agentDir,
			settingsManager: this.settingsManager,
			builtinExtensions: [...this.builtinExtensions.keys()],
			commandOutput: options.packageCommandOutput,
		});
		this.packageManager.setProgressCallback(options.onPackageProgress);
		this.additionalExtensionPaths = options.additionalExtensionPaths ?? [];
		this.additionalSkillPaths = options.additionalSkillPaths ?? [];
		this.additionalPromptTemplatePaths = options.additionalPromptTemplatePaths ?? [];
		this.additionalThemePaths = options.additionalThemePaths ?? [];
		this.noExtensions = options.noExtensions ?? false;
		this.disabledBuiltinExtensions = new Set(options.disabledBuiltinExtensions);
		this.noSkills = options.noSkills ?? false;
		this.noPromptTemplates = options.noPromptTemplates ?? false;
		this.noThemes = options.noThemes ?? false;
		this.noContextFiles = options.noContextFiles ?? false;
		this.systemPromptSource = options.systemPrompt;
		this.appendSystemPromptSource = options.appendSystemPrompt;
		this.extensionsOverride = options.extensionsOverride;
		this.skillsOverride = options.skillsOverride;
		this.promptsOverride = options.promptsOverride;
		this.themesOverride = options.themesOverride;
		this.agentsFilesOverride = options.agentsFilesOverride;
		this.systemPromptOverride = options.systemPromptOverride;
		this.appendSystemPromptOverride = options.appendSystemPromptOverride;

		this.extensionsResult = { extensions: [], errors: [], runtime: createExtensionRuntime() };
		this.skills = [];
		this.skillDiagnostics = [];
		this.prompts = [];
		this.promptDiagnostics = [];
		this.themes = [];
		this.themeDiagnostics = [];
		this.agentsFiles = [];
		this.appendSystemPrompt = [];
		this.appendSystemPromptSourcePaths = [];
		this.lastSkillPaths = [];
		this.extensionSkillSourceInfos = new Map();
		this.extensionPromptSourceInfos = new Map();
		this.extensionThemeSourceInfos = new Map();
		this.resourceMetadataByPath = new Map();
		this.lastPromptPaths = [];
		this.promptsPending = false;
		this.reportMissingPromptPaths = false;
		this.lastThemePaths = [];
		this.loaded = false;
	}

	getExtensions(): LoadExtensionsResult {
		return this.extensionsResult;
	}

	getSkills(): { skills: Skill[]; diagnostics: ResourceDiagnostic[] } {
		return { skills: this.skills, diagnostics: this.skillDiagnostics };
	}

	getPrompts(): { prompts: PromptTemplate[]; diagnostics: ResourceDiagnostic[] } {
		this.loadPendingPrompts();
		return { prompts: this.prompts, diagnostics: this.promptDiagnostics };
	}

	getPromptFiles(): { prompts: PromptTemplateFile[]; diagnostics: ResourceDiagnostic[]; loaded: boolean } {
		// An override takes loaded templates, so its result cannot be known without loading them.
		if (!this.promptsPending || this.promptsOverride) {
			return { ...this.getPrompts(), loaded: true };
		}
		this.promptListing ??= this.listPrompts();
		const files = this.promptListing.flatMap((item) => ("file" in item ? [item.file] : []));
		const deduped = this.dedupePrompts(files);
		const diagnostics = [
			...this.promptListing.flatMap((item) => ("diagnostic" in item ? [item.diagnostic] : [])),
			...deduped.diagnostics,
		];
		if (this.reportMissingPromptPaths) {
			this.addMissingPromptPathDiagnostics(diagnostics);
		}
		return {
			prompts: deduped.prompts.map((prompt) => this.withPromptSourceInfo(prompt, this.resourceMetadataByPath)),
			diagnostics,
			loaded: false,
		};
	}

	getThemes(): { themes: Theme[]; diagnostics: ResourceDiagnostic[] } {
		return { themes: this.themes, diagnostics: this.themeDiagnostics };
	}

	getAgentsFiles(): { agentsFiles: Array<{ path: string; content: string }> } {
		return { agentsFiles: this.agentsFiles };
	}

	getSystemPrompt(): string | undefined {
		return this.systemPrompt;
	}

	getSystemPromptSource(): { path: string } | undefined {
		return this.systemPromptSourcePath ? { path: this.systemPromptSourcePath } : undefined;
	}

	getAppendSystemPrompt(): string[] {
		return this.appendSystemPrompt;
	}

	getAppendSystemPromptSources(): Array<{ path: string }> {
		return this.appendSystemPromptSourcePaths.map((path) => ({ path }));
	}

	extendResources(paths: ResourceExtensionPaths): void {
		const skillPaths = this.noSkills ? [] : this.normalizeExtensionPaths(paths.skillPaths ?? []);
		const promptPaths = this.noPromptTemplates ? [] : this.normalizeExtensionPaths(paths.promptPaths ?? []);
		const themePaths = this.noThemes ? [] : this.normalizeExtensionPaths(paths.themePaths ?? []);

		for (const entry of skillPaths) {
			this.extensionSkillSourceInfos.set(entry.path, createSourceInfo(entry.path, entry.metadata));
		}
		for (const entry of promptPaths) {
			this.extensionPromptSourceInfos.set(entry.path, createSourceInfo(entry.path, entry.metadata));
		}
		for (const entry of themePaths) {
			this.extensionThemeSourceInfos.set(entry.path, createSourceInfo(entry.path, entry.metadata));
		}

		if (skillPaths.length > 0) {
			const pathKeys = new ResourcePathKeys();
			this.lastSkillPaths = this.mergePaths(
				this.lastSkillPaths,
				skillPaths.map((entry) => entry.path),
				pathKeys,
			);
			this.updateSkillsFromPaths(this.lastSkillPaths, this.resourceMetadataByPath, pathKeys);
		}

		if (promptPaths.length > 0) {
			this.lastPromptPaths = this.mergePaths(
				this.lastPromptPaths,
				promptPaths.map((entry) => entry.path),
			);
			this.deferPrompts(false);
		}

		if (themePaths.length > 0) {
			this.lastThemePaths = this.mergePaths(
				this.lastThemePaths,
				themePaths.map((entry) => entry.path),
			);
			this.updateThemesFromPaths(this.lastThemePaths, this.resourceMetadataByPath);
		}
	}

	async loadProjectTrustExtensions(): Promise<LoadExtensionsResult> {
		// Force untrusted project settings for the bootstrap pass. This keeps project-local
		// extensions/packages out while still loading user/global and temporary CLI extensions.
		this.settingsManager.setProjectTrusted(false);
		await this.settingsManager.reload();
		return this.loadCurrentExtensionSet({ includeInlineFactories: true });
	}

	async reload(options?: ResourceLoaderReloadOptions): Promise<void> {
		resetTimings("extensions");

		if (this.loaded) {
			clearExtensionCache();
			clearResourceCaches();
		}

		const preTrustExtensions = options?.resolveProjectTrust ? await this.loadProjectTrustExtensions() : undefined;
		const runtime = preTrustExtensions?.runtime ?? createExtensionRuntime();
		try {
			if (preTrustExtensions && options?.resolveProjectTrust) {
				const projectTrusted = await options.resolveProjectTrust({ extensionsResult: preTrustExtensions });
				this.settingsManager.setProjectTrusted(projectTrusted);
			}
			const next = await this.reloadResources(runtime, preTrustExtensions);
			// A runtime no session took would keep its listeners. The others end with their session, which can stay open:
			// several sessions may share this loader.
			const previous = this.extensionsResult.runtime;
			if (this.loaded && previous !== next.runtime && !previous.hasRunner) previous.invalidate();
			this.extensionsResult = next;
			this.loaded = true;
		} catch (error) {
			// An aborted pass must not leave its listeners on the caller's event bus.
			runtime.invalidate();
			throw error;
		}
	}

	private async reloadResources(
		runtime: ExtensionRuntime,
		preTrustExtensions: LoadExtensionsResult | undefined,
	): Promise<LoadExtensionsResult> {
		// reload() preserves SettingsManager.projectTrusted and reloads settings for that trust state.
		await this.settingsManager.reload();
		// One realpath per resource at most for this pass (resource-path-keys.ts).
		const pathKeys = new ResourcePathKeys();
		const enabledResourceTypes = new Set<"extensions" | "skills" | "prompts" | "themes">();
		if (!this.noExtensions) enabledResourceTypes.add("extensions");
		if (!this.noSkills) enabledResourceTypes.add("skills");
		if (!this.noPromptTemplates) enabledResourceTypes.add("prompts");
		if (!this.noThemes) enabledResourceTypes.add("themes");
		const resolvedPaths =
			enabledResourceTypes.size === 0
				? { extensions: [], skills: [], prompts: [], themes: [], installFailures: [] }
				: await this.packageManager.resolve(undefined, pathKeys, enabledResourceTypes);
		const cliExtensionPaths =
			this.additionalExtensionPaths.length === 0
				? { extensions: [], skills: [], prompts: [], themes: [], installFailures: [] }
				: await this.packageManager.resolveExtensionSources(this.additionalExtensionPaths, {
						temporary: true,
						pathKeys,
					});
		const installWarnings = collectPackageInstallWarnings(
			resolvedPaths.installFailures,
			cliExtensionPaths.installFailures,
		);
		// Kept on the instance so post-reload passes (extendResources) can still resolve package metadata.
		this.resourceMetadataByPath = new Map();
		const metadataByPath = this.resourceMetadataByPath;

		this.extensionSkillSourceInfos = new Map();
		this.extensionPromptSourceInfos = new Map();
		this.extensionThemeSourceInfos = new Map();

		// Helper to extract enabled paths and store metadata
		const getEnabledResources = (resources: ResolvedResource[]): ResolvedResource[] => {
			for (const r of resources) {
				if (!metadataByPath.has(r.path)) {
					metadataByPath.set(r.path, r.metadata);
				}
			}
			return resources.filter((r) => r.enabled);
		};

		const getEnabledPaths = (resources: ResolvedResource[]): string[] =>
			getEnabledResources(resources).map((r) => r.path);
		const enabledExtensions = this.noExtensions ? [] : getEnabledPaths(resolvedPaths.extensions);
		const enabledSkillResources = this.noSkills ? [] : getEnabledResources(resolvedPaths.skills);
		const enabledPrompts = this.noPromptTemplates ? [] : getEnabledPaths(resolvedPaths.prompts);
		const enabledThemes = this.noThemes ? [] : getEnabledPaths(resolvedPaths.themes);

		const enabledSkills = this.noSkills
			? []
			: enabledSkillResources.map((resource) => this.mapSkillPath(resource, metadataByPath));

		// Add CLI paths metadata
		for (const r of cliExtensionPaths.extensions) {
			if (!metadataByPath.has(r.path)) {
				metadataByPath.set(r.path, { source: "cli", scope: "temporary", origin: "top-level" });
			}
		}
		for (const r of cliExtensionPaths.skills) {
			if (!metadataByPath.has(r.path)) {
				metadataByPath.set(r.path, { source: "cli", scope: "temporary", origin: "top-level" });
			}
		}

		const cliEnabledExtensions = getEnabledPaths(cliExtensionPaths.extensions);
		const cliEnabledSkills = getEnabledPaths(cliExtensionPaths.skills);
		const cliEnabledPrompts = getEnabledPaths(cliExtensionPaths.prompts);
		const cliEnabledThemes = getEnabledPaths(cliExtensionPaths.themes);

		const extensionPaths = (
			this.noExtensions ? cliEnabledExtensions : this.mergePaths(cliEnabledExtensions, enabledExtensions, pathKeys)
		).filter(
			(path) =>
				!path.startsWith(BUILTIN_PATH_PREFIX) ||
				!this.disabledBuiltinExtensions.has(path.slice(BUILTIN_PATH_PREFIX.length)),
		);

		const packageWarnings = collectExtensionPackageWarnings(extensionPaths, metadataByPath, this.loaded);
		const extensionsResult = await this.loadFinalExtensionSet(extensionPaths, runtime, preTrustExtensions);
		mergeExtensionWarnings(extensionsResult, [...installWarnings, ...packageWarnings]);
		for (const p of this.additionalExtensionPaths) {
			if (isLocalPath(p)) {
				const resolved = this.resolveResourcePath(p);
				if (!existsSync(resolved)) {
					extensionsResult.errors.push({ path: resolved, error: `Extension path does not exist: ${resolved}` });
				}
			}
		}
		const next = this.extensionsOverride ? this.extensionsOverride(extensionsResult) : extensionsResult;
		this.applyExtensionSourceInfo(next.extensions, metadataByPath);

		const skillPaths = this.noSkills
			? this.mergePaths(cliEnabledSkills, this.additionalSkillPaths, pathKeys)
			: this.mergePaths([...cliEnabledSkills, ...enabledSkills], this.additionalSkillPaths, pathKeys);

		this.lastSkillPaths = skillPaths;
		this.updateSkillsFromPaths(skillPaths, metadataByPath, pathKeys);
		for (const p of this.additionalSkillPaths) {
			if (isLocalPath(p)) {
				const resolved = this.resolveResourcePath(p);
				if (!existsSync(resolved) && !this.skillDiagnostics.some((d) => d.path === resolved)) {
					this.skillDiagnostics.push({ type: "error", message: "Skill path does not exist", path: resolved });
				}
			}
		}

		const promptPaths = this.noPromptTemplates
			? this.mergePaths(cliEnabledPrompts, this.additionalPromptTemplatePaths, pathKeys)
			: this.mergePaths([...cliEnabledPrompts, ...enabledPrompts], this.additionalPromptTemplatePaths, pathKeys);

		this.lastPromptPaths = promptPaths;
		// Prompt templates are not part of the system prompt: they are read when something first asks for them.
		this.deferPrompts(true);

		const themePaths = this.noThemes
			? this.mergePaths(cliEnabledThemes, this.additionalThemePaths, pathKeys)
			: this.mergePaths([...cliEnabledThemes, ...enabledThemes], this.additionalThemePaths, pathKeys);

		this.lastThemePaths = themePaths;
		this.updateThemesFromPaths(themePaths, metadataByPath);
		for (const p of this.additionalThemePaths) {
			const resolved = this.resolveResourcePath(p);
			if (!existsSync(resolved) && !this.themeDiagnostics.some((d) => d.path === resolved)) {
				this.themeDiagnostics.push({ type: "error", message: "Theme path does not exist", path: resolved });
			}
		}

		const agentsFiles = {
			agentsFiles: this.noContextFiles
				? []
				: loadProjectContextFiles({
						cwd: this.cwd,
						agentDir: this.agentDir,
					}),
		};
		const resolvedAgentsFiles = this.agentsFilesOverride ? this.agentsFilesOverride(agentsFiles) : agentsFiles;
		this.agentsFiles = resolvedAgentsFiles.agentsFiles;

		const systemPromptSource = this.systemPromptSource ?? this.discoverSystemPromptFile();
		const baseSystemPrompt = resolvePromptInput(systemPromptSource, "system prompt");
		this.systemPrompt = this.systemPromptOverride ? this.systemPromptOverride(baseSystemPrompt) : baseSystemPrompt;
		this.systemPromptSourcePath =
			systemPromptSource && existsSync(systemPromptSource) ? resolvePath(systemPromptSource) : undefined;

		let appendSources = this.appendSystemPromptSource;
		if (!appendSources) {
			const discoveredAppendSystemPromptFile = this.discoverAppendSystemPromptFile();
			appendSources = discoveredAppendSystemPromptFile ? [discoveredAppendSystemPromptFile] : [];
		}
		const baseAppend = appendSources
			.map((s) => resolvePromptInput(s, "append system prompt"))
			.filter((s): s is string => s !== undefined);
		this.appendSystemPrompt = this.appendSystemPromptOverride
			? this.appendSystemPromptOverride(baseAppend)
			: baseAppend;
		this.appendSystemPromptSourcePaths = appendSources
			.filter((source) => existsSync(source))
			.map((source) => resolvePath(source));
		return next;
	}

	private async loadCurrentExtensionSet(options: { includeInlineFactories: boolean }): Promise<LoadExtensionsResult> {
		const resolvedPaths = await this.packageManager.resolve();
		const cliExtensionPaths = await this.packageManager.resolveExtensionSources(this.additionalExtensionPaths, {
			temporary: true,
		});
		const enabledExtensions = resolvedPaths.extensions.filter((r) => r.enabled).map((r) => r.path);
		const cliEnabledExtensions = cliExtensionPaths.extensions.filter((r) => r.enabled).map((r) => r.path);
		// Built-in extensions wait for the final pass: project settings can disable them, and a loaded
		// extension cannot be unloaded.
		const extensionPaths = (
			this.noExtensions ? cliEnabledExtensions : this.mergePaths(cliEnabledExtensions, enabledExtensions)
		).filter((path) => !path.startsWith(BUILTIN_PATH_PREFIX));
		const metadataByPath = new Map(
			[...resolvedPaths.extensions, ...cliExtensionPaths.extensions].map((resource) => [
				resource.path,
				resource.metadata,
			]),
		);
		const packageWarnings = collectExtensionPackageWarnings(extensionPaths, metadataByPath, this.loaded);
		const installWarnings = collectPackageInstallWarnings(
			resolvedPaths.installFailures,
			cliExtensionPaths.installFailures,
		);
		const extensionsResult = await loadExtensionsCached(
			extensionPaths,
			this.cwd,
			this.eventBus,
			undefined,
			this.noExtensions,
		);
		mergeExtensionWarnings(extensionsResult, [...installWarnings, ...packageWarnings]);
		if (!options.includeInlineFactories) {
			return extensionsResult;
		}

		const inlineExtensions = await this.loadExtensionFactories(extensionsResult.runtime);
		extensionsResult.extensions.push(...inlineExtensions.extensions);
		extensionsResult.errors.push(...inlineExtensions.errors);
		const replacementWarnings: Array<{ path: string; warning: string }> = [];
		extensionsResult.extensions = omitReplacedExtensions(
			extensionsResult.extensions,
			extensionsResult.runtime,
			replacementWarnings,
		);
		mergeExtensionWarnings(extensionsResult, replacementWarnings);
		return extensionsResult;
	}

	private resolveExtensionLoadPath(path: string): string {
		return isSyntheticPath(path) ? path : resolvePath(path, this.cwd);
	}

	private getExtensionPathKey(path: string): string {
		return getResourcePathKey(this.resolveExtensionLoadPath(path));
	}

	/** Load extension paths: files from disk and `builtin:<name>` paths from the built-in extensions. */
	private async loadExtensionPaths(paths: string[], runtime?: ExtensionRuntime): Promise<LoadExtensionsResult> {
		const isBuiltinPath = (path: string) => path.startsWith(BUILTIN_PATH_PREFIX);
		const result = await loadExtensionsCached(
			paths.filter((path) => !isBuiltinPath(path)),
			this.cwd,
			this.eventBus,
			runtime,
			this.noExtensions,
		);
		for (const path of paths.filter(isBuiltinPath)) {
			const builtin = this.builtinExtensions.get(path.slice(BUILTIN_PATH_PREFIX.length));
			if (!builtin) {
				result.errors.push({ path, error: `Unknown built-in extension: ${path}` });
				continue;
			}
			try {
				const extension = await loadExtensionFromFactory(
					builtin.factory,
					this.cwd,
					this.eventBus,
					result.runtime,
					path,
				);
				extension.hidden = true;
				extension.replaceable = builtin.replaceable === true;
				result.extensions.push(extension);
			} catch (error) {
				result.errors.push({ path, error: error instanceof Error ? error.message : "failed to load extension" });
			}
		}
		return result;
	}

	private async loadFinalExtensionSet(
		extensionPaths: string[],
		runtime: ExtensionRuntime,
		preTrustExtensions: LoadExtensionsResult | undefined,
	): Promise<LoadExtensionsResult> {
		if (extensionPaths.length === 0 && this.extensionFactories.length === 0 && !preTrustExtensions) {
			return { extensions: [], errors: [], runtime };
		}
		// Without a pre-trust pass nothing is preloaded, and inline extensions load here.
		const preloaded = preTrustExtensions?.extensions ?? [];
		const preloadedByPath = new Map(
			preloaded
				.filter((extension) => !extension.path.startsWith("<inline:"))
				.map((extension) => [getResourcePathKey(extension.resolvedPath), extension]),
		);
		const failedPreloadPaths = new Set(
			(preTrustExtensions?.errors ?? []).map((error) => this.getExtensionPathKey(error.path)),
		);
		const remainingPaths = extensionPaths.filter((path) => {
			const pathKey = this.getExtensionPathKey(path);
			return !preloadedByPath.has(pathKey) && !failedPreloadPaths.has(pathKey);
		});
		// Those that the project's settings turn off leave nothing behind for the others to meet.
		if (preTrustExtensions && preloadedByPath.size > 0) {
			const wantedPaths = new Set(extensionPaths.map((path) => this.getExtensionPathKey(path)));
			const unwanted = new Set<Extension>();
			for (const [key, extension] of preloadedByPath) {
				if (!wantedPaths.has(key)) unwanted.add(extension);
			}
			if (unwanted.size > 0) {
				retainExtensions(preloaded, preTrustExtensions.runtime, (extension) => !unwanted.has(extension));
			}
		}
		const remainingExtensions = await this.loadExtensionPaths(remainingPaths, runtime);
		const loadedByPath = new Map(preloadedByPath);
		for (const extension of remainingExtensions.extensions) {
			loadedByPath.set(getResourcePathKey(extension.resolvedPath), extension);
		}

		const inlineExtensions = preTrustExtensions
			? { extensions: preloaded.filter((extension) => extension.path.startsWith("<inline:")), errors: [] }
			: await this.loadExtensionFactories(remainingExtensions.runtime);
		const orderedExtensions = extensionPaths
			.map((path) => loadedByPath.get(this.getExtensionPathKey(path)))
			.filter((extension): extension is Extension => extension !== undefined);
		orderedExtensions.push(...inlineExtensions.extensions);

		const replacementWarnings: Array<{ path: string; warning: string }> = [];
		const extensionsResult: LoadExtensionsResult = {
			extensions: omitReplacedExtensions(orderedExtensions, remainingExtensions.runtime, replacementWarnings),
			errors: [...(preTrustExtensions?.errors ?? []), ...remainingExtensions.errors, ...inlineExtensions.errors],
			warnings: [...(preTrustExtensions?.warnings ?? []), ...(remainingExtensions.warnings ?? [])],
			runtime: remainingExtensions.runtime,
		};
		mergeExtensionWarnings(extensionsResult, replacementWarnings);
		this.addExtensionConflictDiagnostics(extensionsResult);
		return extensionsResult;
	}

	private addExtensionConflictDiagnostics(extensionsResult: LoadExtensionsResult): void {
		// Detect extension conflicts (tools, commands, flags with same names from different extensions)
		// Keep all extensions loaded. Conflicts are reported as diagnostics, and precedence is handled by load order.
		const conflicts = this.detectExtensionConflicts(extensionsResult.extensions);
		for (const conflict of conflicts) {
			extensionsResult.errors.push({ path: conflict.path, error: conflict.message });
		}
	}

	private mapSkillPath(resource: ResolvedResource, metadataByPath: Map<string, PathMetadata>): string {
		if (resource.metadata.source !== "auto" && resource.metadata.origin !== "package") {
			return resource.path;
		}
		try {
			const stats = statSync(resource.path);
			if (!stats.isDirectory()) {
				return resource.path;
			}
		} catch {
			return resource.path;
		}
		const skillFile = join(resource.path, "SKILL.md");
		if (existsSync(skillFile)) {
			if (!metadataByPath.has(skillFile)) {
				metadataByPath.set(skillFile, resource.metadata);
			}
			return skillFile;
		}
		return resource.path;
	}

	private normalizeExtensionPaths(
		entries: Array<{ path: string; metadata: PathMetadata }>,
	): Array<{ path: string; metadata: PathMetadata }> {
		return entries.map((entry) => {
			const metadata = entry.metadata.baseDir
				? { ...entry.metadata, baseDir: this.resolveResourcePath(entry.metadata.baseDir) }
				: entry.metadata;
			return {
				path: this.resolveResourcePath(entry.path),
				metadata,
			};
		});
	}

	private updateSkillsFromPaths(
		skillPaths: string[],
		metadataByPath: Map<string, PathMetadata>,
		pathKeys: ResourcePathKeys,
	): void {
		let skillsResult: { skills: Skill[]; diagnostics: ResourceDiagnostic[] };
		if (this.noSkills && skillPaths.length === 0) {
			skillsResult = { skills: [], diagnostics: [] };
		} else {
			skillsResult = loadSkills({
				cwd: this.cwd,
				agentDir: this.agentDir,
				skillPaths,
				includeDefaults: false,
				pathKeys,
			});
		}
		const resolvedSkills = this.skillsOverride ? this.skillsOverride(skillsResult) : skillsResult;
		this.skills = resolvedSkills.skills.map((skill) => ({
			...skill,
			sourceInfo:
				this.findSourceInfoForPath(skill.filePath, this.extensionSkillSourceInfos, metadataByPath) ??
				skill.sourceInfo ??
				this.getDefaultSourceInfoForPath(skill.filePath),
		}));
		this.skillDiagnostics = resolvedSkills.diagnostics;
	}

	/** Leaves the prompt templates of lastPromptPaths to be read at their first use. */
	private deferPrompts(reportMissingPaths: boolean): void {
		this.promptsPending = true;
		this.promptListing = undefined;
		this.reportMissingPromptPaths = reportMissingPaths;
	}

	private loadPendingPrompts(): void {
		if (!this.promptsPending) return;
		this.promptsPending = false;
		const listing = this.promptListing ?? this.listPrompts();
		this.promptListing = undefined;
		const loaded = loadPromptTemplateFiles(listing);
		const deduped = this.dedupePrompts(loaded.templates);
		const promptsResult = {
			prompts: deduped.prompts,
			diagnostics: [...loaded.diagnostics, ...deduped.diagnostics],
		};
		const resolvedPrompts = this.promptsOverride ? this.promptsOverride(promptsResult) : promptsResult;
		this.prompts = resolvedPrompts.prompts.map((prompt) =>
			this.withPromptSourceInfo(prompt, this.resourceMetadataByPath),
		);
		this.promptDiagnostics = resolvedPrompts.diagnostics;
		if (this.reportMissingPromptPaths) {
			this.addMissingPromptPathDiagnostics(this.promptDiagnostics);
		}
	}

	private listPrompts(): PromptTemplateListing {
		if (this.noPromptTemplates && this.lastPromptPaths.length === 0) {
			return [];
		}
		return listPromptTemplates({
			cwd: this.cwd,
			agentDir: this.agentDir,
			promptPaths: this.lastPromptPaths,
			includeDefaults: false,
		});
	}

	private withPromptSourceInfo<T extends PromptTemplateFile>(prompt: T, metadataByPath: Map<string, PathMetadata>): T {
		return {
			...prompt,
			sourceInfo:
				this.findSourceInfoForPath(prompt.filePath, this.extensionPromptSourceInfos, metadataByPath) ??
				prompt.sourceInfo ??
				this.getDefaultSourceInfoForPath(prompt.filePath),
		};
	}

	private addMissingPromptPathDiagnostics(diagnostics: ResourceDiagnostic[]): void {
		for (const p of this.additionalPromptTemplatePaths) {
			if (isLocalPath(p)) {
				const resolved = this.resolveResourcePath(p);
				if (!existsSync(resolved) && !diagnostics.some((d) => d.path === resolved)) {
					diagnostics.push({
						type: "error",
						message: "Prompt template path does not exist",
						path: resolved,
					});
				}
			}
		}
	}

	private updateThemesFromPaths(themePaths: string[], metadataByPath?: Map<string, PathMetadata>): void {
		let themesResult: { themes: Theme[]; diagnostics: ResourceDiagnostic[] };
		if (this.noThemes && themePaths.length === 0) {
			themesResult = { themes: [], diagnostics: [] };
		} else {
			// Theme construction only needs trueColor, so skip the unrelated tmux hyperlink probe.
			const colorMode = getTerminalColorMode({
				...detectCapabilities(() => false),
				...this.settingsManager.getTerminalCapabilityOverrides(),
			});
			const loaded = this.loadThemes(themePaths, false, colorMode);
			const deduped = this.dedupeThemes(loaded.themes);
			themesResult = { themes: deduped.themes, diagnostics: [...loaded.diagnostics, ...deduped.diagnostics] };
		}
		const resolvedThemes = this.themesOverride ? this.themesOverride(themesResult) : themesResult;
		this.themes = resolvedThemes.themes.map((theme) => {
			const sourcePath = theme.sourcePath;
			theme.sourceInfo = sourcePath
				? (this.findSourceInfoForPath(sourcePath, this.extensionThemeSourceInfos, metadataByPath) ??
					theme.sourceInfo ??
					this.getDefaultSourceInfoForPath(sourcePath))
				: theme.sourceInfo;
			return theme;
		});
		this.themeDiagnostics = resolvedThemes.diagnostics;
	}

	private applyExtensionSourceInfo(extensions: Extension[], metadataByPath: Map<string, PathMetadata>): void {
		for (const extension of extensions) {
			extension.sourceInfo =
				this.findSourceInfoForPath(extension.path, undefined, metadataByPath) ??
				this.getDefaultSourceInfoForPath(extension.path);
			for (const command of extension.commands.values()) {
				command.sourceInfo = extension.sourceInfo;
			}
			for (const tool of extension.tools.values()) {
				tool.sourceInfo = extension.sourceInfo;
			}
		}
	}

	private findSourceInfoForPath(
		resourcePath: string,
		extraSourceInfos?: Map<string, SourceInfo>,
		metadataByPath?: Map<string, PathMetadata>,
	): SourceInfo | undefined {
		if (!resourcePath) {
			return undefined;
		}

		if (isSyntheticPath(resourcePath)) {
			return this.getDefaultSourceInfoForPath(resourcePath);
		}

		const normalizedResourcePath = resolve(resourcePath);
		if (extraSourceInfos) {
			// (Entries are only added, so the size tells whether the lookup knows them all.)
			let lookup = this.sourceInfoLookups.get(extraSourceInfos);
			if (!lookup || lookup.size !== extraSourceInfos.size) {
				lookup = { size: extraSourceInfos.size, find: createParentLookup(extraSourceInfos.keys()) };
				this.sourceInfoLookups.set(extraSourceInfos, lookup);
			}
			const sourcePath = lookup.find(normalizedResourcePath);
			const sourceInfo = sourcePath === undefined ? undefined : extraSourceInfos.get(sourcePath);
			if (sourceInfo) return { ...sourceInfo, path: resourcePath };
		}

		if (metadataByPath) {
			const exact = metadataByPath.get(normalizedResourcePath) ?? metadataByPath.get(resourcePath);
			if (exact) {
				return createSourceInfo(resourcePath, exact);
			}

			for (const [sourcePath, metadata] of metadataByPath.entries()) {
				if (isPathWithin(sourcePath, normalizedResourcePath)) {
					return createSourceInfo(resourcePath, metadata);
				}
			}
		}

		return undefined;
	}

	private getDefaultSourceInfoForPath(filePath: string): SourceInfo {
		const syntheticSource = getSyntheticPathSource(filePath);
		if (syntheticSource) {
			return {
				path: filePath,
				source: syntheticSource,
				scope: "temporary",
				origin: "top-level",
			};
		}

		const normalizedPath = resolve(filePath);
		const agentRoots = [
			join(this.agentDir, "skills"),
			join(this.agentDir, "prompts"),
			join(this.agentDir, "themes"),
			join(this.agentDir, "extensions"),
		];
		const projectRoots = [
			join(this.cwd, CONFIG_DIR_NAME, "skills"),
			join(this.cwd, CONFIG_DIR_NAME, "prompts"),
			join(this.cwd, CONFIG_DIR_NAME, "themes"),
			join(this.cwd, CONFIG_DIR_NAME, "extensions"),
		];

		for (const root of agentRoots) {
			if (this.isUnderPath(normalizedPath, root)) {
				return { path: filePath, source: "local", scope: "user", origin: "top-level", baseDir: root };
			}
		}

		for (const root of projectRoots) {
			if (this.isUnderPath(normalizedPath, root)) {
				return { path: filePath, source: "local", scope: "project", origin: "top-level", baseDir: root };
			}
		}

		return {
			path: filePath,
			source: "local",
			scope: "temporary",
			origin: "top-level",
			baseDir: statSync(normalizedPath).isDirectory() ? normalizedPath : resolve(normalizedPath, ".."),
		};
	}

	private mergePaths(primary: string[], additional: string[], pathKeys = new ResourcePathKeys()): string[] {
		const paths = [...primary, ...additional];
		// (One path has nothing to be a duplicate of: no realpath for it, about 0.17 M instructions.)
		if (paths.length === 1) return [this.resolveResourcePath(paths[0])];
		const merged: string[] = [];
		const seen = new Set<string>();
		const resolvedPaths = paths.map((p) => this.resolveResourcePath(p));
		pathKeys.prepare(resolvedPaths);

		for (const resolved of resolvedPaths) {
			const pathKey = pathKeys.keyOf(resolved);
			if (seen.has(pathKey)) continue;
			seen.add(pathKey);
			merged.push(resolved);
		}

		return merged;
	}

	private resolveResourcePath(p: string): string {
		return isSyntheticPath(p) ? p : resolvePath(p, this.cwd, { trim: true });
	}

	private loadThemes(
		paths: string[],
		includeDefaults: boolean,
		colorMode: TerminalColorMode,
	): {
		themes: Theme[];
		diagnostics: ResourceDiagnostic[];
	} {
		const themes: Theme[] = [];
		const diagnostics: ResourceDiagnostic[] = [];
		if (includeDefaults) {
			const defaultDirs = [join(this.agentDir, "themes"), join(this.cwd, CONFIG_DIR_NAME, "themes")];

			for (const dir of defaultDirs) {
				this.loadThemesFromDir(dir, themes, diagnostics, colorMode);
			}
		}

		for (const p of paths) {
			const resolved = this.resolveResourcePath(p);
			if (!existsSync(resolved)) {
				diagnostics.push({ type: "warning", message: "theme path does not exist", path: resolved });
				continue;
			}

			try {
				const stats = statSync(resolved);
				if (stats.isDirectory()) {
					this.loadThemesFromDir(resolved, themes, diagnostics, colorMode);
				} else if (stats.isFile() && resolved.endsWith(".json")) {
					this.loadThemeFromFile(resolved, themes, diagnostics, colorMode);
				} else {
					diagnostics.push({ type: "warning", message: "theme path is not a json file", path: resolved });
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : "failed to read theme path";
				diagnostics.push({ type: "warning", message, path: resolved });
			}
		}

		return { themes, diagnostics };
	}

	private loadThemesFromDir(
		dir: string,
		themes: Theme[],
		diagnostics: ResourceDiagnostic[],
		colorMode: TerminalColorMode,
	): void {
		if (!existsSync(dir)) {
			return;
		}

		try {
			const entries = readDirentsByName(dir);
			for (const entry of entries) {
				let isFile = entry.isFile();
				if (entry.isSymbolicLink()) {
					try {
						isFile = statSync(join(dir, entry.name)).isFile();
					} catch {
						continue;
					}
				}
				if (!isFile) {
					continue;
				}
				if (!entry.name.endsWith(".json")) {
					continue;
				}
				this.loadThemeFromFile(join(dir, entry.name), themes, diagnostics, colorMode);
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : "failed to read theme directory";
			diagnostics.push({ type: "warning", message, path: dir });
		}
	}

	private loadThemeFromFile(
		filePath: string,
		themes: Theme[],
		diagnostics: ResourceDiagnostic[],
		colorMode: TerminalColorMode,
	): void {
		try {
			themes.push(loadThemeFromPath(filePath, colorMode));
		} catch (error) {
			const message = error instanceof Error ? error.message : "failed to load theme";
			diagnostics.push({ type: "warning", message, path: filePath });
		}
	}

	private async loadExtensionFactories(runtime: ExtensionRuntime): Promise<{
		extensions: Extension[];
		errors: Array<{ path: string; error: string }>;
	}> {
		const extensions: Extension[] = [];
		const errors: Array<{ path: string; error: string }> = [];

		for (const [index, input] of this.extensionFactories.entries()) {
			const isNamed = typeof input !== "function";
			const factory = isNamed ? input.factory : input;
			const extensionPath = `<inline:${isNamed ? input.name : index + 1}>`;
			try {
				const extension = await loadExtensionFromFactory(factory, this.cwd, this.eventBus, runtime, extensionPath);
				extension.hidden = isNamed && input.hidden;
				extension.replaceable = isNamed && input.replaceable === true;
				extensions.push(extension);
			} catch (error) {
				const message = error instanceof Error ? error.message : "failed to load extension";
				errors.push({ path: extensionPath, error: message });
			}
		}

		return { extensions, errors };
	}

	private dedupePrompts<T extends PromptTemplateFile>(
		prompts: T[],
	): { prompts: T[]; diagnostics: ResourceDiagnostic[] } {
		const seen = new Map<string, T>();
		const diagnostics: ResourceDiagnostic[] = [];

		for (const prompt of prompts) {
			const existing = seen.get(prompt.name);
			if (existing) {
				diagnostics.push({
					type: "collision",
					message: `name "/${prompt.name}" collision`,
					path: prompt.filePath,
					collision: {
						resourceType: "prompt",
						name: prompt.name,
						winnerPath: existing.filePath,
						loserPath: prompt.filePath,
					},
				});
			} else {
				seen.set(prompt.name, prompt);
			}
		}

		return { prompts: Array.from(seen.values()), diagnostics };
	}

	private dedupeThemes(themes: Theme[]): { themes: Theme[]; diagnostics: ResourceDiagnostic[] } {
		const seen = new Map<string, Theme>();
		const diagnostics: ResourceDiagnostic[] = [];

		for (const t of themes) {
			const name = t.name ?? "unnamed";
			const existing = seen.get(name);
			if (existing) {
				diagnostics.push({
					type: "collision",
					message: `name "${name}" collision`,
					path: t.sourcePath,
					collision: {
						resourceType: "theme",
						name,
						winnerPath: existing.sourcePath ?? "<builtin>",
						loserPath: t.sourcePath ?? "<builtin>",
					},
				});
			} else {
				seen.set(name, t);
			}
		}

		return { themes: Array.from(seen.values()), diagnostics };
	}

	private discoverSystemPromptFile(): string | undefined {
		const projectPath = join(this.cwd, CONFIG_DIR_NAME, "SYSTEM.md");
		if (this.settingsManager.isProjectTrusted() && existsSync(projectPath)) {
			return projectPath;
		}

		const globalPath = join(this.agentDir, "SYSTEM.md");
		if (existsSync(globalPath)) {
			return globalPath;
		}

		return undefined;
	}

	private discoverAppendSystemPromptFile(): string | undefined {
		const projectPath = join(this.cwd, CONFIG_DIR_NAME, "APPEND_SYSTEM.md");
		if (this.settingsManager.isProjectTrusted() && existsSync(projectPath)) {
			return projectPath;
		}

		const globalPath = join(this.agentDir, "APPEND_SYSTEM.md");
		if (existsSync(globalPath)) {
			return globalPath;
		}

		return undefined;
	}

	private isUnderPath(target: string, root: string): boolean {
		const normalizedRoot = resolve(root);
		if (target === normalizedRoot) {
			return true;
		}
		const prefix = normalizedRoot.endsWith(sep) ? normalizedRoot : `${normalizedRoot}${sep}`;
		return target.startsWith(prefix);
	}

	private detectExtensionConflicts(extensions: Extension[]): Array<{ path: string; message: string }> {
		const conflicts: Array<{ path: string; message: string }> = [];

		// Track which extension registered each tool and flag
		const toolOwners = new Map<string, string>();
		const flagOwners = new Map<string, string>();

		for (const ext of extensions) {
			// Check tools
			for (const toolName of ext.tools.keys()) {
				const existingOwner = toolOwners.get(toolName);
				if (existingOwner && existingOwner !== ext.path) {
					conflicts.push({
						path: ext.path,
						message: `Tool "${toolName}" conflicts with ${existingOwner}${PIBOLT ? TOOL_CONFLICT_HINT : ""}`,
					});
				} else {
					toolOwners.set(toolName, ext.path);
				}
			}

			// Check flags
			for (const flagName of ext.flags.keys()) {
				const existingOwner = flagOwners.get(flagName);
				if (existingOwner && existingOwner !== ext.path) {
					conflicts.push({
						path: ext.path,
						message: `Flag "--${flagName}" conflicts with ${existingOwner}`,
					});
				} else {
					flagOwners.set(flagName, ext.path);
				}
			}
		}

		return conflicts;
	}
}
