import { type CoercingValidator, compile } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";
import type { Tool, ToolCall } from "../types.ts";

// One compiled validator per schema object: tool schemas are long-lived, so the WeakMap drops entries with their tools.
const validatorCache = new WeakMap<object, CoercingValidator>();
// Bounded structural fallback so ephemeral subagent/extension sessions allocating identical TypeBox schemas share compiled validators.
const MAX_STRUCTURAL_VALIDATORS = 256;
const structuralValidatorCache = new Map<string, CoercingValidator>();

function getValidator(schema: Tool["parameters"]): CoercingValidator {
	const cached = validatorCache.get(schema);
	if (cached) {
		return cached;
	}
	let structuralKey: string | undefined;
	try {
		structuralKey = JSON.stringify(schema);
	} catch {
		structuralKey = undefined;
	}
	if (structuralKey !== undefined) {
		const structuralHit = structuralValidatorCache.get(structuralKey);
		if (structuralHit) {
			structuralValidatorCache.delete(structuralKey);
			structuralValidatorCache.set(structuralKey, structuralHit);
			validatorCache.set(schema, structuralHit);
			return structuralHit;
		}
	}
	// A $ref that names nothing (a dangling definition in an MCP server's schema) rejects only values at its place,
	// instead of making every call of the tool fail.
	const validator = compile(schema, { formats, coerce: true, unresolvedRefs: "reject" });
	validatorCache.set(schema, validator);
	if (structuralKey !== undefined) {
		if (structuralValidatorCache.size >= MAX_STRUCTURAL_VALIDATORS) {
			const oldest = structuralValidatorCache.keys().next().value;
			if (oldest !== undefined) structuralValidatorCache.delete(oldest);
		}
		structuralValidatorCache.set(structuralKey, validator);
	}
	return validator;
}

/** A pi-schema error path (a JSON Pointer) as the dotted path the model sees: `/edits/0/oldText` -> `edits.0.oldText`. */
function formatValidationPath(pointer: string): string {
	if (pointer === "") return "root";
	return pointer
		.slice(1)
		.split("/")
		.map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"))
		.join(".");
}

/**
 * Finds a tool by name and validates the tool call arguments against its JSON Schema
 * @param tools Array of tool definitions
 * @param toolCall The tool call from the LLM
 * @returns The validated arguments
 * @throws Error if tool is not found or validation fails
 */
export function validateToolCall(tools: Tool[], toolCall: ToolCall): any {
	const tool = tools.find((t) => t.name === toolCall.name);
	if (!tool) {
		throw new Error(`Tool "${toolCall.name}" not found`);
	}
	return validateToolArguments(tool, toolCall);
}

/**
 * Validates tool call arguments against the tool's JSON Schema (any JSON Schema: pi-schema's builders, TypeBox, plain
 * objects). The arguments are coerced first (pi-schema's `parse()`): models often send `"42"` for a number, a single
 * value for an array, or `null` for an omitted optional property.
 * @param tool The tool definition with its JSON Schema
 * @param toolCall The tool call from the LLM
 * @returns The validated (and potentially coerced) arguments
 * @throws Error with formatted message if validation fails
 */
/**
 * Clones plain JSON values (objects and arrays) while sharing immutable JS primitives (strings, numbers, booleans).
 * Falls back to `structuredClone` for non-plain objects (Date, Uint8Array, Map, Set, etc.) so tools that mutate
 * their arguments never mutate the tool call in the transcript, without copying multi-hundred-KB string payloads.
 */
function cloneToolArguments(value: unknown): unknown {
	if (value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) {
		const len = value.length;
		const out = new Array<unknown>(len);
		for (let i = 0; i < len; i++) {
			out[i] = cloneToolArguments(value[i]);
		}
		return out;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) {
		return structuredClone(value);
	}
	const src = value as Record<string, unknown>;
	const out: Record<string, unknown> = proto === null ? Object.create(null) : {};
	for (const key in src) {
		if (Object.hasOwn(src, key)) {
			const cloned = cloneToolArguments(src[key]);
			if (key === "__proto__") {
				Object.defineProperty(out, key, { value: cloned, enumerable: true, writable: true, configurable: true });
			} else {
				out[key] = cloned;
			}
		}
	}
	return out;
}

export function validateToolArguments(tool: Tool, toolCall: ToolCall): any {
	if (toolCall.argumentsError) {
		throw new Error(`Invalid arguments for tool "${toolCall.name}": ${toolCall.argumentsError}`);
	}
	const validator = getValidator(tool.parameters);
	// Fast path: check before cloning so already-valid arguments avoid the parse() result wrapper,
	// and invalid arguments avoid cloning before formatting errors. We still return a clone when valid
	// so tools that modify their arguments never mutate the tool call in the transcript.
	if (validator.check(toolCall.arguments)) {
		return cloneToolArguments(toolCall.arguments);
	}
	const result = validator.parse(cloneToolArguments(toolCall.arguments));
	if (result.ok) {
		return result.value;
	}

	const errors = result.errors.map((error) => `  - ${formatValidationPath(error.path)}: ${error.message}`).join("\n");

	const errorMessage = `Validation failed for tool "${toolCall.name}":\n${errors}\n\nReceived arguments:\n${JSON.stringify(toolCall.arguments, null, 2)}`;

	throw new Error(errorMessage);
}
