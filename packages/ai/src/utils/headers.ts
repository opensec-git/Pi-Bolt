import type { Api, Model, ProviderHeaders, StreamOptions } from "../types.ts";

export function headersToRecord(headers: Headers): Record<string, string> {
	const result: Record<string, string> = {};
	for (const [key, value] of headers.entries()) {
		result[key] = value;
	}
	return result;
}

/** Tells `onResponse` about a response. When it fails, the body that nobody will read is cancelled. */
export async function reportResponse(
	onResponse: NonNullable<StreamOptions["onResponse"]>,
	response: Response,
	model: Model<Api>,
): Promise<void> {
	try {
		await onResponse({ status: response.status, headers: headersToRecord(response.headers) }, model);
	} catch (error) {
		response.body?.cancel().catch(() => {});
		throw error;
	}
}

export function providerHeadersToRecord(
	...headerSources: (ProviderHeaders | undefined)[]
): Record<string, string> | undefined {
	const merged = new Map<string, [string, string]>();
	for (const source of headerSources) {
		for (const [name, value] of Object.entries(source ?? {})) {
			const normalizedName = name.toLowerCase();
			merged.delete(normalizedName);
			if (value !== null) merged.set(normalizedName, [name, value]);
		}
	}
	return merged.size > 0 ? Object.fromEntries(merged.values()) : undefined;
}
