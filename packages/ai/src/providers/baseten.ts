import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { typesafeSystemOneApi } from "../api/typesafe-system-one.lazy.ts";
import { envApiKeyAuth } from "../auth/helpers.ts";
import { createProvider, type Provider } from "../models.ts";
import type { ClassifierModel } from "../types.ts";
import { BASETEN_MODEL_CATALOG } from "./baseten.catalog.generated.ts";
import { withCatalogListing } from "./model-listing.ts";

export function basetenProvider(): Provider<"openai-completions"> {
	return withCatalogListing(
		createProvider<"openai-completions">({
			id: "baseten",
			name: "Baseten",
			baseUrl: "https://inference.baseten.co/v1",
			auth: { apiKey: envApiKeyAuth("Baseten API key", ["BASETEN_API_KEY"]) },
			get models() {
				return [
					...Object.values(BASETEN_MODEL_CATALOG.chat()),
					// (The catalog's type has no classifier entries while its data lists none: typed here.)
					...(Object.values(BASETEN_MODEL_CATALOG.classifier()) as ClassifierModel<"typesafe-system-one">[]),
				];
			},
			api: openAICompletionsApi(),
			// Baseten serves TypeSafe's System One protocol at /v1/systemone.
			classifiers: { "typesafe-system-one": typesafeSystemOneApi() },
		}),
		BASETEN_MODEL_CATALOG,
	);
}
