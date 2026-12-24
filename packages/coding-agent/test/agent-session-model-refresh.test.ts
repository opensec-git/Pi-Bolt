import { fauxProvider, InMemoryModelsStore } from "@earendil-works/pi-ai";
import { expect, it, onTestFinished } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { createTestResourceLoader } from "./utilities.ts";

// Upstream #10082: a resumed llama.cpp session showed 1752% of the context size of an earlier server, and compacted.
it.each([
	{ own: false, expected: 65_536 },
	{ own: true, expected: 4096 },
])("uses the context size a catalog refresh found (an embedder's own model: $own)", async ({ own, expected }) => {
	const runtime = await ModelRuntime.create({
		credentials: AuthStorage.inMemory(),
		modelsStore: new InMemoryModelsStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	let contextWindow = 8192;
	const { provider } = fauxProvider({ models: [{ id: "local" }] });
	runtime.registerNativeProvider({
		...provider,
		getModels: () => provider.getModels().map((model) => ({ ...model, contextWindow })),
	});
	await runtime.refresh({ allowNetwork: false });
	const listed = runtime.getModel("faux", "local")!;
	const { session } = await createAgentSession({
		modelRuntime: runtime,
		model: own ? { ...listed, contextWindow: 4096 } : listed,
		sessionManager: SessionManager.inMemory(),
		resourceLoader: createTestResourceLoader(),
	});
	onTestFinished(() => session.dispose());

	const refreshed = session.followModelRefresh();
	contextWindow = 65_536;
	await runtime.refresh({ allowNetwork: false });
	expect(session.model?.contextWindow).toBe(own ? 4096 : 8192);
	refreshed();

	expect(session.model?.contextWindow).toBe(expected);
	expect(session.getContextUsage()?.contextWindow).toBe(expected);
});
