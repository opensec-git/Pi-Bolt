import { anthropicMessagesApi } from "../api/anthropic-messages.lazy.ts";
import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { openrouterChatImagesApi } from "../api/openrouter-chat-images.lazy.ts";
import { openrouterImagesApi } from "../api/openrouter-images.lazy.ts";
import { typesafeSystemOneApi } from "../api/typesafe-system-one.lazy.ts";
import { envApiKeyAuth, lazyOAuth } from "../auth/helpers.ts";
import { loadOpenRouterOAuth } from "../auth/oauth/load.ts";
import { createProvider, type Provider } from "../models.ts";
import { withCatalogListing } from "./model-listing.ts";
import { OPENROUTER_MODEL_CATALOG } from "./openrouter.catalog.generated.ts";
import { OPENROUTER_BASE_URL } from "./openrouter-user-models.ts";

export { personalizeOpenRouterCatalog } from "./openrouter-user-models.ts";

export function openrouterProvider(): Provider<"anthropic-messages" | "openai-completions"> {
	return withCatalogListing(
		createProvider<"anthropic-messages" | "openai-completions">({
			id: "openrouter",
			name: "OpenRouter",
			baseUrl: OPENROUTER_BASE_URL,
			auth: {
				apiKey: envApiKeyAuth("OpenRouter API key", ["OPENROUTER_API_KEY"]),
				oauth: lazyOAuth({
					name: "OpenRouter OAuth",
					loginLabel: "Sign in with OpenRouter",
					load: loadOpenRouterOAuth,
				}),
			},
			get models() {
				return [
					...Object.values(OPENROUTER_MODEL_CATALOG.chat()),
					...Object.values(OPENROUTER_MODEL_CATALOG.image()),
					...Object.values(OPENROUTER_MODEL_CATALOG.classifier()),
				];
			},
			api: {
				"anthropic-messages": anthropicMessagesApi(),
				"openai-completions": openAICompletionsApi(),
			},
			images: {
				"openrouter-chat-images": openrouterChatImagesApi(),
				"openrouter-images": openrouterImagesApi(),
			},
			// OpenRouter serves TypeSafe's System One protocol at /api/v1/systemone.
			classifiers: { "typesafe-system-one": typesafeSystemOneApi() },
		}),
		OPENROUTER_MODEL_CATALOG,
	);
}
