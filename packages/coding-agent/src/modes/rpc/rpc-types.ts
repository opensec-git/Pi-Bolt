/**
 * RPC protocol types for headless operation.
 *
 * Commands are sent as JSON lines on stdin.
 * Responses and events are emitted as JSON lines on stdout.
 */

import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ImageContent, Model } from "@earendil-works/pi-ai";
import type { PromptDisposition, QueuedInputDisposition, SessionStats } from "../../core/agent-session.ts";
import type { BashResult } from "../../core/bash-executor.ts";
import type { CompactionResult } from "../../core/compaction/index.ts";
import type { RegisteredPage } from "../../core/extensions/types.ts";
import type { ViewSetRequest, ViewShowRequest, ViewUpdateRequest } from "../../core/mobile-ui/host.ts";
import type { MobileViewIcon, MobileViewValue, ViewEventKind } from "../../core/mobile-ui/types.ts";
import type { SessionEntry, SessionTreeNode } from "../../core/session-manager.ts";
import type { SourceInfo } from "../../core/source-info.ts";

// ============================================================================
// RPC Commands (stdin)
// ============================================================================

export type RpcCommand =
	// Prompting
	| { id?: string; type: "prompt"; message: string; images?: ImageContent[]; streamingBehavior?: "steer" | "followUp" }
	| { id?: string; type: "steer"; message: string; images?: ImageContent[] }
	| { id?: string; type: "follow_up"; message: string; images?: ImageContent[] }
	| { id?: string; type: "abort" }
	| { id?: string; type: "clear_queue" }
	| { id?: string; type: "new_session"; parentSession?: string }

	// State
	| { id?: string; type: "get_state" }

	// Model
	| { id?: string; type: "set_model"; provider: string; modelId: string }
	| { id?: string; type: "cycle_model" }
	| { id?: string; type: "get_available_models" }
	| { id?: string; type: "get_providers" }

	// Thinking
	| { id?: string; type: "set_thinking_level"; level: ThinkingLevel }
	| { id?: string; type: "cycle_thinking_level" }
	| { id?: string; type: "get_available_thinking_levels" }

	// Queue modes
	| { id?: string; type: "set_steering_mode"; mode: "all" | "one-at-a-time" }
	| { id?: string; type: "set_follow_up_mode"; mode: "all" | "one-at-a-time" }

	// Compaction
	| { id?: string; type: "compact"; customInstructions?: string }
	| { id?: string; type: "set_auto_compaction"; enabled: boolean }

	// Retry
	| { id?: string; type: "set_auto_retry"; enabled: boolean }
	| { id?: string; type: "abort_retry" }

	// Bash
	| { id?: string; type: "bash"; command: string; excludeFromContext?: boolean }
	| { id?: string; type: "abort_bash" }

	// Session
	| { id?: string; type: "get_session_stats" }
	| { id?: string; type: "export_html"; outputPath?: string }
	| { id?: string; type: "switch_session"; sessionPath: string }
	| { id?: string; type: "fork"; entryId: string }
	| { id?: string; type: "clone" }
	| { id?: string; type: "get_fork_messages" }
	| { id?: string; type: "get_entries"; since?: string }
	| { id?: string; type: "get_tree" }
	| { id?: string; type: "get_last_assistant_text" }
	| { id?: string; type: "set_session_name"; name: string }

	// Messages
	| { id?: string; type: "get_messages" }

	// Commands (available for invocation via prompt)
	| { id?: string; type: "get_commands" }

	// Subagents: follow one run's own session (read-only)
	| { id?: string; type: "subagent_subscribe"; runId: string }
	| { id?: string; type: "subagent_unsubscribe"; runId: string }

	// Client features: optional parts of the protocol the client implements (docs/mobile-ui.md#capability-negotiation)
	| { id?: string; type: "set_client_features"; features: string[] }

	// Package pages and Home tiles (docs/mobile-ui.md#package-pages-and-home-tiles)
	| { id?: string; type: "get_pages" }
	| { id?: string; type: "open_page"; key: string }
	| { id?: string; type: "close_page"; key: string };

// ============================================================================
// RPC Page (for get_pages response)
// ============================================================================

/** A page or Home tile a package registered. */
export interface RpcPageInfo {
	key: string;
	kind: "page" | "tile";
	title: string;
	icon?: MobileViewIcon;
	description?: string;
	/** Tiles: the page a tap opens. */
	page?: string;
	sourceInfo: SourceInfo;
}

/** The `get_pages` list of a runner's registered pages and tiles. */
export function rpcPages(pages: readonly RegisteredPage[]): RpcPageInfo[] {
	return pages.map(({ key, kind, definition, sourceInfo }) => ({
		key,
		kind,
		title: definition.title,
		...(definition.icon ? { icon: definition.icon } : {}),
		...(definition.description ? { description: definition.description } : {}),
		...(kind === "tile" && definition.page ? { page: definition.page } : {}),
		sourceInfo,
	}));
}

// ============================================================================
// RPC Slash Command (for get_commands response)
// ============================================================================

/** A command available for invocation via prompt */
export interface RpcSlashCommand {
	/** Command name (without leading slash) */
	name: string;
	/** Human-readable description */
	description?: string;
	/** What kind of command this is */
	source: "extension" | "prompt" | "skill";
	/** Source metadata for the owning resource */
	sourceInfo: SourceInfo;
}

// ============================================================================
// RPC Providers (for get_providers response)
// ============================================================================

/** A chat model of a provider, as `get_providers` lists it */
export interface RpcProviderModel {
	id: string;
	name: string;
	reasoning: boolean;
	input: ("text" | "image")[];
	contextWindow: number;
}

/** A provider the session's model runtime knows. Never carries credential values. */
export interface RpcProviderInfo {
	id: string;
	/** Display name */
	name: string;
	/** Pi's built-in catalog (also when changed by an extension or models.json), an extension, models.json, or only virtual models */
	origin: "builtin" | "extension" | "models_json" | "virtual";
	/** An extension registered this provider or changes it */
	extension: boolean;
	/** Its auth works now, so its available models can be used */
	configured: boolean;
	/** The kind of credential stored in auth.json for it, if any */
	credential?: "api_key" | "oauth";
	/** Where configured auth comes from ("stored", "environment", ...) */
	authSource?: string;
	/** It takes an API key (stored in auth.json under the provider id). `env`: variables it reads instead, when known */
	apiKey?: { name: string; env: string[] };
	/** It has an OAuth login flow */
	oauth?: { name: string; loginLabel?: string; subscription?: boolean };
	/** Every chat model it lists */
	models: RpcProviderModel[];
	/** Ids of the models that work now */
	available: string[];
}

// ============================================================================
// RPC State
// ============================================================================

export interface RpcSessionState {
	model?: Model<any>;
	thinkingLevel: ThinkingLevel;
	isStreaming: boolean;
	isCompacting: boolean;
	steeringMode: "all" | "one-at-a-time";
	followUpMode: "all" | "one-at-a-time";
	sessionFile?: string;
	sessionId: string;
	sessionName?: string;
	autoCompactionEnabled: boolean;
	messageCount: number;
	pendingMessageCount: number;
	/** The queued messages' texts, as in a `queue_update` event. Older hosts leave both out. */
	steering?: readonly string[];
	followUp?: readonly string[];
}

// ============================================================================
// RPC Responses (stdout)
// ============================================================================

// Success responses with data
export type RpcResponse =
	// Prompting
	| { id?: string; type: "response"; command: "prompt"; success: true; data: { disposition: PromptDisposition } }
	| { id?: string; type: "response"; command: "steer"; success: true; data: { disposition: QueuedInputDisposition } }
	| {
			id?: string;
			type: "response";
			command: "follow_up";
			success: true;
			data: { disposition: QueuedInputDisposition };
	  }
	| { id?: string; type: "response"; command: "abort"; success: true }
	| {
			id?: string;
			type: "response";
			command: "clear_queue";
			success: true;
			data: { steering: string[]; followUp: string[] };
	  }
	| { id?: string; type: "response"; command: "new_session"; success: true; data: { cancelled: boolean } }

	// State
	| { id?: string; type: "response"; command: "get_state"; success: true; data: RpcSessionState }

	// Model
	| {
			id?: string;
			type: "response";
			command: "set_model";
			success: true;
			data: Model<any>;
	  }
	| {
			id?: string;
			type: "response";
			command: "cycle_model";
			success: true;
			data: { model: Model<any>; thinkingLevel: ThinkingLevel; isScoped: boolean } | null;
	  }
	| {
			id?: string;
			type: "response";
			command: "get_available_models";
			success: true;
			data: { models: Model<any>[] };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_providers";
			success: true;
			data: { providers: RpcProviderInfo[] };
	  }

	// Thinking
	| { id?: string; type: "response"; command: "set_thinking_level"; success: true }
	| {
			id?: string;
			type: "response";
			command: "cycle_thinking_level";
			success: true;
			data: { level: ThinkingLevel } | null;
	  }
	| {
			id?: string;
			type: "response";
			command: "get_available_thinking_levels";
			success: true;
			data: { levels: ThinkingLevel[] };
	  }

	// Queue modes
	| { id?: string; type: "response"; command: "set_steering_mode"; success: true }
	| { id?: string; type: "response"; command: "set_follow_up_mode"; success: true }

	// Compaction
	| { id?: string; type: "response"; command: "compact"; success: true; data: CompactionResult }
	| { id?: string; type: "response"; command: "set_auto_compaction"; success: true }

	// Retry
	| { id?: string; type: "response"; command: "set_auto_retry"; success: true }
	| { id?: string; type: "response"; command: "abort_retry"; success: true }

	// Bash
	| { id?: string; type: "response"; command: "bash"; success: true; data: BashResult }
	| { id?: string; type: "response"; command: "abort_bash"; success: true }

	// Session
	| { id?: string; type: "response"; command: "get_session_stats"; success: true; data: SessionStats }
	| { id?: string; type: "response"; command: "export_html"; success: true; data: { path: string } }
	| { id?: string; type: "response"; command: "switch_session"; success: true; data: { cancelled: boolean } }
	| { id?: string; type: "response"; command: "fork"; success: true; data: { text: string; cancelled: boolean } }
	| { id?: string; type: "response"; command: "clone"; success: true; data: { cancelled: boolean } }
	| {
			id?: string;
			type: "response";
			command: "get_fork_messages";
			success: true;
			data: { messages: Array<{ entryId: string; text: string }> };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_entries";
			success: true;
			data: { entries: SessionEntry[]; leafId: string | null };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_tree";
			success: true;
			data: { tree: SessionTreeNode[]; leafId: string | null };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_last_assistant_text";
			success: true;
			data: { text: string | null };
	  }
	| { id?: string; type: "response"; command: "set_session_name"; success: true }

	// Messages
	| { id?: string; type: "response"; command: "get_messages"; success: true; data: { messages: AgentMessage[] } }

	// Commands
	| {
			id?: string;
			type: "response";
			command: "get_commands";
			success: true;
			data: { commands: RpcSlashCommand[] };
	  }

	// Pages
	| { id?: string; type: "response"; command: "get_pages"; success: true; data: { pages: RpcPageInfo[] } }
	| { id?: string; type: "response"; command: "open_page"; success: true; data: { viewKey: string } }
	| { id?: string; type: "response"; command: "close_page"; success: true }

	// Subagents
	| { id?: string; type: "response"; command: "subagent_subscribe"; success: true }
	| { id?: string; type: "response"; command: "subagent_unsubscribe"; success: true }

	// Client features
	| {
			id?: string;
			type: "response";
			command: "set_client_features";
			success: true;
			data: { features: string[] };
	  }

	// Error response (any command can fail)
	| { id?: string; type: "response"; command: string; success: false; error: string };

// ============================================================================
// Extension UI Events (stdout)
// ============================================================================

/** Emitted when an extension needs user input */
export type RpcExtensionUIRequest =
	| { type: "extension_ui_request"; id: string; method: "select"; title: string; options: string[]; timeout?: number }
	| { type: "extension_ui_request"; id: string; method: "confirm"; title: string; message: string; timeout?: number }
	| {
			type: "extension_ui_request";
			id: string;
			method: "input";
			title: string;
			placeholder?: string;
			timeout?: number;
	  }
	| { type: "extension_ui_request"; id: string; method: "editor"; title: string; prefill?: string }
	| {
			type: "extension_ui_request";
			id: string;
			method: "notify";
			message: string;
			notifyType?: "info" | "warning" | "error";
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "setStatus";
			statusKey: string;
			statusText: string | undefined;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "setWidget";
			widgetKey: string;
			widgetLines: string[] | undefined;
			widgetPlacement?: "aboveEditor" | "belowEditor";
	  }
	| { type: "extension_ui_request"; id: string; method: "setTitle"; title: string }
	| { type: "extension_ui_request"; id: string; method: "set_editor_text"; text: string }
	// The mobile UI kit (docs/mobile-ui.md#protocol), to clients that declared "views"
	| ({ type: "extension_ui_request"; id: string } & ViewSetRequest)
	| ({ type: "extension_ui_request"; id: string } & ViewUpdateRequest)
	| ({ type: "extension_ui_request"; id: string } & ViewShowRequest);

// ============================================================================
// Extension UI Commands (stdin)
// ============================================================================

/** Response to an extension UI request */
export type RpcExtensionUIResponse =
	| { type: "extension_ui_response"; id: string; value: string }
	| { type: "extension_ui_response"; id: string; confirmed: boolean }
	| { type: "extension_ui_response"; id: string; cancelled: true }
	// A sheet (showView): the submitted form or pressed action, with the sheet's field values
	| { type: "extension_ui_response"; id: string; nodeId: string; values?: Record<string, MobileViewValue> };

/** A tap, committed field value or form submit in a view (docs/mobile-ui.md#events). No response. */
export interface RpcExtensionUIEvent {
	type: "extension_ui_event";
	viewKey: string;
	nodeId: string;
	kind: ViewEventKind;
	value?: MobileViewValue;
	values?: Record<string, MobileViewValue>;
}

// ============================================================================
// Helper type for extracting command types
// ============================================================================

export type RpcCommandType = RpcCommand["type"];
