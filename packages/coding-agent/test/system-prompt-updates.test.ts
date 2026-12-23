import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemMessage,
	getCurrentSystemPrompt,
	getSystemMessageText,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { getModel } from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { describe, expect, test } from "vitest";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import {
	buildSystemPromptSections,
	buildSystemPromptState,
	diffSystemPromptSections,
} from "../src/core/system-prompt.ts";
import type { ExtensionFactory } from "../src/index.ts";
import { createHarness } from "./suite/harness.ts";

describe("system prompt updates", () => {
	test("declares the prompt and tools once and reuses them across resume", async () => {
		const harness = await createHarness();
		try {
			harness.setResponses([fauxAssistantMessage("first"), fauxAssistantMessage("second")]);
			await harness.session.prompt("one");
			await harness.session.prompt("two");
			const systemEntries = harness.sessionManager
				.getEntries()
				.filter((entry) => entry.type === "message" && entry.message.role === "system");
			expect(systemEntries).toHaveLength(1);
			expect(harness.session.messages.map((message) => message.role)).toEqual([
				"system",
				"user",
				"assistant",
				"user",
				"assistant",
			]);
			const head = harness.session.messages[0];
			if (head?.role !== "system") throw new Error("expected system message");
			expect(head.content).toBe("");
			expect(Object.keys(head.sections ?? {})).toEqual(["preamble", "tools", "rules", "docs", "model", "cwd"]);
			expect(head.toolsAdded?.map((tool) => tool.name)).toEqual(["read", "bash", "edit", "write"]);
			expect(getSystemMessageText(head)).toBe(harness.session.systemPrompt);
		} finally {
			harness.cleanup();
		}
	});

	test("names the request's model and patches only that section after a model switch", async () => {
		const harness = await createHarness({
			models: [
				{ id: "faux-1", name: "One" },
				{ id: "faux-2", name: "Two" },
			],
		});
		try {
			const requests: TranscriptContext[] = [];
			harness.setResponses(
				["first", "second"].map((text) => (providerContext: TranscriptContext) => {
					requests.push(providerContext);
					return fauxAssistantMessage(text);
				}),
			);
			const { provider } = harness.getModel("faux-1")!;
			await harness.session.prompt("one");
			const head = requests[0]?.messages[0];
			if (head?.role !== "system") throw new Error("expected system message");
			expect(head.sections?.model).toBe(
				`<model>\nYou are powered by the model One (id: faux-1, provider: ${provider}).\n</model>`,
			);

			await harness.session.setModel(harness.getModel("faux-2")!);
			expect(harness.session.systemPrompt).toContain("You are powered by the model Two (id: faux-2");
			await harness.session.prompt("two");
			const update = requests[1]?.messages.filter((message) => message.role === "system").at(-1);
			expect(update?.sections).toEqual({
				model: `<model>\nYou are powered by the model Two (id: faux-2, provider: ${provider}).\n</model>`,
			});
			expect(getCurrentSystemPrompt(harness.session.messages)).toBe(harness.session.systemPrompt);
		} finally {
			harness.cleanup();
		}
	});

	test("before_agent_start sees the model of the request after a model switch", async () => {
		const seen: { prompt: string; options: string | undefined; ctx: string }[] = [];
		const extension: ExtensionFactory = (pi) => {
			pi.on("before_agent_start", (event, ctx) => {
				seen.push({
					prompt: event.systemPrompt,
					options: event.systemPromptOptions.model?.id,
					ctx: ctx.getSystemPrompt(),
				});
				// Extensions that extend the prompt send the text they were given.
				return { systemPrompt: `${event.systemPrompt}\nextended` };
			});
		};
		const harness = await createHarness({
			models: [
				{ id: "faux-1", name: "One" },
				{ id: "faux-2", name: "Two" },
			],
			extensionFactories: [extension],
		});
		try {
			const requests: TranscriptContext[] = [];
			harness.setResponses([
				(providerContext: TranscriptContext) => {
					requests.push(providerContext);
					return fauxAssistantMessage("ok");
				},
			]);
			await harness.session.setModel(harness.getModel("faux-2")!);
			await harness.session.prompt("which model?");
			const named = "You are powered by the model Two (id: faux-2";
			expect(seen[0]?.prompt).toContain(named);
			expect(seen[0]?.options).toBe("faux-2");
			expect(seen[0]?.ctx).toContain(named);
			const head = requests[0]?.messages[0];
			if (head?.role !== "system") throw new Error("expected system message");
			expect(head.content).toContain(named);
			expect(head.content).not.toContain("model One");
		} finally {
			harness.cleanup();
		}
	});

	// #11495
	test("does not patch the prompt when the active tools are only reordered", async () => {
		const harness = await createHarness();
		try {
			harness.setResponses([fauxAssistantMessage("first"), fauxAssistantMessage("second")]);
			await harness.session.prompt("one");
			const before = harness.session.getActiveToolNames();
			harness.session.setActiveToolsByName([...before].reverse());
			expect(harness.session.getActiveToolNames()).toEqual(before);
			await harness.session.prompt("two");
			const systemMessages = harness.session.messages.filter((message) => message.role === "system");
			expect(systemMessages).toHaveLength(1);
		} finally {
			harness.cleanup();
		}
	});

	// #12547: a tool that registers late (after an await in session_start, or an MCP server) was appended to the active
	// order on resume or reload. The prompt's <tools> section then changed order, a new system message was recorded and
	// the next request missed the prompt cache.
	test("keeps the transcript's tool order when a tool registers late on resume", async () => {
		const tool = (name: string) => ({
			name,
			label: name,
			description: `${name} description`,
			promptSnippet: `${name} prompt snippet`,
			parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text" as const, text: name }], details: {} }),
		});
		const first = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.registerTool(tool("late_tool"));
					pi.registerTool(tool("early_tool"));
				},
			],
			initialActiveToolNames: ["late_tool", "early_tool"],
		});
		try {
			first.setResponses([fauxAssistantMessage("first")]);
			await first.session.prompt("one");
			const declared = getCurrentSystemMessage(first.session.messages)?.toolsAdded?.map((value) => value.name);
			expect(declared).toEqual(["late_tool", "early_tool"]);
		} catch (error) {
			first.cleanup();
			throw error;
		}

		// The resumed session registers early_tool at load and late_tool later.
		let late: Parameters<ExtensionFactory>[0] | undefined;
		const second = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.registerTool(tool("early_tool"));
					late = pi;
				},
			],
			sessionManager: first.sessionManager,
		});
		try {
			// As createAgentSession does on resume, the agent starts from the transcript.
			second.session.agent.state.messages = [...first.session.messages];
			late?.registerTool(tool("late_tool"));
			expect(second.session.getActiveToolNames()).toEqual(["late_tool", "early_tool"]);
			second.setResponses([fauxAssistantMessage("second")]);
			await second.session.prompt("two");
			// The second harness runs in another directory, so only its cwd section may change.
			const updates = second.session.messages.filter((message) => message.role === "system").slice(1);
			expect(updates.map((message) => Object.keys(message.sections ?? {}))).toEqual([["cwd"]]);
			expect(updates.map((message) => [message.toolsAdded, message.toolsRemoved])).toEqual([[undefined, undefined]]);
		} finally {
			second.cleanup();
			first.cleanup();
		}
	});

	test("opens a transcript without a system message and declares the prompt on the first request", async () => {
		const tempDir = mkdtempSync(join(tmpdir(), "pi-system-prompt-migration-"));
		try {
			const sessionManager = SessionManager.inMemory(tempDir);
			sessionManager.appendMessage({ role: "user", content: "existing", timestamp: 1 });
			const created = await createAgentSession({
				cwd: tempDir,
				agentDir: join(tempDir, "agent"),
				model: getModel("anthropic", "claude-sonnet-4-6")!,
				settingsManager: SettingsManager.inMemory(),
				sessionManager,
				noTools: "all",
			});
			try {
				// Nothing is synthesized or persisted until a request needs it.
				expect(created.session.messages.map((message) => message.role)).toEqual(["user"]);
				expect(sessionManager.buildSessionContext().messages.map((message) => message.role)).toEqual(["user"]);
				expect(getCurrentSystemMessage(created.session.messages)).toBeUndefined();
			} finally {
				created.session.dispose();
			}
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	test("diffs sections into a patch", () => {
		const previous = buildSystemPromptSections({ cwd: "/tmp", sections: { plan_mode: "Plan only." } });
		const current = buildSystemPromptSections({ cwd: "/tmp", sections: { plan_mode: "Implementation allowed." } });
		expect(diffSystemPromptSections(previous, current)).toEqual({
			plan_mode: "<plan_mode>\nImplementation allowed.\n</plan_mode>",
		});
		expect(diffSystemPromptSections(previous, previous)).toBeUndefined();
		expect(diffSystemPromptSections(previous, buildSystemPromptSections({ cwd: "/tmp" }))).toEqual({
			plan_mode: null,
		});
	});

	test("keeps the preamble untagged and replaces it like any section", () => {
		const previous = buildSystemPromptSections({ customPrompt: "You are A.", cwd: "/tmp" });
		const current = buildSystemPromptSections({ customPrompt: "You are B.", cwd: "/tmp" });
		expect(previous.preamble).toBe("You are A.");
		expect(diffSystemPromptSections(previous, current)).toEqual({ preamble: "You are B." });

		expect(buildSystemPromptState({ forceSystemPrompt: "Exact prompt.", cwd: "/tmp" })).toEqual({
			content: "Exact prompt.",
		});
		expect(buildSystemPromptState({ cwd: "/tmp" })).toEqual({
			content: "",
			sections: buildSystemPromptSections({ cwd: "/tmp" }),
		});
		expect(() => buildSystemPromptSections({ cwd: "/tmp", sections: { preamble: "x" } })).toThrow(
			"Invalid system prompt section name",
		);
	});

	test("a forced prompt is sent as the leading prompt for the run and never recorded", async () => {
		let turn = 0;
		const extension: ExtensionFactory = (pi) => {
			pi.on("before_agent_start", (event) => {
				if (++turn === 3) event.systemPromptOptions.sections.plan_mode = "Plan only.";
				return turn === 2 || turn === 3 ? { systemPrompt: "Exact prompt." } : undefined;
			});
		};
		const harness = await createHarness({ extensionFactories: [extension] });
		try {
			const requests: TranscriptContext[] = [];
			harness.setResponses(
				["one", "two", "three", "four"].map((text) => (providerContext: TranscriptContext) => {
					requests.push(providerContext);
					return fauxAssistantMessage(text);
				}),
			);
			for (const text of ["one", "two", "three", "four"]) await harness.session.prompt(text);
			const systemMessages = requests.map((request) =>
				request.messages.filter((message) => message.role === "system"),
			);
			// Forced turns collapse to one leading message; the unforced fourth turn passes the
			// recorded head and both plan_mode patches through.
			expect(systemMessages.map((messages) => messages.length)).toEqual([1, 1, 1, 3]);

			const forced = systemMessages[1]?.at(-1);
			expect(forced).toEqual({
				role: "system",
				content: "Exact prompt.",
				toolsAdded: systemMessages[0]?.[0]?.toolsAdded,
				timestamp: systemMessages[0]?.[0]?.timestamp,
			});
			expect(systemMessages[2]?.at(-1)).toEqual(forced);
			expect(getCurrentSystemPrompt(requests[2]!.messages)).toBe("Exact prompt.");
			expect(requests[2]!.messages.map((message) => message.role)).toEqual([
				"system",
				"user",
				"assistant",
				"user",
				"assistant",
				"user",
			]);

			// The transcript only records the structured sections, never the forced text.
			const recorded = harness.session.messages.flatMap((message) =>
				message.role === "system" ? [message.sections] : [],
			);
			expect(recorded).toEqual([
				systemMessages[0]?.[0]?.sections,
				{ plan_mode: "<plan_mode>\nPlan only.\n</plan_mode>" },
				{ plan_mode: null },
			]);
			expect(getCurrentSystemPrompt(harness.session.messages)).toBe(harness.session.systemPrompt);
		} finally {
			harness.cleanup();
		}
	});

	test("setActiveTools emits prompt sections and tool changes before the next request", async () => {
		const extension: ExtensionFactory = (pi) => {
			for (const name of ["first", "second"]) {
				pi.registerTool({
					name,
					label: name,
					description: `${name} description`,
					promptSnippet: `${name} prompt snippet`,
					promptGuidelines: [`Use ${name} carefully.`],
					parameters: Type.Object({}),
					execute: async () => ({ content: [{ type: "text", text: name }], details: {} }),
				});
			}
		};
		const harness = await createHarness({ extensionFactories: [extension], initialActiveToolNames: ["first"] });
		try {
			// Faux response callbacks swallow thrown assertions, so capture and assert afterwards.
			const requests: TranscriptContext[] = [];
			harness.setResponses([
				(providerContext) => {
					requests.push(providerContext);
					return fauxAssistantMessage("first");
				},
				(providerContext) => {
					requests.push(providerContext);
					return fauxAssistantMessage([fauxToolCall("first", {})], { stopReason: "toolUse" });
				},
				(providerContext) => {
					requests.push(providerContext);
					return fauxAssistantMessage("second");
				},
			]);
			await harness.session.prompt("first");
			harness.session.setActiveToolsByName(["second"]);
			await harness.session.prompt("second");
			expect(requests).toHaveLength(3);

			expect(Object.keys(requests[0] ?? {})).toEqual(["messages"]);
			const initial = requests[0]?.messages[0];
			if (initial?.role !== "system") throw new Error("expected initial system message");
			expect(initial.toolsAdded?.map((value) => value.name)).toEqual(["first", "second"]);
			expect(initial.sections?.tools).toContain("first prompt snippet");

			const update = requests[1]?.messages.filter((message) => message.role === "system").at(-1);
			expect(update).toEqual({
				role: "system",
				content: "",
				sections: { tools: expect.stringContaining("second prompt snippet"), rules: expect.any(String) },
				toolsRemoved: [{ name: "first" }],
				timestamp: expect.any(Number),
			});
			expect(update?.sections?.tools).not.toContain("first prompt snippet");
			expect(update?.sections?.rules).not.toContain("Use first carefully.");

			const result = requests[2]?.messages.filter((message) => message.role === "toolResult").at(-1);
			expect(result).toMatchObject({ role: "toolResult", toolName: "first", isError: true });

			const current = getCurrentSystemMessage(harness.session.messages);
			expect(current?.toolsAdded?.map((value) => value.name)).toEqual(["second"]);
			expect(getSystemMessageText(current!)).toBe(harness.session.systemPrompt);
		} finally {
			harness.cleanup();
		}
	});

	test("setActiveTools in before_agent_start controls the same request", async () => {
		const extension: ExtensionFactory = (pi) => {
			for (const name of ["first", "second"]) {
				pi.registerTool({
					name,
					label: name,
					description: `${name} description`,
					parameters: Type.Object({}),
					execute: async () => ({ content: [{ type: "text", text: name }], details: {} }),
				});
			}
			let turn = 0;
			pi.on("before_agent_start", () => {
				if (turn++ === 1) pi.setActiveTools(["second"]);
			});
		};
		const harness = await createHarness({ extensionFactories: [extension], initialActiveToolNames: ["first"] });
		try {
			const requests: TranscriptContext[] = [];
			harness.setResponses([
				(providerContext) => {
					requests.push(providerContext);
					return fauxAssistantMessage("first");
				},
				(providerContext) => {
					requests.push(providerContext);
					return fauxAssistantMessage("second");
				},
			]);
			await harness.session.prompt("first");
			await harness.session.prompt("second");
			expect(requests).toHaveLength(2);
			const update = requests[1]?.messages.filter((message) => message.role === "system").at(-1);
			expect(update?.toolsRemoved).toEqual([{ name: "first" }]);
			expect(update?.toolsAdded).toBeUndefined();
			expect(harness.session.getActiveToolNames()).toEqual(["second"]);
		} finally {
			harness.cleanup();
		}
	});

	test("keeps tool declarations stable across a session JSON round-trip", async () => {
		const executableTool: AgentTool = {
			name: "plain",
			label: "Plain",
			description: "Plain tool",
			parameters: Type.Object({}),
			execute: async () => ({ content: [], details: {} }),
		};
		const harness = await createHarness({ tools: [executableTool], initialActiveToolNames: ["plain"] });
		try {
			harness.setResponses([fauxAssistantMessage("first"), fauxAssistantMessage("second")]);
			await harness.session.prompt("one");
			const head = harness.session.messages[0];
			if (head?.role !== "system") throw new Error("expected system message");
			const declaration = head.toolsAdded?.[0];
			if (!declaration) throw new Error("expected tool declaration");
			expect(Object.hasOwn(declaration, "constrainedSampling")).toBe(false);
			expect(Object.hasOwn(declaration, "execute")).toBe(false);

			// Simulate a resume: the persisted JSON must replay to the same declarations.
			harness.session.agent.state.messages = JSON.parse(JSON.stringify(harness.session.messages));
			await harness.session.prompt("two");
			expect(harness.session.messages.filter((message) => message.role === "system")).toHaveLength(1);
		} finally {
			harness.cleanup();
		}
	});

	// Upstream #11157: with the prompt behind another message, Anthropic requests had no `system` field.
	test("sends the prompt first when an extension added a message at session_start", async () => {
		const contexts: TranscriptContext[] = [];
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("session_start", () => pi.sendMessage({ customType: "memory", content: "notes", display: false }));
				},
			],
		});
		try {
			await harness.session.bindExtensions({});
			const reply = (context: TranscriptContext) => {
				contexts.push(context);
				return fauxAssistantMessage("ok");
			};
			harness.setResponses([reply, reply]);
			await harness.session.prompt("one");
			await harness.session.prompt("two");

			expect(harness.session.messages[0]?.role).toBe("custom");
			expect(contexts[0]?.messages.map((message) => message.role)).toEqual(["system", "user", "user"]);
			expect(contexts[1]?.messages.slice(0, 3)).toEqual(contexts[0]?.messages);
		} finally {
			harness.cleanup();
		}
	});

	// Upstream #10489: a tool added during the run changed the request's initial tool list, and with it the cached prefix.
	test("keeps later tool changes in place under a prompt an extension forces", async () => {
		const contexts: TranscriptContext[] = [];
		const late: AgentTool = {
			name: "late",
			label: "Late",
			description: "Added during the run",
			parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: "late" }], details: {} }),
		};
		let activate = () => {};
		const harness = await createHarness({
			tools: [
				{
					...late,
					name: "load",
					execute: async () => {
						activate();
						return { content: [{ type: "text", text: "loaded" }], details: {} };
					},
				},
				late,
			],
			extensionFactories: [
				(pi) => {
					activate = () => pi.setActiveTools(["load", "late"]);
					pi.on("before_agent_start", (event) => ({ systemPrompt: `${event.systemPrompt}\n\nforced` }));
				},
			],
		});
		try {
			harness.session.setActiveToolsByName(["load"]);
			harness.setResponses([
				(context) => {
					contexts.push(context);
					return fauxAssistantMessage(fauxToolCall("load", {}), { stopReason: "toolUse" });
				},
				(context) => {
					contexts.push(context);
					return fauxAssistantMessage("ok");
				},
			]);
			await harness.session.prompt("go");

			const [first, second] = contexts.map((context) => context.messages);
			expect(second?.slice(0, first?.length)).toEqual(first);
			const changes = second?.slice(1).filter((message) => message.role === "system");
			expect(changes).toHaveLength(1);
			expect(changes?.[0]).toMatchObject({ content: "", toolsAdded: [{ name: "late" }] });
			expect(changes?.[0]).not.toHaveProperty("sections");
			expect(getCurrentSystemPrompt(second ?? [])).toMatch(/forced$/);
		} finally {
			harness.cleanup();
		}
	});

	// Upstream #11529: the first request lacked the tool's line and rules, and adding them to the second missed the cache.
	test("describes a tool registered in before_agent_start in the first request already", async () => {
		const prompts: string[] = [];
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					let registered = false;
					pi.on("before_agent_start", () => {
						if (registered) return;
						registered = true;
						pi.registerTool({
							name: "late",
							label: "Late",
							description: "Registered with the first prompt",
							promptSnippet: "Late snippet",
							promptGuidelines: ["Late rule."],
							parameters: Type.Object({}),
							execute: async () => ({ content: [{ type: "text", text: "late" }], details: {} }),
						});
					});
				},
			],
		});
		try {
			const reply = (context: TranscriptContext) => {
				prompts.push(getCurrentSystemPrompt(context.messages));
				return fauxAssistantMessage("ok");
			};
			harness.setResponses([reply, reply]);
			await harness.session.prompt("one");
			await harness.session.prompt("two");

			expect(harness.session.getActiveToolNames()).toContain("late");
			expect(prompts[0]).toContain("- late: Late snippet");
			expect(prompts[0]).toContain("Late rule.");
			expect(prompts[1]).toBe(prompts[0]);
		} finally {
			harness.cleanup();
		}
	});

	// Upstream #9932: the forced prompt went on advertising a tool that an earlier handler had taken away.
	test("shows before_agent_start handlers the prompt for the tools earlier handlers activated", async () => {
		const tool = (name: string): AgentTool => ({
			name,
			label: name,
			description: name,
			parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: name }], details: {} }),
		});
		const prompts: string[] = [];
		const harness = await createHarness({
			tools: [tool("kept")],
			extensionFactories: [
				(pi) => {
					pi.registerTool({ ...tool("ghost"), promptSnippet: "Ghost snippet" });
					pi.on("before_agent_start", () => pi.setActiveTools(["kept"]));
				},
				(pi) => {
					pi.on("before_agent_start", (event) => ({ systemPrompt: `${event.systemPrompt}\n\nforced` }));
				},
			],
		});
		try {
			harness.session.setActiveToolsByName(["kept", "ghost"]);
			expect(harness.session.systemPrompt).toContain("Ghost snippet");
			harness.setResponses([
				(context) => {
					prompts.push(getCurrentSystemPrompt(context.messages));
					return fauxAssistantMessage("ok");
				},
			]);
			await harness.session.prompt("go");

			expect(prompts[0]).toMatch(/forced$/);
			expect(prompts[0]).not.toContain("Ghost snippet");
		} finally {
			harness.cleanup();
		}
	});
});
