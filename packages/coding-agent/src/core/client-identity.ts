import { type ClientIdentity, PI_ATTRIBUTION } from "@earendil-works/pi-ai";
import type { GoogleAiUltraClient } from "@earendil-works/pi-ai/providers/google-ai-ultra";
import { VERSION } from "../config.ts";

/** Resolve Pi-Bolt's registered Google OAuth client before starting the Ultra flow. */
export function getGoogleAiUltraClient(env: NodeJS.ProcessEnv): GoogleAiUltraClient {
	const clientId = env.PI_BOLT_GOOGLE_AI_ULTRA_CLIENT_ID?.trim();
	const clientSecret = env.PI_BOLT_GOOGLE_AI_ULTRA_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) {
		throw new Error(
			"Google approved pi's OAuth client for pi only; Pi-Bolt needs its own registered client. Set PI_BOLT_GOOGLE_AI_ULTRA_CLIENT_ID and PI_BOLT_GOOGLE_AI_ULTRA_CLIENT_SECRET.",
		);
	}
	return { clientId, clientSecret };
}

/**
 * How pi's requests identify it to providers: a detailed `User-Agent` with pi's version, and attribution to pi as a
 * CLI agent.
 */
export function getClientIdentity(): ClientIdentity {
	return {
		userAgent: "detailed",
		version: VERSION,
		attribution: PI_ATTRIBUTION,
	};
}
