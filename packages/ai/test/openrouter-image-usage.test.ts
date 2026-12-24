import { expect, it } from "vitest";
import { parseOpenRouterImageUsage } from "../src/api/openrouter-images-shared.ts";
import type { ImageApi, ImageModel } from "../src/types.ts";

it("counts the tokens read from the cache beside those written to it", () => {
	const model = { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } as unknown as ImageModel<ImageApi>;
	const usage = parseOpenRouterImageUsage(
		{
			prompt_tokens: 100,
			completion_tokens: 5,
			prompt_tokens_details: { cached_tokens: 50, cache_write_tokens: 30 },
		},
		model,
	);
	expect(usage).toMatchObject({ input: 20, cacheRead: 50, cacheWrite: 30, output: 5, totalTokens: 105 });
});
