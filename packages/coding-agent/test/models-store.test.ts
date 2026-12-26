// vitest: isolated (FileModelsStore shares read state with the first path a process opens, module-level)
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import lockfile from "proper-lockfile";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { FileModelsStore } from "../src/core/models-store.ts";

const sharedTempDir = join(tmpdir(), `pi-models-store-shared-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const sharedModelsPath = join(sharedTempDir, "models-store.json");

beforeAll(() => {
	mkdirSync(sharedTempDir, { recursive: true });
});

afterAll(() => {
	if (existsSync(sharedTempDir)) rmSync(sharedTempDir, { recursive: true });
});

afterEach(() => {
	vi.restoreAllMocks();
});

function model(provider: string, id: string): Model<"openai-completions"> {
	return {
		id,
		name: id,
		api: "openai-completions",
		provider,
		baseUrl: "https://example.test/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 100,
	};
}

describe("FileModelsStore", () => {
	it("reads a missing catalog without creating it and sees later changes", async () => {
		const path = sharedModelsPath;
		const store = new FileModelsStore(path);
		const lock = vi.spyOn(lockfile, "lock");
		await expect(store.read("one")).resolves.toBeUndefined();
		expect(existsSync(path)).toBe(false);
		expect(lock).not.toHaveBeenCalled();

		writeFileSync(path, JSON.stringify({ one: { models: [model("one", "added")] } }));
		await expect(store.read("one")).resolves.toMatchObject({ models: [{ id: "added" }] });
		expect(lock).toHaveBeenCalledOnce();
		rmSync(path);
		await expect(store.read("one")).resolves.toBeUndefined();
		expect(existsSync(path)).toBe(false);
	});

	it("persists provider catalogs without replacing unrelated providers", async () => {
		const store = new FileModelsStore(sharedModelsPath);

		await store.write("one", { models: [model("one", "m1")], checkedAt: 100 });
		await store.write("two", { models: [model("two", "m2")], checkedAt: 200 });

		const reloaded = new FileModelsStore(sharedModelsPath);
		expect((await reloaded.read("one"))?.models.map((entry) => entry.id)).toEqual(["m1"]);
		expect((await reloaded.read("one"))?.checkedAt).toBe(100);
		expect((await reloaded.read("two"))?.models.map((entry) => entry.id)).toEqual(["m2"]);

		await reloaded.delete("one");
		expect(await reloaded.read("one")).toBeUndefined();
		expect((await reloaded.read("two"))?.models.map((entry) => entry.id)).toEqual(["m2"]);
	});

	it("observes a file created between concurrent catalog reads and honors cancellation per reader", async () => {
		const path = join(sharedTempDir, "created-during-refresh.json");
		const store = new FileModelsStore(path);
		const controller = new AbortController();
		const cancelled = store.read("one", { signal: controller.signal });
		writeFileSync(path, JSON.stringify({ one: { models: [model("one", "added")] } }));
		const live = store.read("one");
		controller.abort();
		await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
		await expect(live).resolves.toMatchObject({ models: [{ id: "added" }] });
	});

	it("returns the entry as the file was parsed, which later writes replace rather than change", async () => {
		const path = join(sharedTempDir, "snapshot-models-store.json");
		const store = new FileModelsStore(path);
		await store.write("one", { models: [model("one", "m1")], checkedAt: 100 });

		const first = await store.read("one");
		expect(await store.read("one")).toBe(first);

		await store.write("one", { models: [model("one", "m2")], checkedAt: 200 });
		const second = await store.read("one");
		expect(second?.models.map((entry) => entry.id)).toEqual(["m2"]);
		expect(first?.models.map((entry) => entry.id)).toEqual(["m1"]);
		expect(first?.checkedAt).toBe(100);
	});

	it("leaves the file untouched when a write or delete changes nothing", async () => {
		const path = join(sharedTempDir, "unchanged-models-store.json");
		const store = new FileModelsStore(path);
		await store.write("one", { models: [model("one", "m1")], checkedAt: 100 });
		const written = statSync(path, { bigint: true });
		const content = readFileSync(path, "utf-8");

		await store.write("one", { models: [model("one", "m1")], checkedAt: 100 });
		await store.delete("missing");
		expect(readFileSync(path, "utf-8")).toBe(content);
		expect(statSync(path, { bigint: true }).mtimeNs).toBe(written.mtimeNs);

		await store.write("one", { models: [model("one", "m1")], checkedAt: 200 });
		expect((await new FileModelsStore(path).read("one"))?.checkedAt).toBe(200);
		expect(readFileSync(path, "utf-8")).not.toBe(content);
	});

	it.skipIf(process.platform === "win32")("preserves the mode of an existing models file", async () => {
		const managedModelsPath = join(sharedTempDir, "managed-mode.json");
		writeFileSync(managedModelsPath, "{}");
		chmodSync(managedModelsPath, 0o660);
		const store = new FileModelsStore(managedModelsPath);

		await store.write("one", { models: [model("one", "m1")], checkedAt: 100 });

		expect(statSync(managedModelsPath).mode & 0o777).toBe(0o660);
	});

	it("coalesces file reloads across concurrent readers and interleaved storage instances", async () => {
		writeFileSync(
			sharedModelsPath,
			JSON.stringify({
				one: { models: [model("one", "old")] },
				two: { models: [model("two", "m2")] },
			}),
		);
		const first = new FileModelsStore(sharedModelsPath);
		const second = new FileModelsStore(sharedModelsPath);
		const lockSpy = vi.spyOn(lockfile, "lock");

		const [one, two, missing] = await Promise.all([
			first.read("one", { signal: new AbortController().signal }),
			second.read("two", { signal: new AbortController().signal }),
			first.read("missing", { signal: new AbortController().signal }),
		]);
		expect(one?.models.map((entry) => entry.id)).toEqual(["old"]);
		expect(two?.models.map((entry) => entry.id)).toEqual(["m2"]);
		expect(missing).toBeUndefined();
		expect(lockSpy).toHaveBeenCalledTimes(1);

		await expect(second.read("one")).resolves.toMatchObject({ models: [{ id: "old" }] });
		expect(lockSpy).toHaveBeenCalledTimes(1);

		const otherPath = join(sharedTempDir, "other-models-store.json");
		writeFileSync(otherPath, "{}");
		const other = new FileModelsStore(otherPath);
		await expect(other.read("one")).resolves.toBeUndefined();
		await expect(other.read("one")).resolves.toBeUndefined();
		const third = new FileModelsStore(sharedModelsPath);
		writeFileSync(sharedModelsPath, JSON.stringify({ one: { models: [model("one", "newest-model")] } }));
		const [firstReload, thirdReload] = await Promise.all([first.read("one"), third.read("one")]);
		expect(firstReload).toMatchObject({ models: [{ id: "newest-model" }] });
		expect(thirdReload).toMatchObject({ models: [{ id: "newest-model" }] });
		expect(lockSpy).toHaveBeenCalledTimes(3);
	});

	it("keeps a coalesced reload alive while another reader is still waiting", async () => {
		writeFileSync(sharedModelsPath, JSON.stringify({ one: { models: [model("one", "stored")] } }));
		const store = new FileModelsStore(sharedModelsPath);
		let grantLock: (() => void) | undefined;
		const lockGranted = new Promise<void>((resolve) => {
			grantLock = resolve;
		});
		const release = vi.fn(async () => {});
		const lockSpy = vi.spyOn(lockfile, "lock").mockImplementation(async () => {
			await lockGranted;
			return release;
		});
		const firstController = new AbortController();
		const secondController = new AbortController();
		const first = store.read("one", { signal: firstController.signal });
		const second = store.read("one", { signal: secondController.signal });

		firstController.abort();
		await expect(first).rejects.toMatchObject({ name: "AbortError" });
		grantLock?.();
		await expect(second).resolves.toMatchObject({ models: [{ id: "stored" }] });
		expect(lockSpy).toHaveBeenCalledTimes(1);
		expect(release).toHaveBeenCalledTimes(1);
	});

	it("cancels a catalog write waiting for a held file lock without writing later", async () => {
		writeFileSync(sharedModelsPath, JSON.stringify({ one: { models: [model("one", "existing")] } }));
		const store = new FileModelsStore(sharedModelsPath);
		const release = await lockfile.lock(sharedModelsPath, { realpath: false });
		const controller = new AbortController();
		const pending = store.write("two", { models: [model("two", "cancelled")] }, { signal: controller.signal });

		await new Promise((resolve) => setTimeout(resolve, 10));
		controller.abort();
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		await release();
		await new Promise((resolve) => setTimeout(resolve, 150));

		const stored = JSON.parse(readFileSync(sharedModelsPath, "utf8")) as Record<string, unknown>;
		expect(stored.one).toBeDefined();
		expect(stored.two).toBeUndefined();
	});

	it.each(['{"one":{"models":[{"id":"cu', "null", "[]", "5"])(
		"counts a file that holds no JSON object (%s) as empty, and replaces it with the next write",
		async (content) => {
			writeFileSync(sharedModelsPath, content);
			const store = new FileModelsStore(sharedModelsPath);
			await expect(store.read("one")).resolves.toBeUndefined();

			await store.write("one", { models: [model("one", "new")] });
			await expect(store.read("one")).resolves.toMatchObject({ models: [{ id: "new" }] });
			expect(JSON.parse(readFileSync(sharedModelsPath, "utf8"))).toMatchObject({ one: { models: [{ id: "new" }] } });
		},
	);

	it("still reports a file that cannot be read", async () => {
		const path = join(sharedTempDir, "folder.json");
		mkdirSync(path);
		const store = new FileModelsStore(path);
		await expect(store.read("one")).rejects.toMatchObject({ code: "EISDIR" });
		await expect(store.write("one", { models: [] })).rejects.toMatchObject({ code: "EISDIR" });
	});
});
