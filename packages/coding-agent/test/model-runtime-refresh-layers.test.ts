import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { InMemoryCodingAgentModelsStore } from "../src/core/models-store.ts";
import type { ProviderConfigInput, ProviderModelConfig } from "../src/core/provider-composer.ts";

/** A model definition at `https://<host>`, with an `X-Route` header when `route` is given. */
function definition(id: string, host: string, route?: string) {
	return {
		id,
		name: id,
		api: "openai-completions" as const,
		baseUrl: `https://${host}/v1`,
		reasoning: false,
		input: ["text" as const],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 100,
		...(route ? { headers: { "X-Route": route } } : {}),
	};
}

describe("ModelRuntime refresh of some providers", () => {
	let dir: string;
	let modelsPath: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-refresh-layers-"));
		modelsPath = join(dir, "models.json");
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	function createRuntime(): Promise<ModelRuntime> {
		return ModelRuntime.create({
			credentials: AuthStorage.inMemory(),
			modelsPath,
			modelsStore: new InMemoryCodingAgentModelsStore(),
			allowModelNetwork: false,
		});
	}

	/** Where a request for the model goes, and the route header it carries. */
	async function route(runtime: ModelRuntime, provider: string, id: string): Promise<string> {
		const model = runtime.getModel(provider, id);
		if (!model) return "no model";
		const resolved = await runtime.getAuth(model);
		return `${new URL(model.baseUrl).host} ${resolved?.auth.headers?.["X-Route"] ?? "none"}`;
	}

	it("keeps the headers of a provider that was not refreshed with its base URL", async () => {
		const write = (host: string, header: string) =>
			writeFileSync(
				modelsPath,
				JSON.stringify({
					providers: {
						first: { apiKey: "test", models: [definition("model", host, header)] },
						second: { apiKey: "test", models: [definition("model", host, header)] },
					},
				}),
			);
		write("old.invalid", "old");
		const runtime = await createRuntime();
		expect(await route(runtime, "first", "model")).toBe("old.invalid old");

		write("replacement.invalid", "replacement");
		await runtime.refresh({ allowNetwork: false, providers: ["second"] });
		expect(await route(runtime, "first", "model")).toBe("old.invalid old");
		expect(await route(runtime, "second", "model")).toBe("replacement.invalid replacement");

		await runtime.refresh({ allowNetwork: false });
		expect(await route(runtime, "first", "model")).toBe("replacement.invalid replacement");
	});

	it("uses the headers of the model definitions an extension's refresh returned", async () => {
		const runtime = await createRuntime();
		let refreshed: ProviderModelConfig[] = [definition("known", "original.invalid", "original")];
		const config: ProviderConfigInput = {
			apiKey: "test",
			baseUrl: "https://original.invalid/v1",
			models: [definition("known", "original.invalid", "original")],
			refreshModels: async () => refreshed,
		};
		runtime.registerProvider("extension", config);
		await runtime.refresh({ allowNetwork: false });
		expect(await route(runtime, "extension", "known")).toBe("original.invalid original");

		refreshed = [definition("known", "current.invalid", "current"), definition("added", "added.invalid", "added")];
		await runtime.refresh({ allowNetwork: false });
		expect(await route(runtime, "extension", "known")).toBe("current.invalid current");
		expect(await route(runtime, "extension", "added")).toBe("added.invalid added");

		refreshed = [definition("known", "third.invalid")];
		await runtime.refresh({ allowNetwork: false });
		expect(await route(runtime, "extension", "known")).toBe("third.invalid none");
	});

	it("keeps the models an extension published when a refresh of its provider fails or is cancelled", async () => {
		const runtime = await createRuntime();
		let fail = false;
		runtime.registerProvider("extension", {
			apiKey: "test",
			baseUrl: "https://original.invalid/v1",
			models: [definition("known", "original.invalid")],
			refreshModels: async () => {
				if (fail) throw new Error("offline");
				return [definition("known", "current.invalid"), definition("added", "current.invalid", "added")];
			},
		});
		await runtime.refresh({ allowNetwork: false });
		const ids = () => runtime.getModels("extension").map((model) => model.id);
		expect(ids()).toEqual(["known", "added"]);

		fail = true;
		const failed = await runtime.refresh({ allowNetwork: false, providers: ["extension"] });
		expect(failed.errors.has("extension")).toBe(true);
		expect(ids()).toEqual(["known", "added"]);
		expect(await route(runtime, "extension", "added")).toBe("current.invalid added");

		const cancelled = await runtime.refresh({
			allowNetwork: false,
			providers: ["extension"],
			signal: AbortSignal.abort(),
		});
		expect(cancelled.aborted).toBe(true);
		expect(ids()).toEqual(["known", "added"]);

		// A key of another account starts from the registered models.
		await expect(runtime.setRuntimeApiKey("extension", "other")).rejects.toThrow("local synchronization failed");
		expect(ids()).toEqual(["known"]);
	});
});
