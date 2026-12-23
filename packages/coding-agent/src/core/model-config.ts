/** Immutable, credential-blind models.json snapshot. */

import { readFile } from "node:fs/promises";
import type { Static } from "typebox";
import type { TLocalizedValidationError } from "typebox/error";
import { stripJsonComments } from "../utils/json.ts";
import { getFileRevision, normalizePath } from "../utils/paths.ts";
import { stripBom } from "../utils/text.ts";
import { checkModelsConfig } from "./config-checks.generated.ts";
import { modelsConfigSchema } from "./model-config-schema.generated.ts";
import type { buildModelsConfigSchemas } from "./model-config-schema.ts";
import { loadTypeBoxValue } from "./typebox-lazy.ts";

type ModelsConfigSchemas = ReturnType<typeof buildModelsConfigSchemas>;

export type ModelsJsonModel = Static<ModelsConfigSchemas["ModelDefinitionSchema"]>;
export type ModelsJsonModelOverride = Static<ModelsConfigSchemas["ModelsJsonSchemas"]["modelOverride"]>;
export type ModelsJsonImageModelOverride = Static<ModelsConfigSchemas["ModelsJsonSchemas"]["imageModelOverride"]>;
export type ModelsJsonClassifierModelOverride = Static<
	ModelsConfigSchemas["ModelsJsonSchemas"]["classifierModelOverride"]
>;
export type ModelsJsonProvider = Static<ModelsConfigSchemas["ModelsJsonSchemas"]["provider"]>;
type ModelsJson = Static<ModelsConfigSchemas["ModelsConfigSchema"]>;

const MODEL_TYPES = ["chat", "image", "classifier"] as const;

/** What modelsConfigErrors() reads of the generated schema, an object schema's properties and items. */
interface JsonSchemaNode {
	properties: Record<string, JsonSchemaNode>;
	patternProperties: Record<string, JsonSchemaNode>;
	items: JsonSchemaNode;
	/** A models entry's schemas, in the order of MODEL_TYPES. */
	anyOf: JsonSchemaNode[];
}

function formatValidationPath(error: TLocalizedValidationError): string {
	if (error.keyword === "required") {
		const requiredProperties = (error.params as { requiredProperties?: string[] }).requiredProperties;
		const requiredProperty = requiredProperties?.[0];
		if (requiredProperty) {
			const basePath = error.instancePath.replace(/^\//, "").replace(/\//g, ".");
			return basePath ? `${basePath}.${requiredProperty}` : requiredProperty;
		}
	}
	const path = error.instancePath.replace(/^\//, "").replace(/\//g, ".");
	return path || "root";
}

/** The schema errors of a models.json value, one line each. Runs only for a file that failed validation. */
function modelsConfigErrors(value: unknown): string[] {
	const { Value } = loadTypeBoxValue();
	const schema = modelsConfigSchema() as unknown as JsonSchemaNode;
	const [pattern, provider] = Object.entries(schema.properties.providers.patternProperties)[0];
	const { models, ...providerFields } = provider.properties;
	// The schema with its models entries left open. Each entry matches one of three schemas; errors are reported against
	// the one its `type` selects, not against all three.
	const shape = {
		...schema,
		properties: {
			...schema.properties,
			providers: {
				...schema.properties.providers,
				patternProperties: {
					[pattern]: { ...provider, properties: { ...providerFields, models: { type: "array", items: {} } } },
				},
			},
		},
	};
	const lines = [...Value.Errors(shape, value)].map(formatValidationError);
	// The value failed validation, so any part of it may be malformed: walk only what is there.
	const providers = isRecord(value) && isRecord(value.providers) ? value.providers : {};
	for (const [providerId, config] of Object.entries(providers)) {
		const entries = isRecord(config) && Array.isArray(config.models) ? config.models : [];
		const path = `/providers/${providerId.replaceAll("~", "~0").replaceAll("/", "~1")}/models`;
		for (const [index, entry] of entries.entries()) {
			lines.push(...modelEntryErrors(entry, `${path}/${index}`, models.items.anyOf));
		}
	}
	return lines;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatValidationError(error: TLocalizedValidationError): string {
	return `  - ${formatValidationPath(error)}: ${error.message}`;
}

/** The errors of one models entry against the one of `schemas` its `type` (omitted: chat) selects. */
function modelEntryErrors(entry: unknown, path: string, schemas: JsonSchemaNode[]): string[] {
	const type = isRecord(entry) ? entry.type : undefined;
	const selected = MODEL_TYPES.findIndex((modelType) => modelType === (type === undefined ? "chat" : type));
	if (selected === -1) {
		return [`  - ${path.slice(1).replaceAll("/", ".")}.type: must be "chat", "image" or "classifier"`];
	}
	return [...loadTypeBoxValue().Value.Errors(schemas[selected], entry)].map((error) =>
		formatValidationError({ ...error, instancePath: `${path}${error.instancePath}` }),
	);
}

function deepFreeze<T>(value: T): T {
	if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
	for (const child of Object.values(value)) deepFreeze(child);
	return Object.freeze(value);
}

/**
 * The latest load of a models.json, with the file's revision when it was read: a start loads it several times (the model
 * runtime's creation and each refresh), and a file that has not changed since is not read and checked again.
 */
let lastLoad: { path: string; revision: string; config: ModelConfig } | undefined;

/** One immutable load of models.json. */
export class ModelConfig {
	private readonly providers: ReadonlyMap<string, ModelsJsonProvider>;
	private readonly error: string | undefined;

	private constructor(providers: ReadonlyMap<string, ModelsJsonProvider>, error?: string) {
		this.providers = providers;
		this.error = error;
	}

	static async load(modelsJsonPath: string | undefined): Promise<ModelConfig> {
		if (!modelsJsonPath) return new ModelConfig(new Map());
		const path = normalizePath(modelsJsonPath);
		// (Taken before the read: a file that changes while it is read gets a new revision, and is read again next time.)
		const revision = getFileRevision(path);
		if (revision !== undefined && lastLoad?.path === path && lastLoad.revision === revision) return lastLoad.config;
		let content: string;
		try {
			content = await readFile(path, "utf-8");
		} catch (error) {
			// (Not kept: what the file holds decides the rest, a failed read is tried again.)
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return new ModelConfig(new Map());
			return new ModelConfig(
				new Map(),
				`Failed to load models.json: ${error instanceof Error ? error.message : error}\n\nFile: ${path}`,
			);
		}

		content = stripBom(content);
		let parsed: unknown;
		try {
			parsed = JSON.parse(content);
		} catch {
			try {
				parsed = JSON.parse(stripJsonComments(content));
			} catch (error) {
				return ModelConfig.loaded(
					path,
					revision,
					new ModelConfig(
						new Map(),
						`Failed to parse models.json: ${error instanceof Error ? error.message : error}\n\nFile: ${path}`,
					),
				);
			}
		}

		// (TypeBox's check, generated at build time: TypeBox itself is loaded only to explain an invalid file.)
		if (!checkModelsConfig(parsed)) {
			const errors = modelsConfigErrors(parsed).join("\n") || "Unknown schema error";
			return ModelConfig.loaded(
				path,
				revision,
				new ModelConfig(new Map(), `Invalid models.json schema:\n${errors}\n\nFile: ${path}`),
			);
		}

		const config = parsed as ModelsJson;
		const providers = new Map<string, ModelsJsonProvider>();
		for (const [providerId, provider] of Object.entries(config.providers)) {
			providers.set(providerId, deepFreeze(provider));
		}
		return ModelConfig.loaded(path, revision, new ModelConfig(providers));
	}

	private static loaded(path: string, revision: string | undefined, config: ModelConfig): ModelConfig {
		if (revision !== undefined) lastLoad = { path, revision, config };
		return config;
	}

	getProvider(providerId: string): ModelsJsonProvider | undefined {
		return this.providers.get(providerId);
	}

	getProviderIds(): readonly string[] {
		return [...this.providers.keys()];
	}

	getError(): string | undefined {
		return this.error;
	}
}
