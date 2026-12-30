import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { ModelsError } from "@earendil-works/pi-ai";
import { Markdown, type MarkdownTheme } from "@earendil-works/pi-tui";
import { selectConfig } from "./cli/config-selector.ts";
import { getPiBoltPackageFlagError, isPackageManagementCommand } from "./cli/package-commands.ts";
import { createProjectTrustContext } from "./cli/project-trust.ts";
import {
	APP_NAME,
	COMMAND_NAME,
	CONFIG_DIR_NAME,
	detectInstallChange,
	detectInstallMethod,
	getAgentDir,
	getConfiguredSelfUpdateArgv,
	getPackageDir,
	getSelfUpdateCommand,
	getSelfUpdateUnavailableInstruction,
	makeConfiguredSelfUpdateCommand,
	PACKAGE_NAME,
	PRODUCT_NAME,
	type SelfUpdateCommand,
	type SelfUpdatePackageTarget,
	VERSION,
} from "./config.ts";
import type { InlineExtension } from "./core/extensions/types.ts";
import { ModelRuntime } from "./core/model-runtime.ts";
import { DefaultPackageManager, isOfflineModeEnabled } from "./core/package-manager.ts";
import { isRetiredPackage } from "./core/package-source.ts";
import { type AppMode, resolveProjectTrusted } from "./core/project-trust.ts";
import { DefaultResourceLoader, formatPackageInstallWarning, isBuiltinExtension } from "./core/resource-loader.ts";
import { SettingsManager, type SettingsScope } from "./core/settings-manager.ts";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "./core/trust-manager.ts";
import {
	isPiBoltChannel,
	PIBOLT,
	PIBOLT_INSTALL_COMMAND,
	PIBOLT_NPM_UPDATE_COMMAND,
	type PiBoltChannel,
	piBoltChannel,
	piBoltExecutableIn,
	piBoltInstallDir,
	piBoltInstallMethod,
	piBoltPackageManager,
	piBoltUpdateEnvironment,
	setPiBoltChannel,
} from "./pi-bolt.ts";
import {
	AUTO_UPDATE_ARGUMENT,
	AUTO_UPDATE_LOCK_STALE_MS,
	type AutoUpdateResult,
	autoUpdatePaths,
	readAutoUpdateRecord,
	setSkippedRelease,
	skipsRelease,
	startedRecently,
	writeAutoUpdateRecord,
} from "./pi-bolt-auto-update.ts";
import { buildHasCompiledExtensions, runPiBoltCompile } from "./pi-bolt-compile.ts";
import { fetchReleaseInstaller, type ReleaseInstaller, runReleaseInstaller } from "./pi-bolt-installer.ts";
import { rollbackPiBolt } from "./pi-bolt-rollback.ts";
import { isInProfile, updatePiBoltWindows } from "./pi-bolt-update-windows.ts";
import { stripAnsi } from "./utils/ansi.ts";
import { spawnProcess, spawnProcessSync, waitForChildProcess } from "./utils/child-process.ts";
import { chalk } from "./utils/lazy-packages.ts";
import { getLockfile } from "./utils/lockfile.ts";
import { canonicalizePath, getCwdRelativePath } from "./utils/paths.ts";
import { getPiUserAgent } from "./utils/pi-user-agent.ts";
import { stripBom } from "./utils/text.ts";
import { formatVersionCheckError, getLatestPiRelease, isNewerPackageVersion } from "./utils/version-check.ts";
import {
	cleanupWindowsSelfUpdateQuarantine,
	quarantineWindowsNativeDependencies,
} from "./utils/windows-self-update.ts";

export { getPiBoltPackageFlagError } from "./cli/package-commands.ts";

export type PackageCommand = "install" | "remove" | "update" | "list";

type UpdateTarget =
	| { type: "all" }
	| { type: "self" }
	| { type: "extensions"; source?: string }
	| { type: "models" }
	| { type: "rollback" };

const DEFAULT_INSTALLER_API_BASE = "https://pi.dev/api/installer/releases";
const MANAGED_INSTALL_MARKER = "managed-install.json";
const MANAGED_RELEASE_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function getActiveManagedInstallRoot(): string | undefined {
	const configuredRoot = process.env.PI_MANAGED_INSTALL_ROOT?.trim();
	if (!configuredRoot) return undefined;

	const managedRoot = resolve(configuredRoot);
	const releasesDir = canonicalizePath(join(managedRoot, "releases"));
	// The launcher environment is inherited by child processes. Do not classify a
	// source checkout or another Pi installation launched from managed Pi as managed.
	if (getCwdRelativePath(canonicalizePath(getPackageDir()), releasesDir) === undefined) return undefined;

	const markerPath = join(managedRoot, MANAGED_INSTALL_MARKER);
	let marker: { kind?: unknown; layout?: unknown; schemaVersion?: unknown; entrypoint?: { path?: unknown } };
	try {
		marker = JSON.parse(stripBom(readFileSync(markerPath, "utf8")));
		if (marker.kind !== "pi-managed-install" || marker.schemaVersion !== 1 || marker.layout !== "releases-v1") {
			throw new Error();
		}
	} catch {
		throw new Error(`Managed install marker is missing or invalid: ${markerPath}`);
	}

	// install.ps1 records a Windows entrypoint (C:\...\pi.cmd). WSL can run that install
	// through its sh launcher on Linux Node, where an update would rebuild it with Linux npm.
	const entrypointPath = marker.entrypoint?.path;
	if (
		process.platform !== "win32" &&
		typeof entrypointPath === "string" &&
		/^(?:[A-Za-z]:\\|\\\\)/.test(entrypointPath)
	) {
		throw new Error(
			`This is the Windows installation of ${APP_NAME}, run from WSL. Running the Windows installation from WSL is unsupported, so it cannot update itself here. Update it from Windows, or install ${APP_NAME} in WSL.`,
		);
	}

	return managedRoot;
}

async function fetchInstallerArtifact(url: string, label: string): Promise<string> {
	const response = await fetch(url, { headers: { "User-Agent": getPiUserAgent(VERSION) } });
	if (!response.ok) {
		throw new Error(`Could not download managed installer ${label} from ${url}: HTTP ${response.status}`);
	}
	return await response.text();
}

async function runManagedNpmCi(stageDir: string): Promise<void> {
	// No age-gate override: the release lockfile pins every package, so npm never
	// resolves versions and a configured min-release-age does not apply.
	const args = [
		"ci",
		"--ignore-scripts",
		"--omit=dev",
		"--include=optional",
		"--no-fund",
		"--no-audit",
		"--loglevel=error",
		"--progress=false",
	];
	const code = await waitForChildProcess(spawnProcess("npm", args, { cwd: stageDir, stdio: "inherit" }));
	if (code !== 0) throw new Error(`npm ${args.join(" ")} exited with code ${code ?? "unknown"}`);
}

/**
 * Environment for the managed release smoke test, with the Node.js running this update
 * first on PATH. On Windows the managed launcher runs Pi on the installer's standalone
 * Node without changing PATH, so the release's `node_modules/.bin` shim may otherwise
 * run an older system Node that cannot load the new release.
 */
function getManagedReleaseVerifyEnv(): NodeJS.ProcessEnv {
	const nodeDir = dirname(process.execPath);
	const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
	const currentPath = process.env[pathKey] ?? "";
	return { ...process.env, [pathKey]: [nodeDir, currentPath].filter(Boolean).join(delimiter) };
}

function verifyManagedRelease(releaseDir: string, expectedVersion: string): void {
	const binPath = join(
		releaseDir,
		"node_modules",
		".bin",
		process.platform === "win32" ? `${APP_NAME}.cmd` : APP_NAME,
	);
	const result = spawnProcessSync(binPath, ["--version"], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		env: getManagedReleaseVerifyEnv(),
	});
	if (result.error || result.status !== 0) {
		const reason = result.error?.message || result.stderr.trim() || `exit code ${result.status ?? "unknown"}`;
		throw new Error(`Could not verify managed Pi ${expectedVersion}: ${reason}`);
	}
	const installedVersion = result.stdout.trim();
	if (installedVersion !== expectedVersion) {
		throw new Error(`Managed Pi smoke test returned version ${installedVersion}; expected ${expectedVersion}.`);
	}
}

function activateManagedRelease(managedRoot: string, version: string): void {
	const currentPath = join(managedRoot, "current-version");
	const temporaryPath = join(managedRoot, `current-version.tmp.${process.pid}-${Date.now()}`);
	try {
		writeFileSync(temporaryPath, `${version}\n`);
		renameSync(temporaryPath, currentPath);
	} finally {
		rmSync(temporaryPath, { force: true });
	}
}

// Keep the active release and the one running this update, which other open
// sessions likely still use and which allows rolling back by editing current-version.
function pruneManagedReleases(managedRoot: string, activeVersion: string): void {
	const releasesRoot = join(managedRoot, "releases");
	let entries: string[];
	try {
		entries = readdirSync(releasesRoot);
	} catch {
		return;
	}
	for (const entry of entries) {
		if (entry === activeVersion || entry === VERSION || !MANAGED_RELEASE_VERSION_RE.test(entry)) continue;
		try {
			rmSync(join(releasesRoot, entry), { force: true, recursive: true });
		} catch {
			// Files may be in use (e.g. loaded native modules on Windows); retry on the next update.
		}
	}
}

function cleanupManagedStaging(managedRoot: string): void {
	const stagingRoot = join(managedRoot, "staging");
	try {
		for (const entry of readdirSync(stagingRoot)) {
			if (entry.startsWith("update-")) {
				rmSync(join(stagingRoot, entry), { force: true, recursive: true });
			}
		}
	} catch {
		// The staging directory does not exist yet or is not writable.
	}
}

export function cleanupManagedInstall(): void {
	let managedRoot: string | undefined;
	try {
		managedRoot = getActiveManagedInstallRoot();
	} catch {
		return;
	}
	if (!managedRoot) return;

	try {
		const releaseLock = getLockfile().lockSync(join(managedRoot, "update"), { realpath: false });
		try {
			cleanupManagedStaging(managedRoot);
		} finally {
			releaseLock();
		}
	} catch {
		// A live update owns the staging directory, or cleanup is unavailable.
	}
}

async function runManagedSelfUpdate(managedRoot: string, version: string): Promise<void> {
	if (!MANAGED_RELEASE_VERSION_RE.test(version)) {
		throw new Error(`Invalid managed release version: ${version}`);
	}

	let releaseLock: () => Promise<void>;
	try {
		releaseLock = await getLockfile().lock(join(managedRoot, "update"), { realpath: false });
	} catch (error: unknown) {
		if (error instanceof Error && "code" in error && error.code === "ELOCKED") {
			throw new Error("Another managed Pi update is already running.");
		}
		throw error;
	}

	let stageDir: string | undefined;
	try {
		cleanupManagedStaging(managedRoot);
		const installerApiBase = (process.env.PI_INSTALLER_API_BASE?.trim() || DEFAULT_INSTALLER_API_BASE).replace(
			/\/+$/,
			"",
		);
		const releaseUrl = `${installerApiBase}/${encodeURIComponent(version)}`;
		const stagingRoot = join(managedRoot, "staging");
		const releasesRoot = join(managedRoot, "releases");
		mkdirSync(releasesRoot, { recursive: true });
		const releaseDir = join(releasesRoot, version);
		if (existsSync(releaseDir)) {
			verifyManagedRelease(releaseDir, version);
			activateManagedRelease(managedRoot, version);
			pruneManagedReleases(managedRoot, version);
			return;
		}

		mkdirSync(stagingRoot, { recursive: true });
		stageDir = mkdtempSync(join(stagingRoot, "update-"));
		const [packageJsonContent, packageLockContent] = await Promise.all([
			fetchInstallerArtifact(`${releaseUrl}/package.json`, "package.json"),
			fetchInstallerArtifact(`${releaseUrl}/package-lock.json`, "package-lock.json"),
		]);
		writeFileSync(join(stageDir, "package.json"), packageJsonContent);
		writeFileSync(join(stageDir, "package-lock.json"), packageLockContent);

		await runManagedNpmCi(stageDir);
		verifyManagedRelease(stageDir, version);
		renameSync(stageDir, releaseDir);
		activateManagedRelease(managedRoot, version);
		pruneManagedReleases(managedRoot, version);
	} finally {
		if (stageDir) rmSync(stageDir, { force: true, recursive: true });
		await releaseLock();
	}
}

const SELF_UPDATE_NOTE_MARKDOWN_THEME: MarkdownTheme = {
	heading: (text) => chalk.bold(chalk.yellow(text)),
	link: (text) => chalk.cyan(text),
	linkUrl: (text) => chalk.dim(text),
	code: (text) => chalk.yellow(text),
	codeBlock: (text) => chalk.dim(text),
	codeBlockBorder: (text) => chalk.dim(text),
	quote: (text) => chalk.dim(text),
	quoteBorder: (text) => chalk.dim(text),
	hr: (text) => chalk.dim(text),
	listBullet: (text) => chalk.yellow(text),
	bold: (text) => chalk.bold(text),
	italic: (text) => chalk.italic(text),
	strikethrough: (text) => chalk.strikethrough(text),
	underline: (text) => chalk.underline(text),
};

interface PackageCommandOptions {
	command: PackageCommand;
	source?: string;
	updateTarget?: UpdateTarget;
	showExtensionsSkippedNote: boolean;
	local: boolean;
	piBolt: boolean;
	force: boolean;
	projectTrustOverride?: boolean;
	help: boolean;
	invalidOption?: string;
	invalidArgument?: string;
	missingOptionValue?: string;
	conflictingOptions?: string;
	/** Pi-Bolt: the release channel to switch to (`--channel`). */
	channel?: PiBoltChannel;
}

/** Prints the settings errors since the last call as warnings. Returns the settings files they are about. */
function reportSettingsErrors(settingsManager: SettingsManager, context: string): Set<SettingsScope> {
	const errors = settingsManager.drainErrors();
	for (const { scope, error } of errors) {
		console.error(chalk.yellow(`Warning (${context}, ${scope} settings): ${error.message}`));
		if (error.stack) {
			console.error(chalk.dim(error.stack));
		}
	}
	return new Set(errors.map(({ scope }) => scope));
}

function getPackageCommandUsage(command: PackageCommand): string {
	switch (command) {
		case "install":
			return `${COMMAND_NAME} install <source> [-l]${PIBOLT ? " [--pi-bolt]" : ""} [--approve|--no-approve]`;
		case "remove":
			return `${COMMAND_NAME} remove <source> [-l]${PIBOLT ? " [--pi-bolt]" : ""} [--approve|--no-approve]`;
		case "update":
			return `${COMMAND_NAME} update [source|self|pi] [--self|--extensions|--models|--all] [--extension <source>] [--approve|--no-approve] [--force]${PIBOLT ? " [--channel stable|beta] [--rollback]" : ""}`;
		case "list":
			return `${COMMAND_NAME} list [--approve|--no-approve]`;
	}
}

const CONFIG_COMMAND_USAGE = `${COMMAND_NAME} config [-l] [--approve|--no-approve]`;

function printConfigCommandHelp(): void {
	console.log(`${chalk.bold("Usage:")}
  ${CONFIG_COMMAND_USAGE}

Open the resource configuration TUI to enable or disable package resources.
Without -l, starts in global settings (~/${CONFIG_DIR_NAME}/agent/settings.json).
Press Tab in the TUI to switch between global and project-local modes.

Options:
  -l, --local       Edit project overrides (${CONFIG_DIR_NAME}/settings.json)
  -a, --approve     Trust project-local files for this command with -l
  -na, --no-approve Ignore project-local files for this command with -l
`);
}

function printPackageCommandHelp(command: PackageCommand): void {
	switch (command) {
		case "install":
			console.log(`${chalk.bold("Usage:")}
  ${getPackageCommandUsage("install")}

Install a package and add it to settings.

Options:
  -l, --local       Install project-locally (${CONFIG_DIR_NAME}/settings.json)
${PIBOLT ? "  --pi-bolt        Write Pi-Bolt-only package declarations (installed files remain shared)\n" : ""}  -a, --approve     Trust project-local files for this command
  -na, --no-approve Ignore project-local files for this command

Examples:
  ${COMMAND_NAME} install npm:@foo/bar
  ${COMMAND_NAME} install git:github.com/user/repo
  ${COMMAND_NAME} install git:git@github.com:user/repo
  ${COMMAND_NAME} install https://github.com/user/repo
  ${COMMAND_NAME} install ssh://git@github.com/user/repo
  ${COMMAND_NAME} install ./local/path
`);
			return;

		case "remove":
			console.log(`${chalk.bold("Usage:")}
  ${getPackageCommandUsage("remove")}

Remove a package and its source from settings.
Alias: ${COMMAND_NAME} uninstall <source> [-l]

Options:
  -l, --local       Remove from project settings (${CONFIG_DIR_NAME}/settings.json)
${PIBOLT ? "  --pi-bolt        Remove or exclude only for Pi-Bolt (keep shared declarations/files)\n" : ""}  -a, --approve     Trust project-local files for this command
  -na, --no-approve Ignore project-local files for this command

Examples:
  ${COMMAND_NAME} remove npm:@foo/bar
  ${COMMAND_NAME} uninstall npm:@foo/bar
`);
			return;

		case "update":
			console.log(`${chalk.bold("Usage:")}
  ${getPackageCommandUsage("update")}

Update ${PRODUCT_NAME}, installed packages, or model catalogs.

Options:
  --self                  Update ${PRODUCT_NAME} only (default when no target is given)
  --extensions            Update installed packages only
  --models                Refresh model catalogs only
  --all                   Update ${PRODUCT_NAME} and installed packages
  --extension <source>    Update one package only
  -a, --approve           Trust project-local files for this command
  -na, --no-approve       Ignore project-local files for this command
  --force                 Reinstall ${PRODUCT_NAME} even if the current version is latest${
		PIBOLT
			? `
  --channel stable|beta   Take the latest release (stable, the default) or the newest, pre-releases included (beta),
                          from now on
  --rollback              Go back to the build the last update replaced (again: forward again)`
			: ""
  }

Short forms:
  ${COMMAND_NAME} update                Update ${PRODUCT_NAME} only
  ${COMMAND_NAME} update --all          Update ${PRODUCT_NAME} and all extensions
  ${COMMAND_NAME} update --models       Refresh model catalogs only
  ${COMMAND_NAME} update <source>       Update one package
  ${COMMAND_NAME} update pi             Update ${PRODUCT_NAME} only (self works as alias to pi)
`);
			return;

		case "list":
			console.log(`${chalk.bold("Usage:")}
  ${getPackageCommandUsage("list")}

List installed packages from user and project settings.

Options:
  -a, --approve      Trust project-local files for this command
  -na, --no-approve  Ignore project-local files for this command
`);
			return;
	}
}

function parsePackageCommand(args: string[]): PackageCommandOptions | undefined {
	const [rawCommand, ...rest] = args;
	if (!isPackageManagementCommand(rawCommand)) return undefined;
	const command: PackageCommand = rawCommand === "uninstall" ? "remove" : rawCommand;

	let local = false;
	let piBolt = false;
	let force = false;
	let projectTrustOverride: boolean | undefined;
	let help = false;
	let invalidOption: string | undefined;
	let invalidArgument: string | undefined;
	let missingOptionValue: string | undefined;
	let conflictingOptions: string | undefined;
	let source: string | undefined;
	let selfFlag = false;
	let extensionsFlag = false;
	let modelsFlag = false;
	let allFlag = false;
	let extensionFlagSource: string | undefined;
	let rollbackFlag = false;
	let channel: PiBoltChannel | undefined;

	for (let index = 0; index < rest.length; index++) {
		const arg = rest[index];
		if (arg === "-h" || arg === "--help") {
			help = true;
			continue;
		}

		if (arg === "--pi-bolt") {
			if (PIBOLT !== undefined && (command === "install" || command === "remove")) piBolt = true;
			else invalidOption = invalidOption ?? arg;
			continue;
		}

		if (arg === "-l" || arg === "--local") {
			if (command === "install" || command === "remove") {
				local = true;
			} else {
				invalidOption = invalidOption ?? arg;
			}
			continue;
		}

		if (arg === "--self") {
			if (command === "update") {
				selfFlag = true;
			} else {
				invalidOption = invalidOption ?? arg;
			}
			continue;
		}

		if (arg === "--extensions") {
			if (command === "update") {
				extensionsFlag = true;
			} else {
				invalidOption = invalidOption ?? arg;
			}
			continue;
		}

		if (arg === "--models") {
			if (command === "update") {
				modelsFlag = true;
			} else {
				invalidOption = invalidOption ?? arg;
			}
			continue;
		}

		if (arg === "--all") {
			if (command === "update") {
				allFlag = true;
			} else {
				invalidOption = invalidOption ?? arg;
			}
			continue;
		}

		if (arg === "--approve" || arg === "-a") {
			projectTrustOverride = true;
			continue;
		}

		if (arg === "--no-approve" || arg === "-na") {
			projectTrustOverride = false;
			continue;
		}

		if (arg === "--force") {
			if (command === "update") {
				force = true;
			} else {
				invalidOption = invalidOption ?? arg;
			}
			continue;
		}

		// Pi-Bolt's: the build before the last update back, and which releases updates take (pi-bolt-rollback.ts, pi-bolt.ts).
		if (arg === "--rollback") {
			if (command === "update" && PIBOLT) {
				rollbackFlag = true;
			} else {
				invalidOption = invalidOption ?? arg;
			}
			continue;
		}

		if (arg === "--channel") {
			if (command !== "update" || !PIBOLT) {
				invalidOption = invalidOption ?? arg;
				continue;
			}
			const value = rest[index + 1];
			if (!value || value.startsWith("-")) {
				missingOptionValue = missingOptionValue ?? arg;
			} else if (isPiBoltChannel(value)) {
				channel = value;
				index++;
			} else {
				conflictingOptions = conflictingOptions ?? "--channel takes stable or beta";
				index++;
			}
			continue;
		}

		if (arg === "--extension") {
			if (command !== "update") {
				invalidOption = invalidOption ?? arg;
				continue;
			}

			const value = rest[index + 1];
			if (!value || value.startsWith("-")) {
				missingOptionValue = missingOptionValue ?? arg;
			} else if (extensionFlagSource) {
				conflictingOptions = conflictingOptions ?? "--extension can only be provided once";
				index++;
			} else {
				extensionFlagSource = value;
				index++;
			}
			continue;
		}

		if (arg.startsWith("-")) {
			invalidOption = invalidOption ?? arg;
			continue;
		}

		if (!source) {
			source = arg;
		} else {
			invalidArgument = invalidArgument ?? arg;
		}
	}

	let updateTarget: UpdateTarget | undefined;
	let showExtensionsSkippedNote = false;
	if (command === "update") {
		if (allFlag && (selfFlag || extensionsFlag || modelsFlag || extensionFlagSource)) {
			conflictingOptions =
				conflictingOptions ?? "--all cannot be combined with --self, --extensions, --models, or --extension";
		}
		if (allFlag && source) {
			conflictingOptions = conflictingOptions ?? "--all cannot be combined with a positional source";
		}

		if (rollbackFlag) {
			if (selfFlag || extensionsFlag || allFlag || modelsFlag || extensionFlagSource || source || channel || force) {
				conflictingOptions = conflictingOptions ?? "--rollback is not combined with other update options";
			}
			updateTarget = { type: "rollback" };
		} else if (modelsFlag) {
			if (selfFlag || extensionsFlag || allFlag || extensionFlagSource) {
				conflictingOptions =
					conflictingOptions ?? "--models cannot be combined with --self, --extensions, --all, or --extension";
			}
			if (source) {
				conflictingOptions = conflictingOptions ?? "--models cannot be combined with a positional source";
			}
			if (channel) {
				conflictingOptions = conflictingOptions ?? "--models cannot be combined with --channel";
			}
			updateTarget = { type: "models" };
		} else if (extensionFlagSource) {
			if (selfFlag || extensionsFlag || allFlag) {
				conflictingOptions =
					conflictingOptions ?? "--extension cannot be combined with --self, --extensions, or --all";
			}
			if (source) {
				conflictingOptions = conflictingOptions ?? "--extension cannot be combined with a positional source";
			}
			updateTarget = { type: "extensions", source: extensionFlagSource };
		} else if (source) {
			const sourceIsSelf = source === "self" || source === "pi";
			if (sourceIsSelf) {
				updateTarget = extensionsFlag ? { type: "all" } : { type: "self" };
			} else {
				if (extensionsFlag || selfFlag || allFlag) {
					conflictingOptions =
						conflictingOptions ??
						"positional update targets cannot be combined with --self, --extensions, or --all";
				}
				updateTarget = { type: "extensions", source };
			}
		} else if (allFlag) {
			updateTarget = { type: "all" };
		} else if (selfFlag && extensionsFlag) {
			updateTarget = { type: "all" };
		} else if (selfFlag) {
			updateTarget = { type: "self" };
		} else if (extensionsFlag) {
			updateTarget = { type: "extensions" };
		} else {
			updateTarget = { type: "self" };
			showExtensionsSkippedNote = true;
		}
	}

	return {
		command,
		source,
		updateTarget,
		channel,
		showExtensionsSkippedNote,
		local,
		piBolt,
		force,
		projectTrustOverride,
		help,
		invalidOption,
		invalidArgument,
		missingOptionValue,
		conflictingOptions,
	};
}

function updateTargetIncludesSelf(target: UpdateTarget): boolean {
	return target.type === "all" || target.type === "self";
}

function updateTargetIncludesExtensions(target: UpdateTarget): boolean {
	return target.type === "all" || target.type === "extensions";
}

async function refreshModelCatalogs(agentDir: string): Promise<void> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 15_000);
	try {
		const modelRuntime = await ModelRuntime.create({
			authPath: join(agentDir, "auth.json"),
			modelsPath: join(agentDir, "models.json"),
			allowModelNetwork: false,
			signal: controller.signal,
		});
		const result = await modelRuntime.refresh({
			allowNetwork: true,
			force: true,
			signal: controller.signal,
		});
		if (result.aborted) {
			throw new Error("Model catalog refresh timed out.");
		}
		const failures: string[] = [];
		for (const [provider, error] of result.errors) {
			// A stale login only affects that provider's catalog; the others are still worth refreshing.
			if (error instanceof ModelsError && error.code === "oauth") {
				console.warn(
					chalk.yellow(
						`Warning: skipped model catalog for ${provider}: ${error.message}\nLog in again with \`${COMMAND_NAME} auth login ${provider}\` to refresh it.`,
					),
				);
			} else {
				failures.push(`${provider}: ${error.message}`);
			}
		}
		if (failures.length > 0) {
			throw new Error(`Could not refresh model catalogs: ${failures.join("; ")}`);
		}
	} finally {
		clearTimeout(timeout);
	}
	console.log(chalk.green("Model catalogs refreshed"));
}

function printSelfUpdateUnavailable(
	npmCommand?: string[],
	updatePackageTarget: SelfUpdatePackageTarget = PACKAGE_NAME,
): void {
	console.error(`error: ${COMMAND_NAME} cannot self-update this installation.`);
	console.error(getSelfUpdateUnavailableInstruction(PACKAGE_NAME, npmCommand, updatePackageTarget));
	console.error(
		`To make \`${APP_NAME} update\` run your own update command, set PI_SELF_UPDATE_COMMAND or the selfUpdateCommand setting.`,
	);

	const entrypoint = process.argv[1];
	if (entrypoint) {
		console.error("");
		console.error(`Location of ${COMMAND_NAME} executable: ${entrypoint}`);
	}
}

function printSelfUpdateFallback(command: SelfUpdateCommand): void {
	console.error(chalk.dim(`If this keeps failing, run this command yourself: ${command.display}`));
}

function printPnpmSelfUpdateMetadataHint(): void {
	console.error(chalk.yellow("If pnpm reports missing package versions, its cached registry metadata may be stale."));
	console.error(chalk.yellow(`Run \`pnpm store prune\` and retry \`${COMMAND_NAME} update --self\`.`));
}

function printSelfUpdateNote(note: string): void {
	const trimmedNote = note.trim();
	if (!trimmedNote) {
		return;
	}

	console.log();
	console.log(chalk.bold(chalk.yellow("Update note")));
	try {
		const width = Math.max(20, process.stdout.columns ?? 80);
		const renderedLines = new Markdown(trimmedNote, 0, 0, SELF_UPDATE_NOTE_MARKDOWN_THEME)
			.render(width)
			.map((line) => line.trimEnd());
		console.log(renderedLines.join("\n"));
	} catch {
		console.log(trimmedNote);
	}
	console.log();
}

interface SelfUpdatePlan {
	packageName: string;
	installSpec: string;
	version: string;
	shouldRun: boolean;
	note?: string;
}

async function getSelfUpdatePlan(force: boolean): Promise<SelfUpdatePlan> {
	// (A Pi-Bolt build is versioned, and updated, as Pi-Bolt.)
	const currentVersion = PIBOLT ? PIBOLT.version : VERSION;
	// (Pi-Bolt: how to update without it, as the installation was installed.)
	const method = PIBOLT ? piBoltInstallMethod() : undefined;
	const fallback =
		method === undefined
			? ""
			: ` You can update without it: ${method === "npm" ? PIBOLT_NPM_UPDATE_COMMAND : (piBoltPackageManager(method)?.update ?? PIBOLT_INSTALL_COMMAND)}`;
	let latestRelease: Awaited<ReturnType<typeof getLatestPiRelease>>;
	try {
		latestRelease = await getLatestPiRelease(currentVersion, { retry: true });
	} catch (error: unknown) {
		throw new Error(
			// (The reasons may end with a period already: "The operation timed out.")
			`Could not determine latest ${COMMAND_NAME} version: ${formatVersionCheckError(error).replace(/\.+$/, "")}.${fallback}`,
			{ cause: error },
		);
	}
	if (!latestRelease) {
		const offline = process.env.PI_OFFLINE ? " (PI_OFFLINE is set)" : "";
		throw new Error(`Could not determine latest ${COMMAND_NAME} version${offline}.${fallback}`);
	}

	const packageName = latestRelease.packageName ?? PACKAGE_NAME;
	const installSpec = `${packageName}@${latestRelease.version}`;
	if (force || packageName !== PACKAGE_NAME || isNewerPackageVersion(latestRelease.version, currentVersion)) {
		return {
			packageName,
			installSpec,
			version: latestRelease.version,
			...(latestRelease.note ? { note: latestRelease.note } : {}),
			shouldRun: true,
		};
	}

	const channelNote = PIBOLT && piBoltChannel() === "beta" ? ", beta channel" : "";
	console.log(
		chalk.green(`${PIBOLT ? "Pi-Bolt" : APP_NAME} is already up to date (v${currentVersion}${channelNote})`),
	);
	return { packageName, installSpec, version: latestRelease.version, shouldRun: false };
}

/**
 * Updates a Pi-Bolt installation to the latest release: the installer, run again, replaces the executable in place (same
 * variant, same folder). One installed with the npm package, Homebrew, Scoop, mise or Nix is updated with the package manager
 * instead.
 */
async function runPiBoltSelfUpdate(version: string, options: { reinstall?: boolean } = {}): Promise<boolean> {
	const method = piBoltInstallMethod();
	if (method === "npm") {
		console.log(
			`Pi-Bolt ${version} is out. This Pi-Bolt was installed with the npm package: update it with the package manager that installed it:`,
		);
		console.log(`  ${PIBOLT_NPM_UPDATE_COMMAND}      (or: bun add -g --trust pi-bolt@latest)`);
		return false;
	}
	// (Homebrew, Scoop, mise and Nix own the folder: the installer would replace files they keep track of.)
	const manager = piBoltPackageManager(method);
	if (manager) {
		console.log(`This Pi-Bolt was installed with ${manager.name}. Update it with ${manager.name}:`);
		console.log(`  ${manager.update}`);
		if (manager.updateOtherwise) console.log(manager.updateOtherwise);
		return false;
	}
	// On Windows, without PowerShell (#82): a program that starts PowerShell to download a script and run it is what malware does,
	// and antivirus stops it as such. Only the installation this executable runs from, under the profile: outside it, install.ps1
	// manages the folder's permissions.
	const runningFrom = piBoltInstallDir();
	if (process.platform === "win32" && runningFrom && isInProfile(runningFrom)) {
		return runPiBoltWindowsUpdate(version, runningFrom, options);
	}
	// The release's own installer, checked against its signed checksums before it runs (pi-bolt-installer.ts).
	let installer: ReleaseInstaller;
	try {
		installer = await fetchReleaseInstaller(version);
	} catch (error) {
		console.error(chalk.red(`Error: ${error instanceof Error ? error.message : String(error)}`));
		return false;
	}
	if (installer.script) {
		console.log(chalk.dim(`Updating Pi-Bolt to ${version} with its ${installer.name} (signature verified)...`));
	} else {
		console.log(
			chalk.yellow(
				`Pi-Bolt ${version} does not list ${installer.name} in its signed SHA256SUMS (releases up to 1.0.1): the installer is not checked before it runs. The installer still checks the release's signature.`,
			),
		);
		console.log(chalk.dim(`Updating Pi-Bolt to ${version} with ${PIBOLT_INSTALL_COMMAND}...`));
	}
	const status = await runReleaseInstaller(installer, piBoltUpdateEnvironment(version)).catch((error: unknown) => {
		console.error(chalk.red(`Error: ${error instanceof Error ? error.message : String(error)}`));
		return 1;
	});
	if (status !== 0) {
		console.error(chalk.red(`The installer did not finish. You can run it yourself: ${PIBOLT_INSTALL_COMMAND}`));
		return false;
	}
	// What is there now says which version it is: an update that left the old one in place is not reported as done.
	const installed = piBoltExecutableIn(piBoltUpdateEnvironment(version).PIBOLT_INSTALL ?? "");
	const check = spawnProcessSync(installed, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	// ("Pi-Bolt 0.8.1, Pi 1.0.3, win32-x64, JIT off", or before 1.5.0 "1.0.3 (Pi-Bolt 0.8.1, win32-x64, JIT off)": with the
	// comma, 0.8.10 is not taken for 0.8.1.)
	if (check.status !== 0 || !check.stdout.includes(`Pi-Bolt ${version},`)) {
		console.error(chalk.red(`The installer finished, but ${installed} is not Pi-Bolt ${version}.`));
		console.error(chalk.red(`You can run the installer yourself: ${PIBOLT_INSTALL_COMMAND}`));
		return false;
	}
	// (An update to the latest release ends what a rollback kept automatic updates from installing; the reinstall of
	// `pi-bolt compile --off` does not.)
	if (!options.reinstall && runningFrom) setSkippedRelease(runningFrom, undefined);
	console.log(
		chalk.green(
			options.reinstall
				? `Installed Pi-Bolt ${version} again`
				: `Updated Pi-Bolt from ${PIBOLT?.version} to ${version}`,
		),
	);
	// (Extensions compiled into the build it replaced load from their files now: the installer said so, and how to compile
	// them in again. An update compiles nothing.)
	return true;
}

/**
 * `pi-bolt update --background`, which a session starts (pi-bolt-auto-update.ts): with the lock, when no other runs, the
 * update `pi-bolt update` makes, to the latest release of the installation's channel, its output going to the session's log
 * file and how it ended to <install>/auto-update.json. Returns 0 when it ran (whatever it found), 1 when it could not.
 */
async function runPiBoltBackgroundUpdate(currentVersion: string): Promise<number> {
	const installDir = piBoltInstallDir();
	if (!installDir) return 1;
	let release: () => Promise<void>;
	try {
		release = await getLockfile().lock(autoUpdatePaths(installDir).lock, {
			realpath: false,
			stale: AUTO_UPDATE_LOCK_STALE_MS,
			// (A lock it could not renew is taken over by the next update after AUTO_UPDATE_LOCK_STALE_MS: nothing to stop here.)
			onCompromised: () => {},
		});
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ELOCKED") {
			console.log("Another Pi-Bolt is updating this installation.");
			return 0;
		}
		throw error;
	}
	const checkedAt = Date.now();
	// Another Pi-Bolt that started at the same moment may have run its update and let go of the lock before this one took it.
	if (startedRecently(readAutoUpdateRecord(installDir), checkedAt)) {
		await release();
		console.log("Another Pi-Bolt updated this installation less than a day ago.");
		return 0;
	}
	let result: AutoUpdateResult;
	try {
		// (The log is this update's from here; until now it was the last one's.)
		truncateSync(autoUpdatePaths(installDir).log);
	} catch {
		// No log: run by hand, not by a session.
	}
	try {
		writeAutoUpdateRecord(installDir, { checkedAt });
		result = await backgroundUpdate(currentVersion, installDir);
	} catch (error) {
		result = { kind: "failed", reason: error instanceof Error ? error.message : String(error) };
	}
	try {
		writeAutoUpdateRecord(installDir, { checkedAt, result });
	} finally {
		await release();
	}
	return 0;
}

/** The background update's lookup and update, and how it ended: what runPiBoltSelfUpdate prints, kept for its reason. */
async function backgroundUpdate(currentVersion: string, installDir: string): Promise<AutoUpdateResult> {
	const latest = await getLatestPiRelease(currentVersion, { retry: true });
	if (!latest) return { kind: "failed", reason: "the latest release could not be found" };
	if (!isNewerPackageVersion(latest.version, currentVersion)) return { kind: "current", version: currentVersion };
	// (The release `pi-bolt update --rollback` went back from stays rolled back: only a newer one is installed.)
	if (skipsRelease(installDir, latest.version)) return { kind: "skipped", version: latest.version };
	// (Extensions compiled into this build load from their files in the new one: an update compiles nothing.)
	const compiledBefore =
		buildHasCompiledExtensions(dirname(process.execPath)) && existsSync(join(installDir, "compile.json"));
	const errors: string[] = [];
	const error = console.error;
	console.error = (...args: unknown[]) => {
		errors.push(args.map(String).join(" "));
		error(...args);
	};
	let installed: boolean;
	try {
		installed = await runPiBoltSelfUpdate(latest.version);
	} finally {
		console.error = error;
	}
	if (!installed) {
		// (The first line runPiBoltSelfUpdate printed: "Error: <why>", without its colors.)
		const reason = stripAnsi(errors[0] ?? "")
			.replace(/^Error: /, "")
			.replace(/\.$/, "");
		return { kind: "failed", reason: reason || "the update did not finish", version: latest.version };
	}
	return { kind: "installed", version: latest.version, ...(compiledBefore ? { extensionsFromFiles: true } : {}) };
}

/** `pi-bolt update` on Windows for the installation in `installDir` (this executable's), without the installer. */
async function runPiBoltWindowsUpdate(
	version: string,
	installDir: string,
	options: { reinstall?: boolean },
): Promise<boolean> {
	console.log(chalk.dim(`Updating Pi-Bolt to ${version}...`));
	try {
		await updatePiBoltWindows(version, installDir, PIBOLT?.variant ?? "x64");
	} catch (error) {
		console.error(chalk.red(`Error: ${error instanceof Error ? error.message : String(error)}`));
		console.error(
			chalk.red(`The update did not finish. You can run the installer yourself: ${PIBOLT_INSTALL_COMMAND}`),
		);
		return false;
	}
	const installed = piBoltExecutableIn(installDir);
	const check = spawnProcessSync(installed, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	if (check.status !== 0 || !check.stdout.includes(`Pi-Bolt ${version},`)) {
		console.error(chalk.red(`The update finished, but ${installed} is not Pi-Bolt ${version}.`));
		console.error(chalk.red(`You can run the installer yourself: ${PIBOLT_INSTALL_COMMAND}`));
		return false;
	}
	if (!options.reinstall) setSkippedRelease(installDir, undefined);
	console.log(
		chalk.green(
			options.reinstall
				? `Installed Pi-Bolt ${version} again`
				: `Updated Pi-Bolt from ${PIBOLT?.version} to ${version}`,
		),
	);
	// (Nothing is compiled: Windows builds have no extensions compiled in.)
	return true;
}

async function runSelfUpdate(command: SelfUpdateCommand): Promise<void> {
	console.log(chalk.dim(`Updating ${COMMAND_NAME} with ${command.display}...`));
	for (const step of command.steps ?? [command]) {
		await new Promise<void>((resolve, reject) => {
			const child = spawnProcess(step.command, step.args, {
				stdio: "inherit",
			});
			child.on("error", (error) => {
				reject(error);
			});
			child.on("close", (code, signal) => {
				if (code === 0) {
					resolve();
				} else if (signal) {
					reject(new Error(`${step.display} terminated by signal ${signal}`));
				} else {
					reject(new Error(`${step.display} exited with code ${code ?? "unknown"}`));
				}
			});
		});
	}
}

/** Run the user-configured self-update command, then report the version installed on disk. */
async function runConfiguredSelfUpdate(argv: string[], plan: SelfUpdatePlan): Promise<void> {
	// (Pi-Bolt: the release is Pi-Bolt's, and so is the package of that version; Pi's package with it would be another Pi.)
	const command = makeConfiguredSelfUpdateCommand(argv, PIBOLT ? { ...plan, packageName: "pi-bolt" } : plan);
	if (plan.note) {
		printSelfUpdateNote(plan.note);
	}
	try {
		await runSelfUpdate(command);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : "Unknown self-update command error";
		console.error(chalk.red(`Error: ${message}`));
		process.exitCode = 1;
		return;
	}
	// Exit code 0 does not prove an update. Wrappers such as mise or Nix install each version into a
	// new directory and leave this installation untouched, so fall back to the pi on PATH.
	const change = detectInstallChange();
	const installedVersion =
		change?.kind === "updated" && change.version === plan.version ? change.version : readVersionOnPath();
	if (installedVersion === plan.version) {
		console.log(
			chalk.green(
				PIBOLT
					? `Updated Pi-Bolt from ${PIBOLT.version} to ${plan.version}`
					: `Updated ${APP_NAME} from ${VERSION} to ${plan.version}`,
			),
		);
		return;
	}
	console.log(
		chalk.yellow(
			`Ran ${command.display}, but \`${COMMAND_NAME} --version\` reports ${installedVersion ?? "no version"}, not ${plan.version}.`,
		),
	);
}

/** Version printed by `pi --version` (Pi-Bolt: its own in `pi-bolt --version`) as resolved from PATH, the one the user runs next. */
function readVersionOnPath(): string | undefined {
	// PI_PACKAGE_DIR points at this installation and would make the new pi report the old version.
	const { PI_PACKAGE_DIR: _, ...env } = process.env;
	const result = spawnProcessSync(COMMAND_NAME, ["--version"], {
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "pipe"],
		env,
	});
	if (result.status !== 0) return undefined;
	// ("Pi-Bolt 1.5.0, Pi 1.10.0, linux-x64, JIT off")
	if (PIBOLT) return /Pi-Bolt (\d+\.\d+\.\d+)/.exec(result.stdout)?.[1];
	return result.stdout.trim() || undefined;
}

/**
 * Installed launcher (the package's `bin` entry) of the package `packageName` installed next to
 * this one, or undefined when its package.json has none.
 */
function getInstalledLauncherPath(packageName: string): string | undefined {
	const currentPackageDir = getPackageDir();
	// Both packages live under the same node_modules root; scoped names add one directory level.
	const nodeModulesRoot = resolve(currentPackageDir, ...PACKAGE_NAME.split("/").map(() => ".."));
	const packageDir =
		packageName === PACKAGE_NAME ? currentPackageDir : join(nodeModulesRoot, ...packageName.split("/"));
	// package.json is file input: validate the bin field's shape.
	const packageJson: { bin?: unknown } = JSON.parse(stripBom(readFileSync(join(packageDir, "package.json"), "utf8")));
	const bin = packageJson.bin;
	const relativePath =
		typeof bin === "string"
			? bin
			: bin && typeof bin === "object"
				? (bin as Record<string, unknown>)[APP_NAME]
				: undefined;
	return typeof relativePath === "string" ? join(packageDir, relativePath) : undefined;
}

/**
 * The launcher's shebang when the user changed it to run pi on Bun (`#!/usr/bin/env bun`).
 * A Bun global install keeps the published `#!/usr/bin/env node`, so such users edit it, and
 * `bun install -g` replaces the file on every update.
 */
function readBunLauncherShebang(): string | undefined {
	try {
		const launcherPath = getInstalledLauncherPath(PACKAGE_NAME);
		if (!launcherPath) return undefined;
		const firstLine = readFileSync(launcherPath, "utf8").split("\n", 1)[0].replace(/\r$/, "");
		return /^#!.*[/\s]bun(?:\s|$)/.test(firstLine) ? firstLine : undefined;
	} catch {
		return undefined;
	}
}

/** Put `shebang` back as the first line of the freshly installed launcher of `packageName`. */
function restoreLauncherShebang(packageName: string, shebang: string): void {
	let launcherPath: string | undefined;
	try {
		launcherPath = getInstalledLauncherPath(packageName);
		if (!launcherPath) return;
		const content = readFileSync(launcherPath, "utf8");
		if (!content.startsWith("#!")) return;
		const newlineIndex = content.indexOf("\n");
		const firstLine = (newlineIndex === -1 ? content : content.slice(0, newlineIndex)).replace(/\r$/, "");
		if (firstLine === shebang) return;
		const rest = newlineIndex === -1 ? "\n" : content.slice(newlineIndex);
		// Bun links installed files from its cache (hardlinks on Linux), so writing in place would
		// change the cached copy too. Write a new file and rename it over the launcher instead.
		const temporaryPath = `${launcherPath}.tmp.${process.pid}-${Date.now()}`;
		try {
			writeFileSync(temporaryPath, `${shebang}${rest}`, { mode: statSync(launcherPath).mode & 0o7777 });
			renameSync(temporaryPath, launcherPath);
		} finally {
			rmSync(temporaryPath, { force: true });
		}
		console.log(chalk.dim(`Kept ${shebang} in ${launcherPath}`));
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(
			chalk.yellow(
				`Warning: could not restore ${shebang} in ${launcherPath ?? `the ${packageName} launcher`}: ${message}`,
			),
		);
	}
}

function prepareWindowsNpmSelfUpdate(): void {
	if (process.platform !== "win32") {
		return;
	}

	const packageDir = getPackageDir();
	cleanupWindowsSelfUpdateQuarantine(packageDir);
	quarantineWindowsNativeDependencies(packageDir);
}

export interface PackageCommandRuntimeOptions {
	extensionFactories?: InlineExtension[];
}

interface CommandSettingsResult {
	settingsManager: SettingsManager;
	projectTrustWarnings: string[];
}

function getCommandAppMode(): AppMode {
	return process.stdin.isTTY && process.stdout.isTTY ? "interactive" : "print";
}

function reportProjectTrustWarnings(warnings: readonly string[]): void {
	for (const warning of warnings) {
		console.error(chalk.yellow(`Warning: ${warning}`));
	}
}

async function createCommandSettingsManager(options: {
	cwd: string;
	agentDir: string;
	projectTrustOverride?: boolean;
	useSavedProjectTrustOnly?: boolean;
	extensionFactories?: InlineExtension[];
}): Promise<CommandSettingsResult> {
	const settingsManager = SettingsManager.create(options.cwd, options.agentDir, { projectTrusted: false });
	const projectTrustWarnings: string[] = [];
	const trustStore = new ProjectTrustStore(options.agentDir);
	if (options.useSavedProjectTrustOnly) {
		const savedProjectTrusted = trustStore.get(options.cwd) === true;
		settingsManager.setProjectTrusted(options.projectTrustOverride ?? savedProjectTrusted);
		return { settingsManager, projectTrustWarnings };
	}

	const appMode = getCommandAppMode();
	const extensionsResult =
		options.projectTrustOverride === undefined && hasTrustRequiringProjectResources(options.cwd)
			? await new DefaultResourceLoader({
					cwd: options.cwd,
					agentDir: options.agentDir,
					settingsManager,
					extensionFactories: options.extensionFactories,
				}).loadProjectTrustExtensions()
			: undefined;
	for (const error of extensionsResult?.errors ?? []) {
		projectTrustWarnings.push(`Failed to load extension "${error.path}": ${error.error}`);
	}

	const projectTrusted = await resolveProjectTrusted({
		cwd: options.cwd,
		trustStore,
		trustOverride: options.projectTrustOverride,
		defaultProjectTrust: settingsManager.getDefaultProjectTrust(),
		extensionsResult,
		projectTrustContext: createProjectTrustContext({
			cwd: options.cwd,
			mode: appMode,
			settingsManager,
			hasUI: appMode === "interactive",
		}),
		onExtensionError: (message) => projectTrustWarnings.push(message),
	});
	settingsManager.setProjectTrusted(projectTrusted);
	return { settingsManager, projectTrustWarnings };
}

export async function handleConfigCommand(
	args: string[],
	runtimeOptions: PackageCommandRuntimeOptions = {},
): Promise<boolean> {
	const [command, ...rest] = args;
	if (command !== "config") {
		return false;
	}

	const flagError = getPiBoltPackageFlagError(args);
	if (flagError) {
		console.error(chalk.red(flagError));
		process.exitCode = 1;
		return true;
	}

	if (rest.includes("-h") || rest.includes("--help")) {
		printConfigCommandHelp();
		return true;
	}

	let local = false;
	let projectTrustOverride: boolean | undefined;
	for (const arg of rest) {
		if (arg === "-l" || arg === "--local") {
			local = true;
		} else if (arg === "-a" || arg === "--approve") {
			projectTrustOverride = true;
		} else if (arg === "-na" || arg === "--no-approve") {
			projectTrustOverride = false;
		} else if (arg.startsWith("-")) {
			console.error(chalk.red(`Unknown option ${arg} for "config".`));
			console.error(chalk.dim(`Use "${COMMAND_NAME} --help" or "${CONFIG_COMMAND_USAGE}".`));
			process.exitCode = 1;
			return true;
		} else {
			console.error(chalk.red(`Unexpected argument ${arg}.`));
			console.error(chalk.dim(`Usage: ${CONFIG_COMMAND_USAGE}`));
			process.exitCode = 1;
			return true;
		}
	}

	const cwd = process.cwd();
	const agentDir = getAgentDir();
	const { settingsManager, projectTrustWarnings } = await createCommandSettingsManager({
		cwd,
		agentDir,
		projectTrustOverride,
		extensionFactories: runtimeOptions.extensionFactories,
	});
	reportProjectTrustWarnings(projectTrustWarnings);
	if (local && !settingsManager.isProjectTrusted()) {
		console.error(chalk.red("Project is not trusted. Use --approve to modify local resource config."));
		process.exitCode = 1;
		return true;
	}
	reportSettingsErrors(settingsManager, "config command");
	const builtinExtensions = (runtimeOptions.extensionFactories ?? [])
		.filter(isBuiltinExtension)
		.map((input) => input.name);
	const globalSettingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
	const globalResolvedPaths = await new DefaultPackageManager({
		cwd,
		agentDir,
		settingsManager: globalSettingsManager,
		builtinExtensions,
	}).resolve();
	const projectResolvedPaths = settingsManager.isProjectTrusted()
		? await new DefaultPackageManager({ cwd, agentDir, settingsManager, builtinExtensions }).resolve()
		: globalResolvedPaths;
	const installWarnings = new Set(
		[...(globalResolvedPaths.installFailures ?? []), ...(projectResolvedPaths.installFailures ?? [])].map(
			formatPackageInstallWarning,
		),
	);
	for (const warning of installWarnings) {
		console.error(chalk.yellow(`Warning: ${warning}`));
	}

	await selectConfig({
		resolvedPaths: { global: globalResolvedPaths, project: projectResolvedPaths },
		settingsManager,
		cwd,
		agentDir,
		writeScope: local ? "project" : "global",
		projectModeAvailable: settingsManager.isProjectTrusted(),
	});

	process.exit(0);
}

export async function handlePackageCommand(
	args: string[],
	runtimeOptions: PackageCommandRuntimeOptions = {},
): Promise<boolean> {
	// Pi-Bolt: the update a session started in the background (pi-bolt-auto-update.ts).
	if (PIBOLT && args[0] === "update" && args[1] === AUTO_UPDATE_ARGUMENT && args.length === 2) {
		process.exitCode = await runPiBoltBackgroundUpdate(PIBOLT.version);
		return true;
	}
	// Pi-Bolt: `pi-bolt compile` (pi-bolt-compile.ts). In Pi, `compile` stays a message to the model.
	if (PIBOLT && args[0] === "compile") {
		const build = PIBOLT;
		process.exitCode = await runPiBoltCompile(args.slice(1), () =>
			runPiBoltSelfUpdate(build.version, { reinstall: true }),
		);
		return true;
	}
	const options = parsePackageCommand(args);
	if (!options) {
		return false;
	}

	const flagError = getPiBoltPackageFlagError(args);
	if (flagError) {
		console.error(chalk.red(flagError));
		process.exitCode = 1;
		return true;
	}

	if (options.help) {
		printPackageCommandHelp(options.command);
		return true;
	}

	if (options.invalidOption) {
		console.error(chalk.red(`Unknown option ${options.invalidOption} for "${options.command}".`));
		console.error(chalk.dim(`Use "${COMMAND_NAME} --help" or "${getPackageCommandUsage(options.command)}".`));
		process.exitCode = 1;
		return true;
	}

	if (options.missingOptionValue) {
		console.error(chalk.red(`Missing value for ${options.missingOptionValue}.`));
		console.error(chalk.dim(`Usage: ${getPackageCommandUsage(options.command)}`));
		process.exitCode = 1;
		return true;
	}

	if (options.invalidArgument) {
		console.error(chalk.red(`Unexpected argument ${options.invalidArgument}.`));
		console.error(chalk.dim(`Usage: ${getPackageCommandUsage(options.command)}`));
		process.exitCode = 1;
		return true;
	}

	if (options.conflictingOptions) {
		console.error(chalk.red(options.conflictingOptions));
		console.error(chalk.dim(`Usage: ${getPackageCommandUsage(options.command)}`));
		process.exitCode = 1;
		return true;
	}

	const source = options.source;
	if ((options.command === "install" || options.command === "remove") && !source) {
		console.error(chalk.red(`Missing ${options.command} source.`));
		console.error(chalk.dim(`Usage: ${getPackageCommandUsage(options.command)}`));
		process.exitCode = 1;
		return true;
	}

	if (options.command === "update" && options.updateTarget?.type === "rollback") {
		process.exitCode = rollbackPiBolt();
		return true;
	}

	if (options.command === "update" && options.updateTarget?.type === "models") {
		try {
			await refreshModelCatalogs(getAgentDir());
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : "Unknown model catalog refresh error";
			console.error(chalk.red(`Error: ${message}`));
			process.exitCode = 1;
		}
		return true;
	}

	const cwd = process.cwd();
	const agentDir = getAgentDir();
	const writesProjectPackageConfig = (options.command === "install" || options.command === "remove") && options.local;
	const { settingsManager, projectTrustWarnings } = await createCommandSettingsManager({
		cwd,
		agentDir,
		projectTrustOverride: options.projectTrustOverride,
		useSavedProjectTrustOnly: options.command === "update",
		extensionFactories: runtimeOptions.extensionFactories,
	});
	reportProjectTrustWarnings(projectTrustWarnings);
	if (!settingsManager.isProjectTrusted() && writesProjectPackageConfig) {
		console.error(chalk.red("Project is not trusted. Use --approve to modify local package config."));
		process.exitCode = 1;
		return true;
	}
	const unreadableSettings = reportSettingsErrors(settingsManager, "package command");
	const selfUpdateNpmCommand = settingsManager.getGlobalSettings().npmCommand;

	const packageManager = new DefaultPackageManager({ cwd, agentDir, settingsManager });

	// Update result events describe a changed package, e.g. "npm:foo 1.2.0 -> 1.3.0".
	const updatedPackages: string[] = [];
	// Progress messages are warnings, e.g. npm reinstalled the old version from stale registry metadata.
	let warningCount = 0;
	packageManager.setProgressCallback((event) => {
		if (event.type === "result" && event.action === "update" && event.message) {
			updatedPackages.push(event.message);
		} else if (event.type === "start") {
			process.stdout.write(chalk.dim(`${event.message}\n`));
		} else if (event.type === "progress" && event.message) {
			warningCount++;
			process.stdout.write(chalk.yellow(`${event.message}\n`));
		}
	});

	const packageListScope: SettingsScope = options.local ? "project" : "global";
	// main() exits right after a package command; queued settings writes (one per list) must land first.
	// A settings file that could not be read is never written.
	const packageListSaved = async (): Promise<boolean> => {
		await settingsManager.flush();
		const failed = reportSettingsErrors(settingsManager, "package command");
		return !failed.has(packageListScope) && !unreadableSettings.has(packageListScope);
	};

	try {
		switch (options.command) {
			case "install":
				await packageManager.installAndPersist(source!, { local: options.local, piBolt: options.piBolt });
				if (!(await packageListSaved())) {
					console.error(
						chalk.red(
							`Error: ${source} was not added to the ${packageListScope} settings, see the warning above`,
						),
					);
					process.exitCode = 1;
					return true;
				}
				console.log(chalk.green(`Installed ${source}`));
				return true;

			case "remove": {
				const removed = await packageManager.removeAndPersist(source!, {
					local: options.local,
					piBolt: options.piBolt,
				});
				const saved = await packageListSaved();
				if (!removed) {
					console.error(chalk.red(`No matching package found for ${source}`));
					process.exitCode = 1;
					return true;
				}
				if (!saved) {
					console.error(
						chalk.red(
							`Error: ${source} was not removed from the ${packageListScope} settings, see the warning above`,
						),
					);
					process.exitCode = 1;
					return true;
				}
				console.log(chalk.green(`Removed ${source}`));
				return true;
			}

			case "list": {
				const configuredPackages = packageManager.listConfiguredPackages();
				const userPackages = configuredPackages.filter((pkg) => pkg.scope === "user");
				const projectPackages = configuredPackages.filter((pkg) => pkg.scope === "project");

				if (configuredPackages.length === 0) {
					console.log(chalk.dim("No packages installed."));
					return true;
				}

				const formatPackage = (pkg: (typeof configuredPackages)[number]) => {
					const note = isRetiredPackage(pkg.source) ? " (no longer used)" : pkg.filtered ? " (filtered)" : "";
					const display = `${pkg.source}${note}`;
					console.log(`  ${display}`);
					if (pkg.installedPath) {
						console.log(chalk.dim(`    ${pkg.installedPath}`));
					}
				};

				if (userPackages.length > 0) {
					console.log(chalk.bold("User packages:"));
					for (const pkg of userPackages) {
						formatPackage(pkg);
					}
				}

				if (projectPackages.length > 0) {
					if (userPackages.length > 0) console.log();
					console.log(chalk.bold("Project packages:"));
					for (const pkg of projectPackages) {
						formatPackage(pkg);
					}
				}

				return true;
			}

			case "update": {
				const target = options.updateTarget ?? { type: "self" };
				if (options.showExtensionsSkippedNote) {
					console.log(
						chalk.dim(`Extensions are skipped. Run ${COMMAND_NAME} update --extensions to update extensions.`),
					);
				}
				if (updateTargetIncludesExtensions(target)) {
					const updateSource = target.type === "extensions" ? target.source : undefined;
					await packageManager.update(updateSource);
					// Only claim "up to date" when the update actually checked and nothing warned.
					if (isOfflineModeEnabled()) {
						console.log(chalk.yellow("Skipped package updates (offline mode)"));
					} else if (updatedPackages.length === 0 && warningCount > 0) {
						console.log(
							chalk.yellow(
								updateSource
									? `${updateSource} was not updated, see the warnings above`
									: "No packages were updated, see the warnings above",
							),
						);
					} else if (updatedPackages.length === 0) {
						console.log(
							chalk.green(
								updateSource ? `${updateSource} is already up to date` : "Packages are already up to date",
							),
						);
					} else {
						const count = updatedPackages.length;
						console.log(chalk.green(`Updated ${count} package${count === 1 ? "" : "s"}:`));
						for (const message of updatedPackages) {
							console.log(`  ${message}`);
						}
					}
				}
				if (options.channel) {
					if (!setPiBoltChannel(options.channel)) {
						console.error(
							chalk.red("error: this Pi-Bolt is not in an installation, so it has no channel to set"),
						);
						process.exitCode = 1;
						return true;
					}
					console.log(chalk.dim(`Release channel: ${options.channel}`));
					if (options.channel === "beta" && piBoltInstallMethod() === "npm") {
						console.log(
							chalk.yellow(
								`The npm package has stable releases only. For pre-releases, use the installer: ${PIBOLT_INSTALL_COMMAND}`,
							),
						);
					}
				}
				if (updateTargetIncludesSelf(target)) {
					const configuredSelfUpdateArgv = getConfiguredSelfUpdateArgv(
						settingsManager.getGlobalSettings().selfUpdateCommand,
					);
					// A configured command is explicit user intent, so it replaces the managed install path too.
					const managedInstallRoot = configuredSelfUpdateArgv ? undefined : getActiveManagedInstallRoot();
					if (managedInstallRoot && options.force) {
						console.error(
							chalk.red(
								`Managed ${COMMAND_NAME} installations do not support --force; rerun the installer to repair this installation.`,
							),
						);
						process.exitCode = 1;
						return true;
					}
					const selfUpdatePlan = await getSelfUpdatePlan(options.force);
					if (!selfUpdatePlan.shouldRun) {
						return true;
					}
					if (configuredSelfUpdateArgv) {
						await runConfiguredSelfUpdate(configuredSelfUpdateArgv, selfUpdatePlan);
						return true;
					}
					if (managedInstallRoot) {
						if (selfUpdatePlan.note) {
							printSelfUpdateNote(selfUpdatePlan.note);
						}
						try {
							console.log(chalk.dim(`Updating managed ${COMMAND_NAME} installation...`));
							await runManagedSelfUpdate(managedInstallRoot, selfUpdatePlan.version);
						} catch (error: unknown) {
							const message = error instanceof Error ? error.message : "Unknown managed update error";
							console.error(chalk.red(`Error: ${message}`));
							process.exitCode = 1;
							return true;
						}
						console.log(chalk.green(`Updated ${COMMAND_NAME} from ${VERSION} to ${selfUpdatePlan.version}`));
						return true;
					}

					if (PIBOLT) {
						if (selfUpdatePlan.note) {
							printSelfUpdateNote(selfUpdatePlan.note);
						}
						if (!(await runPiBoltSelfUpdate(selfUpdatePlan.version))) {
							process.exitCode = 1;
						}
						return true;
					}
					const installMethod = detectInstallMethod();
					if (process.platform === "win32" && installMethod !== "npm" && installMethod !== "pnpm") {
						console.error(
							chalk.red(`${COMMAND_NAME} self-update on Windows is only supported for npm and pnpm installs.`),
						);
						console.error(
							chalk.dim(`Detected install method: ${installMethod}. Update ${COMMAND_NAME} manually.`),
						);
						process.exitCode = 1;
						return true;
					}
					const selfUpdateTarget = {
						packageName: selfUpdatePlan.packageName,
						installSpec: selfUpdatePlan.installSpec,
					};
					const selfUpdateCommand = getSelfUpdateCommand(PACKAGE_NAME, selfUpdateNpmCommand, selfUpdateTarget);
					if (!selfUpdateCommand) {
						printSelfUpdateUnavailable(selfUpdateNpmCommand, selfUpdateTarget);
						process.exitCode = 1;
						return true;
					}
					if (selfUpdatePlan.note) {
						printSelfUpdateNote(selfUpdatePlan.note);
					}
					const bunLauncherShebang = installMethod === "bun" ? readBunLauncherShebang() : undefined;
					try {
						if (installMethod === "npm") {
							prepareWindowsNpmSelfUpdate();
						}
						await runSelfUpdate(selfUpdateCommand);
					} catch (error: unknown) {
						const message = error instanceof Error ? error.message : "Unknown package command error";
						console.error(chalk.red(`Error: ${message}`));
						if (installMethod === "pnpm") {
							printPnpmSelfUpdateMetadataHint();
						}
						printSelfUpdateFallback(selfUpdateCommand);
						process.exitCode = 1;
						return true;
					}
					if (bunLauncherShebang) {
						restoreLauncherShebang(selfUpdatePlan.packageName, bunLauncherShebang);
					}
					console.log(chalk.green(`Updated ${COMMAND_NAME} from ${VERSION} to ${selfUpdatePlan.version}`));
					// The pi.dev installer migrates global npm installs to a managed install
					// that pins all dependencies. It does not migrate pnpm, yarn, or bun installs.
					if (installMethod === "npm") {
						const installerCommand =
							process.platform === "win32"
								? 'powershell -c "irm https://pi.dev/install.ps1 | iex"'
								: "curl -fsSL https://pi.dev/install.sh | sh";
						console.log();
						console.log(chalk.yellow(`This npm installation of ${COMMAND_NAME} does not pin its dependencies.`));
						console.log(chalk.yellow("Run the installer to migrate to a managed installation that does:"));
						console.log();
						console.log(`  ${chalk.bold(installerCommand)}`);
					}
				}
				return true;
			}
		}
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : "Unknown package command error";
		console.error(chalk.red(`Error: ${message}`));
		process.exitCode = 1;
		return true;
	}
}
