import type { ImageContent } from "@earendil-works/pi-ai";
import type { Args } from "./args.ts";

export interface InitialMessageInput {
	parsed: Args;
	fileText?: string;
	fileImages?: ImageContent[];
	stdinContent?: string;
}

export interface InitialMessageResult {
	initialMessage?: string;
	/** What goes before `initialMessage` when that starts with `/`: the session expands the command first. */
	initialAttachedText?: string;
	initialImages?: ImageContent[];
}

/**
 * Combine stdin content, @file text, and the first CLI message into a single
 * initial prompt for non-interactive mode.
 */
export function buildInitialMessage({
	parsed,
	fileText,
	fileImages,
	stdinContent,
}: InitialMessageInput): InitialMessageResult {
	const parts: string[] = [];
	if (stdinContent !== undefined) {
		// Its last line ends here: readPipedStdin() has trimmed the text.
		const isLast = !fileText && parsed.messages.length === 0;
		parts.push(isLast || stdinContent.endsWith("\n") ? stdinContent : `${stdinContent}\n`);
	}
	if (fileText) {
		parts.push(fileText);
	}

	const message = parsed.messages.shift();
	const initialAttachedText = message?.startsWith("/") && parts.length > 0 ? parts.splice(0).join("") : undefined;
	if (message !== undefined) parts.push(message);

	return {
		initialAttachedText,
		initialMessage: parts.length > 0 ? parts.join("") : undefined,
		initialImages: fileImages && fileImages.length > 0 ? fileImages : undefined,
	};
}
