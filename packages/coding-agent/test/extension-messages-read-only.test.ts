/**
 * Extensions that declare messages read-only (docs/extensions.md#read-only-messages): the declaration in package.json
 * and through pi.registerCapabilities(), the request cache, `context` handlers without a copy, and the
 * PI_CHECK_MESSAGES=1 check.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
	Api,
	AssistantMessageEventStream,
	Model,
	SimpleStreamOptions,
	TextContent,
	TranscriptContext,
	UserMessage,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stream as streamCompletions } from "../../ai/src/api/openai-completions.ts";
import { requestCacheStats } from "../../ai/src/utils/request-cache.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { createEventBus } from "../src/core/event-bus.ts";
import {
	createExtensionRuntime,
	loadExtensionFromFactory,
	loadExtensions,
	loadExtensionsCached,
} from "../src/core/extensions/loader.ts";
import { ExtensionRunner } from "../src/core/extensions/runner.ts";
import type { Extension, ExtensionAPI, ExtensionFactory, ExtensionRuntime } from "../src/core/extensions/types.ts";
import type { ModelRegistry } from "../src/core/model-registry.ts";
import { readPiManifest } from "../src/core/pi-manifest.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createInMemoryModelRegistry, createModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";

let tempDir: string;
let sessionManager: SessionManager;
let modelRegistry: ModelRegistry;

beforeEach(async () => {
	tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-readonly-test-"));
	sessionManager = SessionManager.inMemory();
	modelRegistry = await createInMemoryModelRegistry(AuthStorage.inMemory());
});

afterEach(() => {
	fs.rmSync(tempDir, { recursive: true, force: true });
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

/** Writes a package at `dir`: package.json with `pi` (plus files), and `files`. */
function writePackage(dir: string, pi: Record<string, unknown> | undefined, files: Record<string, string>): void {
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: path.basename(dir), pi }));
	for (const [name, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
		fs.writeFileSync(path.join(dir, name), text);
	}
}

const EMPTY_EXTENSION = "export default function (pi) {}\n";

async function loadInline(
	runtime: ExtensionRuntime,
	factories: Array<[string, ExtensionFactory]>,
): Promise<Extension[]> {
	const extensions: Extension[] = [];
	for (const [extensionPath, factory] of factories) {
		extensions.push(await loadExtensionFromFactory(factory, tempDir, createEventBus(), runtime, extensionPath));
	}
	return extensions;
}

function declared(register: (pi: ExtensionAPI) => void): ExtensionFactory {
	return (pi) => {
		pi.registerCapabilities({ messagesReadOnly: true });
		register(pi);
	};
}

function undeclared(register: (pi: ExtensionAPI) => void): ExtensionFactory {
	return (pi) => {
		register(pi);
	};
}

function user(text: string): AgentMessage {
	return { role: "user", content: [{ type: "text", text }], timestamp: 1 };
}

/** The text blocks of a message made by user(). */
function texts(message: AgentMessage): TextContent[] {
	return (message as UserMessage).content as TextContent[];
}

function conversation(): AgentMessage[] {
	return [user("first"), user("second")];
}

describe("pi.messages in package.json", () => {
	it("reads read-only, nothing, and reports any other value", () => {
		const file = path.join(tempDir, "package.json");
		fs.writeFileSync(file, JSON.stringify({ pi: { messages: "read-only" } }));
		expect(readPiManifest(file)?.messages).toEqual({ kind: "read-only" });
		fs.writeFileSync(file, JSON.stringify({ pi: { extensions: ["./index.ts"] } }));
		expect(readPiManifest(file)?.messages).toBeUndefined();
		fs.writeFileSync(file, JSON.stringify({ pi: { messages: "readonly" } }));
		expect(readPiManifest(file)?.messages).toEqual({ kind: "invalid", value: '"readonly"' });
		fs.writeFileSync(file, JSON.stringify({ pi: { messages: true } }));
		expect(readPiManifest(file)?.messages).toEqual({ kind: "invalid", value: "true" });
	});

	it("declares every extension of the package", async () => {
		const pkg = path.join(tempDir, "declared");
		writePackage(
			pkg,
			{ extensions: ["./dist/a.js", "./dist/b.js"], messages: "read-only" },
			{
				"dist/a.js": EMPTY_EXTENSION,
				"dist/b.js": EMPTY_EXTENSION,
			},
		);
		const result = await loadExtensions([path.join(pkg, "dist/a.js"), path.join(pkg, "dist/b.js")], tempDir);
		expect(result.errors).toEqual([]);
		expect(result.warnings).toEqual([]);
		expect(result.extensions.map((ext) => ext.messagesReadOnly)).toEqual([true, true]);
	});

	it("declares nothing without the field", async () => {
		const pkg = path.join(tempDir, "plain");
		writePackage(pkg, { extensions: ["./index.js"] }, { "index.js": EMPTY_EXTENSION });
		const result = await loadExtensions([path.join(pkg, "index.js")], tempDir);
		expect(result.warnings).toEqual([]);
		expect(result.extensions[0].messagesReadOnly).toBe(false);
	});

	it("treats a wrong value as no declaration and reports it", async () => {
		const pkg = path.join(tempDir, "wrong");
		writePackage(pkg, { messages: "readonly" }, { "index.js": EMPTY_EXTENSION });
		const result = await loadExtensions([path.join(pkg, "index.js")], tempDir);
		expect(result.extensions[0].messagesReadOnly).toBe(false);
		expect(result.warnings).toHaveLength(1);
		expect(result.warnings?.[0].warning).toContain(path.join(pkg, "package.json"));
		expect(result.warnings?.[0].warning).toContain('"pi.messages" is "readonly"');
	});

	it("goes with the module it was loaded with, in a process whose projects load a package before and after an update", async () => {
		const pkg = path.join(tempDir, "updated");
		const load = async (project: string) => {
			const cwd = path.join(tempDir, project);
			fs.mkdirSync(cwd, { recursive: true });
			const { extensions } = await loadExtensionsCached([path.join(pkg, "index.ts")], cwd);
			return { version: [...extensions[0].flags.keys()], readOnly: extensions[0].messagesReadOnly };
		};
		const version = (name: string) => `export default (pi) => pi.registerFlag("${name}", { type: "boolean" });\n`;
		writePackage(pkg, { messages: "read-only" }, { "index.ts": version("old") });
		expect(await load("a")).toEqual({ version: ["old"], readOnly: true });
		writePackage(pkg, {}, { "index.ts": version("new") });
		expect(await load("b")).toEqual({ version: ["new"], readOnly: false });
		expect(await load("a")).toEqual({ version: ["old"], readOnly: true });
	});

	it("reports a wrong value of a package whose extension does not load", async () => {
		const pkg = path.join(tempDir, "wrong-and-broken");
		writePackage(pkg, { messages: "readonly" }, { "none.js": "export default 1;\n", "throws.js": "throw 1;\n" });
		const result = await loadExtensions([path.join(pkg, "none.js"), path.join(pkg, "throws.js")], tempDir);
		expect(result.errors).toHaveLength(2);
		expect(result.warnings).toHaveLength(2);
	});

	it("reads the nearest package.json above the entry file", async () => {
		const pkg = path.join(tempDir, "nested");
		writePackage(
			pkg,
			{ extensions: ["./dist/index.js"], messages: "read-only" },
			{ "dist/index.js": EMPTY_EXTENSION },
		);
		fs.writeFileSync(path.join(pkg, "dist/package.json"), JSON.stringify({ type: "module" }));
		const result = await loadExtensions([path.join(pkg, "dist/index.js")], tempDir);
		expect(result.extensions[0].messagesReadOnly).toBe(false);
	});
});

describe("pi.registerCapabilities", () => {
	it("declares an extension without a package.json", async () => {
		const runtime = createExtensionRuntime();
		const [ext] = await loadInline(runtime, [["<inline:1>", declared(() => {})]]);
		expect(ext.messagesReadOnly).toBe(true);
	});

	it("withdraws the declaration of the package.json", async () => {
		const pkg = path.join(tempDir, "withdrawn");
		writePackage(
			pkg,
			{ extensions: ["./a.js", "./b.js"], messages: "read-only" },
			{
				"a.js": "export default function (pi) { pi.registerCapabilities({ messagesReadOnly: false }); }\n",
				"b.js": EMPTY_EXTENSION,
			},
		);
		const result = await loadExtensions([path.join(pkg, "a.js"), path.join(pkg, "b.js")], tempDir);
		expect(result.extensions.map((ext) => ext.messagesReadOnly)).toEqual([false, true]);
	});

	it("is only valid while the factory runs", async () => {
		let api: ExtensionAPI | undefined;
		const runtime = createExtensionRuntime();
		const [ext] = await loadInline(runtime, [
			[
				"<inline:1>",
				(pi) => {
					api = pi;
				},
			],
		]);
		expect(() => api?.registerCapabilities({ messagesReadOnly: true })).toThrow(/after its factory returned/);
		expect(ext.messagesReadOnly).toBe(false);
	});

	it("reports unknown capabilities and rejects a value that is not a boolean", async () => {
		const pkg = path.join(tempDir, "capabilities");
		writePackage(pkg, undefined, {
			"unknown.js":
				"export default function (pi) { pi.registerCapabilities({ messagesReadOnly: true, colours: 3 }); }\n",
			"wrong.js": 'export default function (pi) { pi.registerCapabilities({ messagesReadOnly: "yes" }); }\n',
		});
		const result = await loadExtensions([path.join(pkg, "unknown.js"), path.join(pkg, "wrong.js")], tempDir);
		expect(result.extensions).toHaveLength(1);
		expect(result.extensions[0].messagesReadOnly).toBe(true);
		expect(result.warnings?.map((warning) => warning.warning)).toEqual([
			'registerCapabilities(): unknown capability "colours", ignored',
		]);
		expect(result.errors[0].error).toContain("messagesReadOnly must be true or false");
	});
});

describe("ExtensionRunner.messagesImmutable", () => {
	async function immutableWith(factories: Array<[string, ExtensionFactory]>): Promise<boolean> {
		const runtime = createExtensionRuntime();
		const extensions = await loadInline(runtime, factories);
		return new ExtensionRunner(extensions, runtime, tempDir, sessionManager, modelRegistry).messagesImmutable();
	}

	it("is true with built-in and declared extensions only, false with one undeclared", async () => {
		expect(await immutableWith([])).toBe(true);
		expect(await immutableWith([["builtin:usage", () => {}]])).toBe(true);
		expect(
			await immutableWith([
				["builtin:usage", () => {}],
				["<inline:1>", declared(() => {})],
			]),
		).toBe(true);
		expect(
			await immutableWith([
				["builtin:usage", () => {}],
				["<inline:1>", declared(() => {})],
				["<inline:2>", () => {}],
			]),
		).toBe(false);
	});
});

describe("ExtensionRunner.emitContext", () => {
	async function runnerWith(factories: Array<[string, ExtensionFactory]>): Promise<ExtensionRunner> {
		const runtime = createExtensionRuntime();
		const extensions = await loadInline(runtime, factories);
		return new ExtensionRunner(extensions, runtime, tempDir, sessionManager, modelRegistry);
	}

	it("hands declared handlers the message objects in a fresh array, without a copy", async () => {
		const messages = conversation();
		const seen: AgentMessage[][] = [];
		const clone = vi.spyOn(globalThis, "structuredClone");
		const appended = user("note");
		const runner = await runnerWith([
			[
				"<inline:1>",
				declared((pi) =>
					pi.on("context", (event) => {
						seen.push(event.messages);
						return { messages: [...event.messages, appended] };
					}),
				),
			],
		]);
		const result = await runner.emitContext(messages);
		expect(clone).not.toHaveBeenCalled();
		expect(seen[0]).not.toBe(messages);
		expect(seen[0][0]).toBe(messages[0]);
		expect(seen[0][1]).toBe(messages[1]);
		expect(result).toEqual([messages[0], messages[1], appended]);
		expect(result[0]).toBe(messages[0]);
	});

	it("hands undeclared handlers copies, so edits in place do not reach the transcript", async () => {
		const messages = conversation();
		const runner = await runnerWith([
			[
				"<inline:1>",
				undeclared((pi) =>
					pi.on("context", (event) => {
						expect(event.messages[0]).not.toBe(messages[0]);
						expect(event.messages[0]).toEqual(messages[0]);
						texts(event.messages[0])[0].text = "edited";
					}),
				),
			],
		]);
		await runner.emitContext(messages);
		expect(texts(messages[0])[0].text).toBe("first");
	});

	it("keeps the order of mixed handlers and copies right before the first undeclared one", async () => {
		const messages = conversation();
		const calls: string[] = [];
		const clone = vi.spyOn(globalThis, "structuredClone");
		const fromA = user("from a");
		const runner = await runnerWith([
			[
				"<inline:a>",
				declared((pi) =>
					pi.on("context", (event) => {
						calls.push("a");
						expect(event.messages[0]).toBe(messages[0]);
						expect(clone).not.toHaveBeenCalled();
						return { messages: [...event.messages, fromA] };
					}),
				),
			],
			[
				"<inline:b>",
				undeclared((pi) =>
					pi.on("context", (event) => {
						calls.push("b");
						expect(clone).toHaveBeenCalledTimes(1);
						// A's list, copied: A's message too.
						expect(event.messages).toHaveLength(3);
						expect(event.messages[0]).not.toBe(messages[0]);
						expect(event.messages[2]).not.toBe(fromA);
						expect(event.messages[2]).toEqual(fromA);
						texts(event.messages[2])[0].text = "b edited";
					}),
				),
			],
			[
				"<inline:c>",
				declared((pi) =>
					pi.on("context", (event) => {
						calls.push("c");
						// After an undeclared handler, every handler sees the copies.
						expect(event.messages[0]).not.toBe(messages[0]);
						expect(event.messages[0]).toEqual(messages[0]);
					}),
				),
			],
		]);
		const result = await runner.emitContext(messages);
		expect(calls).toEqual(["a", "b", "c"]);
		expect(clone).toHaveBeenCalledTimes(1);
		expect(texts(fromA)[0].text).toBe("from a");
		expect(texts(result[2])[0].text).toBe("b edited");
	});

	it("copies before the first handler when an undeclared extension comes first", async () => {
		const messages = conversation();
		const firsts: AgentMessage[] = [];
		const runner = await runnerWith([
			["<inline:a>", undeclared((pi) => pi.on("context", (event) => void firsts.push(event.messages[0])))],
			["<inline:b>", declared((pi) => pi.on("context", (event) => void firsts.push(event.messages[0])))],
		]);
		await runner.emitContext(messages);
		expect(firsts[0]).not.toBe(messages[0]);
		expect(firsts[1]).not.toBe(messages[0]);
	});

	it("honours a list edited in place and hands context_with_system the full transcript", async () => {
		const system: AgentMessage = { role: "system", content: "prompt", timestamp: 1 } as unknown as AgentMessage;
		const messages = [system, ...conversation()];
		const runner = await runnerWith([
			[
				"<inline:1>",
				declared((pi) => {
					pi.on("context", (event) => {
						event.messages.splice(0, 1);
					});
					pi.on("context_with_system", (event) => {
						expect(event.messages[0].role).toBe("system");
						expect(event.messages[1]).toBe(messages[2]);
					});
				}),
			],
		]);
		const result = await runner.emitContext(messages);
		expect(result.map((message) => message.role)).toEqual(["system", "user"]);
		expect(result[1]).toBe(messages[2]);
		expect(messages).toHaveLength(3);
	});

	it("takes messages: null as no new list", async () => {
		const messages = conversation();
		const noList = { messages: null } as unknown as { messages: AgentMessage[] };
		const runner = await runnerWith([
			[
				"<inline:1>",
				declared((pi) => {
					pi.on("context", (event) => {
						event.messages.splice(0, 1);
						return noList;
					});
					pi.on("context_with_system", () => noList);
				}),
			],
		]);
		expect(await runner.emitContext(messages)).toEqual(messages.slice(1));
	});
});

describe("PI_CHECK_MESSAGES=1", () => {
	async function checkedRunner(
		factories: Array<[string, ExtensionFactory]>,
	): Promise<{ runner: ExtensionRunner; extensions: Extension[]; errors: string[] }> {
		vi.stubEnv("PI_CHECK_MESSAGES", "1");
		const runtime = createExtensionRuntime();
		const extensions = await loadInline(runtime, factories);
		const runner = new ExtensionRunner(extensions, runtime, tempDir, sessionManager, modelRegistry);
		const errors: string[] = [];
		runner.onError((error) => {
			if (error.event === "messages_read_only") errors.push(`${error.extensionPath}: ${error.error}`);
		});
		return { runner, extensions, errors };
	}

	it("costs nothing when unset", () => {
		expect(createExtensionRuntime().messageCheck).toBeUndefined();
	});

	it("names a declared extension that changes a message in a handler, and treats it as undeclared", async () => {
		const messages = conversation();
		const { runner, extensions, errors } = await checkedRunner([
			[
				"<inline:bad>",
				declared((pi) =>
					pi.on("context", (event) => {
						texts(event.messages[1])[0].text += "!";
					}),
				),
			],
		]);
		await runner.emitContext(messages);
		expect(errors).toHaveLength(1);
		expect(errors[0]).toMatch(/^<inline:bad>: changed message 1 \(user\) of the conversation in its context handler/);
		expect(extensions[0].messagesReadOnly).toBe(false);
		expect(runner.messagesImmutable()).toBe(false);
		// From now on it gets copies, and nothing more is reported.
		await runner.emitContext(messages);
		expect(errors).toHaveLength(1);
		expect(texts(messages[1])[0].text).toBe("second!");
	});

	it("names a declared extension that changes a message in a tool_call handler", async () => {
		const messages = conversation();
		let kept: AgentMessage | undefined;
		const { runner, errors } = await checkedRunner([
			[
				"<inline:bad>",
				declared((pi) => {
					pi.on("context", (event) => {
						kept = event.messages[1];
					});
					pi.on("tool_call", () => {
						texts(kept!)[0].text += "!";
					});
				}),
			],
			["<inline:good>", declared((pi) => pi.on("tool_call", () => {}))],
		]);
		await runner.emitContext(messages);
		await runner.emitToolCall({ type: "tool_call", toolCallId: "1", toolName: "read", input: { path: "a" } });
		expect(errors).toHaveLength(1);
		expect(errors[0]).toMatch(
			/^<inline:bad>: changed message 1 \(user\) of the conversation in its tool_call handler/,
		);
	});

	it("finds a change made outside the handlers before the next request", async () => {
		const messages = conversation();
		let kept: AgentMessage | undefined;
		const { runner, errors } = await checkedRunner([
			["builtin:usage", () => {}],
			[
				"<inline:late>",
				declared((pi) =>
					pi.on("context", (event) => {
						kept = event.messages[0];
					}),
				),
			],
		]);
		await runner.emitContext(messages);
		(kept as { timestamp: number }).timestamp = 2;
		await runner.emitContext(messages);
		expect(errors).toHaveLength(1);
		expect(errors[0]).toMatch(
			/^<inline:late>: changed message 0 \(user\) of the conversation outside its event handlers/,
		);
	});

	it("does not blame a declared extension while an undeclared one may have made the change", async () => {
		const messages = conversation();
		const { runner, errors } = await checkedRunner([
			["<inline:declared>", declared((pi) => pi.on("context", () => {}))],
			["<inline:undeclared>", () => {}],
		]);
		await runner.emitContext(messages);
		(messages[0] as { timestamp: number }).timestamp = 2;
		await runner.emitContext(messages);
		expect(errors).toEqual([]);
	});

	it("passes a well-behaved extension that reads messages in events", async () => {
		const messages = conversation();
		const { runner, errors } = await checkedRunner([
			[
				"<inline:good>",
				declared((pi) => {
					pi.on("context", (event) => ({ messages: [...event.messages, user(`${event.messages.length}`)] }));
					pi.on("agent_end", (event) => void event.messages.map((message) => message.role));
				}),
			],
		]);
		for (let i = 0; i < 3; i++) {
			await runner.emitContext(messages);
			await runner.emit({ type: "agent_end", messages });
			messages.push(user(`more ${i}`));
		}
		expect(errors).toEqual([]);
	});
});

describe("request bodies with a read-only extension", () => {
	/** A random conversation's replies: text, or calls of the extension's `probe` tool. */
	function reply(request: number, seed: number): string {
		let state = (seed * 7919 + request * 104729) >>> 0;
		const next = () => {
			state = (Math.imul(state ^ (state >>> 15), 2246822507) + 0x6d2b79f5) >>> 0;
			return state / 4294967296;
		};
		const chunk = (delta: Record<string, unknown>, finish: string | null) =>
			`data: ${JSON.stringify({ id: `c${request}`, object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
		const usage = `data: ${JSON.stringify({ id: `c${request}`, object: "chat.completion.chunk", created: 0, model: "m", choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })}\n\n`;
		const calls = next() < 0.6 ? 1 + Math.floor(next() * 3) : 0;
		if (calls === 0) {
			const text = `answer ${request} ${"é ".repeat(Math.floor(next() * 20))}`;
			return `${chunk({ role: "assistant", content: text }, null)}${chunk({}, "stop")}${usage}data: [DONE]\n\n`;
		}
		const toolCalls = Array.from({ length: calls }, (_, index) => ({
			index,
			id: `call_${request}_${index}`,
			type: "function",
			function: { name: "probe", arguments: JSON.stringify({ n: Math.floor(next() * 1000) }) },
		}));
		return `${chunk({ role: "assistant", content: next() < 0.5 ? "checking" : null, tool_calls: toolCalls }, null)}${chunk({}, "tool_calls")}${usage}data: [DONE]\n\n`;
	}

	async function runSession(seed: number, declare: boolean): Promise<{ bodies: string[]; reused: number }> {
		const cwd = path.join(tempDir, "project");
		const agentDir = path.join(tempDir, "agent");
		fs.mkdirSync(cwd, { recursive: true });
		fs.mkdirSync(agentDir, { recursive: true });
		const bodies: string[] = [];
		let requests = 0;
		const fetch = async (_url: unknown, init?: RequestInit) => {
			const body = init?.body;
			bodies.push(body instanceof Blob ? await body.text() : String(body));
			return new Response(reply(requests++, seed), {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		};
		const model: Model<Api> = {
			id: "m",
			name: "m",
			api: "openai-completions",
			provider: "readonly-capture",
			baseUrl: "https://capture.invalid/v1",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 1000,
		};
		const extension: ExtensionFactory = (pi) => {
			if (declare) pi.registerCapabilities({ messagesReadOnly: true });
			let notes = 0;
			pi.registerTool({
				name: "probe",
				label: "probe",
				description: "Probe",
				parameters: Type.Object({ n: Type.Optional(Type.Number()) }),
				execute: async (_id, params) => ({
					content: [{ type: "text", text: `probe ${params.n} ${"x".repeat((params.n ?? 0) % 200)}` }],
					details: { n: params.n },
				}),
			});
			// Reads what it is handed and adds a message, as a todo list's reminder does.
			pi.on("context", (event) => ({
				messages: [
					...event.messages,
					{
						role: "user",
						content: [{ type: "text", text: `note ${notes++} of ${event.messages.length}` }],
						timestamp: 0,
					},
				],
			}));
			pi.on("message_end", (event) => void event.message.role);
			pi.on("turn_end", (event) => void event.toolResults.length);
		};
		const settingsManager = SettingsManager.inMemory({ cacheWarming: "off" });
		const resourceLoader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager,
			extensionFactories: [extension],
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
		});
		await resourceLoader.reload();
		const authStorage = AuthStorage.inMemory();
		await authStorage.modify(model.provider, async () => ({ type: "api_key", key: "k" }));
		const registry = await createModelRegistry(authStorage);
		registry.registerProvider(model.provider, {
			api: model.api,
			streamSimple: (
				m: Model<Api>,
				context: TranscriptContext,
				options?: SimpleStreamOptions,
			): AssistantMessageEventStream =>
				streamCompletions(m as Model<"openai-completions">, context, { ...options, fetch }),
		});
		const { session } = await createAgentSession({
			cwd,
			agentDir,
			model,
			modelRuntime: getModelRuntime(registry),
			settingsManager,
			sessionManager: SessionManager.inMemory(cwd),
			resourceLoader,
		});
		// Messages the request cache did not convert again: units it handed out, and messages a request skipped by continuing
		// from the previous request's checkpoint.
		const reusedSoFar = () => {
			const stats = requestCacheStats();
			return stats.units + stats.skipped;
		};
		const before = reusedSoFar();
		try {
			for (let prompt = 0; prompt < 8; prompt++) {
				await session.prompt(`prompt ${prompt} ${"ü".repeat(prompt * 3)}`);
			}
		} finally {
			session.dispose();
			registry.unregisterProvider(model.provider);
		}
		const sessionId = session.sessionManager.getSessionId();
		return {
			bodies: bodies.map((body) => body.split(sessionId).join("<session>")),
			reused: reusedSoFar() - before,
		};
	}

	it("are byte-identical with and without the declaration, and the declaration lets the cache reuse messages", async () => {
		for (const seed of [1, 2, 3, 4, 5]) {
			const undeclared = await runSession(seed, false);
			fs.rmSync(path.join(tempDir, "agent"), { recursive: true, force: true });
			const declaredRun = await runSession(seed, true);
			fs.rmSync(path.join(tempDir, "agent"), { recursive: true, force: true });
			expect(declaredRun.bodies.length).toBeGreaterThan(8);
			expect(declaredRun.bodies).toEqual(undeclared.bodies);
			expect(undeclared.reused).toBe(0);
			expect(declaredRun.reused).toBeGreaterThan(declaredRun.bodies.length);
		}
	});
});
