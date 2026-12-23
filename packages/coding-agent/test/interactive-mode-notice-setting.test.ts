import { beforeEach, expect, it, vi } from "vitest";
import type { AgentSessionEvent } from "../src/core/agent-session.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import type { SettingsCallbacks } from "../src/modes/interactive/components/settings-selector.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

const selector = vi.hoisted(() => ({ callbacks: undefined as SettingsCallbacks | undefined }));
vi.mock("../src/modes/interactive/components/settings-selector.ts", () => ({
	SettingsSelectorComponent: class {
		constructor(_config: unknown, callbacks: SettingsCallbacks) {
			selector.callbacks = callbacks;
		}
		getSettingsList() {
			return {};
		}
	},
}));

/** A value that answers every property and call: the parts of InteractiveMode that these methods only pass along. */
const anything: unknown = new Proxy(() => {}, {
	get: (_target, key) => (key === Symbol.toPrimitive ? () => "x" : key === "then" ? undefined : anything),
	apply: () => anything,
	construct: () => anything as object,
});

const methods = InteractiveMode.prototype as unknown as Record<string, (this: object, ...args: unknown[]) => unknown>;

function createMode() {
	const session = { isStreaming: false, modelRuntime: anything, executeBash: vi.fn(), extensionRunner: undefined };
	const rebuild = vi.fn();
	const fields: Record<string | symbol, unknown> = {
		isInitialized: true,
		session,
		settingsManager: SettingsManager.inMemory({}),
		bashComponent: undefined,
		noticeRebuildPending: false,
		rebuildChatFromMessages: rebuild,
		refreshNotices: methods.refreshNotices,
		checkShutdownRequested: () => undefined,
		showSelector: (create: (done: () => void) => unknown) => create(() => {}),
	};
	const mode = new Proxy(fields, { get: (target, key) => (key in target ? target[key] : anything) });
	methods.showSettingsSelector!.call(mode);
	const settled = { type: "agent_settled", aborted: false } satisfies AgentSessionEvent;
	return { mode, session, rebuild, settle: () => methods.handleEvent!.call(mode, settled) };
}

beforeEach(() => {
	selector.callbacks = undefined;
});

// earendil-works/pi#13123: the transcript is rebuilt from the session, which has no reply, tool row or ! command that
// still runs, so a notice switched on or off meanwhile took them off the screen.
it("rebuilds the transcript for a changed notice once the run has settled", async () => {
	const { mode, session, rebuild, settle } = createMode();
	session.isStreaming = true;
	selector.callbacks?.onNoticeChange("cacheMisses", false);
	expect(rebuild).not.toHaveBeenCalled();

	session.isStreaming = false;
	await settle();
	expect(rebuild).toHaveBeenCalledOnce();
	await settle();
	expect(rebuild).toHaveBeenCalledOnce();

	Reflect.set(mode, "bashComponent", {});
	selector.callbacks?.onNoticeChange("cacheMisses", true);
	expect(rebuild).toHaveBeenCalledOnce();
});

it("rebuilds the transcript for a changed notice at once while idle", () => {
	const { rebuild } = createMode();
	selector.callbacks?.onNoticeChange("cacheMisses", false);
	expect(rebuild).toHaveBeenCalledOnce();
});
