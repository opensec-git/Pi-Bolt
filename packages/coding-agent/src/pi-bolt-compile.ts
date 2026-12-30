/**
 * `pi-bolt compile`: compiles the extensions installed on this machine into this Pi-Bolt, as scripts/build-pi.sh
 * --plugins-from-installed does in a checkout of the repository, with nothing but what the release has.
 *
 * What a build needs besides the extensions: the runtime (pi-bolt-runtime-<platform>.tar.gz, the Bun with the compiler) and the
 * compile kit (pi-bolt-kit-<platform>.tar.gz: the files of Pi the release was built from, the training profile and the build's
 * command; scripts/make-kit.mjs). Both are this build's own release's, checked as the installers check a release: the
 * signature of its SHA256SUMS by the release key, the version its first line names, then each file's SHA-256. They are kept
 * in <install>/cache with the SHA256SUMS and its signature, checked again each time: the next compile needs no network.
 *
 * The new executable takes the place of this one, in the same folder; the one it replaces is kept beside it as
 * <folder>.previous (`pi-bolt update --rollback` puts it back). <install>/compile.json keeps what was asked for (and a raised
 * limit on the size of a function): `pi-bolt compile` without options compiles the same again. An update installs the
 * release's build, without extensions compiled in: they load from their files until `pi-bolt compile` compiles them in.
 *
 * Each extension compiled in stands in for its installed copy while that is unchanged (core/extensions/compiled.ts).
 */
import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { constants } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "./config.ts";
import {
	type CompiledExtensionSource,
	compiledExtensionList,
	compiledStateLines,
	extensionFingerprint,
} from "./core/extensions/compiled.ts";
import { collectAutoExtensionEntries, DefaultPackageManager } from "./core/package-manager.ts";
import { getPackageIdentity, isRetiredPackage } from "./core/package-source.ts";
import { SettingsManager } from "./core/settings-manager.ts";
import {
	isJitOnlyStandIn,
	namesPlugin,
	type PluginPlan,
	planPlugins,
	selectionProblem,
} from "./gen-plugin-manifest.mjs";
import {
	PIBOLT,
	PIBOLT_RELEASE_KEY,
	PIBOLT_RELEASES_URL,
	piBoltInstallDir,
	piBoltInstallMethod,
	piBoltPackageManager,
	piBoltReleasePlatform,
	piBoltReleaseTag,
} from "./pi-bolt.ts";
import { downloadWithRetry, megabytes, SMALL_FILE_MAX_BYTES } from "./pi-bolt-download.ts";
import { chalk } from "./utils/lazy-packages.ts";

/** What `pi-bolt compile` was asked for, kept in <install>/compile.json for the next compile without options. */
export interface CompileSelection {
	only?: string[];
	exclude?: string[];
	noPackages?: boolean;
}

interface CompileRecord extends CompileSelection {
	/** The Pi-Bolt version they were compiled into, and the extensions that were. */
	version: string;
	extensions: string[];
}

interface CompileOptions extends CompileSelection {
	/** --no-exclude: none of the exclusions compile.json records. */
	noExclude?: boolean;
	/** --include: these compiled in again, which compile.json records as excluded. */
	include?: string[];
	/** --list: the extensions a compile takes, and nothing downloaded or built. */
	list?: boolean;
	/** Files to build with instead of the release's: a kit and a runtime (archives or unpacked folders). */
	kit?: string;
	runtime?: string;
	/** Build into this folder and install nothing. */
	out?: string;
	/** No selection given: compile.json's (its --only, exclusions and --no-packages), with --only's names gone since left out. */
	again?: boolean;
}

interface Kit {
	piBolt: string;
	pi: string;
	platform: string;
	agent: string;
	entries: string[];
	args: string[];
	env: Record<string, string>;
	/** What the build keeps in and leaves out of Bun besides what its code uses. In no kit before 1.7.0. */
	trim?: KitTrim;
}

interface KitTrim {
	allow: string[];
	remove: string[];
}

/**
 * A package Pi-Bolt loads, with the extension files Pi loads from it: what gen-plugin-manifest.mjs takes with --packages.
 * An npm package is fingerprinted by its version; a local folder or a git checkout, which can change without one, by its
 * files; a local file by itself (core/extensions/compiled.ts).
 */
export interface CompilePackage {
	source: string;
	kind: "npm" | "git" | "folder" | "file";
	root: string;
	entries: string[];
}

/** The packages a compile takes, as Pi-Bolt loads them (piBolt.packages applied to `packages`). */
export interface CompilePackages {
	packages: CompilePackage[];
	/** Packages Pi-Bolt loads that have nothing to compile in, and why. */
	passedOver: Array<{ path: string; reason: string }>;
	/** Packages of Pi's `packages` list that piBolt.packages removes. */
	removed: string[];
	/**
	 * The other extensions Pi loads from the agent directory: those of its extensions/ and of the `extensions` setting, less
	 * those the setting turns off (gen-plugin-manifest.mjs --enabled).
	 */
	enabled: string[];
}

/**
 * The packages in the agent directory's settings, resolved as `pi-bolt list` and `pi-bolt doctor` resolve them: the
 * settings manager applies piBolt.packages (additions, `-` removals, replacements) to `packages`, and the package manager
 * finds each one's folder and the extension files Pi loads from it. A project's settings are not read: what is compiled in
 * is for every project, as gen-plugin-manifest.mjs reads only the agent directory too. Nothing is installed.
 */
export async function resolveCompilePackages(agentDir: string, cwd = process.cwd()): Promise<CompilePackages> {
	const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
	const packageManager = new DefaultPackageManager({ cwd, agentDir, settingsManager });
	const sourceOfEntry = (entry: string | { source: string }) => (typeof entry === "string" ? entry : entry.source);
	const loaded = settingsManager.getResolvedPackages("global", agentDir).map(sourceOfEntry);
	const loadedIdentities = new Set(loaded.map((source) => getPackageIdentity(source, agentDir)));
	const removed = (settingsManager.getGlobalSettings().packages ?? [])
		.map(sourceOfEntry)
		.filter((source) => !loadedIdentities.has(getPackageIdentity(source, agentDir)));

	const missing = new Set<string>();
	const { extensions } = await packageManager.resolve(async (source) => {
		missing.add(source);
		return "skip";
	});
	const packages: CompilePackage[] = [];
	const passedOver: CompilePackages["passedOver"] = [];
	for (const source of loaded) {
		const identity = getPackageIdentity(source, agentDir);
		const own = extensions.filter(
			(resource) =>
				resource.metadata.origin === "package" &&
				resource.metadata.scope === "user" &&
				resource.metadata.source === source,
		);
		const entries = own.filter((resource) => resource.enabled).map((resource) => resource.path);
		if (entries.length === 0) {
			const installed = !missing.has(source) && packageManager.getInstalledPath(source, "user") !== undefined;
			passedOver.push({
				path: source,
				reason: isRetiredPackage(source)
					? "no longer used by Pi-Bolt"
					: !installed
						? identity.startsWith("local:")
							? "not found"
							: "not installed, or not the version the settings name"
						: own.length > 0
							? "its extensions are turned off in settings"
							: "no extensions in it",
			});
			continue;
		}
		const packageRoot = own[0].metadata.packageRoot;
		const kind = identity.startsWith("npm:")
			? "npm"
			: identity.startsWith("git:")
				? "git"
				: packageRoot
					? "folder"
					: "file";
		packages.push({ source, kind, root: packageRoot ?? dirname(entries[0]), entries });
	}
	const enabled = extensions
		.filter(
			(resource) =>
				resource.enabled &&
				resource.metadata.scope === "user" &&
				resource.metadata.origin === "top-level" &&
				(resource.metadata.source === "auto" || resource.metadata.source === "local"),
		)
		.map((resource) => resource.path);
	return { packages, passedOver, removed, enabled };
}

/** The plan gen-plugin-manifest.mjs prints with --json: planPlugins's, and where it wrote the manifest. */
type ManifestPlan = PluginPlan & { manifest: string };

/**
 * One line for each extension and package a compile finds: compiled in, passed over and why, or excluded and by what. None
 * goes unmentioned: one missing from the list looks like one that is not there. `recorded`: the exclusions that are
 * compile.json's rather than this command's.
 */
export function candidateLines(
	plan: Pick<ManifestPlan, "plugins" | "skipped" | "excluded">,
	packages: Pick<CompilePackages, "passedOver" | "removed">,
	recorded: string[] = [],
): string[] {
	const exclusion = (plugin: ManifestPlan["excluded"][number]) =>
		plugin.by === "only"
			? "not in --only"
			: recorded.includes(plugin.name)
				? "excluded (compile.json)"
				: "excluded (--exclude)";
	return [
		...plan.plugins.map((plugin) => `${plugin.name} (${plugin.origin}): compiling`),
		...plan.excluded.map((plugin) => `${plugin.name} (${plugin.origin}): ${exclusion(plugin)}`),
		...[...packages.passedOver, ...plan.skipped].map((entry) => `${entry.path}: passed over: ${entry.reason}`),
		...packages.removed.map((source) => `${source}: excluded by piBolt.packages`),
	];
}

class CompileError extends Error {}

/**
 * A build stopped at a function too big to compile, of `size` bytes of bytecode, of the extensions `names`.
 */
class TooBigToCompile extends Error {
	names: string[];
	size: number;
	constructor(names: string[], size: number) {
		super(`a function of ${size} bytes of bytecode is too big to compile`);
		this.names = names;
		this.size = size;
	}
}

/** Where kit.json's paths say "the kit's folder" (scripts/make-kit.mjs). */
const KIT_FOLDER = "@KIT@";

const USAGE = `Usage: pi-bolt compile [options]

Compile the extensions installed on this machine into Pi-Bolt: they then run as machine code, like Pi itself, and cost
nothing to load. Each one compiled in is used while its installed copy is unchanged; a changed one is loaded from its files
again until it is compiled in again. \`pi-bolt update\` installs the release's build, without them: they load from their
files until \`pi-bolt compile\` compiles them in again. Without options, it compiles what compile.json records: the last
compile's --only, exclusions and --no-packages.

The first compile downloads this release's runtime and compile kit (37-52 MB) and keeps them, with the release's signed
checksums, in the installation's cache: later compiles of this version need no network. A project's own extensions
(.pi/extensions) are not compiled in: they load from their files.

Options:
  --list             List the extensions a compile takes, by the names it gives them, and stop: nothing is downloaded
  --only a,b         Only these extensions
  --exclude a,b      Every extension except these. They are recorded: later compiles without --only leave them out
                     too, and a later --exclude adds to them
  --include a,b      Compile these in again, which --exclude left out before
  --no-exclude       Leave out none of the extensions --exclude left out before (with --exclude: only those it names),
                     and take none of compile.json's --only
  --no-packages      Leave out the packages \`pi-bolt install\` installed
  --off              Go back to the release's executable, with no extensions compiled in
  --status           Show what is compiled in
  --kit FILE         Build with this compile kit instead of the release's (an archive or an unpacked folder)
  --runtime FILE     Build with this runtime instead of the release's (an archive, a folder, or the bun executable)
  --out DIR          Build into DIR, a new or empty folder or an earlier build's, and install nothing (its work folder, and
                     DIR.compile.log when it fails, go beside DIR)

--only, --exclude and --include take an extension by the name --list gives it, a package also by its name or source
(@acme/pi-tools, npm:pi-lens) or its folder, and any extension by its file or folder.
`;

export function piBoltCompileUsage(): string {
	return USAGE;
}

function parseList(value: string | undefined, flag: string): string[] {
	if (!value || value.startsWith("--") || value === "-h") throw new CompileError(`${flag} needs a list of names`);
	const names = value
		.split(",")
		.map((name) => name.trim())
		.filter(Boolean);
	if (names.length === 0) throw new CompileError(`${flag} needs a list of names`);
	return names;
}

/** The platform as release files name it: linux-x64, linux-x64-musl, darwin-arm64. */
function platformName(): string {
	return piBoltReleasePlatform();
}

/** Where this installation is: <install> and the build's folder in it. */
function installation(): { installDir: string; buildDir: string } {
	const installDir = piBoltInstallDir();
	if (!installDir) {
		throw new CompileError(
			`this Pi-Bolt is not in an installation (${dirname(process.execPath)}): use --out DIR, or install it with the installer`,
		);
	}
	return { installDir, buildDir: dirname(process.execPath) };
}

function sha256File(path: string): string {
	// (node:crypto looked up, not imported: evaluating it at every start costs about 2 M instructions.)
	return process.getBuiltinModule("node:crypto").createHash("sha256").update(readFileSync(path)).digest("hex");
}

function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
	return spawnSync(command, args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		maxBuffer: 256 << 20,
		...options,
	});
}

/** Unpacks a .tar.gz into `into` (tar is on every Linux and macOS). */
function untar(archive: string, into: string): void {
	mkdirSync(into, { recursive: true });
	const result = run("tar", ["-xzf", archive, "-C", into]);
	if (result.status !== 0) throw new CompileError(`could not unpack ${archive}: ${result.stderr.trim()}`);
}

/**
 * How long a download may go without receiving anything, connecting included, before the attempt is given up: a black-holed
 * route otherwise waits for the system's own timeout (75 s on macOS) with nothing printed.
 */
const DOWNLOAD_IDLE_SECONDS = 20;

/** What to do when a download fails: said after the reason. */
const NETWORK_HINT =
	"pi-bolt compile downloads this release's runtime and compile kit once (37-52 MB), then compiles offline from its cache. Check the connection or the proxy (HTTPS_PROXY), or give the files with --kit and --runtime (docs/PLUGINS.md#pi-bolt-compile).";

/**
 * Downloads `url`, trying again after a dropped connection, a timeout or a 5xx, from where it stopped when the server can
 * (pi-bolt-download.ts), and saying so. A failure names the URL and why. `idleSeconds`: how long an attempt waits with nothing
 * received. `onSize`: the size the server gives, before the body comes.
 */
export async function download(
	url: string,
	options: {
		idleSeconds?: number;
		onSize?: (bytes: number | undefined) => void;
		retryDelayMs?: number;
		maxBytes?: number;
	} = {},
): Promise<Buffer> {
	try {
		return await downloadWithRetry(url, {
			idleSeconds: options.idleSeconds ?? DOWNLOAD_IDLE_SECONDS,
			onSize: options.onSize,
			retryDelayMs: options.retryDelayMs,
			maxBytes: options.maxBytes,
			onRetry: (line) => process.stderr.write(chalk.yellow(`download of ${basename(url)} failed: ${line}\n`)),
		});
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new CompileError(`could not download ${url}: ${reason}\n${NETWORK_HINT}`);
	}
}

/**
 * The release's checksums, if they are Pi-Bolt `version`'s: signed by the release key (keys/release.pub), and naming that
 * version on their first line. As the installers check them; there is no way round either check.
 */
export function checkReleaseSums(
	sums: Buffer,
	signature: Buffer,
	version: string,
	key = PIBOLT_RELEASE_KEY,
): Map<string, string> {
	let signed = false;
	try {
		signed = process.getBuiltinModule("node:crypto").verify(null, sums, key, signature);
	} catch {
		signed = false;
	}
	if (!signed) throw new CompileError("the release's signature does not verify: its files are not Pi-Bolt's");
	const lines = sums.toString("utf8").split(/\r?\n/);
	if (lines[0] !== `# pi-bolt ${version}`) {
		throw new CompileError(`the release's checksums are not Pi-Bolt ${version}'s (they begin "${lines[0]}")`);
	}
	const sha = new Map<string, string>();
	for (const line of lines.slice(1)) {
		const match = /^([0-9a-f]{64}) [ *]?(.+)$/.exec(line);
		if (match) sha.set(match[2], match[1]);
	}
	return sha;
}

/** The cached archive of the release's file `name`, by its signed checksum. */
function cachedArchive(cacheDir: string, name: string, sha: Map<string, string>): string {
	const expected = sha.get(name);
	if (!expected)
		throw new CompileError(`the release has no ${name}: it cannot compile extensions in on ${platformName()}`);
	return join(cacheDir, `${expected.slice(0, 16)}-${name}`);
}

/** The release's file `name`: from the cache when it is there with the signed checksum, else downloaded into it. */
async function releaseFile(base: string, name: string, sha: Map<string, string>, cacheDir: string): Promise<string> {
	const cached = cachedArchive(cacheDir, name, sha);
	if (existsSync(cached) && sha256File(cached) === sha.get(name)) return cached;
	const url = `${base}/${name}`;
	const data = await download(url, {
		onSize: (bytes) =>
			process.stderr.write(chalk.dim(`downloading ${name}${bytes ? ` (${megabytes(bytes)})` : ""}: ${url}\n`)),
	});
	if (process.getBuiltinModule("node:crypto").createHash("sha256").update(data).digest("hex") !== sha.get(name)) {
		throw new CompileError(`checksum mismatch: the download of ${name} is corrupt or incomplete`);
	}
	mkdirSync(cacheDir, { recursive: true });
	const partial = `${cached}.part-${process.pid}`;
	writeFileSync(partial, data);
	renameSync(partial, cached);
	return cached;
}

/** Where the cache keeps the release's signed checksums, which a compile checks the cached archives against. */
const CACHED_SUMS = "SHA256SUMS";
const CACHED_SIGNATURE = "SHA256SUMS.sig";

/** The checksums the cache keeps, if they are Pi-Bolt `version`'s and their signature verifies (checkReleaseSums). */
function cachedReleaseSums(cacheDir: string, version: string, key: string): Map<string, string> | undefined {
	try {
		return checkReleaseSums(
			readFileSync(join(cacheDir, CACHED_SUMS)),
			readFileSync(join(cacheDir, CACHED_SIGNATURE)),
			version,
			key,
		);
	} catch {
		return undefined;
	}
}

/**
 * The release's runtime and compile kit for `platform`, checked against its signed checksums. They are kept in `cacheDir` with
 * the checksums and their signature, which are checked again each time as the downloaded ones are: with all of them cached,
 * no network is needed. Otherwise the checksums are downloaded (or taken from the cache), then what is missing.
 */
export async function releaseArchives(
	base: string,
	version: string,
	platform: string,
	cacheDir: string,
	key = PIBOLT_RELEASE_KEY,
): Promise<{ runtime: string; kit: string }> {
	const names = { runtime: `pi-bolt-runtime-${platform}.tar.gz`, kit: `pi-bolt-kit-${platform}.tar.gz` };
	let sha = cachedReleaseSums(cacheDir, version, key);
	const cached =
		sha &&
		Object.values(names).every((name) => {
			const path = cachedArchive(cacheDir, name, sha!);
			return existsSync(path) && sha256File(path) === sha!.get(name);
		});
	if (cached) {
		process.stderr.write(
			chalk.dim(`using the runtime and kit in ${cacheDir}, checked against the release's signed checksums\n`),
		);
	} else if (!sha) {
		process.stderr.write(chalk.dim(`checking the release: ${base}/SHA256SUMS\n`));
		const sums = await download(`${base}/SHA256SUMS`, { maxBytes: SMALL_FILE_MAX_BYTES });
		const signature = await download(`${base}/SHA256SUMS.sig`, { maxBytes: SMALL_FILE_MAX_BYTES });
		sha = checkReleaseSums(sums, signature, version, key);
		mkdirSync(cacheDir, { recursive: true });
		writeFileSync(join(cacheDir, CACHED_SUMS), sums);
		writeFileSync(join(cacheDir, CACHED_SIGNATURE), signature);
	}
	// When `cached` is true, both archives were already verified against the signed SHA256SUMS above.
	const runtime = cached
		? cachedArchive(cacheDir, names.runtime, sha!)
		: await releaseFile(base, names.runtime, sha!, cacheDir);
	const kit = cached ? cachedArchive(cacheDir, names.kit, sha!) : await releaseFile(base, names.kit, sha!, cacheDir);
	// (A compile needs the files of one release: the other releases' go. The folder may be one the user keeps other things in:
	// those stay.)
	const unpackedRuntime = `${runtime}.unpacked`;
	const keep = [runtime, unpackedRuntime, kit, join(cacheDir, CACHED_SUMS), join(cacheDir, CACHED_SIGNATURE)];
	for (const name of readdirSync(cacheDir)) {
		if (keep.includes(join(cacheDir, name)) || !/^[0-9a-f]{16}-pi-bolt-/.test(name)) continue;
		// (Another compile's, still being written.)
		const writer = /\.(?:tmp|part)-(\d+)$/.exec(name);
		if (writer && Number(writer[1]) !== process.pid && processRunning(Number(writer[1]))) continue;
		rmSync(join(cacheDir, name), { recursive: true, force: true });
	}
	return { runtime, kit };
}

/**
 * Puts the runtime this compile unpacked, `unpacked`, in the cache as `cached`. When another compile put one there first, that
 * one stays, as its build may be running from it, and is the one to use.
 */
export function cacheUnpackedRuntime(unpacked: string, cached: string): void {
	try {
		renameSync(unpacked, cached);
		return;
	} catch {
		// (There already.)
	}
	if (!existsSync(join(cached, ".ready"))) {
		// (Without .ready it is not whole.)
		rmSync(cached, { recursive: true, force: true });
		renameSync(unpacked, cached);
		return;
	}
	rmSync(unpacked, { recursive: true, force: true });
}

/** A kit or runtime given on the command line: an unpacked folder as it is, an archive unpacked into `work`. */
function localFile(given: string, work: string, folder: string): string {
	// (As an absolute path: the build runs in the kit's folder.)
	const path = resolve(given);
	if (!existsSync(path)) throw new CompileError(`${path} not found`);
	if (statSync(path).isDirectory() || !/\.(tar\.gz|tgz)$/.test(path)) return path;
	untar(path, join(work, folder));
	const [top] = readdirSync(join(work, folder));
	return join(work, folder, top);
}

/** The runtime's bun in an unpacked runtime archive (pi-bolt-runtime-<platform>/bun), or the path given. */
function runtimeBun(path: string): string {
	const bun = statSync(path).isDirectory() ? join(path, "bun") : path;
	if (!existsSync(bun)) throw new CompileError(`no bun in ${path}`);
	return bun;
}

/**
 * How each extension is fingerprinted (core/extensions/compiled.ts), from where the generator found it. `kinds`: each
 * package's kind by its folder. `copiedAt`: when the generator began to copy the files. One changed since (its ctime: a
 * package's files keep the times of their archive) may not be as it was copied, and one of `files` removed since is not, so
 * the extension counts as changed.
 */
export function sourceOf(
	plugin: ManifestPlan["plugins"][number],
	roots: ManifestPlan["roots"],
	kinds: ReadonlyMap<string, CompilePackage["kind"]>,
	files: string[] | undefined,
	copiedAt: number,
): CompiledExtensionSource {
	const root = roots.find((r) => r.stageDir === plugin.stageDir)?.root ?? dirname(plugin.entry);
	const entry = realpathSync(plugin.entry);
	let source: Omit<CompiledExtensionSource, "fingerprint">;
	if (plugin.origin === "package") {
		const kind = kinds.get(root) ?? "npm";
		const scope = kind === "npm" ? "package" : kind === "file" ? "file" : "folder";
		source = { name: plugin.name, entry, scope, root };
	} else {
		const segments = relative(root, plugin.entry).split(sep);
		if (segments.length > 1) {
			source = { name: plugin.name, entry, scope: "folder", root: join(root, segments[0]) };
		} else if (
			plugin.origin === "configured" &&
			(existsSync(join(root, "package.json")) || /^index\.(ts|js)$/.test(basename(plugin.entry)))
		) {
			source = { name: plugin.name, entry, scope: "folder", root };
		} else {
			source = { name: plugin.name, entry, scope: "file", root };
		}
	}
	if (files) source = { ...source, files: files.includes(entry) ? files : [entry, ...files] };
	if (source.files?.some((file) => !existsSync(file))) return { ...source, fingerprint: "changed:removed" };
	const fingerprint = extensionFingerprint(source);
	if (!fingerprint) throw new CompileError(`${plugin.entry}: could not read it`);
	const changed = (source.files ?? [entry]).some((file) => statSync(file).ctimeMs >= copiedAt);
	return { ...source, fingerprint: changed ? `changed:${fingerprint}` : fingerprint };
}

/**
 * The entry point: Pi's Bun entry (src/bun/cli.ts), with the extensions passed to main() as compiled in.
 *
 * The manifest is loaded with import(), neither imported with the entry nor required:
 * - Imported, the top-level code of every extension joined Pi's, about 200 KB of bytecode, in one function, and the compiler
 *   refuses a function of more than 256 KB (maximumAOTCandidateBytecodeSize): a few extensions together stopped the build (#129).
 * - Required, an extension with an `await` at its top level stopped the bundler: require() cannot wait for a module (#142).
 * The build splits its code (--splitting, the kit's arguments), and the generated manifest loads each extension with import()
 * too (gen-plugin-manifest.mjs): each extension, with the modules only it imports, is a file of its own, a module whose
 * top-level code the compiler takes as one function, so the limit is one extension's. They run once each, in the manifest's
 * order, an extension that waits at its top level before the next one starts, as when the manifest imported them. Modules
 * extensions share are a file of their own too, and Pi's own modules that an extension imports stay where Pi has them.
 *
 * Each extension's module is imported when Pi loads it (the manifest's `lazy`), not before main(): one turned off never runs,
 * and one that throws fails as it loads and is loaded from its files instead (core/extensions/compiled.ts). The commands that
 * report on or repair an installation do not import the manifest at all (startsWithoutCompiledExtensions).
 * PIBOLT_COMPILE_CHECK=<file>: the compile's check of a new build (checkCompiledStart), which writes there as it exits which
 * compiled-in extensions loaded, and what failed.
 */
const ENTRY = `// Generated by \`pi-bolt compile\`: Pi's Bun entry (packages/coding-agent/src/bun/cli.ts), with extensions compiled in.
import "../src/bun/sandbox-env-setup.ts";
// (\`pi-bolt --version\` answered before the rest of Pi, and the extensions, are loaded: as Pi's own entry does.)
import "../src/bun/version-fast-path.ts";
import { writeFileSync } from "node:fs";
import sources from "./sources.json" with { type: "json" };

const args = process.argv.slice(2);
await import("../src/bun/runtime-setup.ts");
const [{ setupCli }, { compiledExtensionList, compiledExtensionsOf, startsWithoutCompiledExtensions }, { main }] =
	await Promise.all([
		import("../src/cli/setup.ts"),
		import("../src/core/extensions/compiled.ts"),
		import("../src/main.ts"),
	]);
// (Loaded with import(), not imported with this module nor required: ENTRY in pi-bolt-compile.ts.)
const manifest = startsWithoutCompiledExtensions(args) ? undefined : await import("./src/plugins.ts");
const check = process.env.PIBOLT_COMPILE_CHECK;
if (check) {
	process.on("exit", () => {
		const report = compiledExtensionList().map(({ name, loaded, failed }) => ({ name, loaded: loaded === true, failed }));
		writeFileSync(check, JSON.stringify(report));
	});
}

setupCli();
main(args, { compiledExtensions: compiledExtensionsOf(sources, manifest) });
`;

/**
 * Runs `bun build --compile` through Bun.build(), whose arguments it takes after compile.trim: the command has no option for
 * that, and leaves out of an ahead-of-time compiled executable what its own code does not use. That is Bun's command line too,
 * with the package manager and the scripts that BUN_BE_BUN=1 runs, which the release has. Errors are printed as the command
 * prints them (BUNDLER_ERROR).
 */
const TRIMMED_BUILD = `const [trim, ...args] = process.argv.slice(2);
const options = { entrypoints: [], define: {}, throw: false, compile: { trim: JSON.parse(trim) } };
const { compile } = options;
for (let i = 0; i < args.length; i++) {
	const [, name, value] = /^(--[^=]+)(?:=(.*))?$/s.exec(args[i]) ?? [];
	if (name === undefined) options.entrypoints.push(args[i]);
	else if (name === "--define") {
		const define = args[++i];
		const at = define.indexOf("=");
		options.define[define.slice(0, at)] = define.slice(at + 1);
	} else if (name === "--outfile") compile.outfile = args[++i];
	else if (name === "--target") compile.target = value;
	else if (name === "--format") options.format = value;
	else if (name === "--splitting") options.splitting = true;
	else if (name === "--compile-exec-argv") compile.execArgv = value.split(" ");
	else if (name === "--no-compile-autoload-bunfig") compile.autoloadBunfig = false;
	else if (name === "--no-compile-autoload-dotenv") compile.autoloadDotenv = false;
	else if (name === "--compile-autoload-package-json") compile.autoloadPackageJson = true;
	else if (name === "--aot") compile.aot = true;
	else if (name === "--aot-allow-code-from-disk") compile.aotAllowCodeFromDisk = true;
	else if (name === "--no-compile-function-source") compile.functionSource = false;
	else if (name === "--aot-order") (compile.aotOrder ??= []).push(value);
	else throw new Error("the build has an option that pi-bolt compile does not know: " + args[i]);
}
const { success, logs } = await Bun.build(options);
for (const { level, message, position } of logs) {
	const at = position ? "\\n    at " + position.file + ":" + position.line + ":" + position.column : "";
	console.error((level === "warning" ? "warn" : level) + ": " + message + at);
}
process.exit(success ? 0 : 1);
`;

/**
 * The build's environment for this variant: the kit's (the release's default build), with this build's JIT and CPU.
 */
function buildEnvironment(kit: Kit, kitDir: string): NodeJS.ProcessEnv {
	const build = PIBOLT!;
	const isBun15Aot = kit.args.includes("--aot");
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const [name, value] of Object.entries(kit.env)) env[name] = value.split(KIT_FOLDER).join(kitDir);
	delete env.BUN_AOT_JIT;
	delete env.BUN_AOT_CPU;
	if (!isBun15Aot) {
		if (!build.jit) env.BUN_AOT_JIT = "0";
		// (As build-pi.sh: x64-baseline and x64-musl-baseline are the builds for any x86-64 CPU, and every Linux ARM64 build is the
		// one for any ARMv8.0 CPU.)
		if (build.variant.endsWith("-baseline") || (process.platform === "linux" && build.variant.startsWith("arm64"))) {
			env.BUN_AOT_CPU = "baseline";
		}
	}
	// (Nothing from a Pi-Bolt that started this one: the build is a Bun of its own.)
	delete env.BUN_BE_BUN;
	delete env.BUN_INTERNAL_SPAWN_HELPER;
	return env;
}

/** The compiler's "AOT: " lines that say why a build stops (the others report its progress). */
const AOT_STOP = /cannot be compiled ahead of time|could not be compiled ahead of time|maximumAOTCandidateBytecodeSize/;

/**
 * Why a build stopped, from what the compiler printed: each "AOT: " line that says so (a function too big to compile, or
 * one the compiler declined), and the last lines of the rest. The reason is often an "AOT: " line alone, and those lines
 * are otherwise mostly progress. `tooBig`: what explainTooBig found out about a function too big to compile, said in place of
 * the general advice.
 */
export function buildFailureReason(output: string, tooBig: string[] = []): string {
	const lines = output.split(/\r?\n/).filter((line) => line.trim());
	const indexes = (keep: (line: string) => boolean) => lines.flatMap((line, index) => (keep(line) ? [index] : []));
	const stops = indexes((line) => line.startsWith("AOT: ") && AOT_STOP.test(line)).slice(-22);
	const kept = new Set([...stops, ...indexes((line) => !line.startsWith("AOT: ")).slice(-8)]);
	const reason = lines.filter((_, index) => kept.has(index));
	if (reason.length === 0) return lines.slice(-8).join("\n") || "(the compiler printed nothing)";
	if (stops.some((index) => lines[index].includes("maximumAOTCandidateBytecodeSize"))) {
		reason.push(
			...(tooBig.length > 0 ? tooBig : ["Leave that extension out with `pi-bolt compile --exclude <name>`."]),
		);
	}
	return reason.join("\n");
}

// --- a function too big to compile -----------------------------------------------------------------------------------

/** The compiler's line for a function too big to compile (the WebKit patch, AOTCompiler.cpp). */
const TOO_BIG =
	/AOT: a function of (\d+) bytes of bytecode \((the top-level code of a module|a function)\) is bigger than maximumAOTCandidateBytecodeSize/;

/** The function the compiler refused for its size, from what it printed: how big, and whether it is a module's top level. */
export function functionTooBig(output: string): { size: number; topLevel: boolean } | undefined {
	const match = TOO_BIG.exec(output);
	return match ? { size: Number(match[1]), topLevel: match[2] !== "a function" } : undefined;
}

/**
 * A piece of the extensions' code in a bundle: what becomes one function, or (`top-level`) a module's share of the top-level
 * code of the whole program. `code` is what it would be as the body of a function.
 */
export interface BundlePiece {
	module: string;
	kind: "esm" | "commonjs" | "function" | "top-level";
	/** A function's name. */
	name?: string;
	async: boolean;
	code: string;
}

/**
 * A module's wrapper: `__commonJS((exports, module) => {`, or as the runtime's bundler prints it, `__commonJS(function(exports,
 * module) {`; or a prebundled package's own, minified (`var Io = E(() => {`), a function too.
 */
const WRAPPER = /^var ([\w$]+) = (?:__(esm|commonJS)|[\w$]+)\((async )?(?:\([^)]*\) =>|function ?\([^)]*\)) \{$/;
/** A line that can follow the end of a wrapper (`});`): a statement at the top level, a module's start, or nothing. */
const AFTER_WRAPPER = /^(?:$|\/\/ |var |let |const |function|async function|class |export |import |[\w$.]+\(.*\);$)/;
const FUNCTION = /^(async )?function\*? ?([\w$]+)\(.*\) \{$/;
/** `var a, b;` with nothing assigned: declarations only. */
const DECLARATIONS = /^(?:var|let|const) ([\w$]+(?:, [\w$]+)*);$/;

/** The names a line at the program's top level declares: `var a, b;`, `var a = ...`, a function, a class, an import's. */
function declaredNames(line: string): string[] {
	const listed = DECLARATIONS.exec(line);
	if (listed) return listed[1].split(", ");
	const one = /^(?:(?:var|let|const) ([\w$]+) =|(?:async )?function\*? ?([\w$]+)\(|class ([\w$]+))/.exec(line);
	if (one) return [one[1] ?? one[2] ?? one[3]];
	const imported = /^import (.+) from /.exec(line);
	return imported ? [...imported[1].matchAll(/([\w$]+)\s*(?:,|}|$)/g)].map((match) => match[1]) : [];
}

/**
 * The pieces of the code of the modules under `folder` in a bundle as Bun prints it (`--format=esm`, not minified): each module
 * in a function of its own (an `__esm` or `__commonJS` wrapper's body), each function it declares at the top level, and the
 * rest of what it has at the top level, with the wrappers' bodies left out, which is what it adds to the program's top level.
 * Also the names declared at the top level of the program: in the module those are its variables.
 *
 * It reads the layout Bun prints, not JavaScript: a module begins at a `// <path>` line, and what a line at the start of a line
 * opens ends at the next `});` or `}` there. Good enough to tell which piece is big, which is what it is for.
 */
export function bundlePieces(bundle: string, folder: string): { pieces: BundlePiece[]; names: string[] } {
	const lines = bundle.split("\n");
	const names = new Set<string>();
	const pieces: BundlePiece[] = [];
	const topLevel = new Map<string, string[]>();
	let module = "";
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		for (const name of declaredNames(line)) names.add(name);
		if (line.startsWith("// ")) {
			module = line.slice(3);
			continue;
		}
		// (A file of a split build begins with the names it imports from the others, and ends with those it exports, one a line.)
		if (/^(?:import|export) \{$/.test(line)) {
			let end = i + 1;
			for (; end < lines.length && !lines[end].startsWith("}"); end++) {
				const imported = line.startsWith("import") ? /([\w$]+),?$/.exec(lines[end]) : null;
				if (imported) names.add(imported[1]);
			}
			i = end;
			continue;
		}
		const wrapper = WRAPPER.exec(line);
		const fn = wrapper ? undefined : FUNCTION.exec(line);
		let end = i;
		if (fn) {
			end = lines.indexOf("}", i + 1);
			if (end === -1) end = lines.length;
		} else if (wrapper) {
			// (The first `});` that a statement follows: a template literal in the module may hold a line that is `});` too.)
			end = i + 1;
			while (end < lines.length && !(lines[end] === "});" && AFTER_WRAPPER.test(lines[end + 1] ?? ""))) end++;
		}
		if (module.startsWith(folder)) {
			const body = lines.slice(i + 1, end).join("\n");
			if (wrapper) {
				const kind = wrapper[2] === "esm" ? "esm" : wrapper[2] === "commonJS" ? "commonjs" : "function";
				pieces.push({
					module,
					kind,
					...(kind === "function" ? { name: wrapper[1] } : {}),
					async: !!wrapper[3],
					code: body,
				});
			} else if (fn) {
				pieces.push({ module, kind: "function", name: fn[2], async: !!fn[1], code: body });
			}
			// What the module adds to the program's top level: its statements, with a wrapper's body left out, and without the
			// declarations of the module's variables and functions and its imports, which the module has before it runs.
			const own = topLevel.get(module) ?? [];
			// (Not `var { a } = ...`: without its `var`, a line that begins with `{` is a block, and does not parse.)
			const assigned = line.replace(/^(?:var|let|const) (?!\{)/, "");
			if (wrapper) own.push(assigned, "});");
			else if (!fn && !/^(?:import|export) /.test(line) && !DECLARATIONS.test(line)) own.push(assigned);
			topLevel.set(module, own);
		}
		i = end;
	}
	for (const [module, code] of topLevel) {
		if (code.length > 0) pieces.push({ module, kind: "top-level", async: false, code: code.join("\n") });
	}
	names.delete("eval");
	names.delete("arguments");
	return { pieces, names: [...names] };
}

/**
 * Measures the bytecode of each piece with the runtime's engine, which prints the size of each function as it makes its
 * bytecode (BUN_JSC_dumpGeneratedBytecodes): each piece is the body of a function that does nothing, its code being behind a
 * test that fails, and the bundle's top-level names are variables around it, as the module's are. So nothing of it runs.
 * The compiler's own figure can be smaller (it encodes some instructions shorter: a fifth less for a module of 3,000
 * statements), so the pieces are compared with each other rather than matched to it.
 */
const MEASURE = `import { readFileSync } from "node:fs";
const { pieces, names } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const declared = new Set(names);
const make = (id, code, isAsync) => {
	const own = [...new Set(code.match(/[A-Za-z_$][\\w$]*/g) ?? [])].filter((name) => declared.has(name));
	const source = \`(function () { "use strict"; \${own.length ? \`var \${own.join(", ")};\` : ""} return \${isAsync ? "async " : ""}function __pibolt_\${id}() { if (globalThis.__piboltNever) {\\n\${code}\\n} }; })\`;
	try {
		(0, eval)(source)()();
	} catch {
		// (The top-level code of a module that waits at its top level: an \`await\` there is only valid in an async function.)
		if (!isAsync) make(id, code, true);
	}
};
make("base", "", false);
pieces.forEach((piece, index) => make(index, piece.code, piece.async));
`;

/** The bytecode size of each of `pieces` by its index, measured with `bun`'s engine (MEASURE), its files in `work`. */
export function measurePieces(
	bun: string,
	pieces: BundlePiece[],
	names: string[],
	work: string,
	env: NodeJS.ProcessEnv = process.env,
): Map<number, number> {
	writeFileSync(join(work, "measure.mjs"), MEASURE);
	writeFileSync(join(work, "pieces.json"), JSON.stringify({ pieces, names }));
	const measured = run(bun, [join(work, "measure.mjs"), join(work, "pieces.json")], {
		env: { ...env, BUN_JSC_dumpGeneratedBytecodes: "1" },
	});
	return measuredSizes(`${measured.stdout ?? ""}\n${measured.stderr ?? ""}`);
}

/** The size of each piece, by its index, from what the engine printed (BUN_JSC_dumpGeneratedBytecodes). */
export function measuredSizes(output: string): Map<number, number> {
	const sizes = new Map<number, number>();
	let base = 0;
	for (const match of output.matchAll(/^__pibolt_(\w+)#[^:\n]*:\[[^,\n]*, \w+, (\d+)/gm)) {
		if (match[1] === "base") base = Number(match[2]);
		// (An async function is two: the function, then its body, which holds the code.)
		else sizes.set(Number(match[1]), Math.max(sizes.get(Number(match[1])) ?? 0, Number(match[2])));
	}
	for (const [index, size] of sizes) sizes.set(index, Math.max(0, size - base));
	return sizes;
}

/** Where the bundle has the generator's folder: its modules' paths are relative to the Pi tree's coding agent. */
const PLUGIN_SOURCES = ".pibolt-plugins/src/";

/** Which extensions of `plan` a module of the bundle belongs to, by where the generator copied each (none: a dependency). */
export function extensionsOfModule(module: string, plan: Pick<ManifestPlan, "plugins">): string[] {
	if (!module.startsWith(PLUGIN_SOURCES)) return [];
	const path = module.slice(PLUGIN_SOURCES.length);
	return plan.plugins
		.filter((plugin) => {
			const rel = plugin.importPath.replace(/^\.\//, "");
			const inStage = rel.slice(plugin.stageDir.length + 1).split("/");
			// (A package's folder is all its own; in the agent directory's folder, an extension is a file or a folder of it.)
			const own =
				plugin.origin === "package" || inStage.length === 1
					? `${plugin.stageDir}/${plugin.origin === "package" ? "" : inStage[0]}`
					: `${plugin.stageDir}/${inStage[0]}/`;
			return own.endsWith("/") ? path.startsWith(own) : path === own;
		})
		.map((plugin) => plugin.name);
}

/** Whose a module of the bundle is, as a message says it: the extensions', the manifest's, or a shared dependency's. */
function ownerOfModule(module: string, plan: Pick<ManifestPlan, "plugins">): string {
	const of = extensionsOfModule(module, plan);
	if (of.length > 0) return of.join(", ");
	return module === `${PLUGIN_SOURCES}plugins.ts` ? "the list of extensions" : "dependencies the extensions share";
}

/** A piece as a message names it: what it is, the file, and the extension. */
function describePiece(piece: BundlePiece, plan: Pick<ManifestPlan, "plugins">, owners: string[] = []): string {
	const file = piece.module.slice(PLUGIN_SOURCES.length);
	if (owners.length > 0 && extensionsOfModule(piece.module, plan).length === 0) {
		const what = piece.kind === "function" ? `the function \`${piece.name}\` of ${file}` : `${file}`;
		return `${what}, a dependency of the extension${owners.length > 1 ? "s" : ""} ${owners.join(", ")}`;
	}
	const owner = extensionsOfModule(piece.module, plan).length > 0 ? "the extension " : "";
	const what =
		piece.kind === "function"
			? `the function \`${piece.name}\` of ${file}`
			: piece.kind === "commonjs"
				? `${file} (a CommonJS module, all one function)`
				: `the top-level code of ${file}`;
	return `${what}, in ${owner}${ownerOfModule(piece.module, plan)}`;
}

/**
 * Says which of the extensions is behind a function too big to compile, by measuring their code (bundlePieces, MEASURE):
 * the largest of their functions when it is a function; when it is the top-level code of a module, the extension with the
 * largest when the build splits its code (`split`: each extension is a file of its own), else each extension's share of the
 * top-level code of the whole program, which Pi and every extension add to. Built with the build's bundler, split as the build is, but neither compiled nor run. Nothing (the
 * general advice instead) when that fails or finds nothing big enough. `names`: the extensions it is of, when it is one's (or a
 * dependency's that only they import), which a compile then leaves out.
 */
function explainTooBig(
	tooBig: { size: number; topLevel: boolean },
	plan: ManifestPlan,
	bun: string,
	agent: string,
	work: string,
	split: boolean,
): { lines: string[]; names: string[] } {
	const nothing = { lines: [], names: [] };
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.BUN_BE_BUN;
	delete env.BUN_INTERNAL_SPAWN_HELPER;
	const out = join(work, "measure");
	const bundled = run(
		bun,
		[
			"build",
			"--target=bun",
			"--format=esm",
			...(split ? ["--splitting"] : []),
			"./.pibolt-plugins/entry.ts",
			"--outdir",
			out,
		],
		{ cwd: agent, env },
	);
	if (bundled.status !== 0 || !existsSync(join(out, "entry.js"))) return nothing;
	const files = readdirSync(out).filter((name) => name.endsWith(".js"));
	const bundle = files.map((name) => readFileSync(join(out, name), "utf8")).join("\n");
	const { pieces: all, names } = bundlePieces(bundle, PLUGIN_SOURCES);
	// (Only the largest functions are measured, by the length of their code: the engine prints each function's bytecode.)
	const pieces = tooBig.topLevel
		? all.filter((piece) => piece.kind === "top-level")
		: all
				.filter((piece) => piece.kind !== "top-level")
				.sort((a, b) => b.code.length - a.code.length)
				.slice(0, 12);
	if (pieces.length === 0) return nothing;
	const sizes = measurePieces(bun, pieces, names, work, env);
	const kb = (bytes: number) => (bytes < 10240 ? `${bytes} bytes` : `${Math.round(bytes / 1024)} KB`);

	if (!tooBig.topLevel) {
		const ranked = pieces
			.map((piece, index) => ({ piece, size: sizes.get(index) ?? 0 }))
			.sort((a, b) => b.size - a.size);
		const [largest, next] = ranked;
		// (Not one of theirs if theirs are all much smaller than the compiler's figure.)
		if (!largest || largest.size < tooBig.size / 2) return nothing;
		const names = extensionsOfPiece(largest.piece, plan, bun, agent, work);
		const lines = [
			`That function is ${describePiece(largest.piece, plan, names)}: the largest of the extensions' functions, about ${kb(largest.size)} of bytecode as measured outside the compiler (which encodes it shorter)${next ? `, where the next largest is ${kb(next.size)}` : ""}.`,
			names.length > 0
				? `Leave it out with \`pi-bolt compile --exclude ${names.join(",")}\`.`
				: `Leave out the extensions that use it (\`pi-bolt compile --exclude <name>\`).`,
		];
		return { lines, names };
	}

	const shares = new Map<string, number>();
	pieces.forEach((piece, index) => {
		const owner = ownerOfModule(piece.module, plan);
		shares.set(owner, (shares.get(owner) ?? 0) + (sizes.get(index) ?? 0));
	});
	const theirs = [...shares.values()].reduce((sum, size) => sum + size, 0);
	if (theirs === 0) return nothing;
	const ranked = [...shares].sort((a, b) => b[1] - a[1]);
	if (split) {
		// (Each extension is a file of its own, with the modules only it imports: the function is the largest one's.)
		const [[owner, size], next] = ranked;
		const piece = pieces.find((candidate) => ownerOfModule(candidate.module, plan) === owner)!;
		const names = extensionsOfPiece(piece, plan, bun, agent, work);
		const lines = [
			`That is the top-level code of ${names.length > 0 ? `the extension ${names.join(", ")}` : owner}, a file of its own: about ${kb(size)} of bytecode as measured outside the compiler (which encodes it shorter)${next ? `, where the next largest is ${kb(next[1])} (${next[0]})` : ""}.`,
			names.length > 0
				? `Leave it out with \`pi-bolt compile --exclude ${names.join(",")}\`.`
				: `Leave out the extensions that use it (\`pi-bolt compile --exclude <name>\`).`,
		];
		return { lines, names };
	}
	const listed = ranked.slice(0, 12).map(([owner, size]) => `${owner} ${kb(size)}`);
	const more = shares.size - listed.length;
	const lines = [
		`That is the top-level code of the whole program, not of one extension: Pi's own (about ${kb(Math.max(0, tooBig.size - theirs))}) and what each extension adds to it, measured outside the compiler: ${listed.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`,
		`Leave out the extensions with the largest shares (\`pi-bolt compile --exclude <name>\`).`,
	];
	return { lines, names: [] };
}

/** Prints, as JSON, which of the entry points `process.argv[3..]` bundle the module whose path ends with `process.argv[2]`. */
const USES_MODULE = `const [path, ...entries] = process.argv.slice(2);
const hits = new Array(entries.length).fill(false);
let next = 0;
const workers = Math.min(4, Math.max(1, entries.length));
await Promise.all(Array.from({ length: workers }, async () => {
	while (next < entries.length) {
		const idx = next++;
		const entry = entries[idx];
		const result = await Bun.build({ entrypoints: [entry], target: "bun", format: "esm", throw: false });
		const text = result.success ? (await Promise.all(result.outputs.map((output) => output.text()))).join("\\n") : "";
		if (text.split("\\n").some((line) => line.startsWith("// ") && line.endsWith(path))) hits[idx] = true;
	}
}));
process.stdout.write(JSON.stringify(entries.filter((_, i) => hits[i])));
`;

/**
 * The extensions a piece of the bundle is of: the one whose files it is in, or, for a dependency's, each that imports it
 * (each extension bundled on its own).
 */
function extensionsOfPiece(piece: BundlePiece, plan: ManifestPlan, bun: string, agent: string, work: string): string[] {
	const own = extensionsOfModule(piece.module, plan);
	if (own.length > 0 || !piece.module.startsWith(PLUGIN_SOURCES)) return own;
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.BUN_BE_BUN;
	delete env.BUN_INTERNAL_SPAWN_HELPER;
	writeFileSync(join(work, "uses-module.mjs"), USES_MODULE);
	const src = dirname(plan.manifest);
	const entries = plan.plugins.map((plugin) => join(src, plugin.importPath));
	const result = run(bun, [join(work, "uses-module.mjs"), piece.module.slice(PLUGIN_SOURCES.length), ...entries], {
		cwd: agent,
		env,
	});
	try {
		const found = JSON.parse(result.stdout ?? "") as string[];
		return plan.plugins.filter((_, index) => found.includes(entries[index])).map((plugin) => plugin.name);
	} catch {
		return [];
	}
}

// --- a bundler error in an extension (#174) --------------------------------------------------------------------------

/** An error of the bundler and where it is: `error: <message>`, then `    at <file>:<line>:<column>` (absolute). */
const BUNDLER_ERROR = /^error: .+\n[ \t]+at (.+):(\d+):\d+$/gm;

/**
 * Which extensions the bundler's errors in `output` are in, and how to leave them out: each then loads from its files, as
 * before it was compiled in. `chosen`: what this compile was asked for (the extensions' names), which the command given
 * replaces. Nothing when no error is in a copy the generator made.
 */
export function bundlerErrorAdvice(
	output: string,
	plan: Pick<ManifestPlan, "plugins">,
	chosen: { only?: string[]; exclude?: string[] },
): string[] {
	const names = new Set<string>();
	const inExtensions: string[] = [];
	const inDependencies: string[] = [];
	for (const match of output.matchAll(BUNDLER_ERROR)) {
		const at = match[1].indexOf(`/${PLUGIN_SOURCES}`);
		if (at === -1) continue;
		const module = match[1].slice(at + 1);
		const file = `${module.slice(PLUGIN_SOURCES.length)}:${match[2]}`;
		const of = extensionsOfModule(module, plan);
		for (const name of of) names.add(name);
		const list = of.length > 0 ? inExtensions : inDependencies;
		if (!list.includes(file)) list.push(file);
	}
	const advice: string[] = [];
	if (names.size > 0) {
		const one = names.size === 1;
		const rest = chosen.only?.filter((name) => !names.has(name));
		const command = rest
			? rest.length > 0 && `pi-bolt compile --only ${rest.join(",")}`
			: `pi-bolt compile --exclude ${[...new Set([...(chosen.exclude ?? []), ...names])].join(",")}`;
		advice.push(
			`${one ? "That is in the extension" : "Those are in the extensions"} ${[...names].join(", ")} (${inExtensions.join(", ")}).` +
				(command
					? ` Leave ${one ? "it" : "them"} out with \`${command}\`: ${one ? "it then loads from its files, as before it was" : "they then load from their files, as before they were"} compiled in.`
					: ""),
		);
	}
	if (inDependencies.length > 0) {
		advice.push(
			`${inDependencies.length === 1 ? "That is in a package" : "Those are in packages"} the extensions depend on (${inDependencies.join(", ")}). Leave out the extensions that use ${inDependencies.length === 1 ? "it" : "them"} with \`pi-bolt compile --exclude <name>\`, by the names listed above.`,
		);
	}
	return advice;
}

// --- an import() the bundler cannot resolve (#160) --------------------------------------------------------------------

/*
 * An extension may load a package it does not depend on with import(), for something it does only when that package is
 * there: @plannotator/pi-extension's providers for the Claude Agent SDK and the OpenCode SDK, whose packages it neither
 * declares nor installs. Loaded from its files, the import() fails when it runs, the extension catches that, and the rest of
 * it works. The bundler instead stops the whole build at an import() it cannot resolve, unless the import() is in a `try`
 * block of its own (which it leaves to run time without a word).
 *
 * So before the build, the bundler is run on the extensions alone (UNRESOLVED: a fraction of a second, nothing written), and
 * each import() of a string it cannot resolve has that string, in the copy, replaced with code that resolves it when it
 * runs, from the file the copy was made from: the import() then finds what it finds loaded from its files (a package
 * installed since, too), and fails as it fails there otherwise. Only import() of a literal is changed: a static `import` or
 * a require() that does not resolve is something the extension needs, and still stops the build with the bundler's error.
 */

/** Prints, as JSON, each import() the bundler could not resolve in a build of the module `process.argv[2]`. */
const UNRESOLVED = `const result = await Bun.build({ entrypoints: [process.argv[2]], target: "bun", format: "esm", splitting: true, throw: false });
const found = [];
for (const log of result.logs) {
	if (log.importKind !== "dynamic-import" || typeof log.specifier !== "string" || !log.position) continue;
	found.push({ specifier: log.specifier, file: log.position.file, line: log.position.line, column: log.position.column });
}
process.stdout.write(JSON.stringify(found));
`;

/** An import() the bundler could not resolve: the string it imports, and where (`line` and `column` count from 1). */
export interface UnresolvedImport {
	specifier: string;
	file: string;
	line: number;
	column: number;
}

/** Prints, as JSON, each module of a build of `process.argv[2]` and the modules it imports (the bundler's metafile). */
const INPUTS = `const result = await Bun.build({ entrypoints: [process.argv[2]], target: "bun", format: "esm", throw: false, metafile: true });
const inputs = {};
for (const [path, input] of Object.entries(result.metafile?.inputs ?? {})) {
	inputs[path] = input.imports.filter((imported) => !imported.external).map((imported) => imported.path);
}
process.stdout.write(JSON.stringify(inputs));
`;

/**
 * The files each extension of `plan` was compiled from, as installed, by its name: the modules its entry reaches in the
 * bundler's graph (`inputs`, paths relative to `cwd`) that are in the generator's folder `src`, each mapped to the file it was
 * copied from (its own, or a dependency's), with the package.json nearest each, within the folder it was copied from: its
 * `imports`, `exports` and `main` choose the modules too. Pi's modules, which the build has from the kit, are not the
 * extension's. Keep paths through links to packages and local helpers so a change of target counts as a change.
 */
export function bundledFiles(
	inputs: Record<string, string[]>,
	cwd: string,
	src: string,
	plan: Pick<ManifestPlan, "manifest" | "plugins" | "roots" | "dependencies">,
): Map<string, string[]> {
	const graph = new Map(
		Object.entries(inputs).map(([path, imports]) => [
			resolve(cwd, path),
			imports.map((imported) => resolve(cwd, imported)),
		]),
	);
	const bounds = [...plan.roots.map((root) => root.root), ...plan.dependencies.map((dependency) => dependency.from)];
	const links = plan.dependencies.filter((dependency) => dependency.via !== undefined);
	const installed = (file: string): string => {
		if (!existsSync(file)) return file;
		const real = realpathSync(file);
		const link = links.find(({ from }) => isInside(from, file));
		if (link) return join(link.via!, relative(link.from, file));
		if (real === file) return real;
		// Keep a link below a copied folder, but resolve the folder itself (/var is /private/var on macOS).
		const root = bounds.find((candidate) => isInside(candidate, file));
		return root && real !== join(realpathSync(root), relative(root, file)) ? file : real;
	};
	const files = new Map<string, string[]>();
	for (const plugin of plan.plugins) {
		const start = resolve(src, plugin.importPath);
		if (!graph.has(start)) continue;
		const seen = new Set<string>([start]);
		const queue = [start];
		while (queue.length > 0) {
			for (const next of graph.get(queue.pop()!) ?? []) {
				if (seen.has(next) || !graph.has(next)) continue;
				seen.add(next);
				queue.push(next);
			}
		}
		const originals = new Set<string>();
		const manifestMemo = new Map<string, string | undefined>();
		for (const copy of seen) {
			const original = originalOfCopy(copy, src, plan);
			if (!original) continue;
			originals.add(installed(original));
			const dir = dirname(original);
			let manifest: string | undefined;
			if (manifestMemo.has(dir)) {
				manifest = manifestMemo.get(dir);
			} else {
				const found = nearestManifest(original, bounds);
				manifest = found ? installed(found) : undefined;
				manifestMemo.set(dir, manifest);
			}
			if (manifest) originals.add(manifest);
		}
		files.set(plugin.name, [...originals].sort());
	}
	return files;
}

function isInside(folder: string, file: string): boolean {
	const path = relative(folder, file);
	return !path.startsWith("..") && !isAbsolute(path);
}

/** The package.json nearest `file`, in its folder or one above it up to the folder of `bounds` it is in. */
function nearestManifest(file: string, bounds: string[]): string | undefined {
	const bound = bounds.filter((folder) => isInside(folder, file)).sort((a, b) => b.length - a.length)[0];
	if (!bound) return undefined;
	for (let folder = dirname(file); ; folder = dirname(folder)) {
		if (existsSync(join(folder, "package.json"))) return join(folder, "package.json");
		if (resolve(folder) === resolve(bound) || dirname(folder) === folder) return undefined;
	}
}

/**
 * The files each extension is compiled from (bundledFiles), from a build of the manifest by the bundler, in `cwd` (a fraction
 * of a second, nothing written). Empty when the bundler gives no graph: each extension is then fingerprinted by its scope.
 */
export function extensionFiles(
	bun: string,
	plan: Pick<ManifestPlan, "manifest" | "plugins" | "roots" | "dependencies">,
	cwd: string,
	work: string,
): Map<string, string[]> {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.BUN_BE_BUN;
	delete env.BUN_INTERNAL_SPAWN_HELPER;
	writeFileSync(join(work, "inputs.mjs"), INPUTS);
	const result = run(bun, [join(work, "inputs.mjs"), plan.manifest], { cwd, env });
	try {
		const inputs = JSON.parse(result.stdout ?? "") as Record<string, string[]>;
		// (Through its links, as the bundler names the files: /var is /private/var on macOS.)
		const src = realpathSync(dirname(plan.manifest));
		const files = bundledFiles(inputs, realpathSync(cwd), src, plan);
		// (A module only the generator's folder has is no installed file: its stand-in for a package that needs the JIT, whose
		// package.json is one and changes with the package, and an entry's copy under another name. Any other that is not there
		// was removed since it was copied, and stays listed: sourceOf then takes the extension as changed.)
		const generated = new Set(
			[
				...Object.keys(inputs)
					.map((path) => resolve(realpathSync(cwd), path))
					.filter((path) => isInside(src, path) && isJitOnlyStandIn(path)),
				...plan.plugins.filter((plugin) => plugin.entryCopy).map((plugin) => resolve(src, plugin.importPath)),
			].map((copy) => originalOfCopy(copy, src, plan)),
		);
		return new Map(
			[...files].map(([name, paths]) => [name, paths.filter((path) => existsSync(path) || !generated.has(path))]),
		);
	} catch {
		return new Map();
	}
}

/** The file a module of the generator's folder `src` was copied from: an extension's folder, or a dependency's. */
export function originalOfCopy(
	file: string,
	src: string,
	plan: Pick<ManifestPlan, "roots" | "dependencies">,
): string | undefined {
	const rel = relative(src, file);
	if (rel.startsWith("..") || isAbsolute(rel)) return undefined;
	const segments = rel.split(sep);
	if (segments[0] === "node_modules") {
		const length = segments[1]?.startsWith("@") ? 2 : 1;
		const name = segments.slice(1, 1 + length).join("/");
		const dependency = plan.dependencies.find((candidate) => candidate.name === name);
		return dependency && join(dependency.from, ...segments.slice(1 + length));
	}
	const root = plan.roots.find((candidate) => candidate.stageDir === segments[0]);
	return root && join(root.root, ...segments.slice(1));
}

/** `text` as a JavaScript string literal, with the characters that can end a script or a line written as escapes. */
export function jsStringLiteral(text: string): string {
	return JSON.stringify(text).replace(
		/[<>/\u2028\u2029]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

/**
 * `source` with the import() of `at` resolving its string when it runs, from the folder `from`, as Bun resolves it for a
 * module there; when it does not resolve, the import() is of the string as it was, and fails as it does in a module loaded
 * from its files. Nothing throws before the import(), which returns its promise as before. Undefined when the string is not
 * found on its line as a literal (the build then stops at it as before). The line keeps its number.
 */
export function importAtRunTime(source: string, at: Omit<UnresolvedImport, "file">, from: string): string | undefined {
	const lines = source.split("\n");
	const text = lines[at.line - 1];
	if (text === undefined) return undefined;
	// (The literal at the column the bundler gives, or the nearest: a line may hold the same string more than once.)
	let found: { index: number; length: number } | undefined;
	// Bun gives the decoded specifier. Prefer the escaped literal at its column over a matching label elsewhere.
	const token = /^(["'`])(?:\\.|(?!\1)[^\\])*\1(?=\s*(?:[,)]|\/[/*]|$))/.exec(text.slice(at.column - 1))?.[0];
	if (token?.includes("\\")) found = { index: at.column - 1, length: token.length };
	for (const quote of ['"', "'", "`"]) {
		const literal = `${quote}${at.specifier}${quote}`;
		for (let index = text.indexOf(literal); index !== -1; index = text.indexOf(literal, index + 1)) {
			if (!found || Math.abs(index - (at.column - 1)) < Math.abs(found.index - (at.column - 1))) {
				found = { index, length: literal.length };
			}
		}
	}
	if (!found) return undefined;
	const specifier = jsStringLiteral(at.specifier);
	const resolved = `(() => { try { return Bun.resolveSync(${specifier}, ${jsStringLiteral(from)}); } catch { return ${specifier}; } })()`;
	lines[at.line - 1] = `${text.slice(0, found.index)}${resolved}${text.slice(found.index + found.length)}`;
	return lines.join("\n");
}

/**
 * Leaves each import() of the extensions' copies that the bundler cannot resolve to run time (above), the extensions'
 * manifest being `plan.manifest`. Returns a line for each, to print. What the bundler stops at otherwise is left for the
 * build to report.
 */
export function leaveUnresolvedImportsToRunTime(
	bun: string,
	plan: Pick<ManifestPlan, "manifest" | "plugins" | "roots" | "dependencies">,
	cwd: string,
	work: string,
): string[] {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.BUN_BE_BUN;
	delete env.BUN_INTERNAL_SPAWN_HELPER;
	writeFileSync(join(work, "unresolved.mjs"), UNRESOLVED);
	// (Through its links, as the bundler names the files: /var is /private/var on macOS.)
	const src = realpathSync(dirname(plan.manifest));
	const left: Array<UnresolvedImport & { module: string }> = [];
	const done = new Set<string>();
	// (Again after a change, in case the bundler reports what it finds after the first it cannot resolve only then.)
	for (let pass = 0; pass < 8; pass++) {
		const result = run(bun, [join(work, "unresolved.mjs"), plan.manifest], { cwd, env });
		let found: unknown;
		try {
			found = JSON.parse(result.stdout ?? "");
		} catch {
			break;
		}
		if (!Array.isArray(found)) break;
		// (Last first: a change to a line then leaves the columns of those before it on that line as they were.)
		const fresh = (found as UnresolvedImport[])
			.filter((at) => !done.has(`${at.file}:${at.line}:${at.column}:${at.specifier}`))
			.sort((a, b) => a.file.localeCompare(b.file) || b.line - a.line || b.column - a.column);
		// The new text of each file changed in this pass, written once.
		const changed = new Map<string, string>();
		for (const at of fresh) {
			done.add(`${at.file}:${at.line}:${at.column}:${at.specifier}`);
			const original = originalOfCopy(at.file, src, plan);
			if (!original) continue;
			const changedSource = importAtRunTime(
				changed.get(at.file) ?? readFileSync(at.file, "utf8"),
				at,
				dirname(existsSync(original) ? realpathSync(original) : original),
			);
			if (changedSource === undefined) continue;
			changed.set(at.file, changedSource);
			left.push({ ...at, module: `${PLUGIN_SOURCES}${relative(src, at.file).split(sep).join("/")}` });
		}
		if (changed.size === 0) break;
		for (const [file, source] of changed) {
			// (A copy keeps its file's mode, and an installed file may be read-only.)
			chmodSync(file, statSync(file).mode | 0o200);
			writeFileSync(file, source);
		}
	}
	return left
		.sort((a, b) => a.module.localeCompare(b.module) || a.line - b.line || a.column - b.column)
		.map(
			(at) =>
				`${ownerOfModule(at.module, plan)}: import("${at.specifier}") does not resolve: left to run time, as loaded from its files (${at.module.slice(PLUGIN_SOURCES.length)}:${at.line})`,
		);
}

// --- an extension the bundler cannot build, or whose module throws compiled in -------------------------------------------

/*
 * Pi loads each extension on its own: one that does not load fails alone, with Pi's error, and the others load. A build of
 * them all stopped at the first one the bundler could not build (a static import of a package that is not installed, say),
 * and an extension whose top-level code threw in the build (it read the staged copy, which is gone) stopped every start of
 * it. So each such extension is left out of the build instead, with a line that says
 * why, and loads from its files as Pi loads it: before the build, each the bundler reports an error in (BUNDLE_ERRORS); after
 * it, each whose module throws in the new executable (checkCompiledStart). They are found each time, not recorded.
 */

/**
 * Prints, as JSON, the errors the bundler reports for each of `process.argv[2..]` (an import() that does not resolve is
 * #160's, above). Each entry point is built on its own when there are several: an error in a dependency the extensions
 * share is then found under each that imports it.
 */
const BUNDLE_ERRORS = `const entries = process.argv.slice(2);
const perEntry = new Array(entries.length);
let next = 0;
const workers = Math.min(4, Math.max(1, entries.length));
await Promise.all(Array.from({ length: workers }, async () => {
	while (next < entries.length) {
		const idx = next++;
		const entry = entries[idx];
		const list = [];
		const result = await Bun.build({ entrypoints: [entry], target: "bun", format: "esm", splitting: true, throw: false });
		for (const log of result.logs) {
			if (log.level !== "error" || log.importKind === "dynamic-import") continue;
			const at = log.position;
			list.push({ entry, message: String(log.message).split("\\n")[0], specifier: typeof log.specifier === "string" ? log.specifier : undefined, file: at?.file, line: at?.line });
		}
		perEntry[idx] = list;
	}
}));
const found = [];
for (const list of perEntry) if (list) found.push(...list);
process.stdout.write(JSON.stringify(found));
`;

/** An error the bundler reports in an extension's code: what it says, and where (`line` counts from 1). */
export interface BundleError {
	entry: string;
	message: string;
	/** The string an import or require() that does not resolve imports. */
	specifier?: string;
	file?: string;
	line?: number;
}

/** An extension left out of the build, and why: it loads from its files. */
export interface LeftOut {
	name: string;
	origin: string;
	reason: string;
}

/** The line for an extension left out of the build. */
export function leftOutLine(left: LeftOut): string {
	return `${left.name} (${left.origin}): not compiled in: ${left.reason}: it loads from its files`;
}

/** Why an extension is left out for a bundler error: what does not resolve, or the error, and where in its installed files. */
export function bundleErrorReason(error: BundleError, original: string | undefined): string {
	const where = original ? ` (${original}${error.line ? `:${error.line}` : ""})` : "";
	return error.specifier !== undefined && /^Could not resolve/.test(error.message)
		? `"${error.specifier}" does not resolve${where}`
		: `${error.message.replace(/\s*Maybe you need to "bun install"\?/, "")}${where}`;
}

/**
 * The extensions of `plan` the bundler cannot build, each with the first error it reports in it (the installed file named);
 * none when it builds. For a shared dependency or a folder with several entries, build each entry separately to find
 * which ones use the module with the error.
 */
export function extensionsThatDoNotBundle(
	bun: string,
	plan: Pick<ManifestPlan, "manifest" | "plugins" | "roots" | "dependencies">,
	cwd: string,
	work: string,
): LeftOut[] {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.BUN_BE_BUN;
	delete env.BUN_INTERNAL_SPAWN_HELPER;
	writeFileSync(join(work, "bundle-errors.mjs"), BUNDLE_ERRORS);
	const src = realpathSync(dirname(plan.manifest));
	const errorsOf = (entries: string[]): BundleError[] => {
		const result = run(bun, [join(work, "bundle-errors.mjs"), ...entries], { cwd, env });
		try {
			const found = JSON.parse(result.stdout ?? "");
			return Array.isArray(found) ? (found as BundleError[]) : [];
		} catch {
			return [];
		}
	};
	const moduleOf = (file: string | undefined) => {
		const rel = file ? relative(src, file) : "..";
		return rel.startsWith("..") || isAbsolute(rel) ? undefined : `${PLUGIN_SOURCES}${rel.split(sep).join("/")}`;
	};
	const reasons = new Map<string, string>();
	const reasonOf = (error: BundleError) =>
		bundleErrorReason(error, error.file ? (originalOfCopy(error.file, src, plan) ?? error.file) : undefined);
	let unplaced = false;
	for (const error of errorsOf([plan.manifest])) {
		const module = moduleOf(error.file);
		const names = module ? extensionsOfModule(module, plan) : [];
		if (names.length !== 1) unplaced = true;
		else if (!reasons.has(names[0])) reasons.set(names[0], reasonOf(error));
	}
	if (unplaced) {
		const rest = plan.plugins.filter((plugin) => !reasons.has(plugin.name));
		const entries = rest.map((plugin) => join(src, plugin.importPath));
		for (const error of errorsOf(entries)) {
			const plugin = rest[entries.indexOf(error.entry)];
			if (plugin && !reasons.has(plugin.name)) reasons.set(plugin.name, reasonOf(error));
		}
	}
	return plan.plugins
		.filter((plugin) => reasons.has(plugin.name))
		.map((plugin) => ({ name: plugin.name, origin: plugin.origin, reason: reasons.get(plugin.name)! }));
}

/** Writes the manifest of `plan` again (the kit's generator's renderManifest), for the extensions it has now. */
const RENDER = `import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const { renderManifest } = await import(pathToFileURL(process.argv[2]).href);
const plan = JSON.parse(readFileSync(process.argv[3], "utf8"));
writeFileSync(plan.manifest, renderManifest(plan));
`;

/** `plan` without the extensions `leftOut` names, its manifest written again with the kit's generator. */
function leaveOut(
	plan: ManifestPlan,
	leftOut: readonly LeftOut[],
	bun: string,
	kitDir: string,
	work: string,
): ManifestPlan {
	const names = new Set(leftOut.map((left) => left.name));
	const rest = { ...plan, plugins: plan.plugins.filter((plugin) => !names.has(plugin.name)) };
	writeFileSync(join(work, "render.mjs"), RENDER);
	writeFileSync(join(work, "plan.json"), JSON.stringify(rest));
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.BUN_BE_BUN;
	const rendered = run(
		bun,
		[join(work, "render.mjs"), join(kitDir, "gen-plugin-manifest.mjs"), join(work, "plan.json")],
		{
			env,
		},
	);
	if (rendered.status !== 0)
		throw new CompileError(`could not write the list of extensions: ${rendered.stderr.trim()}`);
	return rest;
}

/** How long the check of a new build may take to start with its extensions. */
const CHECK_SECONDS = 120;

/**
 * Starts the new executable as a start does, without a session or a model (`--help` loads the extensions, for their flags):
 * every extension is loaded, the compiled-in ones from the build. Returns the compiled-in extensions that failed there and
 * loaded from their files instead, with why (the ENTRY's PIBOLT_COMPILE_CHECK report). Throws when the start itself fails:
 * the build is not installed.
 */
function checkCompiledStart(executable: string, work: string): Array<{ name: string; failed: string }> {
	const report = join(work, "compile-check.json");
	rmSync(report, { force: true });
	const started = spawnSync(executable, ["--offline", "--help"], {
		cwd: work,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		maxBuffer: 64 << 20,
		timeout: CHECK_SECONDS * 1000,
		env: { ...process.env, PIBOLT_COMPILE_CHECK: report },
	});
	const said = `${started.stdout ?? ""}${started.stderr ?? ""}`.trim().split("\n").slice(-12).join("\n");
	if (started.error || started.signal || started.status !== 0 || !existsSync(report)) {
		const how = started.error
			? `it did not finish in ${CHECK_SECONDS} s`
			: started.signal
				? `it was stopped by ${started.signal}`
				: !existsSync(report)
					? "it stopped while it loaded its extensions"
					: `it exited with ${started.status}`;
		throw new CompileError(
			`the new executable does not start with its extensions (\`pi --help\`: ${how}), so it is not installed:\n${said || "(it printed nothing)"}`,
		);
	}
	const extensions = JSON.parse(readFileSync(report, "utf8")) as Array<{
		name: string;
		loaded: boolean;
		failed?: string;
	}>;
	return extensions.flatMap(({ name, failed }) => (failed === undefined ? [] : [{ name, failed }]));
}

/** What a run of the build ended with: its exit status or the signal that stopped it, and all it printed. */
interface BuildResult {
	status: number | null;
	signal: NodeJS.Signals | null;
	output: string;
	error?: Error;
}

/** The signals that stop a compile: Ctrl-C (the terminal sends it to the build too), and those a session sends as it ends. */
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Runs the build, keeping what it prints and giving each line to `onLine` as it comes. A stop signal sent to this process is
 * passed on to the build, and this process waits for the build to end: the work folder is then removed (compile's `finally`),
 * and the compile says it was interrupted.
 */
export function runBuild(
	command: string,
	args: string[],
	options: { cwd?: string; env?: NodeJS.ProcessEnv },
	onLine: (line: string) => void = () => {},
): Promise<BuildResult & { interrupted?: NodeJS.Signals }> {
	return new Promise((resolvePromise) => {
		const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
		const chunks: Buffer[] = [];
		let interrupted: NodeJS.Signals | undefined;
		const handlers = STOP_SIGNALS.map((signal) => {
			const handler = () => {
				interrupted = signal;
				child.kill(signal);
			};
			process.on(signal, handler);
			return [signal, handler] as const;
		});
		const lines = (stream: NodeJS.ReadableStream) => {
			let partial = "";
			stream.on("data", (chunk: Buffer) => {
				chunks.push(chunk);
				const text = partial + chunk.toString("utf8");
				const complete = text.split(/\r?\n/);
				partial = complete.pop() ?? "";
				for (const line of complete) onLine(line);
			});
		};
		lines(child.stdout!);
		lines(child.stderr!);
		let error: Error | undefined;
		child.on("error", (err) => {
			error = err;
		});
		child.on("close", (status, signal) => {
			for (const [name, handler] of handlers) process.off(name, handler);
			const stoppedBy =
				interrupted ?? (signal && (STOP_SIGNALS as readonly string[]).includes(signal) ? signal : undefined);
			resolvePromise({
				status,
				signal,
				output: Buffer.concat(chunks).toString("utf8"),
				...(error ? { error } : {}),
				...(stoppedBy ? { interrupted: stoppedBy } : {}),
			});
		});
	});
}

/** The first line of a compile.log this command wrote: a log without it may be someone else's file of that name. */
const LOG_HEADER = "# pi-bolt compile: all of what the compiler printed";

/**
 * Builds Pi-Bolt with the extensions of `plan` into `stage`, a folder like this build's. A failed build leaves all of
 * what the compiler printed in `log`, outside the work folder that is removed after it. `chosen`: what the compile was asked
 * for, for the advice on leaving out an extension the bundler stopped at.
 */
async function buildExecutable(
	kit: Kit,
	kitDir: string,
	bun: string,
	plan: ManifestPlan,
	stage: string,
	buildDir: string,
	log: string,
	kinds: ReadonlyMap<string, CompilePackage["kind"]>,
	chosen: { only?: string[]; exclude?: string[] },
	copiedAt: number,
): Promise<void> {
	const build = PIBOLT!;
	const agent = join(kitDir, kit.agent);
	const staging = join(agent, ".pibolt-plugins");
	const files = extensionFiles(bun, plan, agent, dirname(stage));
	const sources = Object.fromEntries(
		plan.plugins.map((plugin) => [
			plugin.name,
			sourceOf(plugin, plan.roots, kinds, files.get(plugin.name), copiedAt),
		]),
	);
	writeFileSync(join(staging, "sources.json"), `${JSON.stringify(sources, null, "\t")}\n`);
	writeFileSync(join(staging, "entry.ts"), ENTRY);

	rmSync(stage, { recursive: true, force: true });
	mkdirSync(stage, { recursive: true });
	const darwin = process.platform === "darwin";
	const hasLauncher = darwin && existsSync(join(buildDir, "pi-bin"));
	const executable = join(stage, hasLauncher ? "pi-bin" : "pi");
	const isBun15Aot = kit.args.includes("--aot");
	let kitArgs = kit.args.map((arg) => arg.split(KIT_FOLDER).join(kitDir));
	if (isBun15Aot) {
		if (build.jit) {
			kitArgs = kitArgs.filter(
				(arg) =>
					arg !== "--aot" &&
					arg !== "--aot-allow-code-from-disk" &&
					arg !== "--no-compile-function-source" &&
					!arg.startsWith("--aot-order="),
			);
			if (!kitArgs.includes("--bytecode")) kitArgs.push("--bytecode");
		} else if (plan.plugins.length > 0) {
			// An extension may send a function's source elsewhere: a browser page's evaluate(), a worker, `new Function`.
			kitArgs = kitArgs.filter((arg) => arg !== "--no-compile-function-source");
		}
		if (build.variant.endsWith("-baseline")) {
			kitArgs = kitArgs.map((arg) =>
				arg.startsWith("--target=") && !arg.endsWith("-baseline") ? `${arg}-baseline` : arg,
			);
		}
	}
	const extraDefines: string[] = [];
	if (!kitArgs.some((arg) => arg.startsWith("PI_VERSION="))) extraDefines.push("--define", `PI_VERSION="${kit.pi}"`);
	if (!kitArgs.some((arg) => arg.startsWith("PI_BUN_BINARY="))) extraDefines.push("--define", "PI_BUN_BINARY=true");
	if (!kitArgs.some((arg) => arg.startsWith("PI_PLATFORM="))) {
		extraDefines.push("--define", `PI_PLATFORM="${process.platform}"`);
	}
	const buildArgs = [
		...kitArgs,
		...extraDefines,
		"--define",
		// (The release's runtime, so its runtime stamp too.)
		`PIBOLT_BUILD="${build.version} ${build.variant} jit-${build.jit ? "on" : "off"}${build.runtimeStamp ? ` ${build.runtimeStamp}` : ""}"`,
		"./.pibolt-plugins/entry.ts",
		...kit.entries.slice(1),
		"--outfile",
		executable,
	];
	let args = buildArgs;
	// (The build with the JIT is not trimmed: it has all of Bun.)
	if (isBun15Aot && !build.jit && kit.trim) {
		const script = join(staging, "build.mjs");
		writeFileSync(script, TRIMMED_BUILD);
		args = [script, JSON.stringify(kit.trim), ...buildArgs.filter((arg) => arg !== "build" && arg !== "--compile")];
	}
	const compilingLine = `compiling ahead of time to machine code (about ${build.jit ? 40 : 20} s)\n`;
	process.stderr.write(chalk.dim(`bundling Pi ${kit.pi} with ${plan.plugins.length} extension(s)\n`));
	// (The compiler's first "AOT: " line: the bundle is made, and its code is being compiled. Bun 1.5+ does not emit "AOT: " lines.)
	let compiling = false;
	if (isBun15Aot && !build.jit) {
		compiling = true;
		process.stderr.write(chalk.dim("compiling ahead of time to machine code (about 20 s)\n"));
	}
	const result = await runBuild(bun, args, { cwd: agent, env: buildEnvironment(kit, kitDir) }, (line) => {
		if (compiling || !line.startsWith("AOT: ")) return;
		compiling = true;
		process.stderr.write(chalk.dim(compilingLine));
	});
	if (result.interrupted) throw new CompileError(`interrupted (${result.interrupted}): nothing was installed`);
	if (result.status !== 0 || !existsSync(executable)) {
		const output = result.output;
		const logged = output.trim() !== "";
		if (logged) writeFileSync(log, `${LOG_HEADER}, ${new Date().toISOString()}\n${output}`);
		const how = result.error
			? `the compiler did not run: ${result.error.message}\n`
			: result.signal
				? `the compiler was stopped by ${result.signal}${result.signal === "SIGKILL" ? " (by the system when memory runs out, most often)" : ""}\n`
				: "";
		const tooBig = functionTooBig(output);
		const explained = tooBig
			? explainTooBig(tooBig, plan, bun, agent, dirname(stage), kit.args.includes("--splitting"))
			: { lines: [], names: [] };
		// (A function of these extensions is too big: they are left out, and the build goes on without them.)
		if (tooBig && explained.names.length > 0 && explained.names.length < plan.plugins.length) {
			throw new TooBigToCompile(explained.names, tooBig.size);
		}
		const advice = bundlerErrorAdvice(output, plan, chosen).map((line) => `\n${line}`);
		throw new CompileError(
			`the build stopped:\n${how}${buildFailureReason(output, explained.lines)}${advice.join("")}${logged ? `\n(all of what the compiler printed: ${log})` : ""}`,
		);
	}
	for (const name of buildFilesToCopy(readdirSync(buildDir), hasLauncher)) {
		cpSync(join(buildDir, name), join(stage, name), { recursive: true, verbatimSymlinks: true });
	}
	const about = existsSync(join(buildDir, "pi-bolt.txt"))
		? readFileSync(join(buildDir, "pi-bolt.txt"), "utf8").split("\n")[0]
		: `Pi-Bolt ${build.version}`;
	writeFileSync(
		join(stage, "pi-bolt.txt"),
		`${about}\nExtensions compiled in (pi-bolt compile, ${new Date().toISOString().slice(0, 10)}): ${plan.plugins.map((p) => p.name).join(", ")}\n`,
	);
	// The check build-pi.sh makes: that the executable runs, as this version, from its compiled code.
	const check = run(join(stage, "pi"), ["--version"], {
		env: { ...process.env, BUN_STATIC_HEAP_VERBOSE: "1", BUN_AOT_VERBOSE: "1" },
	});
	const said = `${check.stdout}${check.stderr}`;
	const hasCompiledCode =
		said.includes("image registered: true") || /\[aot\] image: \d+ bytes/.test(said) || build.jit;
	if (check.status !== 0 || !hasCompiledCode || !said.includes(`Pi-Bolt ${build.version},`)) {
		throw new CompileError(`the new executable does not run as it should:\n${said.trim()}`);
	}
}

/** Moves the build at `current` to `aside` and `stage` into its place. When `stage` cannot be moved, `current` is put back. */
function replaceBuild(stage: string, current: string, aside: string): void {
	renameSync(current, aside);
	try {
		renameSync(stage, current);
	} catch (error) {
		try {
			renameSync(aside, current);
		} catch {
			throw new Error(`${(error as Error).message} (the build that was in ${current} is in ${aside})`);
		}
		throw error;
	}
}

/** Puts `stage` in place of `current`; the build there is kept as <current>.previous. */
export function install(stage: string, current: string): void {
	const previous = `${current}.previous`;
	rmSync(previous, { recursive: true, force: true });
	replaceBuild(stage, current, previous);
}

/** Refuses an --out that holds anything but an earlier build, which the new one replaces. */
export function checkOutFolder(out: string): void {
	const stats = statSync(out, { throwIfNoEntry: false });
	if (!stats) return;
	if (!stats.isDirectory()) throw new CompileError(`--out ${out} is a file: name a folder for the build`);
	const names = readdirSync(out);
	if (names.length === 0) return;
	const about = join(out, "pi-bolt.txt");
	const isBuild =
		(names.includes("pi") || names.includes("pi.exe")) &&
		existsSync(about) &&
		/^Pi-Bolt \d/.test(readFileSync(about, "utf8"));
	if (!isBuild) {
		throw new CompileError(
			`--out ${out} is not empty and holds no earlier build of Pi-Bolt: name a new or empty folder`,
		);
	}
}

/** Puts the finished build `stage` at `out`. An earlier build there goes only once the new one is in its place. */
export function publishTo(stage: string, out: string): void {
	checkOutFolder(out);
	if (!lstatSync(out, { throwIfNoEntry: false })) {
		renameSync(stage, out);
		return;
	}
	const previous = `${out}.previous-${process.pid}`;
	replaceBuild(stage, out, previous);
	try {
		rmSync(previous, { recursive: true, force: true });
	} catch {
		process.stderr.write(chalk.yellow(`could not remove the build before: ${previous}\n`));
	}
}

/** Whether the build in `buildDir` has extensions compiled in: its pi-bolt.txt names them (buildExecutable). */
export function buildHasCompiledExtensions(buildDir: string): boolean {
	try {
		return /^Extensions compiled in/m.test(readFileSync(join(buildDir, "pi-bolt.txt"), "utf8"));
	} catch {
		return false;
	}
}

/** compile.json, and where `pi-bolt compile --off` sets it aside while the installer runs. */
function recordPaths(installDir: string): { record: string; aside: string } {
	const record = join(installDir, "compile.json");
	return { record, aside: `${record}.off` };
}

/** Puts back the record an --off that was killed (SIGKILL, a crash) left set aside: --off removes it only once it is done. */
function recoverRecord(installDir: string): void {
	const { record, aside } = recordPaths(installDir);
	try {
		if (!existsSync(record) && existsSync(aside)) renameSync(aside, record);
	} catch {
		// (Another process put it back first.)
	}
}

function readRecord(installDir: string): CompileRecord | undefined {
	recoverRecord(installDir);
	try {
		return JSON.parse(readFileSync(recordPaths(installDir).record, "utf8")) as CompileRecord;
	} catch {
		return undefined;
	}
}

/** What a compile takes: the extensions --only names and those it leaves out, by the names the plan gives them. */
export interface Selection {
	only?: string[];
	exclude: string[];
	/** Those of `exclude` compile.json records (and this command does not name). */
	recorded: string[];
	/** Those compile.json records as excluded that no extension here is named any more. */
	stale: string[];
	/** Those of compile.json's --only (a compile without options) that no extension here is named any more: left out. */
	staleOnly: string[];
	/** The values given that name no extension found. */
	unknown: string[];
}

/**
 * What a compile takes of the extensions `found` (#174). A compile without options compiles what was asked for before:
 * compile.json's --only and exclusions. Otherwise compile.json's exclusions stand, less those --include names, and --exclude
 * adds to them; --no-exclude drops them, and --only chooses without them. The values given may name an extension by any of its
 * names (namesPlugin); what is recorded is the names the plan gives.
 */
export function chooseExtensions(
	found: PluginPlan["found"],
	options: Pick<CompileOptions, "only" | "exclude" | "include" | "noExclude" | "again">,
	record: CompileSelection | undefined,
): Selection {
	const known = (value: string) => found.some((plugin) => namesPlugin(value, plugin));
	// (compile.json's --only, without options: one of those removed since is left out, not an error, or the same compile would
	// never work again.)
	const savedOnly = options.again ? (options.only ?? []) : [];
	const given = [
		...(options.again ? [] : (options.only ?? [])),
		...(options.exclude ?? []),
		...(options.include ?? []),
	];
	const unknown = given.filter((value) => !known(value));
	const named = (values: string[] = []) =>
		found.filter((plugin) => values.some((value) => namesPlugin(value, plugin, found))).map((plugin) => plugin.name);
	const kept = options.again || !(options.noExclude || options.only?.length) ? (record?.exclude ?? []) : [];
	const included = named(options.include);
	const stale = kept.filter((name) => !found.some((plugin) => plugin.name === name));
	const recorded = kept.filter((name) => !stale.includes(name) && !included.includes(name));
	const own = named(options.exclude);
	return {
		...(options.only?.length ? { only: named(options.only) } : {}),
		exclude: [...new Set([...recorded, ...own])],
		recorded: recorded.filter((name) => !own.includes(name)),
		stale,
		staleOnly: savedOnly.filter((value) => !known(value)),
		unknown,
	};
}

/** A compile's work folder (mkdtemp's six characters), and the file in it that names the process using it. */
const WORK_FOLDER = /^\.compile-[A-Za-z0-9]{6}$/;
const WORK_OWNER = "pid";

function processRunning(pid: number): boolean {
	if (!Number.isSafeInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// (EPERM: it runs, as another user.)
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * Removes the work folders in `parent` that a compile stopped by SIGKILL (the system's, when memory runs out) left: those whose
 * process no longer runs. One that names no process (Pi-Bolt 1.0.4's, or one being made) is taken only with `unnamed` (in an
 * installation's folder, where nothing else makes them) and after an hour, longer than any compile. Returns those removed.
 */
export function removeStaleWorkFolders(parent: string, unnamed: boolean, now = Date.now()): string[] {
	let names: string[];
	try {
		names = readdirSync(parent);
	} catch {
		return [];
	}
	const removed: string[] = [];
	for (const name of names) {
		if (!WORK_FOLDER.test(name)) continue;
		const path = join(parent, name);
		let stale = false;
		try {
			stale = !processRunning(Number(readFileSync(join(path, WORK_OWNER), "utf8").trim()));
		} catch {
			try {
				const stats = statSync(path);
				stale = unnamed && stats.isDirectory() && now - stats.mtimeMs > 3_600_000;
			} catch {
				stale = false;
			}
		}
		if (!stale) continue;
		try {
			rmSync(path, { recursive: true, force: true });
		} catch {
			// (It cannot be removed: left there, as this compile does not need its place.)
			continue;
		}
		removed.push(path);
	}
	return removed;
}

/**
 * Where a failed build leaves all the compiler printed: compile.log in the installation's folder; beside an --out folder, a
 * log named after it, so that two builds into one folder each have their own, and numbered when a file that is no log of this
 * command has that name.
 */
export function compileLogPath(workParent: string, out: string | undefined): string {
	if (!out) return join(workParent, "compile.log");
	const path = join(workParent, `${basename(resolve(out))}.compile`);
	let log = `${path}.log`;
	for (let number = 2; existsSync(log) && !isCompileLog(log); number++) log = `${path}.${number}.log`;
	return log;
}

/** Whether the file `log` is one this command wrote. */
function isCompileLog(log: string): boolean {
	try {
		return readFileSync(log, "utf8").startsWith(LOG_HEADER);
	} catch {
		return false;
	}
}

/**
 * Removes the compile.log a failed compile left, once one succeeds: it describes an old failure. `ours`: the file is in the
 * installation's folder, where nothing else writes one; elsewhere (beside --out) only a log this command wrote is removed.
 */
export function removeOldLog(log: string, ours: boolean): void {
	try {
		if (ours || isCompileLog(log)) rmSync(log, { force: true });
	} catch {
		// (None there.)
	}
}

/**
 * The extensions of the project in `cwd` (its .pi/extensions, and the extensions and packages its settings name), each with
 * why it is not compiled in: what is compiled in is for every project, and a project's extensions load from their files,
 * as Pi loads them, in a trusted project. Read only: nothing of the project is run.
 */
export function projectExtensionLines(cwd: string, agentDir: string): string[] {
	const projectDir = resolve(cwd, CONFIG_DIR_NAME);
	if (projectDir === resolve(agentDir)) return [];
	const reason = "not compiled in: a project's extensions load from their files (docs/PLUGINS.md#pi-bolt-compile)";
	const shown = (path: string) => relative(cwd, path) || path;
	const lines = collectAutoExtensionEntries(join(projectDir, "extensions")).map(
		(entry) => `${shown(entry)} (project): ${reason}`,
	);
	let settings: { extensions?: unknown; packages?: unknown } = {};
	try {
		settings = JSON.parse(readFileSync(join(projectDir, "settings.json"), "utf8"));
	} catch {
		// (No project settings, or none that parse: Pi warns about those itself.)
	}
	for (const key of ["extensions", "packages"] as const) {
		const list = settings[key];
		if (!Array.isArray(list)) continue;
		for (const item of list) {
			const source = typeof item === "string" ? item : (item as { source?: unknown })?.source;
			// (A `-`, `+` or `!` entry turns one on or off: it is not an extension of its own.)
			if (typeof source !== "string" || /^[-+!]/.test(source)) continue;
			lines.push(`${source} (project ${CONFIG_DIR_NAME}/settings.json ${key}): ${reason}`);
		}
	}
	return lines;
}

/**
 * The extensions a compile takes, planned with the generator's own planPlugins before anything is downloaded (#174): each
 * printed with the name it gets, the names given checked against them, and a compile that would take none stopped.
 * `record`: compile.json, if there is one.
 */
async function planCompile(
	options: CompileOptions,
	record: CompileSelection | undefined,
): Promise<{ agentDir: string; packages: CompilePackages; plan: PluginPlan; selection: Selection }> {
	const agentDir = getAgentDir();
	process.stderr.write(chalk.dim("finding the extensions\n"));
	// The packages as Pi-Bolt loads them, not the `packages` setting the generator reads by itself; and the other
	// extensions, with those the `extensions` setting turns off left out, as Pi leaves them out.
	const resolved = await resolveCompilePackages(agentDir);
	const packages: CompilePackages = options.noPackages
		? { packages: [], passedOver: [], removed: [], enabled: resolved.enabled }
		: resolved;
	const planOptions = {
		agentDir,
		packages: packages.packages,
		noPackages: options.noPackages,
		enabled: packages.enabled,
	};
	const selection = chooseExtensions(planPlugins(planOptions).found, options, record);
	if (selection.recorded.length > 0) {
		const how = options.again ? "" : ` (--include ${selection.recorded.join(",")} compiles them in)`;
		process.stderr.write(
			chalk.dim(`leaving out what compile.json records as excluded: ${selection.recorded.join(", ")}${how}\n`),
		);
	}
	if (selection.staleOnly.length > 0) {
		process.stderr.write(
			chalk.yellow(
				`compile.json names in --only ${selection.staleOnly.join(", ")}, which no extension here is named\n`,
			),
		);
		if (selection.only?.length === 0) {
			throw new CompileError(
				`none of the extensions compile.json names in --only is here any more: choose with --only, or take all of them with --no-exclude`,
			);
		}
	}
	if (selection.stale.length > 0) {
		process.stderr.write(
			chalk.dim(
				`compile.json records as excluded ${selection.stale.join(", ")}, which no extension here is named\n`,
			),
		);
	}
	const plan = planPlugins({ ...planOptions, only: selection.only, exclude: selection.exclude });
	candidateLines(plan, packages, selection.recorded).forEach((line, index) => {
		process.stderr.write(`  ${index < plan.plugins.length ? line : chalk.dim(line)}\n`);
	});
	for (const line of projectExtensionLines(process.cwd(), agentDir)) process.stderr.write(`  ${chalk.dim(line)}\n`);
	// (The values as given: the plan was made with the names they gave.)
	const problem = selectionProblem({ ...plan, unknown: { only: [], exclude: selection.unknown } }, agentDir);
	if (problem) throw new CompileError(problem);
	return { agentDir, packages, plan, selection };
}

async function compile(options: CompileOptions, record: CompileSelection | undefined): Promise<void> {
	const build = PIBOLT!;
	const started = Date.now();
	const { agentDir, packages, plan: planned, selection } = await planCompile(options, record);
	if (options.list) return;
	const where = options.out ? undefined : installation();
	if (options.out) checkOutFolder(options.out);
	const platform = platformName();
	const workParent = where?.installDir ?? dirname(resolve(options.out!));
	const log = compileLogPath(workParent, options.out);
	mkdirSync(workParent, { recursive: true });
	for (const path of removeStaleWorkFolders(workParent, where !== undefined)) {
		process.stderr.write(chalk.dim(`removed what a compile that was killed left: ${path}\n`));
	}
	// (Beside the installation: the new build is then moved into place on the same file system.)
	const work = mkdtempSync(join(workParent, ".compile-"));
	writeFileSync(join(work, WORK_OWNER), `${process.pid}\n`);
	try {
		let kitDir: string;
		let bun: string;
		if (options.kit && options.runtime) {
			kitDir = localFile(options.kit, work, "kit");
			bun = runtimeBun(localFile(options.runtime, work, "runtime"));
		} else {
			if (options.kit || options.runtime) throw new CompileError("--kit and --runtime go together");
			// (An empty PIBOLT_DOWNLOAD_BASE is none, as the installers take it.)
			const base =
				process.env.PIBOLT_DOWNLOAD_BASE?.replace(/\/+$/, "") ||
				`${PIBOLT_RELEASES_URL}/download/${piBoltReleaseTag(build.version)}`;
			// (The installation's cache, with --out too.)
			const installDir = where?.installDir ?? piBoltInstallDir();
			const archives = await releaseArchives(base, build.version, platform, join(installDir ?? work, "cache"));
			const cachedRuntimeDir = `${archives.runtime}.unpacked`;
			const cachedRuntimeMarker = join(cachedRuntimeDir, ".ready");
			const cachedRuntimeRoot = join(cachedRuntimeDir, `pi-bolt-runtime-${platform}`);
			if (installDir && existsSync(cachedRuntimeMarker) && existsSync(join(cachedRuntimeRoot, "bun"))) {
				process.stderr.write(chalk.dim("unpacking the kit (reusing unpacked runtime)\n"));
				bun = runtimeBun(cachedRuntimeRoot);
			} else {
				process.stderr.write(chalk.dim("unpacking the runtime and kit\n"));
				if (installDir) {
					const tmpRuntime = `${cachedRuntimeDir}.tmp-${process.pid}`;
					rmSync(tmpRuntime, { recursive: true, force: true });
					untar(archives.runtime, tmpRuntime);
					writeFileSync(join(tmpRuntime, ".ready"), "1\n");
					try {
						cacheUnpackedRuntime(tmpRuntime, cachedRuntimeDir);
						bun = runtimeBun(cachedRuntimeRoot);
					} catch {
						rmSync(tmpRuntime, { recursive: true, force: true });
						untar(archives.runtime, join(work, "runtime"));
						bun = runtimeBun(join(work, "runtime", `pi-bolt-runtime-${platform}`));
					}
				} else {
					untar(archives.runtime, join(work, "runtime"));
					bun = runtimeBun(join(work, "runtime", `pi-bolt-runtime-${platform}`));
				}
			}
			untar(archives.kit, join(work, "kit"));
			kitDir = join(work, "kit", `pi-bolt-kit-${platform}`);
		}
		kitDir = realpathSync(kitDir);
		const kit = JSON.parse(readFileSync(join(kitDir, "kit.json"), "utf8")) as Kit;
		if (kit.piBolt !== build.version || kit.platform !== platform) {
			throw new CompileError(
				`the kit is for Pi-Bolt ${kit.piBolt} on ${kit.platform}, and this is Pi-Bolt ${build.version} on ${platform}`,
			);
		}

		// The extensions installed here, copied into the kit's tree with a manifest (the kit's gen-plugin-manifest.mjs, this release's).
		const staging = join(kitDir, kit.agent, ".pibolt-plugins");
		rmSync(staging, { recursive: true, force: true });
		mkdirSync(staging, { recursive: true });
		const generatorArgs = [join(kitDir, "gen-plugin-manifest.mjs"), "--out", join(staging, "src"), "--json"];
		generatorArgs.push("--agent-dir", agentDir);
		if (selection.only?.length) generatorArgs.push("--only", selection.only.join(","));
		if (selection.exclude.length > 0) generatorArgs.push("--exclude", selection.exclude.join(","));
		if (options.noPackages) generatorArgs.push("--no-packages");
		else {
			const list = join(work, "packages.json");
			writeFileSync(list, JSON.stringify(packages.packages));
			generatorArgs.push("--packages", list);
		}
		writeFileSync(join(work, "enabled.json"), JSON.stringify(packages.enabled));
		generatorArgs.push("--enabled", join(work, "enabled.json"));
		// (Without the JIT, a package's Bun build is not what Pi loads from its files: --no-jit in gen-plugin-manifest.mjs.)
		if (!build.jit) generatorArgs.push("--no-jit");
		const kinds = new Map(packages.packages.map((pkg) => [resolve(pkg.root), pkg.kind]));
		const generatorEnv = { ...process.env };
		delete generatorEnv.BUN_BE_BUN;
		const copiedAt = Date.now();
		const generated = run(bun, generatorArgs, { env: generatorEnv });
		if (generated.status !== 0) throw new CompileError(generated.stderr.trim().replace(/^error: /, ""));
		let plan = JSON.parse(generated.stdout) as ManifestPlan;
		// Each extension it cannot compile in is left out, named as --exclude takes it, and loads from its files. (First those
		// the generator left out: one that needs a package in another folder than the one compiled in.)
		const leftOut: LeftOut[] = plan.skipped.flatMap(({ plugin, reason }) => (plugin ? [{ ...plugin, reason }] : []));
		// (The kit's generator is this release's, as planPlugins is: it finds the same.)
		if (
			plan.plugins.map((plugin) => plugin.name).join("\n") !==
			planned.plugins
				.map((plugin) => plugin.name)
				.filter((name) => !leftOut.some((left) => left.name === name))
				.join("\n")
		) {
			throw new CompileError(
				`the kit's generator found other extensions to compile in: ${plan.plugins.map((plugin) => plugin.name).join(", ")}`,
			);
		}
		for (const one of leftOut) process.stderr.write(`  ${chalk.yellow(leftOutLine(one))}\n`);
		const leave = (left: LeftOut[]) => {
			for (const one of left) process.stderr.write(`  ${chalk.yellow(leftOutLine(one))}\n`);
			leftOut.push(...left);
			if (left.length === plan.plugins.length) {
				throw new CompileError("none of the extensions can be compiled in (above): they load from their files");
			}
			plan = leaveOut(plan, left, bun, kitDir, work);
		};
		const agent = join(kitDir, kit.agent);
		for (const line of leaveUnresolvedImportsToRunTime(bun, plan, agent, work)) {
			process.stderr.write(`  ${chalk.dim(line)}\n`);
		}
		// (Again until none is left: the bundler reports an import of a name a module does not export only once every import
		// resolves.)
		for (let pass = 0; pass < 8; pass++) {
			const doNotBundle = extensionsThatDoNotBundle(bun, plan, agent, work);
			if (doNotBundle.length === 0) break;
			leave(doNotBundle);
		}

		const buildDir = where?.buildDir ?? dirname(process.execPath);
		const stage = join(work, basename(buildDir));
		// (Built again without the extensions whose module throws in the build, until none does: once, as a rule.)
		for (let attempt = 0; ; attempt++) {
			try {
				await buildExecutable(kit, kitDir, bun, plan, stage, buildDir, log, kinds, selection, copiedAt);
			} catch (error) {
				if (!(error instanceof TooBigToCompile) || attempt >= 4) throw error;
				leave(
					error.names.map((name) => ({
						name,
						origin: plan.plugins.find((plugin) => plugin.name === name)?.origin ?? "?",
						reason: `a function of it is too big for the compiler (${error.size} bytes of bytecode)`,
					})),
				);
				continue;
			}
			// (Without the copies the build was made from, which are gone once a compile ends: an extension that reads one then
			// fails here as it would at every start.)
			const aside = `${staging}.built`;
			renameSync(staging, aside);
			let failed: ReturnType<typeof checkCompiledStart>;
			try {
				failed = checkCompiledStart(join(stage, "pi"), work);
			} finally {
				renameSync(aside, staging);
			}
			if (failed.length === 0) break;
			const left = failed.map(({ name, failed: error }) => ({
				name,
				origin: plan.plugins.find((plugin) => plugin.name === name)?.origin ?? "?",
				reason: `it fails compiled in (${error})`,
			}));
			if (attempt >= 2) {
				throw new CompileError(
					`the new executable's extensions still fail to load:\n${left.map(leftOutLine).join("\n")}\nLeave them out with \`pi-bolt compile --exclude <name>\`.`,
				);
			}
			leave(left);
		}

		const names = plan.plugins.map((plugin) => plugin.name);
		const leftNote = leftOut.length > 0 ? ` (${leftOut.length} left to load from their files, above)` : "";
		removeOldLog(log, where !== undefined);
		const took = `${Math.round((Date.now() - started) / 1000)} s`;
		if (options.out) {
			publishTo(stage, options.out);
			console.log(
				chalk.green(
					`Built Pi-Bolt ${build.version} with ${names.join(", ")} compiled in${leftNote}, in ${took}: ${options.out}`,
				),
			);
			return;
		}
		install(stage, where!.buildDir);
		const record: CompileRecord = {
			version: build.version,
			extensions: names,
			...(selection.only?.length ? { only: selection.only } : {}),
			...(selection.exclude.length > 0 ? { exclude: selection.exclude } : {}),
			...(options.noPackages ? { noPackages: true } : {}),
		};
		writeFileSync(join(where!.installDir, "compile.json"), `${JSON.stringify(record, null, "\t")}\n`);
		console.log(chalk.green(`Compiled into Pi-Bolt ${build.version} in ${took}: ${names.join(", ")}${leftNote}`));
		console.log(chalk.dim(`The build before is kept: pi-bolt update --rollback puts it back.`));
	} finally {
		// (How the compile ended is what is reported, not that its work folder could not be removed.)
		try {
			rmSync(work, { recursive: true, force: true });
		} catch {
			process.stderr.write(chalk.yellow(`could not remove the work folder: ${work}\n`));
		}
	}
}

function status(): void {
	const { installDir, buildDir } = installation();
	const record = readRecord(installDir);
	const about = existsSync(join(buildDir, "pi-bolt.txt")) ? readFileSync(join(buildDir, "pi-bolt.txt"), "utf8") : "";
	const line = about.split("\n").find((l) => l.startsWith("Extensions compiled in"));
	console.log(line ?? "No extensions are compiled into this Pi-Bolt.");
	for (const state of compiledStateLines(compiledExtensionList(), record)) console.log(chalk.yellow(state));
}

/**
 * `pi-bolt compile --off`: the release's executable back (from the installer, which does not compile anything in for it), and the
 * record forgotten. It goes only once the release is installed: after a failed reinstall the compiled build still runs, and
 * `pi-bolt compile --status` and a later compile go by its record. While the installer runs, the record is set aside: an
 * installer that finds it says the extensions load from their files now and how to compile them in again, which is not what
 * --off is for.
 * A stop signal (Ctrl-C while the release downloads) ends this process without running a `finally`, so the record is put back
 * before it exits; one a SIGKILL left set aside is put back by the next compile that reads it (recoverRecord).
 */
async function off(installAgain: () => Promise<boolean>): Promise<boolean> {
	const { installDir } = installation();
	const { record, aside } = recordPaths(installDir);
	const had = existsSync(record);
	if (had) renameSync(record, aside);
	const handlers = STOP_SIGNALS.map((signal) => {
		const handler = () => {
			recoverRecord(installDir);
			process.exit(128 + (constants.signals[signal] ?? 0));
		};
		process.once(signal, handler);
		return [signal, handler] as const;
	});
	let installed = false;
	try {
		installed = await installAgain();
	} finally {
		for (const [signal, handler] of handlers) process.off(signal, handler);
		if (had) {
			// (Both: a --status or --list run meanwhile puts the record back.)
			if (installed) for (const path of [aside, record]) rmSync(path, { force: true });
			else recoverRecord(installDir);
		}
	}
	return installed;
}

/**
 * `pi-bolt compile [options]`. Returns the exit status. `installAgain` installs this version's release again, without compiling
 * extensions into it.
 */
export async function runPiBoltCompile(args: string[], installAgain: () => Promise<boolean>): Promise<number> {
	const options: CompileOptions = {};
	let mode: "compile" | "status" | "off" = "compile";
	const given = new Set<string>();
	try {
		for (let index = 0; index < args.length; index++) {
			const arg = args[index];
			given.add(arg);
			switch (arg) {
				case "-h":
				case "--help":
					console.log(USAGE);
					return 0;
				case "--only":
					options.only = [...(options.only ?? []), ...parseList(args[++index], arg)];
					break;
				case "--exclude":
					options.exclude = [...(options.exclude ?? []), ...parseList(args[++index], arg)];
					break;
				case "--include":
					options.include = [...(options.include ?? []), ...parseList(args[++index], arg)];
					break;
				case "--list":
					options.list = true;
					break;
				case "--no-exclude":
					options.noExclude = true;
					break;
				case "--no-packages":
					options.noPackages = true;
					break;
				case "--kit":
				case "--runtime":
				case "--out": {
					const value = args[++index];
					if (!value || value.startsWith("--") || value === "-h") throw new CompileError(`${arg} needs a path`);
					// (Absolute: the build runs the runtime in the kit's folder.)
					options[arg.slice(2) as "kit" | "runtime" | "out"] = resolve(value);
					break;
				}
				case "--after-update":
					// (What `pi-bolt update` of an earlier release runs in the build it installed: updating no longer compiles.)
					return 0;
				case "--status":
					mode = "status";
					break;
				case "--off":
					mode = "off";
					break;
				default:
					throw new CompileError(`unknown option ${arg}\n\n${USAGE}`);
			}
		}
		// (--off installs the release again: not what a command that also asks for a list or a build elsewhere means.)
		if (given.has("--off") && given.size > 1) throw new CompileError("--off takes no other options");
		if (!PIBOLT) throw new CompileError("compiling extensions in is for Pi-Bolt builds");
		if (process.platform === "win32")
			throw new CompileError("compiling extensions in is not available on Windows yet");
		if (process.env.PREFIX?.includes("com.termux"))
			throw new CompileError("compiling extensions in is not available in Termux");
		const method = piBoltInstallMethod();
		// (--out and --list install nothing.)
		const installs = !options.out && !options.list;
		if (installs && method === "npm") {
			throw new CompileError(
				"this Pi-Bolt was installed with the npm package, whose folder npm owns: install it with the installer to compile extensions in",
			);
		}
		const manager = piBoltPackageManager(method);
		if (installs && manager) {
			throw new CompileError(
				`this Pi-Bolt was installed with ${manager.name}, whose folder ${manager.command} owns: install it with the installer to compile extensions in`,
			);
		}
		if (mode === "status") {
			status();
			return 0;
		}
		if (mode === "off") return (await off(installAgain)) ? 0 : 1;
		const installDir = installs ? installation().installDir : piBoltInstallDir();
		const record = installDir ? readRecord(installDir) : undefined;
		// (No selection given: compile.json's, the same compile again.)
		const selects = [options.only, options.exclude, options.include, options.noExclude, options.noPackages];
		if (record && selects.every((value) => value === undefined)) {
			Object.assign(options, { again: true, only: record.only, noPackages: record.noPackages });
		}
		await compile(options, record);
		return 0;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(
			chalk.red(`error: ${error instanceof CompileError ? message : `pi-bolt compile failed: ${message}`}`),
		);
		return 1;
	}
}

/**
 * What a compiled build takes from the build it is made from: everything but the executables it replaces (the macOS
 * launcher and pi-spawn, Pi's documentation, themes and native modules). Not `skills`: no build ships that folder, and one
 * an install updated in place still holds from an earlier build is not carried into compiled builds.
 */
export function buildFilesToCopy(names: readonly string[], launcher: boolean): string[] {
	const skip = new Set([...(launcher ? ["pi-bin", "pi-bin.hot"] : ["pi"]), "skills"]);
	return names.filter((name) => !skip.has(name));
}
