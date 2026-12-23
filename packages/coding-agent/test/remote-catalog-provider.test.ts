import {
	createModels,
	createProvider,
	type ImageModel,
	InMemoryCredentialStore,
	InMemoryModelsStore,
	type Model,
	type ModelsPublication,
	type Provider,
	type RefreshModelsContext,
} from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VERSION } from "../src/config.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import {
	type PersonalizeCatalog,
	REMOTE_CATALOG_MODEL_TYPES,
	withPersonalizedCatalog,
	withRemoteCatalog,
} from "../src/core/remote-catalog-provider.ts";

const neverAbortedSignal = new AbortController().signal;

function model(id: string): Model<"openai-completions"> {
	return {
		id,
		name: id,
		api: "openai-completions",
		provider: "test-provider",
		baseUrl: "https://example.test/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 100,
	};
}

function builtinProvider(): Provider {
	return createProvider({
		id: "test-provider",
		auth: { apiKey: { name: "Test", resolve: async () => ({ auth: {} }) } },
		models: [model("static")],
		api: {
			stream: () => {
				throw new Error("not used");
			},
			streamSimple: () => {
				throw new Error("not used");
			},
		},
	});
}

function testProvider(localGeneratedAt?: number) {
	return withRemoteCatalog(builtinProvider(), "https://pi.dev", localGeneratedAt);
}

async function refreshProvider(
	provider: Provider,
	store: InMemoryModelsStore,
	overrides: Partial<Pick<RefreshModelsContext, "allowNetwork" | "baseUrl" | "credential" | "force" | "signal">> = {},
): Promise<void> {
	const publish = async (publication: ModelsPublication): Promise<boolean> => {
		if (publication.persist === null) await store.delete(provider.id);
		else if (publication.persist !== undefined) await store.write(provider.id, publication.persist);
		publication.update?.();
		return true;
	};
	await provider.refreshModels?.({
		credential: "credential" in overrides ? overrides.credential : { type: "api_key" },
		stored: await store.read(provider.id),
		publish,
		baseUrl: overrides.baseUrl,
		allowNetwork: overrides.allowNetwork ?? true,
		force: overrides.force,
		signal: overrides.signal ?? neverAbortedSignal,
	});
}

/** Offline refreshes of `provider` with `stored`, counting what it publishes. */
async function restoreOffline(
	provider: Provider,
	stored: RefreshModelsContext["stored"],
): Promise<ModelsPublication[]> {
	const publications: ModelsPublication[] = [];
	await provider.refreshModels?.({
		stored,
		publish: async (publication) => {
			publications.push(publication);
			publication.update?.();
			return true;
		},
		allowNetwork: false,
		signal: neverAbortedSignal,
	});
	return publications;
}

afterEach(() => vi.restoreAllMocks());

describe("remote catalog provider", () => {
	it("parses keyed catalogs, sends version headers, observes the refresh TTL, and supports forced refreshes", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
			async () =>
				new Response(JSON.stringify({ dynamic: model("dynamic") }), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
		);
		const provider = testProvider();
		const store = new InMemoryModelsStore();
		await refreshProvider(provider, store);
		await refreshProvider(provider, store);
		await refreshProvider(provider, store, { force: true });

		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static", "dynamic"]);
		expect((await store.read(provider.id))?.models.map((entry) => entry.id)).toEqual(["dynamic"]);
		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(fetchSpy.mock.calls[0]?.[1]?.headers).toMatchObject({
			"User-Agent": expect.stringContaining(`pi/${VERSION}`),
		});
		const requested = new URL(String(fetchSpy.mock.calls[0]?.[0]));
		expect(requested.pathname).toBe("/api/models/providers/test-provider");
		expect(requested.searchParams.get("types")).toBe(REMOTE_CATALOG_MODEL_TYPES.join(","));
	});

	it("leaves out catalog and saved entries whose ID is not a text", async () => {
		const numeric = { ...model("numeric"), id: 11 };
		vi.spyOn(globalThis, "fetch").mockImplementation(
			async () => new Response(JSON.stringify([numeric, model("dynamic")]), { status: 200 }),
		);
		const store = new InMemoryModelsStore();
		const provider = testProvider();
		await refreshProvider(provider, store);
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static", "dynamic"]);
		expect((await store.read(provider.id))?.models.map((entry) => entry.id)).toEqual(["dynamic"]);

		const restored = testProvider();
		const saved = [numeric as unknown as Model<"openai-completions">, model("dynamic")];
		await restoreOffline(restored, { models: saved, checkedAt: 1 });
		expect(restored.getModels().map((entry) => entry.id)).toEqual(["static", "dynamic"]);
	});

	it("gives each caller its own list of the models, and the models as they are after a refresh", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(
			async () =>
				new Response(JSON.stringify({ dynamic: model("dynamic") }), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
		);
		const provider = testProvider();
		const before = provider.getModels();
		expect(before.map((entry) => entry.id)).toEqual(["static"]);
		(before as Model<"openai-completions">[]).push(model("pushed by a caller"));
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static"]);
		expect(provider.getModels()).not.toBe(provider.getModels());

		await refreshProvider(provider, new InMemoryModelsStore());
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static", "dynamic"]);
		expect(provider.getAllModels?.().map((entry) => entry.id)).toEqual(["static", "dynamic"]);
	});

	it("overlays image and classifier models and drops unknown model types", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(
			async () =>
				new Response(
					JSON.stringify({
						chat: { ...model("chat"), type: "chat" },
						flux: {
							type: "image",
							id: "flux",
							name: "FLUX",
							api: "openrouter-chat-images",
							provider: "test-provider",
							baseUrl: "https://example.test/v1",
							input: ["text"],
							output: ["image"],
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						},
						jev: {
							type: "classifier",
							id: "jev",
							name: "Jev",
							api: "typesafe-system-one",
							provider: "test-provider",
							baseUrl: "https://example.test/v1",
							input: ["text"],
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
							contextWindow: 64000,
						},
						clip: { ...model("clip"), type: "video" },
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				),
		);
		const provider = testProvider();
		const store = new InMemoryModelsStore();
		await refreshProvider(provider, store);

		const models = createModels({ modelsStore: store });
		models.setProvider(provider);
		expect(models.getAllModels("test-provider").map((entry) => entry.id)).toEqual(["static", "chat", "flux", "jev"]);
		expect(models.getModelOfType("image", "test-provider", "flux")?.type).toBe("image");
		expect(models.getModelOfType("classifier", "test-provider", "jev")?.type).toBe("classifier");
		expect(models.getModel("test-provider", "flux")).toBeUndefined();
		const stored = await store.read(provider.id);
		expect(stored?.models.map((entry) => entry.id)).toEqual(["chat", "flux", "jev"]);
	});

	it("prefers the newer of the generated and remote catalogs", async () => {
		const localGeneratedAt = Date.parse("2026-07-23T10:00:00.000Z");
		const newerHeader = new Date(localGeneratedAt + 60_000).toUTCString();
		const responses = [
			new Response(JSON.stringify({ old: model("old") }), {
				headers: { "last-modified": new Date(localGeneratedAt - 60_000).toUTCString() },
			}),
			new Response(JSON.stringify({ newer: model("newer") }), {
				headers: { "last-modified": newerHeader },
			}),
		];
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => responses.shift() as Response);
		const provider = testProvider(localGeneratedAt);
		const store = new InMemoryModelsStore();

		await refreshProvider(provider, store);
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static"]);

		await refreshProvider(provider, store, { force: true });
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static", "newer"]);
		expect(await store.read(provider.id)).toMatchObject({ lastModified: Date.parse(newerHeader) });
	});

	it("revalidates a stored catalog with its etag and keeps the overlay on 304", async () => {
		const responses = [
			new Response(JSON.stringify({ dynamic: model("dynamic") }), {
				headers: { "content-type": "application/json", etag: '"catalog-1"' },
			}),
			new Response(null, { status: 304, headers: { etag: '"catalog-1"' } }),
		];
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => responses.shift() as Response);
		const provider = testProvider();
		const store = new InMemoryModelsStore();

		await refreshProvider(provider, store);
		expect(fetchSpy.mock.calls[0]?.[1]?.headers).not.toHaveProperty("if-none-match");
		expect(await store.read(provider.id)).toMatchObject({ etag: '"catalog-1"' });

		const checkedAt = (await store.read(provider.id))?.checkedAt;
		await refreshProvider(provider, store, { force: true });

		expect(fetchSpy.mock.calls[1]?.[1]?.headers).toMatchObject({ "if-none-match": '"catalog-1"' });
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static", "dynamic"]);
		const stored = await store.read(provider.id);
		expect(stored?.models.map((entry) => entry.id)).toEqual(["dynamic"]);
		expect(stored?.etag).toBe('"catalog-1"');
		expect(stored?.checkedAt).toBeGreaterThanOrEqual(checkedAt ?? 0);
	});

	it("drops a stale etag when the overlay becomes unavailable", async () => {
		const responses = [
			new Response(JSON.stringify({ dynamic: model("dynamic") }), {
				headers: { "content-type": "application/json", etag: '"catalog-1"' },
			}),
			new Response("not implemented", { status: 501 }),
		];
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => responses.shift() as Response);
		const provider = testProvider();
		const store = new InMemoryModelsStore();

		await refreshProvider(provider, store);
		await refreshProvider(provider, store, { force: true });

		expect((await store.read(provider.id))?.etag).toBeUndefined();
	});

	it("restores the stored catalog after pi.dev once answered 404", async () => {
		const localGeneratedAt = Date.parse("2026-01-01");
		const responses = [
			new Response(JSON.stringify({ dynamic: model("dynamic") }), {
				headers: { "content-type": "application/json", "last-modified": new Date("2026-02-01").toUTCString() },
			}),
			new Response("not found", { status: 404 }),
		];
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => responses.shift() as Response);
		const store = new InMemoryModelsStore();
		await refreshProvider(testProvider(localGeneratedAt), store);
		await refreshProvider(testProvider(localGeneratedAt), store, { force: true });

		const restarted = testProvider(localGeneratedAt);
		await refreshProvider(restarted, store, { allowNetwork: false });
		expect(restarted.getModels().map((entry) => entry.id)).toEqual(["static", "dynamic"]);

		// Pi with newer model data of its own does not use it.
		const updated = testProvider(Date.parse("2026-03-01"));
		await refreshProvider(updated, store, { allowNetwork: false });
		expect(updated.getModels().map((entry) => entry.id)).toEqual(["static"]);
	});

	it("keeps the etag and overlay after a transient failure", async () => {
		const responses = [
			new Response(JSON.stringify({ dynamic: model("dynamic") }), {
				headers: { "content-type": "application/json", etag: '"catalog-1"' },
			}),
			new Response("rate limited", { status: 429 }),
			new Response("rate limited", { status: 429 }),
			new Response("rate limited", { status: 429 }),
			new Response(null, { status: 304, headers: { etag: '"catalog-1"' } }),
		];
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => responses.shift() as Response);
		const provider = testProvider();
		const store = new InMemoryModelsStore();

		await refreshProvider(provider, store);
		await expect(refreshProvider(provider, store, { force: true })).rejects.toThrow(/429/);

		const stored = await store.read(provider.id);
		expect(stored?.etag).toBe('"catalog-1"');
		expect(stored?.models.map((entry) => entry.id)).toEqual(["dynamic"]);

		await refreshProvider(provider, store, { force: true });
		expect(fetchSpy.mock.calls[4]?.[1]?.headers).toMatchObject({ "if-none-match": '"catalog-1"' });
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static", "dynamic"]);
	});

	it("keeps a discovered model available when the next scoped catalog request times out", async () => {
		const runtime = await ModelRuntime.create({
			credentials: new InMemoryCredentialStore(),
			modelsStore: new InMemoryModelsStore(),
			modelsPath: null,
		});
		await runtime.setRuntimeApiKey("openai", "test-key");
		const discovered = { ...model("remote-only"), provider: "openai" };
		const options = { providers: [discovered.provider], allowNetwork: true, force: true };
		const controller = new AbortController();
		vi.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				new Response(JSON.stringify([discovered]), {
					headers: { "last-modified": new Date("2100-01-01").toUTCString() },
				}),
			)
			.mockImplementation(async () => {
				controller.abort(new DOMException("Catalog timeout", "TimeoutError"));
				throw controller.signal.reason;
			});

		expect(runtime.getModel(discovered.provider, discovered.id)).toBeUndefined();
		expect((await runtime.refresh(options)).errors.size).toBe(0);
		expect(runtime.getAvailableSnapshot()).toContainEqual(discovered);

		const result = await runtime.refresh({ ...options, signal: controller.signal });
		expect(result.aborted).toBe(true);
		expect(runtime.getModel(discovered.provider, discovered.id)).toEqual(discovered);
		expect(runtime.getAvailableSnapshot()).toContainEqual(discovered);
	});

	it("lets a newer catalog request bypass a stalled older request without stale publication", async () => {
		let calls = 0;
		let markFirstStarted: (() => void) | undefined;
		let finishFirst: ((response: Response) => void) | undefined;
		const firstStarted = new Promise<void>((resolve) => {
			markFirstStarted = resolve;
		});
		const firstResponse = new Promise<Response>((resolve) => {
			finishFirst = resolve;
		});
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
			calls++;
			if (calls === 1) {
				markFirstStarted?.();
				return firstResponse;
			}
			return new Response(JSON.stringify({ newer: model("newer") }), {
				headers: { "content-type": "application/json" },
			});
		});
		const provider = testProvider();
		const store = new InMemoryModelsStore();
		const models = createModels({ modelsStore: store });
		models.setProvider(provider);

		const first = models.refresh({ providers: [provider.id], force: true });
		await firstStarted;
		const second = models.refresh({ providers: [provider.id], force: true });
		await second;
		await first;
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static", "newer"]);

		finishFirst?.(
			new Response(JSON.stringify({ older: model("older") }), {
				headers: { "content-type": "application/json" },
			}),
		);
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static", "newer"]);
		expect((await store.read(provider.id))?.models.map((entry) => entry.id)).toEqual(["newer"]);
	});

	it("publishes nothing offline when there is nothing to restore or clear", async () => {
		const localGeneratedAt = Date.parse("2026-07-23T10:00:00.000Z");
		const provider = testProvider(localGeneratedAt);
		const older = { models: [model("older")], lastModified: localGeneratedAt - 60_000, checkedAt: 1 };
		const newer = { models: [model("newer")], lastModified: localGeneratedAt + 60_000, checkedAt: 1 };

		expect(await restoreOffline(provider, undefined)).toHaveLength(0);
		expect(await restoreOffline(provider, older)).toHaveLength(0);
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static"]);

		expect(await restoreOffline(provider, newer)).toHaveLength(1);
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static", "newer"]);
		// The restored overlay is cleared when the stored catalog is gone.
		expect(await restoreOffline(provider, undefined)).toHaveLength(1);
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static"]);
	});

	it("fetches the pi.dev catalog without refreshing a stale OAuth login", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
			async () =>
				new Response(JSON.stringify({ dynamic: model("dynamic") }), {
					headers: { "content-type": "application/json" },
				}),
		);
		const oauthRefresh = vi.fn(async (): Promise<never> => {
			throw new Error("invalid_grant");
		});
		const provider = withRemoteCatalog({
			...builtinProvider(),
			auth: {
				oauth: {
					name: "Test OAuth",
					login: async () => {
						throw new Error("not used");
					},
					refresh: oauthRefresh,
					toAuth: async (credential) => ({ apiKey: credential.access }),
				},
			},
		});
		const credentials = new InMemoryCredentialStore();
		await credentials.modify(provider.id, async () => ({
			type: "oauth",
			access: "expired",
			refresh: "revoked",
			expires: 0,
		}));
		const models = createModels({ credentials, modelsStore: new InMemoryModelsStore() });
		models.setProvider(provider);

		expect((await models.refresh({ force: true })).errors.size).toBe(0);
		expect(oauthRefresh).not.toHaveBeenCalled();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static", "dynamic"]);
	});

	it("treats unimplemented pi.dev catalog routes as an unavailable overlay", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("not implemented", { status: 501 }));
		const provider = testProvider();
		const store = new InMemoryModelsStore();

		await expect(refreshProvider(provider, store)).resolves.toBeUndefined();
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static"]);
		expect(await store.read(provider.id)).toMatchObject({ models: [], checkedAt: expect.any(Number) });
	});
});

describe("personalized catalog provider", () => {
	const imageModel: ImageModel<"openrouter-chat-images"> = {
		type: "image",
		id: "image",
		name: "image",
		api: "openrouter-chat-images",
		provider: "test-provider",
		baseUrl: "https://example.test/v1",
		input: ["text"],
		output: ["image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};

	it("keeps the saved list and saves nothing when personalization fails", async () => {
		// Saving the catalog without personalization would replace the key's list with every model.
		vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("not found", { status: 404 }));
		const store = new InMemoryModelsStore();
		const saved = { models: [model("allowed")], checkedAt: 1 };
		await store.write("test-provider", saved);
		const personalize: PersonalizeCatalog = async () => {
			throw new Error("user models request failed");
		};
		const provider = withPersonalizedCatalog(builtinProvider(), personalize);

		await expect(refreshProvider(provider, store)).rejects.toThrow("user models request failed");
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["allowed"]);
		expect(await store.read(provider.id)).toEqual(saved);
	});

	it("does not use a list saved for another key or address", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("not found", { status: 404 }));
		const key = (value: string) => ({ type: "api_key" as const, key: value });
		let online = true;
		const personalize: PersonalizeCatalog = async (_catalog, { credential }) => {
			if (!online) throw new Error("user models request failed");
			return [model(`for ${credential?.type === "api_key" ? credential.key : ""}`)];
		};
		const store = new InMemoryModelsStore();
		const provider = withPersonalizedCatalog(builtinProvider(), personalize);
		const ids = () => provider.getModels().map((entry) => entry.id);
		const baseUrl = "https://example.test/v1";

		await refreshProvider(provider, store, { credential: key("first"), baseUrl });
		expect(ids()).toEqual(["for first"]);
		expect(JSON.stringify(await store.read(provider.id))).not.toContain('"first"');
		online = false;

		await refreshProvider(provider, store, { credential: key("second"), baseUrl, allowNetwork: false });
		expect(ids()).toEqual(["static"]);
		await expect(refreshProvider(provider, store, { credential: key("second"), baseUrl })).rejects.toThrow(
			"user models request failed",
		);
		expect(ids()).toEqual(["static"]);
		await refreshProvider(provider, store, {
			credential: key("first"),
			baseUrl: "https://eu.example.test/v1",
			allowNetwork: false,
		});
		expect(ids()).toEqual(["static"]);

		// The saved list is still there for its key, and for a key that is not known before network access.
		await refreshProvider(provider, store, { credential: key("first"), baseUrl, allowNetwork: false });
		expect(ids()).toEqual(["for first"]);
		await refreshProvider(provider, store, { credential: undefined, baseUrl, allowNetwork: false });
		expect(ids()).toEqual(["for first"]);
	});

	it("publishes nothing offline when there is no saved list to restore or clear", async () => {
		const personalize: PersonalizeCatalog = async () => {
			throw new Error("not used offline");
		};
		const provider = withPersonalizedCatalog(builtinProvider(), personalize);

		expect(await restoreOffline(provider, undefined)).toHaveLength(0);
		expect(await restoreOffline(provider, { models: [model("allowed")], checkedAt: 1 })).toHaveLength(1);
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["allowed"]);
		expect(await restoreOffline(provider, undefined)).toHaveLength(1);
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static"]);
	});

	it("restores a saved list as is, and falls back to the built-in models only when it is empty", async () => {
		const personalize: PersonalizeCatalog = async () => {
			throw new Error("not used offline");
		};
		const store = new InMemoryModelsStore();
		const provider = withPersonalizedCatalog(builtinProvider(), personalize);

		// pi versions before per-key lists stored the plain pi.dev catalog here, and saved an empty list
		// after a missing pi.dev catalog or a failed first request. Only such an entry can be empty.
		await store.write(provider.id, { models: [], checkedAt: 1 });
		await refreshProvider(provider, store, { allowNetwork: false });
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["static"]);

		// A key that may use no chat models keeps its image models and shows no chat models.
		await store.write(provider.id, { models: [imageModel], checkedAt: 1 });
		await refreshProvider(provider, store, { allowNetwork: false });
		expect(provider.getModels()).toEqual([]);
		expect(provider.getAllModels?.().map((entry) => entry.id)).toEqual(["image"]);
	});

	it("restores image models saved by pi 1.7.0 with the chat completions image API", async () => {
		// pi 1.7.0 saved chat completions image models as openrouter-images, which now means POST /images.
		const personalize: PersonalizeCatalog = async () => {
			throw new Error("not used offline");
		};
		const store = new InMemoryModelsStore();
		const provider = withPersonalizedCatalog(builtinProvider(), personalize);
		const oldImageModel = { ...imageModel, api: "openrouter-images" };

		await store.write(provider.id, { models: [model("allowed"), oldImageModel], checkedAt: 1 });
		await refreshProvider(provider, store, { allowNetwork: false });
		expect(provider.getAllModels?.()).toEqual([model("allowed"), imageModel]);
	});

	it("restores a list saved after the rename unchanged, keeping openrouter-images for POST /images", async () => {
		const personalize: PersonalizeCatalog = async () => {
			throw new Error("not used offline");
		};
		const store = new InMemoryModelsStore();
		const provider = withPersonalizedCatalog(builtinProvider(), personalize);
		const imagesEndpointModel = { ...imageModel, id: "images-endpoint", api: "openrouter-images" };

		await store.write(provider.id, { models: [imageModel, imagesEndpointModel], checkedAt: 1 });
		await refreshProvider(provider, store, { allowNetwork: false });
		expect(provider.getAllModels?.()).toEqual([imageModel, imagesEndpointModel]);
	});

	it("migrates a pre-rename remote catalog so it does not overwrite chat image models with openrouter-images", async () => {
		const oldImageModel = { ...imageModel, api: "openrouter-images" };
		vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(JSON.stringify([model("remote"), oldImageModel]), {
				status: 200,
				headers: { "last-modified": "Tue, 01 Dec 2026 12:00:00 GMT" },
			}),
		);
		const personalize: PersonalizeCatalog = async (catalog) => catalog;
		const store = new InMemoryModelsStore();
		const provider = withPersonalizedCatalog(builtinProvider(), personalize);

		await refreshProvider(provider, store, { allowNetwork: true });
		expect(provider.getAllModels?.()).toEqual([model("static"), model("remote"), imageModel]);
		expect((await store.read(provider.id))?.models).toEqual([model("static"), model("remote"), imageModel]);
	});
});
