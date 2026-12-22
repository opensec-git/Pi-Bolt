import { beforeEach, expect, it, vi } from "vitest";

const addon = vi.hoisted(() => ({ load: vi.fn(), clearFileCache: vi.fn(), loaded: false }));
vi.mock("../src/core/native-byte-scans.ts", () => ({
	nativeByteScans: addon.load,
	loadedNativeByteScans: () => (addon.loaded ? { clearFileCache: addon.clearFileCache } : undefined),
}));

import { releaseSearchMemory } from "../src/core/tools/search-pool.ts";

beforeEach(() => {
	addon.load.mockReset();
	addon.clearFileCache.mockReset();
});

it("a session that ends without a search does not load the search addon to clear its cache", () => {
	addon.loaded = false;
	releaseSearchMemory();
	expect(addon.load).not.toHaveBeenCalled();
	expect(addon.clearFileCache).not.toHaveBeenCalled();
});

it("clears the cache of the search addon when it is loaded", () => {
	addon.loaded = true;
	releaseSearchMemory();
	expect(addon.load).not.toHaveBeenCalled();
	expect(addon.clearFileCache).toHaveBeenCalledTimes(1);
});
