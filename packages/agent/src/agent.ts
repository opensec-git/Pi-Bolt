import {
	type ClientIdentity,
	createInitialSystemMessage,
	getCurrentSystemMessage,
	getCurrentSystemPrompt,
	type ImageContent,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type TextContent,
	type ThinkingBudgets,
	type Transport,
	toToolDeclaration,
} from "@earendil-works/pi-ai";
import { runAgentLoop, runAgentLoopContinue } from "./agent-loop.ts";
import { getDefaultStreamFn } from "./stream-fn.ts";
import type {
	AfterToolCallContext,
	AfterToolCallResult,
	AgentContext,
	AgentEvent,
	AgentLoopConfig,
	AgentLoopTurnUpdate,
	AgentMessage,
	AgentState,
	AgentTool,
	BeforeToolCallContext,
	BeforeToolCallResult,
	EarlyToolExecution,
	FinishTurn,
	PrepareNextTurnContext,
	PrepareRequest,
	QueueMode,
	StreamFn,
	ToolExecutionMode,
} from "./types.ts";

export type { QueueMode } from "./types.ts";

function defaultConvertToLlm(messages: AgentMessage[]): Message[] {
	return messages.filter(
		(message) =>
			message.role === "system" ||
			message.role === "user" ||
			message.role === "assistant" ||
			message.role === "toolResult",
	);
}

const EMPTY_USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const DEFAULT_MODEL = {
	id: "unknown",
	name: "unknown",
	api: "unknown",
	provider: "unknown",
	baseUrl: "",
	reasoning: false,
	input: [],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 0,
	maxTokens: 0,
} satisfies Model<any>;

type MutableAgentState = Omit<AgentState, "isStreaming" | "streamingMessage" | "pendingToolCalls" | "errorMessage"> & {
	isStreaming: boolean;
	streamingMessage?: AgentMessage;
	pendingToolCalls: Set<string>;
	errorMessage?: string;
};

/** Initial state for {@link Agent}. `systemPrompt` and `tools` become the leading system message unless `messages` already starts with one. */
export type AgentInitialState = Partial<
	Omit<AgentState, "pendingToolCalls" | "isStreaming" | "streamingMessage" | "errorMessage">
>;

function createMutableAgentState(initialState?: AgentInitialState): MutableAgentState {
	let tools = initialState?.tools?.slice() ?? [];
	let messages = initialState?.messages?.slice() ?? [];
	const initialMessage = createInitialSystemMessage(initialState?.systemPrompt, tools.map(toToolDeclaration));
	if (messages[0]?.role !== "system" && initialMessage) messages.unshift(initialMessage);

	return {
		get systemPrompt() {
			return getCurrentSystemPrompt(messages);
		},
		model: initialState?.model ?? DEFAULT_MODEL,
		thinkingLevel: initialState?.thinkingLevel ?? "off",
		get tools() {
			return tools;
		},
		set tools(nextTools: AgentTool<any>[]) {
			tools = nextTools.slice();
		},
		get messages() {
			return messages;
		},
		set messages(nextMessages: AgentMessage[]) {
			messages = nextMessages.slice();
		},
		isStreaming: false,
		streamingMessage: undefined,
		pendingToolCalls: new Set<string>(),
		errorMessage: undefined,
	};
}

/** Options for constructing an {@link Agent}. */
export interface AgentOptions {
	initialState?: AgentInitialState;
	convertToLlm?: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;
	transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
	streamFn: StreamFn;
	getApiKey?: (provider: string) => Promise<string | undefined> | string | undefined;
	onPayload?: SimpleStreamOptions["onPayload"];
	onResponse?: SimpleStreamOptions["onResponse"];
	onProviderStreamEvent?: SimpleStreamOptions["onProviderStreamEvent"];
	beforeToolCall?: (context: BeforeToolCallContext, signal?: AbortSignal) => Promise<BeforeToolCallResult | undefined>;
	afterToolCall?: (context: AfterToolCallContext, signal?: AbortSignal) => Promise<AfterToolCallResult | undefined>;
	missingToolError?: AgentLoopConfig["missingToolError"];
	earlyToolExecution?: EarlyToolExecution;
	finishTurn?: FinishTurn;
	prepareRequest?: PrepareRequest;
	prepareNextTurn?: (
		signal?: AbortSignal,
	) => Promise<AgentLoopTurnUpdate | undefined> | AgentLoopTurnUpdate | undefined;
	prepareNextTurnWithContext?: (
		context: PrepareNextTurnContext,
		signal?: AbortSignal,
	) => Promise<AgentLoopTurnUpdate | undefined> | AgentLoopTurnUpdate | undefined;
	steeringMode?: QueueMode;
	followUpMode?: QueueMode;
	sessionId?: string;
	thinkingBudgets?: ThinkingBudgets;
	transport?: Transport;
	maxRetryDelayMs?: number;
	toolExecution?: ToolExecutionMode;
	/**
	 * How requests identify the app to providers, merged field by field over `DEFAULT_AGENT_IDENTITY`
	 * (`{ attribution: PI_ATTRIBUTION, client: "pi-agent-core" }`). Pass `{ attribution: null }` to send no attribution
	 * headers.
	 */
	identity?: ClientIdentity;
}

class PendingMessageQueue {
	private messages: AgentMessage[] = [];
	public mode: QueueMode;

	constructor(mode: QueueMode) {
		this.mode = mode;
	}

	enqueue(message: AgentMessage): void {
		this.messages.push(message);
	}

	hasItems(): boolean {
		return this.messages.length > 0;
	}

	peek(): AgentMessage[] {
		if (this.mode === "all") return this.messages.slice();
		const first = this.messages[0];
		return first ? [first] : [];
	}

	drain(): AgentMessage[] {
		const drained = this.peek();
		this.messages = this.messages.slice(drained.length);
		return drained;
	}

	clear(keep?: (message: AgentMessage) => boolean): void {
		this.messages = keep ? this.messages.filter(keep) : [];
	}
}

type ActiveRun = {
	promise: Promise<void>;
	resolve: () => void;
	abortController: AbortController;
	phase: "between" | "turn" | "closing";
	/** Messages committed in this run, even if a hook fails before the loop can emit agent_end. */
	messages: AgentMessage[];
	/** The first listener error while closing. No more events can report it. */
	endFailure?: { error: unknown };
	/** The first failure of a listener, and whether the run had been cancelled before it. */
	listenerFailure?: { error: unknown; aborted: boolean };
	/** The model of the current turn's request, which hooks may have changed from the selected one. */
	requestModel?: Model<any>;
	/** Calls that run besides the first one of their ID, by ID: a model may give several calls one ID. */
	repeatedToolCalls?: Map<string, number>;
};

/**
 * Stateful wrapper around the low-level agent loop.
 *
 * `Agent` owns the current transcript, emits lifecycle events, executes tools,
 * and exposes queueing APIs for steering and follow-up messages.
 */
export class Agent {
	private _state: MutableAgentState;
	private readonly listeners = new Set<(event: AgentEvent, signal: AbortSignal) => Promise<void> | void>();
	private singleListener: ((event: AgentEvent, signal: AbortSignal) => Promise<void> | void) | null = null;
	private secondListener: ((event: AgentEvent, signal: AbortSignal) => Promise<void> | void) | null = null;
	private readonly steeringQueue: PendingMessageQueue;
	private readonly followUpQueue: PendingMessageQueue;

	public convertToLlm: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;
	public transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
	public streamFunction: StreamFn;
	public getApiKey?: (provider: string) => Promise<string | undefined> | string | undefined;
	public onPayload?: SimpleStreamOptions["onPayload"];
	public onResponse?: SimpleStreamOptions["onResponse"];
	public onProviderStreamEvent?: SimpleStreamOptions["onProviderStreamEvent"];
	public beforeToolCall?: (
		context: BeforeToolCallContext,
		signal?: AbortSignal,
	) => Promise<BeforeToolCallResult | undefined>;
	public afterToolCall?: (
		context: AfterToolCallContext,
		signal?: AbortSignal,
	) => Promise<AfterToolCallResult | undefined>;
	/** The error text of a call naming a tool the agent does not have (`AgentLoopConfig.missingToolError`). */
	public missingToolError?: AgentLoopConfig["missingToolError"];
	/** Lets read-only tool calls start while the assistant message is still streaming. See {@link EarlyToolExecution}. */
	public earlyToolExecution?: EarlyToolExecution;
	public finishTurn?: FinishTurn;
	public prepareRequest?: PrepareRequest;
	public prepareNextTurn?: (
		signal?: AbortSignal,
	) => Promise<AgentLoopTurnUpdate | undefined> | AgentLoopTurnUpdate | undefined;
	public prepareNextTurnWithContext?: (
		context: PrepareNextTurnContext,
		signal?: AbortSignal,
	) => Promise<AgentLoopTurnUpdate | undefined> | AgentLoopTurnUpdate | undefined;
	private activeRun?: ActiveRun;
	/** Session identifier forwarded to providers for cache-aware backends. */
	public sessionId?: string;
	/** Optional per-level thinking token budgets forwarded to the stream function. */
	public thinkingBudgets?: ThinkingBudgets;
	/** Preferred transport forwarded to the stream function. */
	public transport: Transport;
	/** Optional cap for provider-requested retry delays. */
	public maxRetryDelayMs?: number;
	/** Tool execution strategy for assistant messages that contain multiple tool calls. */
	public toolExecution: ToolExecutionMode;
	/** Request identity forwarded to the stream function, over `DEFAULT_AGENT_IDENTITY`. */
	public identity?: ClientIdentity;

	constructor(options: AgentOptions) {
		// Older compiled consumers may omit options or streamFn even though the current API requires them.
		const runtimeOptions: Partial<AgentOptions> = options ?? {};
		this._state = createMutableAgentState(runtimeOptions.initialState);
		this.convertToLlm = runtimeOptions.convertToLlm ?? defaultConvertToLlm;
		this.transformContext = runtimeOptions.transformContext;
		this.streamFunction = runtimeOptions.streamFn ?? getDefaultStreamFn();
		this.getApiKey = runtimeOptions.getApiKey;
		this.onPayload = runtimeOptions.onPayload;
		this.onResponse = runtimeOptions.onResponse;
		this.onProviderStreamEvent = runtimeOptions.onProviderStreamEvent;
		this.beforeToolCall = runtimeOptions.beforeToolCall;
		this.afterToolCall = runtimeOptions.afterToolCall;
		this.missingToolError = runtimeOptions.missingToolError;
		this.earlyToolExecution = runtimeOptions.earlyToolExecution;
		this.finishTurn = runtimeOptions.finishTurn;
		this.prepareRequest = runtimeOptions.prepareRequest;
		this.prepareNextTurn = runtimeOptions.prepareNextTurn;
		this.prepareNextTurnWithContext = runtimeOptions.prepareNextTurnWithContext;
		this.steeringQueue = new PendingMessageQueue(runtimeOptions.steeringMode ?? "one-at-a-time");
		this.followUpQueue = new PendingMessageQueue(runtimeOptions.followUpMode ?? "one-at-a-time");
		this.sessionId = runtimeOptions.sessionId;
		this.thinkingBudgets = runtimeOptions.thinkingBudgets;
		this.transport = runtimeOptions.transport ?? "auto";
		this.maxRetryDelayMs = runtimeOptions.maxRetryDelayMs;
		this.toolExecution = runtimeOptions.toolExecution ?? "parallel";
		this.identity = runtimeOptions.identity;
	}

	/**
	 * Subscribe to agent lifecycle events.
	 *
	 * Listener promises are awaited in subscription order and are included in
	 * the current run's settlement. Listeners also receive the active abort
	 * signal for the current run.
	 *
	 * `agent_end` is the final emitted event for a run, but the agent does not
	 * become idle until all awaited listeners for that event have settled.
	 */
	private syncFastListeners(): void {
		const size = this.listeners.size;
		if (size === 0) {
			this.singleListener = null;
			this.secondListener = null;
			return;
		}
		if (size === 1) {
			for (const listener of this.listeners) {
				this.singleListener = listener;
				this.secondListener = null;
				return;
			}
		}
		if (size === 2) {
			let first: ((event: AgentEvent, signal: AbortSignal) => Promise<void> | void) | null = null;
			for (const listener of this.listeners) {
				if (first === null) {
					first = listener;
				} else {
					this.singleListener = first;
					this.secondListener = listener;
					return;
				}
			}
		}
		this.singleListener = null;
		this.secondListener = null;
	}

	subscribe(listener: (event: AgentEvent, signal: AbortSignal) => Promise<void> | void): () => void {
		this.listeners.add(listener);
		this.syncFastListeners();
		return () => {
			this.listeners.delete(listener);
			this.syncFastListeners();
		};
	}

	/**
	 * Current agent state.
	 *
	 * Assigning `state.tools` or `state.messages` copies the provided top-level array.
	 */
	get state(): AgentState {
		return this._state;
	}

	/** Controls how queued steering messages are drained. */
	set steeringMode(mode: QueueMode) {
		this.steeringQueue.mode = mode;
	}

	get steeringMode(): QueueMode {
		return this.steeringQueue.mode;
	}

	/** Controls how queued follow-up messages are drained. */
	set followUpMode(mode: QueueMode) {
		this.followUpQueue.mode = mode;
	}

	get followUpMode(): QueueMode {
		return this.followUpQueue.mode;
	}

	/** Queue a message to be injected after the current assistant turn finishes. */
	steer(message: AgentMessage): void {
		this.steeringQueue.enqueue(message);
	}

	/** Queue a message to run only after the agent would otherwise stop. */
	followUp(message: AgentMessage): void {
		this.followUpQueue.enqueue(message);
	}

	/** Remove all queued steering messages. */
	clearSteeringQueue(): void {
		this.steeringQueue.clear();
	}

	/** Remove all queued follow-up messages. */
	clearFollowUpQueue(): void {
		this.followUpQueue.clear();
	}

	/** Remove all queued steering and follow-up messages, except those `keep` returns true for. */
	clearAllQueues(keep?: (message: AgentMessage) => boolean): void {
		this.steeringQueue.clear(keep);
		this.followUpQueue.clear(keep);
	}

	/** Returns true when either queue still contains pending messages. */
	hasQueuedMessages(): boolean {
		return this.steeringQueue.hasItems() || this.followUpQueue.hasItems();
	}

	/** Preview the messages selected for the next turn without consuming them. */
	peekQueuedMessages(): AgentMessage[] {
		const steering = this.steeringQueue.peek();
		return steering.length > 0 ? steering : this.followUpQueue.peek();
	}

	/** Active abort signal for the current run, if any. */
	get signal(): AbortSignal | undefined {
		return this.activeRun?.abortController.signal;
	}

	/** Abort the current run, if one is active. */
	abort(): void {
		this.activeRun?.abortController.abort();
	}

	/**
	 * Resolve when the current run and all awaited event listeners have finished.
	 *
	 * This resolves after `agent_end` listeners settle.
	 */
	waitForIdle(): Promise<void> {
		return this.activeRun?.promise ?? Promise.resolve();
	}

	/** Clear conversation state and queues while retaining the replayed prompt/tool baseline. */
	reset(): void {
		if (this.activeRun) {
			throw new Error("Agent is already processing. Wait for completion before resetting.");
		}

		const baseline = getCurrentSystemMessage(this._state.messages);
		this._state.messages = baseline ? [baseline] : [];
		this._state.isStreaming = false;
		this._state.streamingMessage = undefined;
		this._state.pendingToolCalls = new Set<string>();
		this._state.errorMessage = undefined;
		this.clearFollowUpQueue();
		this.clearSteeringQueue();
	}

	/** Start a new prompt from text, a single message, or a batch of messages. */
	async prompt(message: AgentMessage | AgentMessage[]): Promise<void>;
	async prompt(input: string, images?: ImageContent[]): Promise<void>;
	async prompt(input: string | AgentMessage | AgentMessage[], images?: ImageContent[]): Promise<void> {
		if (this.activeRun) {
			throw new Error(
				"Agent is already processing a prompt. Use steer() or followUp() to queue messages, or wait for completion.",
			);
		}
		const messages = this.normalizePromptInput(input, images);
		await this.runPromptMessages(messages);
	}

	/** Continue from the current transcript. The last message must be a user or tool-result message. */
	async continue(): Promise<void> {
		if (this.activeRun) {
			throw new Error("Agent is already processing. Wait for completion before continuing.");
		}

		const lastMessage = this._state.messages[this._state.messages.length - 1];
		if (!lastMessage || this._state.messages.every((message) => message.role === "system")) {
			throw new Error("No messages to continue from");
		}

		if (lastMessage.role === "assistant") {
			if (await this.runQueuedMessages()) return;
			throw new Error("Cannot continue from message role: assistant");
		}

		await this.runContinuation();
	}

	/**
	 * Start a run with the next queued messages, steering before follow-ups. Unlike {@link continue}, its first request
	 * has them also when the transcript ends with a user or tool-result message.
	 * @returns false, without a run, when nothing is queued
	 */
	async runQueuedMessages(): Promise<boolean> {
		if (this.activeRun) {
			throw new Error("Agent is already processing. Wait for completion before continuing.");
		}

		const queuedSteering = this.steeringQueue.drain();
		if (queuedSteering.length > 0) {
			await this.runPromptMessages(queuedSteering, { skipInitialSteeringPoll: true });
			return true;
		}

		const queuedFollowUps = this.followUpQueue.drain();
		if (queuedFollowUps.length > 0) {
			await this.runPromptMessages(queuedFollowUps);
			return true;
		}
		return false;
	}

	private normalizePromptInput(
		input: string | AgentMessage | AgentMessage[],
		images?: ImageContent[],
	): AgentMessage[] {
		if (Array.isArray(input)) {
			return input;
		}

		if (typeof input !== "string") {
			return [input];
		}

		const content: Array<TextContent | ImageContent> = [{ type: "text", text: input }];
		if (images && images.length > 0) {
			content.push(...images);
		}
		return [{ role: "user", content, timestamp: Date.now() }];
	}

	private async runPromptMessages(
		messages: AgentMessage[],
		options: { skipInitialSteeringPoll?: boolean } = {},
	): Promise<void> {
		await this.runWithLifecycle(async (signal) => {
			await runAgentLoop(
				messages,
				this.createContextSnapshot(),
				this.createLoopConfig(options),
				(event) => this.processEvents(event),
				signal,
				this.streamFunction,
				(model) => this.recordRequestModel(model),
			);
		});
	}

	private async runContinuation(): Promise<void> {
		await this.runWithLifecycle(async (signal) => {
			await runAgentLoopContinue(
				this.createContextSnapshot(),
				this.createLoopConfig(),
				(event) => this.processEvents(event),
				signal,
				this.streamFunction,
				(model) => this.recordRequestModel(model),
			);
		});
	}

	private recordRequestModel(model: Model<any>): void {
		if (this.activeRun) this.activeRun.requestModel = model;
	}

	private createContextSnapshot(): AgentContext {
		return {
			messages: this._state.messages.slice(),
			tools: this._state.tools.slice(),
		};
	}

	private createLoopConfig(options: { skipInitialSteeringPoll?: boolean } = {}): AgentLoopConfig {
		let skipInitialSteeringPoll = options.skipInitialSteeringPoll === true;
		return {
			model: this._state.model,
			reasoning: this._state.thinkingLevel === "off" ? undefined : this._state.thinkingLevel,
			sessionId: this.sessionId,
			onPayload: this.onPayload,
			onResponse: this.onResponse,
			onProviderStreamEvent: this.onProviderStreamEvent,
			transport: this.transport,
			thinkingBudgets: this.thinkingBudgets,
			maxRetryDelayMs: this.maxRetryDelayMs,
			identity: this.identity,
			toolExecution: this.toolExecution,
			beforeToolCall: this.beforeToolCall,
			afterToolCall: this.afterToolCall,
			missingToolError: this.missingToolError,
			earlyToolExecution: this.earlyToolExecution,
			finishTurn: this.finishTurn,
			prepareRequest: this.prepareRequest,
			prepareNextTurn:
				this.prepareNextTurnWithContext || this.prepareNextTurn
					? async (context) => {
							if (this.prepareNextTurnWithContext) {
								return await this.prepareNextTurnWithContext(context, this.signal);
							}
							return await this.prepareNextTurn?.(this.signal);
						}
					: undefined,
			convertToLlm: this.convertToLlm,
			transformContext: this.transformContext,
			getApiKey: this.getApiKey,
			getSteeringMessages: async () => {
				if (skipInitialSteeringPoll) {
					skipInitialSteeringPoll = false;
					return [];
				}
				return this.steeringQueue.drain();
			},
			getFollowUpMessages: async () => this.followUpQueue.drain(),
		};
	}

	private async runWithLifecycle(executor: (signal: AbortSignal) => Promise<void>): Promise<void> {
		if (this.activeRun) {
			throw new Error("Agent is already processing.");
		}

		const abortController = new AbortController();
		let resolvePromise = () => {};
		const promise = new Promise<void>((resolve) => {
			resolvePromise = resolve;
		});
		const run: ActiveRun = { promise, resolve: resolvePromise, abortController, phase: "between", messages: [] };
		this.activeRun = run;

		this._state.isStreaming = true;
		this._state.streamingMessage = undefined;
		this._state.errorMessage = undefined;

		try {
			await executor(abortController.signal);
		} catch (error) {
			const failure = run.listenerFailure ?? { error, aborted: abortController.signal.aborted };
			try {
				const needsTurn = run.phase === "between";
				run.phase = "closing";
				if (needsTurn) await this.processEvents({ type: "turn_start" });
				await this.handleRunFailure(run, failure.error, failure.aborted);
			} finally {
				// A reply that was still arriving has nobody left to read it.
				abortController.abort();
			}
		} finally {
			this.finishRun();
		}
		if (run.endFailure) throw run.endFailure.error;
	}

	private async handleRunFailure(run: ActiveRun, error: unknown, aborted: boolean): Promise<void> {
		const model = run.requestModel ?? this._state.model;
		const failureMessage = {
			role: "assistant",
			content: [{ type: "text", text: "" }],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: EMPTY_USAGE,
			stopReason: aborted ? "aborted" : "error",
			errorMessage: error instanceof Error ? error.message : String(error),
			timestamp: Date.now(),
		} satisfies AgentMessage;
		await this.processEvents({ type: "message_start", message: failureMessage });
		await this.processEvents({ type: "message_end", message: failureMessage });
		await this.processEvents({ type: "turn_end", message: failureMessage, toolResults: [] });
		await this.processEvents({ type: "agent_end", messages: run.messages });
	}

	private finishRun(): void {
		this._state.isStreaming = false;
		this._state.streamingMessage = undefined;
		this._state.pendingToolCalls = new Set<string>();
		this.activeRun?.resolve();
		this.activeRun = undefined;
	}

	/**
	 * Reduce internal state for a loop event, then call listeners in subscription order, awaiting each promise a
	 * listener returns before calling the next. Returns undefined when no listener returned a promise: streaming emits
	 * an event per delta, and an await per event and listener would cost more than the listeners. Never throws: a
	 * failure is returned as a rejected promise, as from an async function.
	 *
	 * `agent_end` only means no further loop events will be emitted. The run is
	 * considered idle later, after all awaited listeners for `agent_end` finish
	 * and `finishRun()` clears runtime-owned state.
	 */
	private processEvents(event: AgentEvent): Promise<void> | undefined {
		try {
			return this.processEventsSync(event);
		} catch (error) {
			this.failRun(event, error);
			return Promise.reject(error);
		}
	}

	/**
	 * A listener failed, which ends the run: cancel what still runs in it (the reply, other tools) right away. The run
	 * ends with this error, not with those the cancel causes. (The loop goes on when a progress update fails.)
	 */
	private failRun(event: AgentEvent, error: unknown): void {
		const run = this.activeRun;
		if (!run || run.listenerFailure || event.type === "tool_execution_update") return;
		run.listenerFailure = { error, aborted: run.abortController.signal.aborted };
		// (Not within the event being delivered: a provider that answers the abort with an event would send it from inside.)
		queueMicrotask(() => run.abortController.abort());
	}

	private processEventsSync(event: AgentEvent): Promise<void> | undefined {
		const run = this.activeRun;
		if (!run) throw new Error("Agent listener invoked outside active run");
		switch (event.type) {
			case "message_start":
				this._state.streamingMessage = event.message;
				break;

			case "message_update":
				this._state.streamingMessage = event.message;
				break;

			case "message_end":
				this._state.streamingMessage = undefined;
				this._state.messages.push(event.message);
				run.messages.push(event.message);
				break;

			case "tool_execution_start": {
				if (this._state.pendingToolCalls.has(event.toolCallId)) {
					run.repeatedToolCalls ??= new Map();
					const repeated = run.repeatedToolCalls;
					repeated.set(event.toolCallId, (repeated.get(event.toolCallId) ?? 0) + 1);
					break;
				}
				const pendingToolCalls = new Set(this._state.pendingToolCalls);
				pendingToolCalls.add(event.toolCallId);
				this._state.pendingToolCalls = pendingToolCalls;
				break;
			}

			case "tool_execution_end": {
				const repeated = run.repeatedToolCalls;
				const others = repeated?.get(event.toolCallId);
				if (repeated && others) {
					repeated.set(event.toolCallId, others - 1);
					break;
				}
				const pendingToolCalls = new Set(this._state.pendingToolCalls);
				pendingToolCalls.delete(event.toolCallId);
				this._state.pendingToolCalls = pendingToolCalls;
				break;
			}

			case "turn_end":
				run.requestModel = undefined;
				if (event.message.role === "assistant" && event.message.errorMessage) {
					this._state.errorMessage = event.message.errorMessage;
				}
				break;

			case "agent_end":
				this._state.streamingMessage = undefined;
				break;
		}

		if (run.phase === "closing" || event.type === "agent_end") {
			run.phase = "closing";
			return this.notifyBoundary(run, event);
		}
		if (event.type === "agent_start" || event.type === "turn_start" || event.type === "turn_end") {
			run.phase = event.type === "turn_start" ? "turn" : "between";
			return this.notifyBoundary(run, event);
		}
		const signal = run.abortController.signal;
		const single = this.singleListener;
		if (single !== null) {
			const second = this.secondListener;
			const result = single(event, signal);
			if (isPromiseLike(result)) {
				return this.awaitSingleListener(result, single, event, signal);
			}
			if (second === null) {
				// Fast path: the single listener did not subscribe another listener during dispatch.
				if (this.singleListener === single && this.secondListener === null) return undefined;
				if (this.listeners.size === 0) return undefined;
			} else if (this.singleListener === single && this.secondListener === second) {
				// Fast path for 2-listener setups (e.g. AgentSession + RPC/JSON/ACP stdout backpressure).
				const secondResult = second(event, signal);
				if (isPromiseLike(secondResult)) {
					return this.awaitTwoListeners(secondResult, single, second, event, signal);
				}
				if (this.singleListener === single && this.secondListener === second) return undefined;
				if (this.listeners.size === 0) return undefined;
				const listeners = this.listeners.values();
				for (let next = listeners.next(); !next.done; next = listeners.next()) {
					if (next.value === single || next.value === second) continue;
					const nextResult = next.value(event, signal);
					if (isPromiseLike(nextResult)) return this.awaitListeners(nextResult, listeners, event, signal);
				}
				return undefined;
			}
			// Listeners changed during dispatch: deliver to any remaining listeners in insertion order.
			const listeners = this.listeners.values();
			for (let next = listeners.next(); !next.done; next = listeners.next()) {
				if (next.value === single) continue;
				const nextResult = next.value(event, signal);
				if (isPromiseLike(nextResult)) return this.awaitListeners(nextResult, listeners, event, signal);
			}
			return undefined;
		}
		if (this.listeners.size === 0) return undefined;
		// The iterator, not a copy: listeners added or removed by a listener are seen as with for...of.
		const listeners = this.listeners.values();
		for (let next = listeners.next(); !next.done; next = listeners.next()) {
			const result = next.value(event, signal);
			if (isPromiseLike(result)) return this.awaitListeners(result, listeners, event, signal);
		}
		return undefined;
	}

	/** Deliver each boundary to all subscribers. A failure while closing cannot start another turn. */
	private async notifyBoundary(run: ActiveRun, event: AgentEvent): Promise<void> {
		for (const listener of this.listeners) {
			try {
				const pending = listener(event, run.abortController.signal);
				if (pending) await pending;
			} catch (error) {
				if (run.phase === "closing") run.endFailure ??= { error };
				else this.failRun(event, error);
			}
		}
		if (run.phase !== "closing" && run.listenerFailure) throw run.listenerFailure.error;
	}

	private async awaitTwoListeners(
		secondResult: PromiseLike<void>,
		first: (event: AgentEvent, signal: AbortSignal) => Promise<void> | void,
		second: (event: AgentEvent, signal: AbortSignal) => Promise<void> | void,
		event: AgentEvent,
		signal: AbortSignal,
	): Promise<void> {
		try {
			await secondResult;
			if (this.singleListener === first && this.secondListener === second) return;
			if (this.listeners.size === 0) return;
			for (const listener of this.listeners) {
				if (listener === first || listener === second) continue;
				const nextResult = listener(event, signal);
				if (isPromiseLike(nextResult)) await nextResult;
			}
		} catch (error) {
			this.failRun(event, error);
			throw error;
		}
	}

	private async awaitSingleListener(
		pending: PromiseLike<void>,
		single: (event: AgentEvent, signal: AbortSignal) => Promise<void> | void,
		event: AgentEvent,
		signal: AbortSignal,
	): Promise<void> {
		try {
			await pending;
			if ((this.singleListener === single && this.secondListener === null) || this.listeners.size === 0) return;
			const listeners = this.listeners.values();
			for (let next = listeners.next(); !next.done; next = listeners.next()) {
				if (next.value === single) continue;
				await next.value(event, signal);
			}
		} catch (error) {
			this.failRun(event, error);
			throw error;
		}
	}

	private async awaitListeners(
		pending: PromiseLike<void>,
		listeners: Iterator<(event: AgentEvent, signal: AbortSignal) => Promise<void> | void>,
		event: AgentEvent,
		signal: AbortSignal,
	): Promise<void> {
		try {
			await pending;
			for (let next = listeners.next(); !next.done; next = listeners.next()) {
				await next.value(event, signal);
			}
		} catch (error) {
			this.failRun(event, error);
			throw error;
		}
	}
}

function isPromiseLike(value: unknown): value is PromiseLike<void> {
	return (
		(typeof value === "object" || typeof value === "function") &&
		value !== null &&
		typeof (value as { then?: unknown }).then === "function"
	);
}
