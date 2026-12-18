import { readFileSync } from "node:fs";
import { getFileRevision } from "../utils/paths.ts";
import { stripBom } from "../utils/text.ts";

/**
 * A package's `pi.messages`. `read-only` declares that the package's extensions never change a message object they are
 * handed (docs/extensions.md#read-only-messages); any other value declares nothing and is reported.
 */
export type MessagesDeclaration = { kind: "read-only" } | { kind: "invalid"; value: string };

export interface PiManifest {
	extensions?: string[];
	skills?: string[];
	prompts?: string[];
	themes?: string[];
	changelogPath?: string;
	messages?: MessagesDeclaration;
}

const RESOURCE_FIELDS = ["extensions", "skills", "prompts", "themes"] as const;
const MAX_MANIFEST_CACHE = 512;
const manifestCache = new Map<string, { revision: string; manifest: PiManifest | null }>();

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readPiManifest(packageJsonPath: string): PiManifest | null {
	try {
		const revision = getFileRevision(packageJsonPath);
		if (revision !== undefined) {
			const cached = manifestCache.get(packageJsonPath);
			if (cached && cached.revision === revision) {
				return cached.manifest;
			}
		}
		const pkg: unknown = JSON.parse(stripBom(readFileSync(packageJsonPath, "utf-8")));
		let result: PiManifest | null = null;
		if (isObject(pkg) && isObject(pkg.pi)) {
			const manifest: PiManifest = {};
			for (const field of RESOURCE_FIELDS) {
				const entries = pkg.pi[field];
				if (Array.isArray(entries) && entries.every((entry) => typeof entry === "string")) {
					manifest[field] = entries;
				}
			}

			const changelogPath = pkg.pi.changelogPath;
			if (typeof changelogPath === "string") {
				manifest.changelogPath = changelogPath;
			}

			const messages = pkg.pi.messages;
			if (messages === "read-only") {
				manifest.messages = { kind: "read-only" };
			} else if (messages !== undefined) {
				manifest.messages = { kind: "invalid", value: JSON.stringify(messages) };
			}
			result = manifest;
		}
		if (revision !== undefined) {
			if (manifestCache.size >= MAX_MANIFEST_CACHE) {
				const oldest = manifestCache.keys().next().value;
				if (oldest !== undefined) manifestCache.delete(oldest);
			}
			manifestCache.set(packageJsonPath, { revision, manifest: result });
		}
		return result;
	} catch {
		return null;
	}
}
