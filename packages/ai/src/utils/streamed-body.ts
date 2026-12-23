let streamedBodies = true;

/** Whether a large request body may be sent as a stream, where the runtime does better with one (see request-body.ts). */
export function mayStreamBodies(): boolean {
	return streamedBodies;
}

/**
 * Whether `error` is a redirect (307, 308) that needs a streamed body a second time. From then on bodies are sent in one
 * piece, which a redirect can repeat: the request, and others that were under way with it, can be sent again at once.
 */
export function sendBodiesWhole(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	const { message } = error.cause instanceof Error ? error.cause : error;
	if (!/ReadableStream.*cannot be replayed/.test(message)) return false;
	streamedBodies = false;
	return true;
}
