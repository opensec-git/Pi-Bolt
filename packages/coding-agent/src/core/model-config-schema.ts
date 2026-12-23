/** The definition of models.json, built with TypeBox: where its types come from, and what model-config-schema.generated.ts,
 * the same schema as plain JSON Schema, is generated from (scripts/generate-model-config-schema.ts). Building it costs a few
 * milliseconds, which a start does not pay: it is used only by the generator and the test that the two agree. */

import { Type } from "typebox";
import {
	ModelCostSchema,
	ModelInputLimitsSchema,
	ModelInputModalitySchema,
	ModelPromptCacheSchema,
	PartialModelCostSchema,
	ProviderCompatSchema,
	SystemOneCompatSchema,
	ThinkingLevelMapSchema,
} from "./pi-ai-schemas.ts";

export function buildModelsConfigSchemas() {
	const SamplingParamsSchema = Type.Record(Type.String(), Type.Unknown());
	const SamplingParamsByThinkingLevelSchema = Type.Object(
		{
			off: Type.Optional(SamplingParamsSchema),
			minimal: Type.Optional(SamplingParamsSchema),
			low: Type.Optional(SamplingParamsSchema),
			medium: Type.Optional(SamplingParamsSchema),
			high: Type.Optional(SamplingParamsSchema),
			xhigh: Type.Optional(SamplingParamsSchema),
			max: Type.Optional(SamplingParamsSchema),
		},
		{ description: "samplingParams per thinking level, merged over samplingParams." },
	);

	const SamplingParamsFieldSchema = Type.Record(Type.String(), Type.Unknown(), {
		description: "Fields merged into every request body. Applies only to OpenAI-compatible APIs.",
	});
	const HeadersSchema = Type.Record(Type.String(), Type.String(), {
		description: "Request headers. Values resolve like apiKey.",
	});

	/** Model fields shared by models entries and modelOverrides entries. Defaults apply only to models entries. */
	const ModelFieldDescriptions = {
		name: "Display name, also matched by --model patterns.",
		reasoning: "Whether the model supports thinking.",
		contextWindow: "Context window in tokens.",
		maxTokens: "Maximum output tokens.",
		output: 'Output modalities. Must include "image"; "text" means the model can also return text.',
	} as const;

	/** An image model's output modalities, with the default a models entry fills in. */
	function modelOutputSchema(defaultValue?: ["image"]) {
		return Type.Array(Type.Union([Type.Literal("text"), Type.Literal("image")]), {
			contains: Type.Literal("image"),
			description: ModelFieldDescriptions.output,
			...(defaultValue && { default: defaultValue }),
		});
	}

	/** The ID and name every models entry has, listed before its api. */
	const ModelIdentityFields = {
		id: Type.String({ minLength: 1, description: "Model ID sent to the API." }),
		name: Type.Optional(Type.String({ minLength: 1, description: ModelFieldDescriptions.name })),
	};

	/** The other fields every models entry has, whatever its type. */
	const ModelDefinitionFields = {
		baseUrl: Type.Optional(Type.String({ minLength: 1, description: "Overrides the provider baseUrl." })),
		input: Type.Optional(Type.Array(ModelInputModalitySchema, { default: ["text"] })),
		inputLimits: Type.Optional(ModelInputLimitsSchema),
		cost: Type.Optional(ModelCostSchema),
		headers: Type.Optional(HeadersSchema),
	};

	/** The api of image and classifier entries: the provider api describes its chat models. */
	const NonChatApiSchema = Type.Optional(
		Type.String({
			minLength: 1,
			description:
				"API for this model. Required unless the entry replaces the provider's model of the same type and ID, whose api it then keeps; the provider api applies to chat models only.",
		}),
	);

	const ChatModelDefinitionSchema = Type.Object({
		type: Type.Optional(Type.Literal("chat", { default: "chat", description: "A chat model." })),
		...ModelIdentityFields,
		api: Type.Optional(Type.String({ minLength: 1, description: "Overrides the provider api." })),
		...ModelDefinitionFields,
		reasoning: Type.Optional(Type.Boolean({ default: false, description: ModelFieldDescriptions.reasoning })),
		thinkingLevelMap: Type.Optional(ThinkingLevelMapSchema),
		promptCache: Type.Optional(ModelPromptCacheSchema),
		contextWindow: Type.Optional(
			Type.Number({ exclusiveMinimum: 0, default: 128000, description: ModelFieldDescriptions.contextWindow }),
		),
		maxTokens: Type.Optional(
			Type.Number({ exclusiveMinimum: 0, default: 16384, description: ModelFieldDescriptions.maxTokens }),
		),
		samplingParams: Type.Optional(SamplingParamsFieldSchema),
		samplingParamsByThinkingLevel: Type.Optional(SamplingParamsByThinkingLevelSchema),
		compat: Type.Optional(ProviderCompatSchema),
	});

	const ImageModelDefinitionSchema = Type.Object({
		type: Type.Literal("image", { description: "An image generation model." }),
		...ModelIdentityFields,
		api: NonChatApiSchema,
		...ModelDefinitionFields,
		output: Type.Optional(modelOutputSchema(["image"])),
	});

	const ClassifierModelDefinitionSchema = Type.Object({
		type: Type.Literal("classifier", { description: "A decision model." }),
		...ModelIdentityFields,
		api: NonChatApiSchema,
		...ModelDefinitionFields,
		contextWindow: Type.Number({ exclusiveMinimum: 0, description: ModelFieldDescriptions.contextWindow }),
		compat: Type.Optional(SystemOneCompatSchema),
	});

	const ModelDefinitionSchema = Type.Union([
		ChatModelDefinitionSchema,
		ImageModelDefinitionSchema,
		ClassifierModelDefinitionSchema,
	]);

	/** Override fields every model type has. */
	const ModelOverrideFields = {
		name: Type.Optional(Type.String({ minLength: 1, description: ModelFieldDescriptions.name })),
		input: Type.Optional(Type.Array(ModelInputModalitySchema)),
		inputLimits: Type.Optional(ModelInputLimitsSchema),
		cost: Type.Optional(PartialModelCostSchema),
		headers: Type.Optional(HeadersSchema),
	};

	const ModelOverrideSchema = Type.Object({
		name: ModelOverrideFields.name,
		reasoning: Type.Optional(Type.Boolean({ description: ModelFieldDescriptions.reasoning })),
		thinkingLevelMap: Type.Optional(ThinkingLevelMapSchema),
		input: ModelOverrideFields.input,
		inputLimits: ModelOverrideFields.inputLimits,
		cost: ModelOverrideFields.cost,
		promptCache: Type.Optional(ModelPromptCacheSchema),
		contextWindow: Type.Optional(
			Type.Number({ exclusiveMinimum: 0, description: ModelFieldDescriptions.contextWindow }),
		),
		maxTokens: Type.Optional(Type.Number({ exclusiveMinimum: 0, description: ModelFieldDescriptions.maxTokens })),
		samplingParams: Type.Optional(SamplingParamsFieldSchema),
		samplingParamsByThinkingLevel: Type.Optional(SamplingParamsByThinkingLevelSchema),
		headers: ModelOverrideFields.headers,
		compat: Type.Optional(ProviderCompatSchema),
	});

	const ImageModelOverrideSchema = Type.Object({
		...ModelOverrideFields,
		output: Type.Optional(modelOutputSchema()),
	});

	const ClassifierModelOverrideSchema = Type.Object({
		...ModelOverrideFields,
		contextWindow: Type.Optional(
			Type.Number({ exclusiveMinimum: 0, description: ModelFieldDescriptions.contextWindow }),
		),
		compat: Type.Optional(SystemOneCompatSchema),
	});

	/** Provider fields besides its models and model override maps. */
	const ProviderFields = {
		name: Type.Optional(Type.String({ minLength: 1, description: "Display name." })),
		baseUrl: Type.Optional(
			Type.String({ minLength: 1, description: "API base URL. Also applies to the provider's built-in models." }),
		),
		apiKey: Type.Optional(
			Type.String({
				minLength: 1,
				description: 'Literal key, "$NAME" environment interpolation, or "!command" output.',
			}),
		),
		api: Type.Optional(
			Type.String({
				minLength: 1,
				description:
					'API for the provider\'s chat models, such as "openai-completions", "openai-responses", "anthropic-messages", or "google-generative-ai".',
			}),
		),
		oauth: Type.Optional(Type.Literal("radius", { description: "OAuth login flow. Requires baseUrl." })),
		headers: Type.Optional(HeadersSchema),
		compat: Type.Optional(ProviderCompatSchema),
		authHeader: Type.Optional(
			Type.Boolean({
				default: false,
				description: "Whether to send the resolved API key as Authorization: Bearer.",
			}),
		),
	};

	const ProviderConfigSchema = Type.Object({
		...ProviderFields,
		models: Type.Optional(Type.Array(ModelDefinitionSchema)),
		modelOverrides: Type.Optional(Type.Record(Type.String(), ModelOverrideSchema)),
		imageModelOverrides: Type.Optional(Type.Record(Type.String(), ImageModelOverrideSchema)),
		classifierModelOverrides: Type.Optional(Type.Record(Type.String(), ClassifierModelOverrideSchema)),
	});

	const ModelsConfigSchema = Type.Object({
		$schema: Type.Optional(Type.String()),
		providers: Type.Record(Type.String(), ProviderConfigSchema),
	});

	/** Entry schemas rendered into docs/models-configuration.md. */
	const ModelsJsonSchemas = {
		provider: ProviderConfigSchema,
		models: {
			chat: ChatModelDefinitionSchema,
			image: ImageModelDefinitionSchema,
			classifier: ClassifierModelDefinitionSchema,
		},
		modelOverride: ModelOverrideSchema,
		imageModelOverride: ImageModelOverrideSchema,
		classifierModelOverride: ClassifierModelOverrideSchema,
	};

	return { ModelDefinitionSchema, ModelsConfigSchema, ModelsJsonSchemas };
}
