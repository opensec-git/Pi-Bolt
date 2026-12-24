// Shell commands of the interactive mode that wait for an extension's user_bash handler.
import { expect, test, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

interface Panel {
	getCommand: () => string;
	getOutput: () => string;
	render: (width: number) => string[];
}

const handleBashCommand = Reflect.get(InteractiveMode.prototype, "handleBashCommand") as (
	this: object,
	command: string,
) => Promise<void>;

function fakeSession(cwd: string) {
	const hooks = new Map<string, () => void>();
	return {
		cwd,
		isStreaming: false,
		/** Lets the handler of a command return. */
		release: (command: string) => hooks.get(command)?.(),
		extensionRunner: {
			emitUserBash: ({ command }: { command: string }) =>
				new Promise<undefined>((resolve) => {
					hooks.set(command, () => resolve(undefined));
				}),
		},
		executeBash: vi.fn(async (command: string, onChunk: (chunk: string) => void) => {
			await Promise.resolve();
			onChunk(`output of ${command}\n`);
			return { output: `output of ${command}\n`, exitCode: 0, cancelled: false, truncated: false };
		}),
		recordBashResult: vi.fn(),
	};
}

function createHost(session = fakeSession("/a")) {
	const panels: Panel[] = [];
	return {
		session,
		panels,
		sessionManager: { getCwd: () => session.cwd },
		ui: { requestRender: () => {}, terminal: { columns: 80, rows: 24 } },
		outputPad: 1,
		toolOutputExpanded: false,
		noticeRebuildPending: false,
		pendingBashComponents: [],
		bashComponent: undefined,
		chatContainer: { addChild: (panel: Panel) => panels.push(panel) },
		pendingMessagesContainer: { addChild: () => {} },
		showError: vi.fn(),
	};
}

test("two commands sent while a handler works on the first write to their own panels", async () => {
	initTheme("dark");
	const host = createHost();
	const commands = ["first", "second"].map((command) => handleBashCommand.call(host, command));
	host.session.release("first");
	host.session.release("second");
	await Promise.all(commands);
	expect(host.panels.map((panel) => [panel.getCommand(), panel.getOutput().trim()])).toEqual([
		["first", "output of first"],
		["second", "output of second"],
	]);
	expect(host.bashComponent).toBeUndefined();
});

test("a command whose session is replaced while a handler works on it does not run in the new one", async () => {
	initTheme("dark");
	const host = createHost();
	const first = host.session;
	const command = handleBashCommand.call(host, "pwd");
	host.session = fakeSession("/b");
	first.release("pwd");
	await command;
	expect(first.executeBash).not.toHaveBeenCalled();
	expect(host.session.executeBash).not.toHaveBeenCalled();
	expect(host.panels).toHaveLength(0);
	expect(host.showError).toHaveBeenCalledWith("The session was replaced before the command ran: pwd");
});
