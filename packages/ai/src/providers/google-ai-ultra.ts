import { googleInteractionsApi } from "../api/google-interactions.lazy.ts";
import { lazyOAuth } from "../auth/helpers.ts";
import type { GoogleAiUltraClient } from "../auth/oauth/google-ai-ultra.ts";
import { loadGoogleAiUltraOAuth } from "../auth/oauth/load.ts";
import { createProvider, type Provider } from "../models.ts";
import { GOOGLE_AI_ULTRA_MODEL_CATALOG } from "./google-ai-ultra.catalog.generated.ts";
import { withCatalogListing } from "./model-listing.ts";

export type { GoogleAiUltraClient };

/**
 * Google AI Ultra plan provider, signing in with the app's own Google client. Not part of `builtinProviders()`:
 * Google approves each app's client separately, so an app must register its own and add this provider itself.
 * `client` may be a function: it is called when the sign-in flow is first loaded, and an error it throws fails that
 * flow (sign-in, refresh) before a browser opens, leaving the provider's models listed.
 */
export function googleAiUltraProvider(
	client: GoogleAiUltraClient | (() => GoogleAiUltraClient),
): Provider<"google-interactions"> {
	return withCatalogListing(
		createProvider({
			id: "google-ai-ultra",
			name: "Google AI Ultra plan",
			baseUrl: "https://generativelanguage.googleapis.com/v1beta",
			auth: {
				oauth: lazyOAuth({
					name: "Google AI Ultra plan",
					isSubscription: true,
					loginLabel: "Sign in with Google (AI Ultra)",
					signedInLabel: "Google AI Ultra plan connected",
					load: () => loadGoogleAiUltraOAuth(typeof client === "function" ? client() : client),
				}),
			},
			get models() {
				return Object.values(GOOGLE_AI_ULTRA_MODEL_CATALOG.chat());
			},
			api: googleInteractionsApi(),
		}),
		GOOGLE_AI_ULTRA_MODEL_CATALOG,
	);
}
