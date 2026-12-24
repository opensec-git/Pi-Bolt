/** An MCP tool's input schema in the shape LLM tool APIs accept. */

/**
 * The tool's input schema as an object schema. Tool parameters must be objects, MCP servers may omit
 * `type`, and some providers reject object schemas without `properties`. Other keywords are kept.
 */
export function normalizeMcpInputSchema(schema: Record<string, unknown>): Record<string, unknown> {
	return {
		...schema,
		type: schema.type ?? "object",
		...(schema.properties === undefined ? { properties: {} } : {}),
	};
}

/** Property names every provider accepts: Anthropic rejects a whole request with a tool schema that has another. */
const PROPERTY_NAME = /^[a-zA-Z0-9_.-]{1,64}$/;

/**
 * Whether LLM tool APIs accept the input schema: its type is object (or missing, see normalizeMcpInputSchema), and at
 * any depth `properties` is an object whose names they take. A tool with another schema (`$vectorSearch`, `StartTime<`,
 * `properties: null`) cannot be declared to the model, only called by programs such as code mode scripts.
 */
export function isMcpInputSchemaDeclarable(schema: unknown): boolean {
	const type = (schema as { type?: unknown } | null | undefined)?.type;
	return (type === undefined || type === null || type === "object") && hasDeclarableProperties(schema);
}

function hasDeclarableProperties(schema: unknown): boolean {
	// The server's schema is wire input of any JSON shape.
	if (Array.isArray(schema)) return schema.every(hasDeclarableProperties);
	if (typeof schema !== "object" || schema === null) return true;
	return Object.entries(schema).every(([key, value]) => {
		if (key === "properties") {
			if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
			return Object.entries(value).every(
				([name, property]) => PROPERTY_NAME.test(name) && hasDeclarableProperties(property),
			);
		}
		return (
			key === "const" || key === "enum" || key === "default" || key === "examples" || hasDeclarableProperties(value)
		);
	});
}
