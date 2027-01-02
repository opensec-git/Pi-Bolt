import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { missingExtensionPaths, normalizeSessionName, parseArgs, returnFlagWords } from "../src/cli/args.ts";

describe("parseArgs", () => {
	// Upstream #13870
	test.each(["--model", "--provider"])("%s needs a value and leaves the next option intact", (flag) => {
		for (const args of [[flag], [flag, ""], [flag, "-p", "hello"], [flag, "--print", "--version"]]) {
			const parsed = parseArgs(args);
			expect(parsed.diagnostics).toEqual([{ type: "error", message: `${flag} requires a value` }]);
			expect(parsed.provider).toBeUndefined();
			expect(parsed.model).toBeUndefined();
			if (args.length === 3) expect(parsed.print).toBe(true);
		}
		for (const value of ["--pi-bolt", "--pi-bolt=true", "--pi-bolt="]) {
			const parsed = parseArgs([flag, value]);
			expect(parsed.diagnostics).toEqual([]);
			expect(flag === "--model" ? parsed.model : parsed.provider).toBe(value);
		}
	});

	describe("--version flag", () => {
		test("parses --version flag", () => {
			const result = parseArgs(["--version"]);
			expect(result.version).toBe(true);
		});

		test("parses -v shorthand", () => {
			const result = parseArgs(["-v"]);
			expect(result.version).toBe(true);
		});

		test("--version takes precedence over other args", () => {
			const result = parseArgs(["--version", "--help", "some message"]);
			expect(result.version).toBe(true);
			expect(result.help).toBe(true);
			expect(result.messages).toContain("some message");
		});
	});

	describe("--help flag", () => {
		test("parses --help flag", () => {
			const result = parseArgs(["--help"]);
			expect(result.help).toBe(true);
		});

		test("parses -h shorthand", () => {
			const result = parseArgs(["-h"]);
			expect(result.help).toBe(true);
		});
	});

	describe("--print flag", () => {
		test("parses --print flag", () => {
			const result = parseArgs(["--print"]);
			expect(result.print).toBe(true);
		});

		test("parses -p shorthand", () => {
			const result = parseArgs(["-p"]);
			expect(result.print).toBe(true);
		});

		test("parses prompt after -p even when it starts with YAML frontmatter", () => {
			const prompt = "---\ntitle: hello\n---\nSay hi.";
			const result = parseArgs(["-p", prompt]);
			expect(result.print).toBe(true);
			expect(result.messages).toEqual([prompt]);
			expect(result.unknownFlags.size).toBe(0);
		});

		test("does not consume options after -p as prompts", () => {
			const result = parseArgs(["-p", "--provider", "openai", "Say hi."]);
			expect(result.print).toBe(true);
			expect(result.provider).toBe("openai");
			expect(result.messages).toEqual(["Say hi."]);
		});
	});

	describe("--continue flag", () => {
		test("parses --continue flag", () => {
			const result = parseArgs(["--continue"]);
			expect(result.continue).toBe(true);
		});

		test("parses -c shorthand", () => {
			const result = parseArgs(["-c"]);
			expect(result.continue).toBe(true);
		});
	});

	describe("--resume flag", () => {
		test("parses --resume flag", () => {
			const result = parseArgs(["--resume"]);
			expect(result.resume).toBe(true);
		});

		test("parses -r shorthand", () => {
			const result = parseArgs(["-r"]);
			expect(result.resume).toBe(true);
		});
	});

	describe("flags with values", () => {
		test.each([
			"--provider",
			"--model",
			"--api-key",
			"--system-prompt",
			"--append-system-prompt",
			"--session",
			"--session-id",
			"--fork",
			"--session-dir",
			"--models",
			"--tools",
			"-t",
			"--exclude-tools",
			"-xt",
			"--thinking",
			"--export",
			"--extension",
			"-e",
			"--skill",
			"--prompt-template",
			"--theme",
		])("reports a missing value for %s before considering extension flags", (arg) => {
			const result = parseArgs(["--version", arg]);
			expect(result.diagnostics).toEqual([{ type: "error", message: `${arg} requires a value` }]);
			expect(result.unknownFlags.size).toBe(0);
		});

		test("parses --provider", () => {
			const result = parseArgs(["--provider", "openai"]);
			expect(result.provider).toBe("openai");
		});

		test("parses --model", () => {
			const result = parseArgs(["--model", "gpt-4o"]);
			expect(result.model).toBe("gpt-4o");
		});

		test("parses --api-key", () => {
			const result = parseArgs(["--api-key", "sk-test-key"]);
			expect(result.apiKey).toBe("sk-test-key");
		});

		test("parses --system-prompt", () => {
			const result = parseArgs(["--system-prompt", "You are a helpful assistant"]);
			expect(result.systemPrompt).toBe("You are a helpful assistant");
		});

		test("parses --append-system-prompt", () => {
			const result = parseArgs(["--append-system-prompt", "Additional context"]);
			expect(result.appendSystemPrompt).toEqual(["Additional context"]);
		});

		test("parses multiple --append-system-prompt flags", () => {
			const result = parseArgs(["--append-system-prompt", "Context A", "--append-system-prompt", "Context B"]);
			expect(result.appendSystemPrompt).toEqual(["Context A", "Context B"]);
		});

		test("parses --session", () => {
			const result = parseArgs(["--session", "/path/to/session.jsonl"]);
			expect(result.session).toBe("/path/to/session.jsonl");
		});

		test("parses --session-id", () => {
			const result = parseArgs(["--session-id", "orchestrated-session"]);
			expect(result.sessionId).toBe("orchestrated-session");
		});

		test("parses --fork", () => {
			const result = parseArgs(["--fork", "1234abcd"]);
			expect(result.fork).toBe("1234abcd");
			expect(result.messages).toEqual([]);
		});

		test("parses --export", () => {
			const result = parseArgs(["--export", "session.jsonl"]);
			expect(result.export).toBe("session.jsonl");
		});

		test("parses --thinking", () => {
			const result = parseArgs(["--thinking", "high"]);
			expect(result.thinking).toBe("high");
		});

		test("parses --models as comma-separated list", () => {
			const result = parseArgs(["--models", "gpt-4o,claude-sonnet,gemini-pro"]);
			expect(result.models).toEqual(["gpt-4o", "claude-sonnet", "gemini-pro"]);
		});

		// Issue #10334
		test("ignores empty entries in --models", () => {
			const result = parseArgs(["--models", "gpt-4o, ,claude-sonnet,"]);
			expect(result.models).toEqual(["gpt-4o", "claude-sonnet"]);
		});
	});

	// Issue #9045
	describe("--mode flag", () => {
		test.each(["text", "json", "rpc", "acp", "mcp"] as const)("parses --mode %s", (mode) => {
			const result = parseArgs(["--mode", mode]);
			expect(result.mode).toBe(mode);
			expect(result.diagnostics).toEqual([]);
		});

		test("parses --acp as --mode acp", () => {
			const result = parseArgs(["--acp"]);
			expect(result.mode).toBe("acp");
			expect(result.diagnostics).toEqual([]);
		});

		test("parses --mcp as --mode mcp", () => {
			const result = parseArgs(["--mcp"]);
			expect(result.mode).toBe("mcp");
			expect(result.diagnostics).toEqual([]);
		});

		test.each(["yaml", ""])("rejects invalid --mode value %j", (mode) => {
			const result = parseArgs(["--mode", mode, "--version"]);
			expect(result.mode).toBeUndefined();
			expect(result.version).toBe(true);
			expect(result.messages).toEqual([]);
			expect(result.unknownFlags.size).toBe(0);
			expect(result.diagnostics).toEqual([
				{ type: "error", message: `Invalid mode "${mode}". Valid values: text, json, rpc, acp, mcp` },
			]);
		});

		test("reports a missing --mode value", () => {
			const result = parseArgs(["--mode"]);
			expect(result.mode).toBeUndefined();
			expect(result.unknownFlags.size).toBe(0);
			expect(result.diagnostics).toEqual([
				{ type: "error", message: "--mode requires text, json, rpc, acp, or mcp" },
			]);
		});

		test("does not consume another option as a --mode value", () => {
			const result = parseArgs(["--mode", "--version"]);
			expect(result.mode).toBeUndefined();
			expect(result.version).toBe(true);
			expect(result.unknownFlags.size).toBe(0);
			expect(result.diagnostics).toEqual([
				{ type: "error", message: "--mode requires text, json, rpc, acp, or mcp" },
			]);
		});

		test("reports an invalid --mode value after a valid one", () => {
			const result = parseArgs(["--mode", "json", "--mode", "yaml"]);
			expect(result.diagnostics).toEqual([
				{ type: "error", message: 'Invalid mode "yaml". Valid values: text, json, rpc, acp, mcp' },
			]);
		});
	});

	describe("--name flag", () => {
		test("parses --name flag with value", () => {
			const result = parseArgs(["--name", "my-session"]);
			expect(result.name).toBe("my-session");
		});

		test("parses -n shorthand", () => {
			const result = parseArgs(["-n", "quick-session"]);
			expect(result.name).toBe("quick-session");
		});

		test("preserves empty values for main validation", () => {
			const result = parseArgs(["--name", ""]);
			expect(result.name).toBe("");
		});

		test("normalizes display names and rejects whitespace-only values", () => {
			expect(normalizeSessionName("  named session  ")).toBe("named session");
			expect(normalizeSessionName("   ")).toBeUndefined();
		});

		test("reports missing value", () => {
			const result = parseArgs(["--name"]);
			expect(result.diagnostics).toEqual([{ type: "error", message: "--name requires a value" }]);
		});

		test("works alongside other flags", () => {
			const result = parseArgs(["--name", "named-run", "--print", "--model", "gpt-4o", "hello"]);
			expect(result.name).toBe("named-run");
			expect(result.print).toBe(true);
			expect(result.model).toBe("gpt-4o");
			expect(result.messages).toEqual(["hello"]);
		});
	});

	describe("--no-session flag", () => {
		test("parses --no-session flag", () => {
			const result = parseArgs(["--no-session"]);
			expect(result.noSession).toBe(true);
		});

		test("preserves custom session IDs for non-persisting commands", () => {
			expect(parseArgs(["--session-id", "ephemeral-id", "--help"])).toMatchObject({
				sessionId: "ephemeral-id",
				help: true,
			});
			expect(parseArgs(["--session-id", "ephemeral-id", "--list-models"])).toMatchObject({
				sessionId: "ephemeral-id",
				listModels: true,
			});
			expect(parseArgs(["--session-id", "ephemeral-id", "--no-session"])).toMatchObject({
				sessionId: "ephemeral-id",
				noSession: true,
			});
		});
	});

	describe("--extension flag", () => {
		test("parses single --extension", () => {
			const result = parseArgs(["--extension", "./my-extension.ts"]);
			expect(result.extensions).toEqual(["./my-extension.ts"]);
		});

		test("parses -e shorthand", () => {
			const result = parseArgs(["-e", "./my-extension.ts"]);
			expect(result.extensions).toEqual(["./my-extension.ts"]);
		});

		test("parses multiple --extension flags", () => {
			const result = parseArgs(["--extension", "./ext1.ts", "-e", "./ext2.ts"]);
			expect(result.extensions).toEqual(["./ext1.ts", "./ext2.ts"]);
		});
	});

	describe("--no-extensions flag", () => {
		test("parses --no-extensions flag", () => {
			const result = parseArgs(["--no-extensions"]);
			expect(result.noExtensions).toBe(true);
		});

		test("parses --no-extensions with explicit -e flags", () => {
			const result = parseArgs(["--no-extensions", "-e", "foo.ts", "-e", "bar.ts"]);
			expect(result.noExtensions).toBe(true);
			expect(result.extensions).toEqual(["foo.ts", "bar.ts"]);
		});
	});

	describe("--no-mcp flag", () => {
		test("parses --no-mcp flag", () => {
			const result = parseArgs(["--no-mcp"]);
			expect(result.noMcp).toBe(true);
			expect(result.unknownFlags.size).toBe(0);
		});
	});

	describe("--skill flag", () => {
		test("parses single --skill", () => {
			const result = parseArgs(["--skill", "./skill-dir"]);
			expect(result.skills).toEqual(["./skill-dir"]);
		});

		test("parses multiple --skill flags", () => {
			const result = parseArgs(["--skill", "./skill-a", "--skill", "./skill-b"]);
			expect(result.skills).toEqual(["./skill-a", "./skill-b"]);
		});
	});

	describe("--prompt-template flag", () => {
		test("parses single --prompt-template", () => {
			const result = parseArgs(["--prompt-template", "./prompts"]);
			expect(result.promptTemplates).toEqual(["./prompts"]);
		});

		test("parses multiple --prompt-template flags", () => {
			const result = parseArgs(["--prompt-template", "./one", "--prompt-template", "./two"]);
			expect(result.promptTemplates).toEqual(["./one", "./two"]);
		});
	});

	describe("--theme flag", () => {
		test("parses single --theme", () => {
			const result = parseArgs(["--theme", "./theme.json"]);
			expect(result.themes).toEqual(["./theme.json"]);
		});

		test("parses multiple --theme flags", () => {
			const result = parseArgs(["--theme", "./dark.json", "--theme", "./light.json"]);
			expect(result.themes).toEqual(["./dark.json", "./light.json"]);
		});
	});

	describe("--use-theme flag", () => {
		test("parses --use-theme", () => {
			const result = parseArgs(["--use-theme", "light"]);
			expect(result.useTheme).toBe("light");
		});

		test("reports when the theme name value is missing", () => {
			const result = parseArgs(["--use-theme", "--print"]);
			expect(result.useTheme).toBeUndefined();
			expect(result.print).toBe(true);
			expect(result.diagnostics).toEqual([{ type: "error", message: "--use-theme requires a theme name" }]);
		});
	});

	describe("--no-skills flag", () => {
		test("parses --no-skills flag", () => {
			const result = parseArgs(["--no-skills"]);
			expect(result.noSkills).toBe(true);
		});
	});

	describe("--no-prompt-templates flag", () => {
		test("parses --no-prompt-templates flag", () => {
			const result = parseArgs(["--no-prompt-templates"]);
			expect(result.noPromptTemplates).toBe(true);
		});
	});

	describe("--no-themes flag", () => {
		test("parses --no-themes flag", () => {
			const result = parseArgs(["--no-themes"]);
			expect(result.noThemes).toBe(true);
		});
	});

	describe("--no-context-files flag", () => {
		test("parses --no-context-files flag", () => {
			const result = parseArgs(["--no-context-files"]);
			expect(result.noContextFiles).toBe(true);
		});

		test("parses -nc shorthand", () => {
			const result = parseArgs(["-nc"]);
			expect(result.noContextFiles).toBe(true);
		});
	});

	describe("project approval flags", () => {
		test("parses --approve", () => {
			const result = parseArgs(["--approve"]);
			expect(result.projectTrustOverride).toBe(true);
		});

		test("parses -a shorthand", () => {
			const result = parseArgs(["-a"]);
			expect(result.projectTrustOverride).toBe(true);
		});

		test("parses --no-approve", () => {
			const result = parseArgs(["--no-approve"]);
			expect(result.projectTrustOverride).toBe(false);
		});

		test("parses -na shorthand", () => {
			const result = parseArgs(["-na"]);
			expect(result.projectTrustOverride).toBe(false);
		});
	});

	describe("--verbose flag", () => {
		test("parses --verbose flag", () => {
			const result = parseArgs(["--verbose"]);
			expect(result.verbose).toBe(true);
		});
	});

	describe("--offline flag", () => {
		test("parses --offline flag", () => {
			const result = parseArgs(["--offline"]);
			expect(result.offline).toBe(true);
		});
	});

	describe("--herdr-pi flag", () => {
		test("parses --herdr-pi as a known flag, not an extension flag", () => {
			const result = parseArgs(["--herdr-pi"]);
			expect(result.herdrPi).toBe(true);
			expect(result.unknownFlags.size).toBe(0);
		});
	});

	describe("--tui-mode flag", () => {
		test.each(["regular", "fullscreen"] as const)("parses %s mode", (mode) => {
			const result = parseArgs(["--tui-mode", mode]);
			expect(result.tuiMode).toBe(mode);
		});

		test("rejects invalid modes", () => {
			const result = parseArgs(["--tui-mode", "other"]);
			expect(result.diagnostics).toEqual([
				{ type: "error", message: 'Invalid TUI mode "other". Valid values: regular, fullscreen' },
			]);
		});

		test("requires a mode", () => {
			const result = parseArgs(["--tui-mode"]);
			expect(result.diagnostics).toEqual([{ type: "error", message: "--tui-mode requires regular or fullscreen" }]);
		});

		test("does not recognize the old --ui-mode flag", () => {
			const result = parseArgs(["--ui-mode", "fullscreen"]);
			expect(result.tuiMode).toBeUndefined();
			expect(result.unknownFlags.get("ui-mode")).toBe("fullscreen");
		});
	});

	describe("tool flags", () => {
		test("parses --no-tools flag", () => {
			const result = parseArgs(["--no-tools"]);
			expect(result.noTools).toBe(true);
		});

		test("parses -nt shorthand", () => {
			const result = parseArgs(["-nt"]);
			expect(result.noTools).toBe(true);
		});

		test("parses --no-builtin-tools flag", () => {
			const result = parseArgs(["--no-builtin-tools"]);
			expect(result.noBuiltinTools).toBe(true);
		});

		test("parses -nbt shorthand", () => {
			const result = parseArgs(["-nbt"]);
			expect(result.noBuiltinTools).toBe(true);
		});

		test("parses --tools flag", () => {
			const result = parseArgs(["--tools", "read,bash"]);
			expect(result.tools).toEqual(["read", "bash"]);
		});

		test("parses -t shorthand", () => {
			const result = parseArgs(["-t", "read,bash"]);
			expect(result.tools).toEqual(["read", "bash"]);
		});

		test("parses +name and -name tool modifiers", () => {
			const result = parseArgs(["-t", "+codemode,-write"]);
			expect(result.tools).toEqual(["+codemode", "-write"]);
			expect(result.diagnostics).toEqual([]);
		});

		test("rejects tool names mixed with modifiers", () => {
			const result = parseArgs(["--tools", "read,+codemode"]);
			expect(result.tools).toBeUndefined();
			expect(result.diagnostics).toEqual([
				{ type: "error", message: "--tools: tool names cannot be mixed with +name or -name entries" },
			]);
		});

		test("rejects patterns in tool modifiers", () => {
			const result = parseArgs(["-t", "+mcp__radius__*"]);
			expect(result.tools).toBeUndefined();
			expect(result.diagnostics).toEqual([
				{
					type: "error",
					message: "-t: +name and -name entries take exact tool names, not patterns: +mcp__radius__*",
				},
			]);
		});

		test("parses --exclude-tools flag", () => {
			const result = parseArgs(["--exclude-tools", "read,bash"]);
			expect(result.excludeTools).toEqual(["read", "bash"]);
		});

		test("parses -xt shorthand", () => {
			const result = parseArgs(["-xt", "read,bash"]);
			expect(result.excludeTools).toEqual(["read", "bash"]);
		});

		test("parses --no-tools with explicit --tools flags", () => {
			const result = parseArgs(["--no-tools", "--tools", "read,bash"]);
			expect(result.noTools).toBe(true);
			expect(result.tools).toEqual(["read", "bash"]);
		});

		test("parses --no-builtin-tools with explicit --tools flags", () => {
			const result = parseArgs(["--no-builtin-tools", "--tools", "read,bash"]);
			expect(result.noBuiltinTools).toBe(true);
			expect(result.tools).toEqual(["read", "bash"]);
		});
	});

	describe("messages and file args", () => {
		test("parses plain text messages", () => {
			const result = parseArgs(["hello", "world"]);
			expect(result.messages).toEqual(["hello", "world"]);
		});

		test("parses @file arguments", () => {
			const result = parseArgs(["@README.md", "@src/main.ts"]);
			expect(result.fileArgs).toEqual(["README.md", "src/main.ts"]);
		});

		test("parses mixed messages and file args", () => {
			const result = parseArgs(["@file.txt", "explain this", "@image.png"]);
			expect(result.fileArgs).toEqual(["file.txt", "image.png"]);
			expect(result.messages).toEqual(["explain this"]);
		});

		test("captures unknown long flags with string values", () => {
			const result = parseArgs(["--unknown-flag", "message"]);
			expect(result.messages).toEqual([]);
			expect(result.unknownFlags.get("unknown-flag")).toBe("message");
		});

		test("returns the words after boolean flags to their places among the messages", () => {
			const result = parseArgs([
				"one",
				"--plan",
				"two",
				"--name-of",
				"x",
				"--fast",
				"three",
				"four",
				"--on",
				"false",
			]);
			returnFlagWords(result, (name) => name !== "name-of");
			expect(result.messages).toEqual(["one", "two", "three", "four"]);
			expect(result.unknownFlags.get("name-of")).toBe("x");
			expect(result.unknownFlags.get("on")).toBe("false");
		});

		test("captures unknown boolean long flags", () => {
			const result = parseArgs(["--unknown-flag"]);
			expect(result.unknownFlags.get("unknown-flag")).toBe(true);
		});

		test("captures unknown long flags with equals syntax", () => {
			const result = parseArgs(["--unknown-flag=value"]);
			expect(result.unknownFlags.get("unknown-flag")).toBe("value");
		});
	});

	describe("complex combinations", () => {
		test("parses multiple flags together", () => {
			const result = parseArgs([
				"--provider",
				"anthropic",
				"--model",
				"claude-sonnet",
				"--print",
				"--thinking",
				"high",
				"@prompt.md",
				"Do the task",
			]);
			expect(result.provider).toBe("anthropic");
			expect(result.model).toBe("claude-sonnet");
			expect(result.print).toBe(true);
			expect(result.thinking).toBe("high");
			expect(result.fileArgs).toEqual(["prompt.md"]);
			expect(result.messages).toEqual(["Do the task"]);
		});
	});
});

describe("missingExtensionPaths", () => {
	test("reports a local path that does not exist", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-bolt-ext-"));
		try {
			const missing = join(dir, "nope.ts");
			expect(missingExtensionPaths([missing])).toEqual([missing]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("leaves an existing file, builtin names and package sources alone", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-bolt-ext-"));
		try {
			const present = join(dir, "ext.ts");
			writeFileSync(present, "export default function () {}\n");
			expect(missingExtensionPaths([present, "builtin:mcp", "npm:pi-intercom", "git:github.com/x/y"])).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("returns nothing when no extension was given", () => {
		expect(missingExtensionPaths(undefined)).toEqual([]);
		expect(missingExtensionPaths([])).toEqual([]);
	});
});

describe("parseArgs resumeFlags", () => {
	test("records restriction and resource flags as typed, in order, with their values", () => {
		const result = parseArgs([
			"-t",
			"read,grep",
			"--no-extensions",
			"-e",
			"./ext.ts",
			"--extension",
			"/abs/other.ts",
			"--skill",
			"./skills",
			"--append-system-prompt",
			"Be terse",
			"-na",
		]);

		expect(result.resumeFlags).toEqual([
			"-t",
			"read,grep",
			"--no-extensions",
			"-e",
			"./ext.ts",
			"--extension",
			"/abs/other.ts",
			"--skill",
			"./skills",
			"--append-system-prompt",
			"Be terse",
			"-na",
		]);
	});

	test("leaves out flags kept in the session, session pickers, secrets, cosmetics and messages", () => {
		const result = parseArgs([
			"--model",
			"sonnet",
			"--thinking",
			"high",
			"--api-key",
			"secret",
			"--session",
			"abc",
			"-c",
			"--offline",
			"--tools",
			"read",
			"@notes.md",
			"hello",
			"--",
			"--no-tools",
		]);

		expect(result.resumeFlags).toEqual(["--tools", "read"]);
	});
});
