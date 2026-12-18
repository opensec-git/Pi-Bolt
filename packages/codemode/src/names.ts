// How code mode names tools: the identifiers scripts use, and how the names scripts write match tool names.

const VALID_CODEMODE_ID = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * The identifier a script uses for a tool: characters that are not valid in a JavaScript
 * identifier become `_`. `mcp__docs__search` stays as is, `my-tool` becomes `my_tool`.
 */
export function toCodemodeIdentifier(name: string): string {
	if (name.length === 0) return "_";
	if (VALID_CODEMODE_ID.test(name)) return name;
	let identifier = "";
	for (let i = 0; i < name.length; i++) {
		const c = name.charCodeAt(i);
		const valid =
			(c >= 65 && c <= 90) || // A-Z
			(c >= 97 && c <= 122) || // a-z
			c === 95 || // _
			c === 36 || // $
			(i > 0 && c >= 48 && c <= 57); // 0-9
		identifier += valid ? name[i]! : "_";
	}
	return identifier;
}

/**
 * A name as code mode compares the names scripts write: lowercase, without punctuation. `Delete-File`, `delete_file`
 * and `deleteFile` compare equal. The sandbox's prelude compares members the same way.
 */
export function comparableName(name: string): string {
	return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** The tool `name` names among `tools`: the one of that exact name, else the only one equal to it as a {@link comparableName}. */
export function findToolNamed<T extends { readonly name: string }>(tools: readonly T[], name: string): T | undefined {
	const exact = tools.find((tool) => tool.name === name);
	if (exact !== undefined) return exact;
	const wanted = comparableName(name);
	const close = tools.filter((tool) => comparableName(tool.name) === wanted);
	return close.length === 1 ? close[0] : undefined;
}

/**
 * The pending namespace a call's name is under: the longest of `namespaces` that `name` starts with, followed by `__`.
 * The sandbox calls a pending namespace's tool by that namespace's name and the rest as the script wrote it.
 */
export function pendingNamespaceOf(name: string, namespaces: readonly string[]): string | undefined {
	let found: string | undefined;
	for (const namespace of namespaces) {
		if (name.startsWith(`${namespace}__`) && namespace.length > (found?.length ?? -1)) found = namespace;
	}
	return found;
}
