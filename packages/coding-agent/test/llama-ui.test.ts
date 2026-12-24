import { type Component, setKeybindings, type TUI } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionCommandContext } from "../src/core/extensions/types.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { runLlamaCommand } from "../src/extensions/llama/command.ts";
import type { HuggingFaceModel } from "../src/extensions/llama/huggingface.ts";
import { createLlamaProvider } from "../src/extensions/llama/provider.ts";
import { type LlamaUi, showLlamaUi } from "../src/extensions/llama/ui.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { routerCatalog } from "./fixtures/llama-router-catalog.ts";

const DOWN = "\x1b[B";
const ENTER = "\r";

function model(id: string): HuggingFaceModel {
	return { id, downloads: 1000 };
}

function selectedId(view: Component): string | undefined {
	const row = stripAnsi(view.render(120).join("\n"))
		.split("\n")
		.find((line) => line.includes("→ "));
	return row?.split("→ ")[1]?.split(" ")[0];
}

// Shows the /llama view and runs `run` against it.
function showView(run: (ui: LlamaUi) => Promise<void>): Component {
	let view: Component | undefined;
	const ctx = {
		ui: {
			custom: (factory: (tui: TUI, th: typeof theme, kb: KeybindingsManager, done: () => void) => Component) => {
				view = factory({ requestRender: () => {} } as unknown as TUI, theme, new KeybindingsManager(), () => {});
				return Promise.resolve();
			},
			notify: () => {},
		},
	} as unknown as ExtensionCommandContext;
	void showLlamaUi(ctx, run);
	if (!view) throw new Error("llama UI was not shown");
	return view;
}

// Opens the Hugging Face search with each query's results held until the test resolves them.
async function openSearch(): Promise<{
	view: Component;
	type: (text: string) => Promise<void>;
	finishSearch: (query: string, results: HuggingFaceModel[]) => Promise<void>;
	selected: Promise<string | undefined>;
}> {
	const pending = new Map<string, (results: HuggingFaceModel[]) => void>();
	const search = (query: string) =>
		new Promise<HuggingFaceModel[]>((resolve) => {
			pending.set(query, resolve);
		});
	let resolveSelected: (model: string | undefined) => void = () => {};
	const selected = new Promise<string | undefined>((resolve) => {
		resolveSelected = resolve;
	});
	const shown = showView(async (ui) => {
		resolveSelected(await ui.searchModels(search));
	});
	const type = async (text: string) => {
		for (const char of text) shown.handleInput?.(char);
		await vi.advanceTimersByTimeAsync(500);
	};
	const finishSearch = async (query: string, results: HuggingFaceModel[]) => {
		const resolve = pending.get(query);
		if (!resolve) throw new Error(`no search pending for ${query}`);
		resolve(results);
		await vi.advanceTimersByTimeAsync(0);
	};
	return { view: shown, type, finishSearch, selected };
}

describe("llama.cpp Hugging Face search", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	const firstResults = [model("qwen/a-GGUF"), model("qwen/b-GGUF"), model("qwen/c-GGUF")];

	it("keeps the browsed model selected when the next search lands", async () => {
		const { view, type, finishSearch, selected } = await openSearch();
		await type("qw");
		await finishSearch("qw", firstResults);
		await type("e");
		view.handleInput?.(DOWN);
		view.handleInput?.(DOWN);
		expect(selectedId(view)).toBe("qwen/c-GGUF");

		await finishSearch("qwe", [model("qwen/new-GGUF"), ...firstResults]);

		expect(selectedId(view)).toBe("qwen/c-GGUF");
		view.handleInput?.(ENTER);
		await expect(selected).resolves.toBe("qwen/c-GGUF");
	});

	it("selects the best match when the user did not browse", async () => {
		const { view, type, finishSearch } = await openSearch();
		await type("qw");
		await finishSearch("qw", firstResults);
		await type("e");

		await finishSearch("qwe", [model("qwen/new-GGUF"), ...firstResults]);

		expect(selectedId(view)).toBe("qwen/new-GGUF");
	});

	it("selects the best match when the browsed model is not in the new results", async () => {
		const { view, type, finishSearch } = await openSearch();
		await type("qw");
		await finishSearch("qw", firstResults);
		await type("e");
		view.handleInput?.(DOWN);

		await finishSearch("qwe", [model("qwen/new-GGUF"), model("qwen/a-GGUF")]);

		expect(selectedId(view)).toBe("qwen/new-GGUF");
	});

	it("confirms the highlighted model instead of a typed owner/repository after browsing", async () => {
		const { view, type, finishSearch, selected } = await openSearch();
		await type("bartowski/Orn");
		await finishSearch("bartowski/Orn", [model("bartowski/Orn-x-GGUF"), model("bartowski/Ornith-1.5-9B-GGUF")]);
		view.handleInput?.(DOWN);

		view.handleInput?.(ENTER);

		await expect(selected).resolves.toBe("bartowski/Ornith-1.5-9B-GGUF");
	});

	it("confirms a typed owner/repository when the user did not browse", async () => {
		const { view, type, finishSearch, selected } = await openSearch();
		await type("bartowski/Orn");
		await finishSearch("bartowski/Orn", [model("bartowski/Orn-x-GGUF"), model("bartowski/Ornith-1.5-9B-GGUF")]);

		view.handleInput?.(ENTER);

		await expect(selected).resolves.toBe("bartowski/Orn");
	});
});

describe("llama.cpp model list", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	it("lists loaded models first, then by rank and ID, with each model's kind", () => {
		const view = showView(async (ui) => {
			await ui.showModels("http://127.0.0.1:9931", routerCatalog);
		});

		// Model rows: an ID, two or more spaces, then the description.
		const rows = stripAnsi(view.render(140).join("\n"))
			.split("\n")
			.filter((line) => /^\s*(→ )?\S+\s{2,}\S/.test(line) && !line.includes("http://"))
			.map((line) =>
				line
					.replace(/^\s*(→ )?/, "")
					.replace(/\s{2,}/, " | ")
					.trimEnd(),
			);
		expect(rows).toEqual([
			"gemma-3-12b | preset · loaded",
			"bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M | hf cache · loaded",
			"my-finetune | models-dir",
			"qwen3.8-27b | preset",
			"ggml-org/gemma-3-12b-it-GGUF:Q4_K_M | hf cache · same repo as gemma-3-12b",
			"ggml-org/gemma-3-12b-it-GGUF:Q8_0 | hf cache · same repo as gemma-3-12b",
			"unsloth/Qwen3.8-27B-GGUF:Q4_K_M | hf cache · same repo as qwen3.8-27b",
			"z-lab/Qwen3.8-27B-DFlash2-GGUF:Q4_K_M | hf cache · draft for qwen3.8-27b",
		]);
	});
});

describe("llama.cpp model switch", () => {
	it("loads the unloaded models again when another one cannot be unloaded", async () => {
		const loaded = new Set(["a", "b"]);
		const calls: string[] = [];
		vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
			const { pathname } = new URL(String(input));
			if (pathname === "/models/sse") return new Response("");
			if (pathname === "/models") {
				return Response.json({
					data: ["a", "b", "c"].map((id) => ({ id, status: { value: loaded.has(id) ? "loaded" : "unloaded" } })),
				});
			}
			const { model } = JSON.parse(String(init?.body)) as { model: string };
			calls.push(`${pathname} ${model}`);
			if (pathname === "/models/unload") {
				if (model === "b") return Response.json({ error: { message: "b busy" } }, { status: 409 });
				loaded.delete(model);
			} else {
				loaded.add(model);
			}
			return Response.json({ success: true });
		});
		const notifications: string[] = [];
		let view: Component | undefined;
		const ctx = {
			modelRegistry: {
				getProviderAuth: async () => ({ auth: { baseUrl: "http://llama.test" } }),
				refresh: async () => ({ errors: new Map() }),
			},
			ui: {
				notify: (message: string) => notifications.push(message),
				custom: (factory: (tui: TUI, th: typeof theme, kb: KeybindingsManager, done: () => void) => Component) =>
					new Promise<void>((resolve) => {
						view = factory(
							{ requestRender: () => {} } as unknown as TUI,
							theme,
							new KeybindingsManager(),
							resolve,
						);
					}),
			},
		} as unknown as ExtensionCommandContext;

		const command = runLlamaCommand(ctx, createLlamaProvider());
		const shows = (text: string) =>
			vi.waitFor(() => expect(stripAnsi(view?.render(120).join("\n") ?? "")).toContain(text));
		await shows("→ a");
		view?.handleInput?.(DOWN);
		view?.handleInput?.(DOWN);
		await shows("→ c");
		view?.handleInput?.(ENTER);
		await shows("Unload all and load");
		view?.handleInput?.(ENTER);
		await vi.waitFor(() => expect(notifications).toContain("b busy"));
		view?.handleInput?.("\x1b");
		await command;

		expect(calls).toEqual(["/models/unload a", "/models/unload b", "/models/load a"]);
		expect([...loaded].sort()).toEqual(["a", "b"]);
	});
});
