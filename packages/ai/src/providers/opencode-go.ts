import { anthropicMessagesApi } from "../api/anthropic-messages.lazy.ts";
import { googleGenerativeAIApi } from "../api/google-generative-ai.lazy.ts";
import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { openAIResponsesApi } from "../api/openai-responses.lazy.ts";
import { typesafeSystemOneApi } from "../api/typesafe-system-one.lazy.ts";
import { envApiKeyAuth } from "../auth/helpers.ts";
import { createProvider, type Provider } from "../models.ts";
import type { ClassifierModel } from "../types.ts";
import { withCatalogListing } from "./model-listing.ts";
import { OPENCODE_GO_MODEL_CATALOG } from "./opencode-go.catalog.generated.ts";
import { withOpenCodeSessionHeader } from "./opencode-headers.ts";

type OpenCodeGoApi = "anthropic-messages" | "google-generative-ai" | "openai-completions" | "openai-responses";

export function opencodeGoProvider(): Provider<OpenCodeGoApi> {
	return withCatalogListing(
		createProvider<OpenCodeGoApi>({
			id: "opencode-go",
			name: "OpenCode Go",
			auth: { apiKey: envApiKeyAuth("OpenCode API key", ["OPENCODE_API_KEY"]) },
			get models() {
				return [
					...Object.values(OPENCODE_GO_MODEL_CATALOG.chat()),
					// (The catalog's type has no classifier entries while its data lists none: typed here.)
					...(Object.values(OPENCODE_GO_MODEL_CATALOG.classifier()) as ClassifierModel<"typesafe-system-one">[]),
				];
			},
			api: {
				"anthropic-messages": withOpenCodeSessionHeader(anthropicMessagesApi()),
				"google-generative-ai": withOpenCodeSessionHeader(googleGenerativeAIApi()),
				"openai-completions": withOpenCodeSessionHeader(openAICompletionsApi()),
				"openai-responses": withOpenCodeSessionHeader(openAIResponsesApi()),
			},
			// OpenCode Go serves TypeSafe's System One protocol at /inference/go/systemone/v1/systemone.
			classifiers: { "typesafe-system-one": typesafeSystemOneApi() },
		}),
		OPENCODE_GO_MODEL_CATALOG,
	);
}
