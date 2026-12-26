import { homedir } from "node:os";
import { PIBOLT } from "../pi-bolt.ts";
import { parseGitUrl } from "../utils/git.ts";
import { isLocalPath, resolvePath } from "../utils/paths.ts";
import type { PackageSource } from "./settings-schema.ts";

/** Package identity excludes npm versions and git refs; local paths are relative to their settings file. */
export function getPackageIdentity(source: string, baseDir: string): string {
	if (source.startsWith("npm:")) {
		const spec = source.slice(4).trim();
		return `npm:${spec.match(/^(@?[^@]+)(?:@(.+))?$/)?.[1] ?? spec}`;
	}
	const git = isLocalPath(source) ? null : parseGitUrl(source);
	if (git) return `git:${git.host}/${git.path}`;
	return `local:${resolvePath(source, baseDir, { homeDir: process.env.HOME || homedir(), trim: true })}`;
}

/**
 * npm packages the installers once offered that Pi-Bolt no longer uses. opensec-pi-fff: its search tools are replaced by the
 * built-in grep and find, and it could fail to load on a build without the JIT.
 */
const RETIRED_PACKAGES: ReadonlySet<string> = new Set(["npm:opensec-pi-fff"]);

/**
 * Whether Pi-Bolt passes over this package, at any version, where settings still list it: it is not loaded, installed or
 * updated. The settings entry and the installed files stay until the user removes them.
 */
export function isRetiredPackage(source: string): boolean {
	return PIBOLT !== undefined && source.startsWith("npm:") && RETIRED_PACKAGES.has(getPackageIdentity(source, ""));
}

/** Apply this file's overlay in order, before project/global package precedence. Last entry for an identity wins. */
export function resolvePackageOverlay(
	shared: PackageSource[],
	overrides: PackageSource[],
	baseDir: string,
): PackageSource[] {
	const identity = (entry: PackageSource) =>
		getPackageIdentity(typeof entry === "string" ? entry : entry.source, baseDir);
	let packages = [...shared];
	for (const entry of overrides) {
		const excluded = typeof entry === "string" && entry.startsWith("-");
		const key = excluded ? getPackageIdentity(entry.slice(1), baseDir) : identity(entry);
		const index = packages.findIndex((pkg) => identity(pkg) === key);
		packages = packages.filter((pkg) => identity(pkg) !== key);
		if (!excluded) packages.splice(index === -1 ? packages.length : index, 0, entry);
	}
	return packages;
}
