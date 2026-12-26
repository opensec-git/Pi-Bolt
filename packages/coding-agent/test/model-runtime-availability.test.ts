import { createProvider, fauxProvider, InMemoryModelsStore, type Provider } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";

const MODELS = [
	{ id: "one", contextWindow: 1000, maxTokens: 100, input: ["text" as const] },
	{ id: "two", contextWindow: 1000, maxTokens: 100, input: ["text" as const] },
	{ id: "three", contextWindow: 1000, maxTokens: 100, input: ["text" as const] },
];

/** A faux provider whose auth needs a stored key, optionally narrowing its models by that key. */
function provider(id: string, filter: boolean): Provider {
	const faux = fauxProvider({ provider: id, models: MODELS });
	return createProvider({
		id,
		auth: {
			apiKey: {
				name: id,
				resolve: async ({ credential }) => (credential?.key ? { auth: { apiKey: credential.key } } : undefined),
			},
		},
		models: faux.models,
		api: { stream: faux.provider.stream, streamSimple: faux.provider.streamSimple },
		...(filter
			? { filterModels: (models, credential) => (credential?.key === "limited" ? models.slice(0, 2) : models) }
			: {}),
	});
}

describe("ModelRuntime availability", () => {
	it("keeps another provider's selection when a provider is removed and refreshed on its own", async () => {
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory(),
			modelsPath: null,
			refreshOnCreate: false,
		});
		const kept = fauxProvider({ provider: "kept", models: MODELS });
		const removed = fauxProvider({ provider: "removed", models: MODELS });
		const current = () => runtime.getAvailableSnapshot().filter((model) => model.provider === "kept");
		try {
			runtime.registerWithoutRefresh(() => {
				runtime.registerNativeProvider({ ...kept.provider, filterModels: (models) => models.slice(0, 1) });
				runtime.registerNativeProvider(removed.provider);
			});
			await runtime.refresh({ allowNetwork: false });
			expect(current()).toHaveLength(1);
			runtime.registerWithoutRefresh(() => runtime.unregisterProvider("removed"));
			await runtime.refresh({ providers: ["removed"], allowNetwork: false });
			expect(current()).toHaveLength(1);
		} finally {
			await runtime.dispose();
		}
	});

	it.each(["full", "scoped", "virtual"])(
		"keeps an empty %s filter result when a later check is cancelled",
		async (check) => {
			const runtime = await ModelRuntime.create({
				credentials: AuthStorage.inMemory(),
				modelsPath: null,
				refreshOnCreate: false,
			});
			const id = "filtered";
			const faux = fauxProvider({ provider: id, models: MODELS });
			let empty = check !== "scoped";
			const current = () => runtime.getAvailableSnapshot().filter((model) => model.provider === id);
			try {
				runtime.registerWithoutRefresh(() => {
					runtime.registerNativeProvider({ ...faux.provider, filterModels: (models) => (empty ? [] : models) });
					if (check === "virtual") {
						runtime.registerVirtualModel({
							provider: id,
							id: "auto",
							name: "Auto",
							route: () => ({ model: faux.models[0], thinkingLevel: "off" }),
						});
					}
				});
				await runtime.refresh({ allowNetwork: false });
				if (check === "scoped") {
					expect(current()).toHaveLength(MODELS.length);
					empty = true;
					await runtime.refresh({ providers: [id], allowNetwork: false });
				} else if (check === "virtual") {
					expect(current().map((model) => model.id)).toEqual(["auto"]);
					runtime.registerWithoutRefresh(() => runtime.unregisterVirtualModel(id, "auto"));
				}
				expect(current()).toEqual([]);
				await runtime.refresh({ allowNetwork: false, signal: AbortSignal.abort() });
				expect(current()).toEqual([]);
				empty = false;
				await runtime.refresh({ allowNetwork: false });
				expect(current()).toHaveLength(MODELS.length);
			} finally {
				await runtime.dispose();
			}
		},
	);

	it("lists what getAvailable() of each provider lists, in provider order", async () => {
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory({
				plain: { type: "api_key", key: "k" },
				narrowed: { type: "api_key", key: "limited" },
				wide: { type: "api_key", key: "full" },
			}),
			modelsStore: new InMemoryModelsStore(),
			modelsPath: null,
			allowModelNetwork: false,
		});
		for (const [id, filter] of [
			["plain", false],
			["narrowed", true],
			["unconfigured", false],
			["wide", true],
			["unconfiguredFiltered", true],
		] as const) {
			runtime.registerNativeProvider(provider(id, filter));
		}
		await runtime.refresh({ allowNetwork: false });

		const expected = [];
		for (const { id } of runtime.getProviders()) expected.push(...(await runtime.getAvailable(id)));
		const available = await runtime.getAvailable();
		expect(available).toEqual(expected);
		const ours = available.filter((model) => MODELS.some((m) => m.id === model.id));
		expect(ours.map((model) => `${model.provider}/${model.id}`)).toEqual([
			"plain/one",
			"plain/two",
			"plain/three",
			"narrowed/one",
			"narrowed/two",
			"wide/one",
			"wide/two",
			"wide/three",
		]);
		expect(runtime.hasConfiguredAuth("plain")).toBe(true);
		expect(runtime.hasConfiguredAuth("unconfigured")).toBe(false);
		expect(runtime.hasConfiguredAuth("unconfiguredFiltered")).toBe(false);
	});

	it("keeps a provider's models filtered when a full check is cancelled or another provider's filter fails", async () => {
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory({
				narrowed: { type: "api_key", key: "limited" },
				failing: { type: "api_key", key: "k" },
			}),
			modelsStore: new InMemoryModelsStore(),
			modelsPath: null,
			allowModelNetwork: false,
		});
		let fail = false;
		runtime.registerNativeProvider(provider("narrowed", true));
		runtime.registerNativeProvider({
			...provider("failing", true),
			filterModels: (models) => {
				if (fail) throw new Error("no answer");
				return models;
			},
		});
		await runtime.refresh({ allowNetwork: false });
		const ids = (id: string) =>
			runtime
				.getAvailableSnapshot()
				.filter((model) => model.provider === id)
				.map((model) => model.id);
		expect(ids("narrowed")).toEqual(["one", "two"]);

		await runtime.refresh({ allowNetwork: false, signal: AbortSignal.abort() });
		expect(ids("narrowed")).toEqual(["one", "two"]);

		fail = true;
		await runtime.refresh({ allowNetwork: false });
		expect(runtime.getError()).toContain("no answer");
		expect(ids("narrowed")).toEqual(["one", "two"]);
		expect(ids("failing")).toEqual(["one", "two", "three"]);

		fail = false;
		await runtime.refresh({ allowNetwork: false });
		expect(ids("narrowed")).toEqual(["one", "two"]);
	});
});
