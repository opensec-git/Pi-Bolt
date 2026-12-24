import { join, resolve } from "node:path";
import {
	Container,
	resetCapabilitiesCache,
	setCapabilities,
	Text,
	type TUI,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { getReadmePath } from "../src/config.ts";
import type { ToolDefinition } from "../src/core/extensions/types.ts";
import { type BashOperations, createBashToolDefinition } from "../src/core/tools/bash.ts";
import { createReadTool, createReadToolDefinition } from "../src/core/tools/read.ts";
import { createAllToolRenderers, withBuiltInRenderers } from "../src/core/tools/renderers/index.ts";
import { createWriteToolDefinition } from "../src/core/tools/write.ts";
import {
	argumentTextLength,
	streamingArgsRedraw,
	ToolExecutionComponent,
} from "../src/modes/interactive/components/tool-execution.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function createBaseToolDefinition(name = "custom_tool"): ToolDefinition {
	return {
		name,
		label: name,
		description: "custom tool",
		parameters: Type.Any(),
		execute: async () => ({
			content: [{ type: "text", text: "ok" }],
			details: {},
		}),
	};
}

// Small 2x2 blue JPEG image
const TINY_JPEG =
	"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAGCf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AD3VTB3/2Q==";

function createFakeTui(): TUI {
	return {
		requestRender: () => {},
	} as unknown as TUI;
}

describe("ToolExecutionComponent parity", () => {
	beforeAll(() => {
		initTheme("dark");
	});
	afterEach(() => {
		resetCapabilitiesCache();
		vi.useRealTimers();
	});

	// Issue #10292: the component loads the PNG transcoder itself, so this works in any TUI host.
	// Issue #8577: a replaced partial image must not resurface.
	test("converts non-PNG tool images once the transcoder loads", async () => {
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
		const component = new ToolExecutionComponent("tool", "id", {}, {}, undefined, createFakeTui(), process.cwd());
		component.updateResult(
			{ content: [{ type: "image", data: "cGFydGlhbA==", mimeType: "image/jpeg" }], isError: false },
			true,
		);
		component.updateResult({ content: [{ type: "image", data: TINY_JPEG, mimeType: "image/jpeg" }], isError: false });

		await vi.waitFor(() => expect(component.render(120).join("\n")).toContain(";iVBORw0KGgo"));
		const rendered = component.render(120).join("\n");
		expect(rendered).not.toContain("cGFydGlhbA==");

		// Invalidation reuses the converted Image, so the Kitty image ID stays the same.
		component.invalidate();
		expect(component.render(120).join("\n")).toBe(rendered);
	});

	test("stacks custom call and result renderers like the old implementation", () => {
		const toolDefinition: ToolDefinition = {
			...createBaseToolDefinition(),
			renderCall: () => new Text("custom call", 0, 0),
			renderResult: () => new Text("custom result", 0, 0),
		};

		const component = new ToolExecutionComponent(
			"custom_tool",
			"tool-1",
			{},
			{},
			toolDefinition,
			createFakeTui(),
			process.cwd(),
		);
		expect(stripAnsi(component.render(120).join("\n"))).toContain("custom call");

		component.updateResult(
			{
				content: [{ type: "text", text: "done" }],
				details: {},
				isError: false,
			},
			false,
		);

		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered).toContain("custom call");
		expect(rendered).toContain("custom result");
	});

	test.each(["default", "self"] as const)("drops replaced image children in the %s shell", (renderShell) => {
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
		const definition = { ...createBaseToolDefinition(), renderShell, renderCall: () => new Text("call", 0, 0) };
		const row = new ToolExecutionComponent("tool", "id", {}, {}, definition, createFakeTui(), process.cwd());
		const png = {
			type: "image",
			mimeType: "image/png",
			data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
		};
		const text = { type: "text", text: "finished" };
		row.updateResult({ content: [png, text, png], isError: false }, true);
		const original = row.render(100).join("\n");
		expect(original.split(png.data)).toHaveLength(3);
		row.invalidate();
		expect(row.render(100).join("\n")).toBe(original);
		row.setShowImages(false);
		expect(row.render(100).join("\n")).not.toContain(png.data);
		row.setShowImages(true);
		expect(row.render(100).join("\n").split(png.data)).toHaveLength(3);
		row.updateResult({ content: [text], isError: false });
		const finished = row.render(100).join("\n");
		expect(finished).toContain("finished");
		expect(finished).not.toContain(png.data);
	});

	test("self-rendered empty tool rows take no layout space", () => {
		const toolDefinition: ToolDefinition = {
			...createBaseToolDefinition(),
			renderShell: "self",
			renderCall: () => new Text("", 0, 0),
			renderResult: () => new Text("", 0, 0),
		};

		const component = new ToolExecutionComponent(
			"custom_tool",
			"tool-empty-self-render",
			{},
			{},
			toolDefinition,
			createFakeTui(),
			process.cwd(),
		);
		expect(component.render(120)).toEqual([]);

		component.updateResult(
			{
				content: [],
				details: {},
				isError: false,
			},
			false,
		);

		expect(component.render(120)).toEqual([]);
	});

	test("uses built-in rendering for built-in overrides without custom renderers", () => {
		const overrideDefinition: ToolDefinition = {
			...createBaseToolDefinition("edit"),
		};

		const component = new ToolExecutionComponent(
			"edit",
			"tool-2",
			{ path: "README.md", oldText: "before", newText: "after" },
			{},
			withBuiltInRenderers("edit", overrideDefinition),
			createFakeTui(),
			process.cwd(),
		);
		component.updateResult({ content: [], details: { diff: "+1 after", firstChangedLine: 1 }, isError: false });
		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered).toContain("edit");
		expect(rendered).toContain("README.md");
		expect(rendered).not.toContain(":1");
	});

	test("preserves legacy file_path rendering compatibility for built-in tools", () => {
		const component = new ToolExecutionComponent(
			"read",
			"tool-3",
			{ file_path: "README.md" },
			{},
			undefined,
			createFakeTui(),
			process.cwd(),
		);
		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered).toContain("read");
		expect(rendered).toContain("README.md");
	});

	test("a tool row names the path the tool uses, also when file_path is another", () => {
		const renderers = createAllToolRenderers();
		for (const name of ["read", "edit", "write"] as const) {
			const args = { path: "used.txt", file_path: "other.txt", content: "text", edits: [] };
			const component = new ToolExecutionComponent(
				name,
				"id",
				args,
				{},
				renderers[name],
				createFakeTui(),
				process.cwd(),
			);
			const rendered = stripAnsi(component.render(120).join("\n"));
			expect(rendered).toContain("used.txt");
			expect(rendered).not.toContain("other.txt");
		}
	});

	test("bash execute emits an initial empty partial update before output arrives", async () => {
		const updates: Array<{ content: Array<{ type: string; text?: string }>; details?: unknown }> = [];
		const operations: BashOperations = {
			exec: async () => {
				await new Promise((resolve) => setTimeout(resolve, 10));
				return { exitCode: 0 };
			},
		};
		const tool = createBashToolDefinition(process.cwd(), { operations, exposeSessionEnvironment: false });
		const promise = tool.execute(
			"tool-bash-1",
			{ command: "sleep 10" },
			undefined,
			(update) => updates.push(update as { content: Array<{ type: string; text?: string }>; details?: unknown }),
			{} as never,
		);
		expect(updates).toEqual([{ content: [], details: undefined }]);
		await promise;
	});

	test("bash renderer does not duplicate final full output truncation details", async () => {
		const operations: BashOperations = {
			exec: async (_command, _cwd, { onData }) => {
				for (let i = 1; i <= 4000; i++) {
					onData(Buffer.from(`line-${String(i).padStart(4, "0")}\n`));
				}
				return { exitCode: 0 };
			},
		};
		const tool = createBashToolDefinition(process.cwd(), { operations, exposeSessionEnvironment: false });
		const result = await tool.execute(
			"tool-bash-1b",
			{ command: "generate output" },
			undefined,
			undefined,
			{} as never,
		);
		const component = new ToolExecutionComponent(
			"bash",
			"tool-bash-1b",
			{ command: "generate output" },
			{},
			tool,
			createFakeTui(),
			process.cwd(),
		);
		component.setExpanded(true);
		component.updateResult({ ...result, isError: false }, false);

		const rendered = stripAnsi(component.render(200).join("\n"));
		expect(rendered.match(/Full output:/g)?.length ?? 0).toBe(1);
		expect(rendered).toMatch(/line-4000[^\n]*\n[^\S\n]*\n \[Full output:/);
		expect(rendered).not.toMatch(/line-4000[^\n]*\n[^\S\n]*\n[^\S\n]*\n \[Full output:/);
		expect(rendered).toContain("Truncated: showing 2000 of 4000 lines");
		expect(rendered).not.toContain("[Showing lines 2001-4000 of 4000. Full output:");
	});

	test("bash results draw the same without structuredContent, which the TUI does not keep", async () => {
		const operations: BashOperations = {
			exec: async (_command, _cwd, { onData }) => {
				for (let i = 1; i <= 4000; i++) onData(Buffer.from(`line-${i} ${"x".repeat(200)}\n`));
				return { exitCode: 3 };
			},
		};
		const tool = createBashToolDefinition(process.cwd(), { operations, exposeSessionEnvironment: false });
		const result = await tool.execute("tool-bash-sc", { command: "big" }, undefined, undefined, {} as never);
		expect(JSON.stringify(result.structuredContent).length).toBeGreaterThan(500_000);
		const render = (shown: Parameters<ToolExecutionComponent["updateResult"]>[0]) => {
			const component = new ToolExecutionComponent(
				"bash",
				"tool-bash-sc",
				{ command: "big" },
				{},
				tool,
				createFakeTui(),
				process.cwd(),
			);
			component.updateResult(shown, false);
			const collapsed = component.render(120).join("\n");
			component.setExpanded(true);
			return [collapsed, component.render(120).join("\n")];
		};
		const full = render({ ...result, isError: true, durationMs: 1234 });
		const kept = render({ content: result.content, details: result.details, isError: true, durationMs: 1234 });
		expect(kept).toEqual(full);
		expect(stripAnsi(full[1]!)).toContain("line-4000");
	});

	// Issue #9628: keep short durations precise and make long shell durations readable.
	test.each([
		{ ms: 0, formatted: "0.0s" },
		{ ms: 4_200, formatted: "4.2s" },
		{ ms: 59_900, formatted: "59.9s" },
		{ ms: 59_999, formatted: "60.0s" },
		{ ms: 60_000, formatted: "1m 0s" },
		{ ms: 90_900, formatted: "1m 30s" },
		{ ms: 1_592_200, formatted: "26m 32s" },
		{ ms: 3_599_999, formatted: "59m 59s" },
		{ ms: 3_600_000, formatted: "1h 0m 0s" },
		{ ms: 7_384_900, formatted: "2h 3m 4s" },
	])("bash renderer formats $ms ms as $formatted while running and after completion", ({ ms, formatted }) => {
		vi.useFakeTimers();
		vi.setSystemTime(0);
		const component = new ToolExecutionComponent(
			"bash",
			"tool-bash-duration",
			{ command: "long-running-command" },
			{},
			createBashToolDefinition(process.cwd(), { exposeSessionEnvironment: false }),
			createFakeTui(),
			process.cwd(),
		);
		component.markExecutionStarted();
		component.updateResult({ content: [], isError: false }, true);

		vi.advanceTimersByTime(ms);
		component.invalidate();
		const running = stripAnsi(component.render(120).join("\n"));

		component.updateResult({ content: [], isError: false }, false);
		const completed = stripAnsi(component.render(120).join("\n"));

		vi.advanceTimersByTime(1_000);
		component.invalidate();
		expect(stripAnsi(component.render(120).join("\n"))).toBe(completed);
		expect(running).toContain(`Elapsed ${formatted}`);
		expect(completed).toContain(`Took ${formatted}`);
	});

	// #10549
	test("bash renderer shows a result's recorded duration, also for a result restored without a live start", () => {
		const render = (live: boolean): string => {
			vi.useFakeTimers();
			vi.setSystemTime(0);
			const component = new ToolExecutionComponent(
				"bash",
				"tool-bash-recorded",
				{ command: "sleep 4" },
				{},
				createBashToolDefinition(process.cwd(), { exposeSessionEnvironment: false }),
				createFakeTui(),
				process.cwd(),
			);
			if (live) {
				component.markExecutionStarted();
				component.updateResult({ content: [], isError: false }, true);
				// The wall clock jumps; the recorded duration does not.
				vi.advanceTimersByTime(3_600_000);
			}
			component.updateResult({ content: [], isError: false, durationMs: 4_200 }, false);
			return stripAnsi(component.render(120).join("\n"));
		};
		expect(render(true)).toContain("Took 4.2s");
		expect(render(false)).toContain("Took 4.2s");
	});

	test("does not duplicate built-in headers when passed the active built-in definition", () => {
		const component = new ToolExecutionComponent(
			"read",
			"tool-4",
			{ path: "README.md" },
			{},
			createReadToolDefinition(process.cwd()),
			createFakeTui(),
			process.cwd(),
		);
		component.updateResult({ content: [{ type: "text", text: "hello" }], details: undefined, isError: false }, false);
		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered.match(/\bread\b/g)?.length ?? 0).toBe(1);
	});

	// Issue #9996: strict tool schemas make models send null for omitted optional fields.
	test("renders read calls with null offset and limit as full-file reads", () => {
		const component = new ToolExecutionComponent(
			"read",
			"tool-read-null-range",
			{ path: "src/example.ts", offset: null, limit: null },
			{},
			createReadToolDefinition(process.cwd()),
			createFakeTui(),
			process.cwd(),
		);
		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered).toContain("read src/example.ts");
		expect(rendered).not.toContain("src/example.ts:");
	});

	test("inherits missing built-in result renderer slot from the built-in tool", () => {
		const overrideDefinition: ToolDefinition = {
			...createBaseToolDefinition("read"),
			renderCall: () => new Text("override call", 0, 0),
		};

		const component = new ToolExecutionComponent(
			"read",
			"tool-4b",
			{ path: "notes.txt" },
			{},
			withBuiltInRenderers("read", overrideDefinition),
			createFakeTui(),
			process.cwd(),
		);
		component.updateResult({ content: [{ type: "text", text: "hello" }], details: undefined, isError: false }, false);
		component.setExpanded(true);
		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered).toContain("override call");
		expect(rendered).toContain("hello");
	});

	test("inherits missing built-in call renderer slot from the built-in tool", () => {
		const overrideDefinition: ToolDefinition = {
			...createBaseToolDefinition("read"),
			renderResult: () => new Text("override result", 0, 0),
		};

		const component = new ToolExecutionComponent(
			"read",
			"tool-4c",
			{ path: "README.md" },
			{},
			withBuiltInRenderers("read", overrideDefinition),
			createFakeTui(),
			process.cwd(),
		);
		component.updateResult({ content: [{ type: "text", text: "hello" }], details: undefined, isError: false }, false);
		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered).toContain("read");
		expect(rendered).toContain("README.md");
		expect(rendered).toContain("override result");
	});

	test("uses custom renderers for built-in overrides that reuse built-in definition parameters", () => {
		const builtInDefinition = createReadToolDefinition(process.cwd());
		const component = new ToolExecutionComponent(
			"read",
			"tool-4d",
			{ path: "README.md" },
			{},
			{
				...builtInDefinition,
				renderCall: () => new Text("override call", 0, 0),
				renderResult: () => new Text("override result", 0, 0),
			},
			createFakeTui(),
			process.cwd(),
		);
		component.updateResult({ content: [{ type: "text", text: "hello" }], details: undefined, isError: false }, false);
		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered).toContain("override call");
		expect(rendered).toContain("override result");
		expect(rendered).not.toContain("read README.md");
	});

	test("uses custom renderers for built-in overrides that reuse wrapped built-in tool parameters", () => {
		const builtInTool = createReadTool(process.cwd());
		const component = new ToolExecutionComponent(
			"read",
			"tool-4e",
			{ path: "README.md" },
			{},
			{
				...createBaseToolDefinition("read"),
				parameters: builtInTool.parameters,
				renderCall: () => new Text("wrapped override call", 0, 0),
				renderResult: () => new Text("wrapped override result", 0, 0),
			},
			createFakeTui(),
			process.cwd(),
		);
		component.updateResult({ content: [{ type: "text", text: "hello" }], details: undefined, isError: false }, false);
		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered).toContain("wrapped override call");
		expect(rendered).toContain("wrapped override result");
	});

	test("shares renderer state across custom call and result slots", () => {
		type RenderState = { token?: string };
		const toolDefinition: ToolDefinition<any, unknown, RenderState> = {
			...createBaseToolDefinition(),
			renderCall: (_args, _theme, context) => {
				context.state.token ??= "shared-token";
				return new Text(`custom call ${context.state.token}`, 0, 0);
			},
			renderResult: (_result, _options, _theme, context) => {
				return new Text(`custom result ${context.state.token}`, 0, 0);
			},
		};

		const component = new ToolExecutionComponent(
			"custom_tool",
			"tool-5",
			{},
			{},
			toolDefinition,
			createFakeTui(),
			process.cwd(),
		);
		component.updateResult({ content: [{ type: "text", text: "done" }], details: {}, isError: false }, false);
		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered).toContain("custom call shared-token");
		expect(rendered).toContain("custom result shared-token");
	});

	test("exposes args in render result context", () => {
		const toolDefinition: ToolDefinition = {
			...createBaseToolDefinition(),
			renderCall: () => new Text("call", 0, 0),
			renderResult: (_result, _options, _theme, context) =>
				new Text(`arg:${String((context.args as { foo: string }).foo)}`, 0, 0),
		};

		const component = new ToolExecutionComponent(
			"custom_tool",
			"tool-5b",
			{ foo: "bar" },
			{},
			toolDefinition,
			createFakeTui(),
			process.cwd(),
		);
		component.updateResult({ content: [{ type: "text", text: "done" }], details: {}, isError: false }, false);
		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered).toContain("arg:bar");
	});

	test("shows arguments in the fallback call header", () => {
		const longValue = "x".repeat(200);
		const component = new ToolExecutionComponent(
			"custom_tool",
			"tool-args",
			{ query: "pi", long: longValue, text: "line one\nline two" },
			{},
			createBaseToolDefinition(),
			createFakeTui(),
			process.cwd(),
		);

		const collapsed = stripAnsi(component.render(300).join("\n"));
		expect(collapsed).toContain('custom_tool query="pi" long="xxx');
		expect(collapsed).toContain("...");
		expect(collapsed).not.toContain(longValue);

		component.setExpanded(true);
		const expanded = stripAnsi(component.render(300).join("\n"));
		expect(expanded).toContain("  query: pi");
		expect(expanded).toContain(longValue);
		const expandedLines = expanded.split("\n").map((line) => line.trimEnd());
		const textLine = expandedLines.findIndex((line) => line.endsWith("  text: line one"));
		expect(textLine).toBeGreaterThan(-1);
		expect(expandedLines[textLine + 1]).toMatch(/^\s+ {4}line two$/);
	});

	test("collapses fallback results until expanded", () => {
		const toolDefinition: ToolDefinition = {
			...createBaseToolDefinition(),
		};

		const component = new ToolExecutionComponent(
			"custom_tool",
			"tool-6",
			{ foo: "bar" },
			{},
			toolDefinition,
			createFakeTui(),
			process.cwd(),
		);
		const output = Array.from({ length: 15 }, (_, index) => `line-${index + 1}`).join("\n");
		component.updateResult({ content: [{ type: "text", text: output }], details: {}, isError: false }, false);

		const collapsed = stripAnsi(component.render(120).join("\n"));
		expect(collapsed).toContain("custom_tool");
		expect(collapsed).toContain("line-10");
		expect(collapsed).not.toContain("line-11");
		expect(collapsed).toContain("5 more lines");
		expect(collapsed).toContain("to expand");

		component.setExpanded(true);
		const expanded = stripAnsi(component.render(120).join("\n"));
		expect(expanded).toContain("line-15");
		expect(expanded).not.toContain("more lines");
	});

	test("trims trailing blank display lines from write previews", () => {
		const component = new ToolExecutionComponent(
			"write",
			"tool-7",
			{ path: "README.md", content: "one\ntwo\n" },
			{},
			createWriteToolDefinition(process.cwd()),
			createFakeTui(),
			process.cwd(),
		);
		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered).toContain("one");
		expect(rendered).toContain("two");
		expect(rendered).not.toContain("two\n\n");
	});

	// Each new snapshot of a long argument is a new string that drawing goes through whole (sanitising, splitting into
	// lines): drawn at every frame, a large file written by the model cost memory and time quadratic in its length.
	test("draws a long streaming argument at most every length / charsPerMs milliseconds", () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const write = createWriteToolDefinition(process.cwd());
		let renderCalls = 0;
		const counted: typeof write = {
			...write,
			renderCall: (...args) => {
				renderCalls++;
				return write.renderCall!(...args);
			},
		};
		let renderRequests = 0;
		const tui = { requestRender: () => renderRequests++ } as unknown as TUI;
		const component = new ToolExecutionComponent("write", "tool-11", {}, {}, counted, tui, ".");
		component.render(120);
		const line = `${"x".repeat(99)}\n`;
		// 200,000 characters: drawn again at most every 200,000 / charsPerMs (about 98) milliseconds.
		let content = line.repeat(2000);
		component.updateArgs({ path: "big.txt", content });
		vi.advanceTimersByTime(200);
		expect(stripAnsi(component.render(120).join("\n"))).toContain("2000 total");
		const drawn = renderCalls;

		// Within the interval: the row keeps what it drew, and asks for a frame when the new arguments are due.
		content += line;
		component.updateArgs({ path: "big.txt", content });
		expect(stripAnsi(component.render(120).join("\n"))).toContain("2000 total");
		expect(renderCalls).toBe(drawn);
		const requests = renderRequests;
		vi.advanceTimersByTime(100);
		expect(renderRequests).toBeGreaterThan(requests);
		expect(stripAnsi(component.render(120).join("\n"))).toContain("2001 total");
		expect(renderCalls).toBe(drawn + 1);

		// Complete arguments are drawn at once.
		content += line;
		component.updateArgs({ path: "big.txt", content });
		component.setArgsComplete();
		expect(stripAnsi(component.render(120).join("\n"))).toContain("2002 total");
	});

	// A row whose renderer returns plain components reports its own changes: its parent draws it again only when it does.
	// The frame that deferred took the report updateArgs() made, so the render asked for when the arguments are due
	// reports again, or a stream that stalls leaves the row showing older arguments.
	test("draws deferred streaming arguments when due, through a parent", () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const tui = createFakeTui();
		const definition: ToolDefinition = {
			...createBaseToolDefinition("tagged"),
			renderCall: (args) => {
				const { tag, content } = args as { tag?: string; content?: string };
				return new Text(`call ${tag} ${content?.length ?? 0}`, 0, 0);
			},
		};
		const component = new ToolExecutionComponent("tagged", "tool-12", {}, {}, definition, tui, ".");
		const parent = new Container();
		parent.addChild(component);
		const shown = () => stripAnsi(parent.render(120).join("\n"));
		shown();
		const content = "a".repeat(200_000);
		component.updateArgs({ content, tag: "ONE" });
		vi.advanceTimersByTime(600);
		expect(shown()).toContain("call ONE 200000");
		component.updateArgs({ content: `${content}b`, tag: "TWO" });
		expect(shown()).toContain("call ONE 200000");
		vi.advanceTimersByTime(600);
		expect(shown()).toContain("call TWO 200001");
	});

	test("measures arguments that change several times between two frames once", () => {
		const component = new ToolExecutionComponent(
			"measured",
			"tool-13",
			{},
			{},
			createBaseToolDefinition("measured"),
			createFakeTui(),
			".",
		);
		component.render(120);
		let reads = 0;
		const update = (text: string) =>
			component.updateArgs({
				get text() {
					reads++;
					return text;
				},
			});
		for (const text of ["a", "ab", "abc"]) expect(update(text)).toBe(true);
		expect(reads).toBe(1);
	});

	// Measuring arguments to decide how often to draw them looks at a bounded number of values, however wide or deep.
	test("counts argument text within a bound of values", () => {
		expect(argumentTextLength({ path: "a.ts", content: "x".repeat(1000), edits: [{ newText: "yz" }] })).toBe(1006);
		// More values than are looked at: as long as what defers the longest, not the part counted.
		const longest = 500 * streamingArgsRedraw.charsPerMs;
		expect(argumentTextLength({ data: Array.from({ length: 200_000 }, () => "ab") })).toBe(longest);
		expect(argumentTextLength({ data: Array.from({ length: 5000 }, () => ({ text: "x".repeat(1000) })) })).toBe(
			longest,
		);
		const loop: Record<string, unknown> = {};
		for (let i = 0; i < 2000; i++) loop[`k${i}`] = loop;
		expect(argumentTextLength(loop)).toBe(longest);
	});

	// A redraw interval that is no number of milliseconds (charsPerMs 0) draws every frame instead of deferring for good.
	test("draws streaming arguments at once when charsPerMs is not positive", () => {
		const charsPerMs = streamingArgsRedraw.charsPerMs;
		streamingArgsRedraw.charsPerMs = 0;
		try {
			const tui = createFakeTui();
			const definition: ToolDefinition = {
				...createBaseToolDefinition("tagged"),
				renderCall: (args) => new Text(`call ${(args as { tag?: string }).tag}`, 0, 0),
			};
			const component = new ToolExecutionComponent("tagged", "tool-13", {}, {}, definition, tui, ".");
			component.render(120);
			component.updateArgs({ content: "a".repeat(200_000), tag: "ONE" });
			expect(stripAnsi(component.render(120).join("\n"))).toContain("call ONE");
			component.updateArgs({ content: "a".repeat(200_001), tag: "TWO" });
			expect(stripAnsi(component.render(120).join("\n"))).toContain("call TWO");
		} finally {
			streamingArgsRedraw.charsPerMs = charsPerMs;
		}
	});

	// #9265: every argument delta re-ran the call renderer; a streamed `write` re-highlighted its whole content each time.
	test("renders streamed partial arguments once per frame, with the latest arguments", () => {
		const write = createWriteToolDefinition(process.cwd());
		let renderCalls = 0;
		const counted: typeof write = {
			...write,
			renderCall: (...args) => {
				renderCalls++;
				return write.renderCall!(...args);
			},
		};
		let renderRequests = 0;
		const tui = { requestRender: () => renderRequests++ } as unknown as TUI;
		const component = new ToolExecutionComponent("write", "tool-9", {}, {}, counted, tui, ".");
		const lines = Array.from({ length: 200 }, (_, index) => `const line${index} = ${index};`);
		const callsBefore = renderCalls;
		let content = "";
		for (const line of lines) {
			content += `${line}\n`;
			component.updateArgs({ path: "src/file.ts", content });
		}
		expect(renderCalls).toBe(callsBefore);
		expect(renderRequests).toBeGreaterThan(0);

		const streamed = stripAnsi(component.render(120).join("\n"));
		expect(renderCalls - callsBefore).toBe(1);
		// The same preview as rendering the final arguments directly.
		const direct = new ToolExecutionComponent(
			"write",
			"tool-10",
			{ path: "src/file.ts", content },
			{},
			write,
			tui,
			".",
		);
		expect(streamed).toBe(stripAnsi(direct.render(120).join("\n")));

		// More deltas before the next frame: one more renderer run, which shows them all.
		component.updateArgs({ path: "src/file.ts", content: `${content}const tail = 1;\n` });
		const final = { path: "src/file.ts", content: `${content}const tail = 2;\n` };
		component.updateArgs(final);
		const next = stripAnsi(component.render(120).join("\n"));
		expect(renderCalls - callsBefore).toBe(2);
		expect(next).toContain("201 total");
		expect(next).toBe(
			stripAnsi(new ToolExecutionComponent("write", "t", final, {}, write, tui, ".").render(120).join("\n")),
		);
		// Rendering again without new arguments does not run the renderer.
		component.render(120);
		expect(renderCalls - callsBefore).toBe(2);
	});

	test("trims trailing blank display lines from read results", () => {
		const component = new ToolExecutionComponent(
			"read",
			"tool-8",
			{ path: "notes.txt" },
			{},
			createReadToolDefinition(process.cwd()),
			createFakeTui(),
			process.cwd(),
		);
		component.updateResult(
			{ content: [{ type: "text", text: "one\ntwo\n" }], details: undefined, isError: false },
			false,
		);
		component.setExpanded(true);
		const rendered = stripAnsi(component.render(120).join("\n"));
		expect(rendered).toContain("one");
		expect(rendered).toContain("two");
		expect(rendered).not.toContain("two\n\n");
	});

	test("does not syntax-highlight read errors based on the requested file path", () => {
		const component = new ToolExecutionComponent(
			"read",
			"tool-read-error-highlighting",
			{ path: "config.exs", offset: 120, limit: 130 },
			{},
			createReadToolDefinition(process.cwd()),
			createFakeTui(),
			process.cwd(),
		);
		const error = "Offset 120 is beyond end of file (96 lines total)";
		component.updateResult({ content: [{ type: "text", text: error }], details: undefined, isError: true }, false);

		const rendered = component.render(120).join("\n");
		expect(stripAnsi(rendered)).toContain(error);
		expect(rendered).toContain(theme.fg("toolOutput", error));
	});

	test("expands a collapsed tool result when clicked", () => {
		const component = new ToolExecutionComponent(
			"read",
			"tool-click-expand",
			{ path: "notes.txt" },
			{},
			createReadToolDefinition(process.cwd()),
			createFakeTui(),
			process.cwd(),
		);
		component.updateResult(
			{ content: [{ type: "text", text: "hidden content" }], details: undefined, isError: false },
			false,
		);
		const width = 120;
		const lines = component.render(width);
		const resultRow = lines.findIndex((line) => stripAnsi(line).includes("notes.txt"));
		expect(resultRow).toBeGreaterThanOrEqual(0);
		const event: TuiMouseEvent = {
			type: "click",
			button: "left",
			x: 2,
			y: resultRow,
			screenX: 2,
			screenY: resultRow,
			width,
			height: lines.length,
			shift: false,
			alt: false,
			ctrl: false,
			clickCount: 1,
		};
		expect(component.handleMouse(event)?.handled).toBe(true);
		expect(stripAnsi(component.render(width).join("\n"))).toContain("hidden content");
	});

	test("collapses ordinary read results until expanded", () => {
		const component = new ToolExecutionComponent(
			"read",
			"tool-ordinary-read-collapsed",
			{ path: "notes.txt" },
			{},
			createReadToolDefinition(process.cwd()),
			createFakeTui(),
			process.cwd(),
		);
		component.updateResult(
			{ content: [{ type: "text", text: "hidden content" }], details: undefined, isError: false },
			false,
		);

		const collapsed = stripAnsi(component.render(120).join("\n"));
		expect(collapsed).toContain("read");
		expect(collapsed).toContain("notes.txt");
		expect(collapsed).not.toContain("hidden content");

		component.setExpanded(true);
		const expanded = stripAnsi(component.render(120).join("\n"));
		expect(expanded).toContain("hidden content");
	});

	for (const scenario of [
		{
			title: "SKILL.md",
			path: join(process.cwd(), "attio", "SKILL.md"),
			content: "---\nname: attio\ndescription: CRM helper\n---\n\n# Hidden skill instructions",
			compact: "[skill] attio",
			hidden: "Hidden skill instructions",
			absent: "read skill attio",
		},
		{
			title: "AGENTS.md",
			path: join(process.cwd(), ".pi", "AGENTS.md"),
			content: "Hidden resource instructions",
			compact: "read resource .pi/AGENTS.md",
			hidden: "Hidden resource instructions",
			absent: undefined,
		},
		{
			title: "AGENTS.override.md",
			path: join(process.cwd(), ".pi", "AGENTS.override.md"),
			content: "Hidden override instructions",
			compact: "read resource .pi/AGENTS.override.md",
			hidden: "Hidden override instructions",
			absent: undefined,
		},
		{
			title: "outside AGENTS.md",
			path: resolve(process.cwd(), "..", "AGENTS.md"),
			content: "Hidden outside resource instructions",
			compact: `read resource ${resolve(process.cwd(), "..", "AGENTS.md").replace(/\\/g, "/")}`,
			hidden: "Hidden outside resource instructions",
			absent: undefined,
		},
		{
			title: "Pi documentation",
			path: getReadmePath(),
			content: "Hidden docs content",
			compact: "read docs README.md",
			hidden: "Hidden docs content",
			absent: undefined,
		},
	] as const) {
		test(`renders ${scenario.title} read results compactly until expanded`, () => {
			const component = new ToolExecutionComponent(
				"read",
				`tool-compact-${scenario.title}`,
				{ path: scenario.path },
				{},
				createReadToolDefinition(process.cwd()),
				createFakeTui(),
				process.cwd(),
			);
			component.updateResult(
				{ content: [{ type: "text", text: scenario.content }], details: undefined, isError: false },
				false,
			);

			const collapsed = stripAnsi(component.render(120).join("\n"));
			expect(collapsed).toContain(scenario.compact);
			expect(collapsed).not.toContain(scenario.hidden);
			if (scenario.absent) {
				expect(collapsed).not.toContain(scenario.absent);
			}

			component.setExpanded(true);
			const expanded = stripAnsi(component.render(120).join("\n"));
			expect(expanded).toContain(scenario.hidden);
		});
	}

	test("only reads inside the current package get compact documentation labels", () => {
		const cwd = process.cwd();
		const root = join(cwd, "fixture-pi");
		const render = (path: string) => {
			const row = new ToolExecutionComponent(
				"read",
				"doc-read",
				{ path },
				{},
				createReadToolDefinition(cwd),
				createFakeTui(),
				cwd,
			);
			return stripAnsi(row.render(120).join("\n"));
		};
		vi.stubEnv("PI_PACKAGE_DIR", root);
		try {
			for (const [path, label] of [
				[join(root, "docs", "AGENTS.md"), "read docs docs/AGENTS.md"],
				[join(root, "examples", "sub", "hello.ts"), "read docs examples/sub/hello.ts"],
				[join(root, "docs", "skill", "SKILL.md"), "[skill] skill"],
			] as const) {
				expect(render(path)).toContain(label);
			}
			for (const parts of [
				["src", "README.md"],
				["mydocs", "guide.md"],
				["..", "other", "docs", "guide.md"],
			]) {
				expect(render(join(root, ...parts))).not.toContain("read docs ");
			}
			vi.stubEnv("PI_PACKAGE_DIR", join(cwd, "other"));
			expect(render(join(root, "docs", "guide.md"))).not.toContain("read docs ");
			expect(render(join(cwd, "other", "docs", "guide.md"))).toContain("read docs docs/guide.md");
		} finally {
			vi.unstubAllEnvs();
		}
	});

	test("renderer maps keep their own shell renderers and preserve explicit tool overrides", () => {
		const first = createAllToolRenderers();
		const second = createAllToolRenderers();
		expect(first).not.toBe(second);
		for (const name of ["bash", "powershell"] as const) {
			expect(first[name].renderCall).not.toBe(second[name].renderCall);
			expect(first[name].renderResult).not.toBe(second[name].renderResult);
		}
		const override = { renderCall: vi.fn() };
		expect(withBuiltInRenderers("read", override)).toEqual({ ...override, renderResult: first.read.renderResult });
		expect(withBuiltInRenderers("extension-tool", override)).toBe(override);
	});

	for (const scenario of [
		{ title: "SKILL.md", path: join(process.cwd(), "attio", "SKILL.md"), compact: "[skill] attio:120-329" },
		{ title: "Pi documentation", path: getReadmePath(), compact: "read docs README.md:120-329" },
	] as const) {
		test(`shows the read line range in compact ${scenario.title} reads before the expand hint`, () => {
			const component = new ToolExecutionComponent(
				"read",
				`tool-compact-range-${scenario.title}`,
				{ path: scenario.path, offset: 120, limit: 210 },
				{},
				createReadToolDefinition(process.cwd()),
				createFakeTui(),
				process.cwd(),
			);

			const collapsed = stripAnsi(component.render(120).join("\n"));
			expect(collapsed).toContain(scenario.compact);
			expect(collapsed.indexOf(":120-329")).toBeLessThan(collapsed.indexOf("to expand"));
		});
	}
});
