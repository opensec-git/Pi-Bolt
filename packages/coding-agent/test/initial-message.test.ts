import { PassThrough } from "node:stream";
import { describe, expect, test } from "vitest";
import type { Args } from "../src/cli/args.ts";
import { buildInitialMessage } from "../src/cli/initial-message.ts";
import { readPipedStdin } from "../src/utils/piped-stdin.ts";

function createArgs(messages: string[] = []): Args {
	return {
		messages: [...messages],
		fileArgs: [],
		unknownFlags: new Map(),
		resumeFlags: [],
		diagnostics: [],
	};
}

describe("buildInitialMessage", () => {
	test("merges piped stdin with the first CLI message into one prompt", () => {
		const parsed = createArgs(["Summarize the text given"]);
		const result = buildInitialMessage({
			parsed,
			stdinContent: "README contents\n",
		});

		expect(result.initialMessage).toBe("README contents\nSummarize the text given");
		expect(parsed.messages).toEqual([]);
	});

	test("keeps the last word of the stdin that was read apart from the CLI message", async () => {
		const stdin = new PassThrough();
		const reading = readPipedStdin(stdin);
		stdin.end("README contents\n");
		const stdinContent = await reading;

		expect(buildInitialMessage({ parsed: createArgs(["Summarize it"]), stdinContent }).initialMessage).toBe(
			"README contents\nSummarize it",
		);
		expect(buildInitialMessage({ parsed: createArgs(), fileText: "<file>", stdinContent }).initialMessage).toBe(
			"README contents\n<file>",
		);
	});

	test("uses stdin as the initial prompt when no CLI message is present", () => {
		const parsed = createArgs();
		const result = buildInitialMessage({
			parsed,
			stdinContent: "README contents",
		});

		expect(result.initialMessage).toBe("README contents");
		expect(parsed.messages).toEqual([]);
	});

	test("keeps stdin and file text apart from a first message that is a command", () => {
		const parsed = createArgs(["/review parser", "Second message"]);
		const result = buildInitialMessage({ parsed, stdinContent: "stdin", fileText: "file\n" });

		expect(result.initialMessage).toBe("/review parser");
		expect(result.initialAttachedText).toBe("stdin\nfile\n");
		expect(parsed.messages).toEqual(["Second message"]);
		expect(buildInitialMessage({ parsed: createArgs(["/review"]) })).toEqual({ initialMessage: "/review" });
	});

	test("combines stdin, file text, and first CLI message in one prompt", () => {
		const parsed = createArgs(["Explain it", "Second message"]);
		const result = buildInitialMessage({
			parsed,
			stdinContent: "stdin\n",
			fileText: "file\n",
		});

		expect(result.initialMessage).toBe("stdin\nfile\nExplain it");
		expect(parsed.messages).toEqual(["Second message"]);
	});
});
