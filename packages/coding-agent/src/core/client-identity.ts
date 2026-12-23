import { type ClientIdentity, PI_ATTRIBUTION } from "@earendil-works/pi-ai";
import type { GoogleAiUltraClient } from "@earendil-works/pi-ai/providers/google-ai-ultra";
import { VERSION } from "../config.ts";

/**
 * Pi-Bolt's Google `Desktop app` OAuth client for the Google AI Ultra plan, from PI_BOLT_GOOGLE_AI_ULTRA_CLIENT_ID and
 * PI_BOLT_GOOGLE_AI_ULTRA_CLIENT_SECRET (trimmed). Google approves each app's client separately, so pi's client is not
 * used. Called when the sign-in flow starts: without both variables it throws, before a browser opens.
 */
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
		client: "pi-coding-agent",
		attribution: PI_ATTRIBUTION,
	};
}
