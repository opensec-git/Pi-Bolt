/**
 * Agent loop that works with AgentMessage throughout.
 * Transforms to Message[] only at the LLM call boundary.
 */

import {
	type AssistantMessage,
	type AssistantMessageEvent,
	type ClientIdentity,
	EventStream,
	getTranscriptMeta,
	type JsonObject,
	type Model,
	mergeClientIdentity,
	normalizeContext,
	PI_ATTRIBUTION,
	type SystemMessage,
	setTranscriptMeta,
	type Tool,
	type ToolCall,
	type ToolResultMessage,
	type ToolStateChanges,
	toToolDeclaration,
	validateToolArguments,
} from "@earendil-works/pi-ai";
import { getDefaultStreamFn } from "./stream-fn.ts";
import type {
	AgentContext,
	AgentEvent,
	AgentLoopConfig,
	AgentLoopTurnUpdate,
	AgentMessage,
	AgentTool,
	AgentToolCall,
	AgentToolCallOutcome,
	AgentToolResult,
	EarlyToolExecution,
	PrepareNextTurnContext,
	StreamFn,
	ToolExecutionMode,
} from "./types.ts";

export type AgentEventSink = (event: AgentEvent) => Promise<void> | void;

/**
 * Request identity of agent loops: pi-ai's defaults with `client: "pi-agent-core"` and provider attribution to pi.
 * `AgentLoopConfig.identity` overrides it field by field.
 */
export const DEFAULT_AGENT_IDENTITY: ClientIdentity = { attribution: PI_ATTRIBUTION, client: "pi-agent-core" };

/**
 * Start an agent loop with a new prompt message.
 * The prompt is added to the context and events are emitted for it.
 */
export function agentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	return streamRun(config, signal, (emit, onRequest) =>
		runAgentLoop(prompts, context, config, emit, signal, streamFn, onRequest),
	);
}

/**
 * Continue an agent loop from the current context without adding a new message.
 * Used for retries - context already has user message or tool results.
 *
 * **Important:** The last message in context must convert to a `user` or `toolResult` message
 * via `convertToLlm`. If it doesn't, the LLM provider will reject the request.
 * This cannot be validated here since `convertToLlm` is only called once per turn.
 */
export function agentLoopContinue(
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	if (context.messages.length === 0) {
		throw new Error("Cannot continue: no messages in context");
	}

	if (context.messages[context.messages.length - 1].role === "assistant") {
		throw new Error("Cannot continue from message role: assistant");
	}

	return streamRun(config, signal, (emit, onRequest) =>
		runAgentLoopContinue(context, config, emit, signal, streamFn, onRequest),
	);
}

/** @param onRequest Called before each request with the model it goes to, after `prepareNextTurn` and `prepareRequest`. */
export async function runAgentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
	onRequest?: (model: Model<any>) => void,
): Promise<AgentMessage[]> {
	// (A copy: the caller may use its array again while the run goes on.)
	const initialMessages = declareToolChanges(context, prompts.slice());
	const newMessages: AgentMessage[] = [...initialMessages];
	const currentContext: AgentContext = {
		...context,
		messages: [...context.messages, ...initialMessages],
	};

	await emit({ type: "agent_start" });
	await emit({ type: "turn_start" });
	for (const message of initialMessages) {
		await emit({ type: "message_start", message });
		await emit({ type: "message_end", message });
	}

	await runLoop(currentContext, newMessages, config, signal, emit, streamFn ?? getDefaultStreamFn(), onRequest);
	return newMessages;
}

/** @param onRequest As for {@link runAgentLoop}. */
export async function runAgentLoopContinue(
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
	onRequest?: (model: Model<any>) => void,
): Promise<AgentMessage[]> {
	if (context.messages.length === 0) {
		throw new Error("Cannot continue: no messages in context");
	}

	if (context.messages[context.messages.length - 1].role === "assistant") {
		throw new Error("Cannot continue from message role: assistant");
	}

	const newMessages: AgentMessage[] = [];
	const currentContext: AgentContext = { ...context };

	await emit({ type: "agent_start" });
	await emit({ type: "turn_start" });

	await runLoop(currentContext, newMessages, config, signal, emit, streamFn ?? getDefaultStreamFn(), onRequest);
	return newMessages;
}

/** The events of `run` as a stream. A run that fails ends it with an error message, as a run of `Agent` does. */
function streamRun(
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	run: (emit: AgentEventSink, onRequest: (model: Model<any>) => void) => Promise<AgentMessage[]>,
): EventStream<AgentEvent, AgentMessage[]> {
	const stream = createAgentStream();
	const messages: AgentMessage[] = [];
	let inTurn = false;
	// Hooks may send a request to another model than the configured one: a failure names the one it went to.
	let model = config.model;
	run(
		(event) => {
			if (event.type === "message_end") messages.push(event.message);
			else if (event.type === "turn_start") inTurn = true;
			else if (event.type === "turn_end") {
				inTurn = false;
				model = config.model;
			}
			stream.push(event);
		},
		(requestModel) => {
			model = requestModel;
		},
	).then(
		(result) => stream.end(result),
		(error: unknown) => {
			// Queue polling can fail between turns. Give the error a turn of its own.
			if (!inTurn) stream.push({ type: "turn_start" });
			const message = failureMessage(
				model,
				signal?.aborted ? "aborted" : "error",
				error instanceof Error ? error.message : String(error),
			);
			stream.push({ type: "message_start", message });
			stream.push({ type: "message_end", message });
			stream.push({ type: "turn_end", message, toolResults: [] });
			stream.push({ type: "agent_end", messages: [...messages, message] });
		},
	);
	return stream;
}

function failureMessage(
	model: AgentLoopConfig["model"],
	stopReason: "error" | "aborted",
	errorMessage: string,
): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: "" }],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		errorMessage,
		timestamp: Date.now(),
	};
}

function createAgentStream(): EventStream<AgentEvent, AgentMessage[]> {
	return new EventStream<AgentEvent, AgentMessage[]>(
		(event: AgentEvent) => event.type === "agent_end",
		(event: AgentEvent) => (event.type === "agent_end" ? event.messages : []),
	);
}

/**
 * Main loop logic shared by agentLoop and agentLoopContinue.
 */
async function runLoop(
	initialContext: AgentContext,
	newMessages: AgentMessage[],
	initialConfig: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
	streamFunction: StreamFn,
	onRequest: ((model: Model<any>) => void) | undefined,
): Promise<void> {
	let currentContext = initialContext;
	let config = initialConfig;
	let lastCompletedTurn: PrepareNextTurnContext | undefined;
	let explicitContinuation = false;
	// Check for steering messages at start (user may have typed while waiting)
	let pendingMessages: AgentMessage[] = signal?.aborted ? [] : (await config.getSteeringMessages?.()) || [];

	// Outer loop: continues when queued follow-up messages arrive after agent would stop
	while (true) {
		let hasMoreToolCalls = true;

		// Inner loop: process tool calls and steering messages
		while (hasMoreToolCalls || pendingMessages.length > 0) {
			let preparedMessages: AgentMessage[] = [];
			if (lastCompletedTurn) {
				let nextTurnSnapshot: AgentLoopTurnUpdate | undefined;
				try {
					if (!signal?.aborted) nextTurnSnapshot = await config.prepareNextTurn?.(lastCompletedTurn);
				} catch (error) {
					// The run ends here, with the error as a turn of its own. The messages already taken from the queue
					// stay in the transcript.
					await emit({ type: "turn_start" });
					for (const message of pendingMessages) {
						await emit({ type: "message_start", message });
						await emit({ type: "message_end", message });
					}
					throw error;
				}
				if (nextTurnSnapshot) {
					currentContext = nextTurnSnapshot.context ?? currentContext;
					preparedMessages = nextTurnSnapshot.messages ?? [];
					config = {
						...config,
						model: nextTurnSnapshot.model ?? config.model,
						reasoning:
							nextTurnSnapshot.thinkingLevel === undefined
								? config.reasoning
								: nextTurnSnapshot.thinkingLevel === "off"
									? undefined
									: nextTurnSnapshot.thinkingLevel,
					};
				}
				// Preparation can be long-running (for example, compaction). Pick up steering
				// queued while it ran. Only poll again if the earlier poll returned nothing;
				// otherwise one-at-a-time mode would deliver two messages in this turn.
				if (pendingMessages.length === 0 && !signal?.aborted) {
					pendingMessages = (await config.getSteeringMessages?.()) || [];
				}
				await emit({ type: "turn_start" });
			}

			// Process prepared and queued messages before the next assistant response.
			for (const message of declareToolChanges(currentContext, [...preparedMessages, ...pendingMessages])) {
				await emit({ type: "message_start", message });
				await emit({ type: "message_end", message });
				currentContext.messages.push(message);
				newMessages.push(message);
			}
			pendingMessages = [];

			const requestUpdate =
				!signal?.aborted &&
				(await config.prepareRequest?.(
					{
						context: currentContext,
						model: config.model,
						thinkingLevel: config.reasoning ?? "off",
					},
					signal,
				));
			if (requestUpdate && !signal?.aborted) {
				if (requestUpdate.context) {
					const { tools } = currentContext;
					currentContext = requestUpdate.context;
					for (const message of declareToolChanges(currentContext, [])) {
						// A replacement transcript may omit tools the loop already announced. Repair its
						// declarations, but emit a new change only if the hook changed the executable set.
						if (!sameTools(tools, currentContext.tools)) {
							await emit({ type: "message_start", message });
							await emit({ type: "message_end", message });
							newMessages.push(message);
						}
						currentContext.messages.push(message);
					}
				}
				config = {
					...config,
					model: requestUpdate.model ?? config.model,
					reasoning:
						requestUpdate.thinkingLevel === undefined
							? config.reasoning
							: requestUpdate.thinkingLevel === "off"
								? undefined
								: requestUpdate.thinkingLevel,
				};
			}

			if (!signal?.aborted) onRequest?.(config.model);

			// Stream assistant response
			const earlyToolCalls =
				config.earlyToolExecution && currentContext.tools?.length
					? new EarlyToolCalls(currentContext.tools, config.earlyToolExecution, signal)
					: undefined;
			let message: AssistantMessage;
			try {
				message = await streamAssistantResponse(
					currentContext,
					config,
					signal,
					emit,
					streamFunction,
					earlyToolCalls,
				);
			} catch (error) {
				earlyToolCalls?.discard();
				throw error;
			}
			newMessages.push(message);

			if (message.stopReason === "error" || message.stopReason === "aborted") {
				earlyToolCalls?.discard();
				lastCompletedTurn = {
					message,
					toolResults: [],
					context: currentContext,
					newMessages,
				};
				await config.finishTurn?.(lastCompletedTurn, signal);
				await emit({ type: "turn_end", message, toolResults: [] });
				await emit({ type: "agent_end", messages: newMessages });
				return;
			}

			// Check for tool calls
			const toolCalls: ToolCall[] = [];
			const messageContent = message.content;
			for (let i = 0; i < messageContent.length; i++) {
				const block = messageContent[i]!;
				if (block.type === "toolCall") toolCalls.push(block);
			}

			const toolResults: ToolResultMessage[] = [];
			hasMoreToolCalls = false;
			if (toolCalls.length > 0) {
				// A "length" stop means the output was cut off by the token limit, so
				// every tool call in the message may carry truncated arguments. Fail
				// them all instead of executing potentially borked calls.
				let executedToolBatch: ExecutedToolCallBatch;
				try {
					executedToolBatch =
						message.stopReason === "length"
							? await failToolCallsFromTruncatedMessage(toolCalls, emit)
							: await executeToolCalls(currentContext, message, toolCalls, config, signal, emit, earlyToolCalls);
				} finally {
					earlyToolCalls?.discard();
				}
				toolResults.push(...executedToolBatch.messages);
				hasMoreToolCalls = !executedToolBatch.terminate;

				for (const result of toolResults) {
					currentContext.messages.push(result);
					newMessages.push(result);
				}
			} else {
				earlyToolCalls?.discard();
			}

			lastCompletedTurn = {
				message,
				toolResults,
				context: currentContext,
				newMessages,
			};
			const decision = await config.finishTurn?.(lastCompletedTurn, signal);
			await emit({ type: "turn_end", message, toolResults });

			if (decision?.action === "end") {
				await emit({ type: "agent_end", messages: newMessages });
				return;
			}

			explicitContinuation = decision?.action === "continue";
			// A cancelled tool batch still gets its terminal aborted turn. Leave new input for the next run.
			if (!signal?.aborted) pendingMessages = (await config.getSteeringMessages?.()) || [];
			if (hasMoreToolCalls || pendingMessages.length > 0) {
				explicitContinuation = false;
			}
		}

		// Agent would stop here. Check for follow-up messages.
		const followUpMessages = signal?.aborted ? [] : (await config.getFollowUpMessages?.()) || [];
		if (followUpMessages.length > 0) {
			// Set as pending so inner loop processes them
			explicitContinuation = false;
			pendingMessages = followUpMessages;
			continue;
		}

		// No natural request was selected, so fulfill the continuation decision with one context-only turn.
		if (explicitContinuation) {
			explicitContinuation = false;
			continue;
		}

		// No more messages, exit
		break;
	}

	await emit({ type: "agent_end", messages: newMessages });
}

/**
 * Declare tool loadout changes to the model.
 *
 * `context.tools` is what the runtime can execute; the transcript's system messages declare
 * what the model may call. Before each request the difference becomes `toolsAdded` and
 * `toolsRemoved` on a system message. When a pending system message exists, its tool fields
 * are treated as intent and replaced with the delta between the committed transcript and
 * the executable set, so replay always yields exactly `context.tools`. Otherwise a new
 * system message is inserted before the first non-system pending message.
 */
function declareToolChanges(context: AgentContext, pendingMessages: AgentMessage[]): AgentMessage[] {
	let systemIndex = -1;
	for (let i = pendingMessages.length - 1; i >= 0; i--) {
		if (pendingMessages[i].role === "system") {
			systemIndex = i;
			break;
		}
	}
	const pending = pendingMessages[systemIndex] as SystemMessage | undefined;
	const baseline = pending
		? pendingMessages.map((message, index) =>
				index === systemIndex ? withToolChanges(pending, NO_CHANGES) : message,
			)
		: pendingMessages;
	const changes = getToolChanges(getDeclaredTools(context.messages, baseline), context.tools ?? []);
	const unchanged = changes.toolsAdded.length === 0 && changes.toolsRemoved.length === 0;

	if (pending) {
		// Keep the caller's message object when it already declares no tool changes.
		if (unchanged && !pending.toolsAdded?.length && !pending.toolsRemoved?.length) return pendingMessages;
		return baseline.map((message, index) => (index === systemIndex ? withToolChanges(pending, changes) : message));
	}
	if (unchanged) return pendingMessages;
	const update = withToolChanges({ role: "system", content: "", timestamp: Date.now() }, changes);
	const insertIndex = pendingMessages.findIndex((message) => message.role !== "system");
	const index = insertIndex === -1 ? pendingMessages.length : insertIndex;
	return [...pendingMessages.slice(0, index), update, ...pendingMessages.slice(index)];
}

function sameTools(a: readonly Tool[] = [], b: readonly Tool[] = []): boolean {
	return a === b || (a.length === b.length && a.every((tool, index) => tool === b[index]));
}

const NO_CHANGES: ToolStateChanges = { toolsAdded: [], toolsRemoved: [] };

function applySystemToolDelta(tools: Map<string, Tool>, message: AgentMessage): void {
	if (message.role !== "system") return;
	const sys = message as SystemMessage;
	const removed = sys.toolsRemoved;
	if (removed !== undefined) {
		for (let j = 0; j < removed.length; j++) tools.delete(removed[j]!.name);
	}
	const added = sys.toolsAdded;
	if (added !== undefined) {
		for (let j = 0; j < added.length; j++) {
			const tool = added[j]!;
			tools.set(tool.name, tool);
		}
	}
}

/** `getCurrentTools([...transcript, ...pending])` without copying the transcript: the tools its system messages declare. */
function getDeclaredTools(transcript: readonly AgentMessage[], pending: readonly AgentMessage[]): Tool[] {
	// Read again for every request: a caller may have replaced or changed any message of its list.
	const tools = new Map<string, Tool>();
	for (let i = 0; i < transcript.length; i++) applySystemToolDelta(tools, transcript[i]!);
	for (let i = 0; i < pending.length; i++) applySystemToolDelta(tools, pending[i]!);
	return [...tools.values()];
}

/**
 * Allocation-free structural equality for plain JSON schema values (`previous` came from `toToolDeclaration`, so it is
 * already JSON-normalized). Returns false on any special/non-plain value (`toJSON`, `undefined`, functions, etc.) so
 * callers fall back to `declarationKey` for exact JSON semantics.
 */
function plainJsonEqual(a: unknown, b: unknown): boolean {
	if (a === b) {
		return (
			typeof a === "string" || typeof a === "boolean" || a === null || (typeof a === "number" && Number.isFinite(a))
		);
	}
	if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
	if (Array.isArray(a)) {
		if (!Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) {
			if (!plainJsonEqual(a[i], b[i])) return false;
		}
		return true;
	}
	if (Array.isArray(b)) return false;
	if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
	if (typeof (b as { toJSON?: unknown }).toJSON === "function") return false;
	const recA = a as Record<string, unknown>;
	const recB = b as Record<string, unknown>;
	let countA = 0;
	for (const key in recA) {
		if (!Object.hasOwn(recA, key)) continue;
		if (!Object.hasOwn(recB, key)) return false;
		if (!plainJsonEqual(recA[key], recB[key])) return false;
		countA++;
	}
	let countB = 0;
	for (const key in recB) {
		if (!Object.hasOwn(recB, key)) continue;
		countB++;
	}
	return countA === countB;
}

const EMPTY_TOOL_CHANGES: ToolStateChanges = { toolsAdded: [], toolsRemoved: [] };

/**
 * `JSON.stringify(toToolDeclaration(tool))`, which is what `declarationsEqual` compares, with one serialization instead of
 * a JSON round-trip and a serialization: serializing the parsed copy of `parameters` gives the same text as serializing
 * `parameters`. Computed again on every request, so a schema changed in place is seen. Parameters that do not serialize to
 * JSON text (undefined, a function, or a `toJSON` method) take the original path, which throws the same errors.
 */
function declarationKey(tool: Tool): string {
	const parameters: unknown = tool.parameters;
	if (
		parameters === undefined ||
		typeof parameters === "function" ||
		typeof parameters === "symbol" ||
		typeof (parameters as { toJSON?: unknown } | null)?.toJSON === "function"
	) {
		return JSON.stringify(toToolDeclaration(tool));
	}
	return JSON.stringify({
		name: tool.name,
		description: tool.description,
		parameters,
		...(tool.constrainedSampling === undefined ? {} : { constrainedSampling: tool.constrainedSampling }),
	});
}

/** Without the later tools of a name: a call runs the first one (`findTool`), so that is the one to declare. */
function firstOfEachName(tools: readonly Tool[]): readonly Tool[] {
	const names = new Set<string>();
	for (let i = 0; i < tools.length; i++) names.add(tools[i]!.name);
	if (names.size === tools.length) return tools;
	return tools.filter((tool) => names.delete(tool.name));
}

/**
 * `getToolStateChanges(previous, current.map(toToolDeclaration))`, serializing each declaration once instead of round-tripping
 * and serializing both sides of every comparison again (about nine JSON passes per tool per request).
 */
function getToolChanges(previous: readonly Tool[], executable: readonly Tool[]): ToolStateChanges {
	let current = executable;
	if (previous.length === 0) {
		return {
			toolsAdded: firstOfEachName(current).map(toToolDeclaration),
			toolsRemoved: [],
		};
	}
	if (current.length === 0) {
		return {
			toolsAdded: [],
			toolsRemoved: previous.map((tool) => ({ name: tool.name })),
		};
	}
	// Allocation-free fast path for the common case: same tool list in the same order with unchanged schemas.
	if (previous.length === current.length) {
		let allMatch = true;
		for (let i = 0; i < previous.length; i++) {
			const prev = previous[i]!;
			const curr = current[i]!;
			if (prev === curr) continue;
			if (
				prev.name !== curr.name ||
				prev.description !== curr.description ||
				// Absent on both sides (most tools): equal, as declarationKey() leaves the field out of both.
				(prev.constrainedSampling === undefined
					? curr.constrainedSampling !== undefined
					: !plainJsonEqual(prev.constrainedSampling, curr.constrainedSampling)) ||
				!plainJsonEqual(prev.parameters, curr.parameters)
			) {
				allMatch = false;
				break;
			}
		}
		if (allMatch) return EMPTY_TOOL_CHANGES;
	}
	current = firstOfEachName(current);
	const currentKeys = new Array<string | undefined>(current.length);
	const currentKey = (index: number): string => {
		let key = currentKeys[index];
		if (key === undefined) {
			key = declarationKey(current[index]!);
			currentKeys[index] = key;
		}
		return key;
	};
	const previousKeys = new Map<Tool, string>();
	const previousKey = (tool: Tool): string => {
		let key = previousKeys.get(tool);
		if (key === undefined) {
			key = declarationKey(tool);
			previousKeys.set(tool, key);
		}
		return key;
	};
	const previousTools = new Map(previous.map((tool) => [tool.name, tool]));
	const currentIndexes = new Map(current.map((tool, index) => [tool.name, index]));
	return {
		toolsAdded: current
			.filter((tool, index) => {
				const previousTool = previousTools.get(tool.name);
				return (
					previousTool === undefined || (previousTool !== tool && previousKey(previousTool) !== currentKey(index))
				);
			})
			.map(toToolDeclaration),
		toolsRemoved: previous
			.filter((tool) => {
				const currentIndex = currentIndexes.get(tool.name);
				return (
					currentIndex === undefined ||
					(current[currentIndex] !== tool && previousKey(tool) !== currentKey(currentIndex))
				);
			})
			.map((tool) => ({ name: tool.name })),
	};
}

/** Copy a system message with its tool fields replaced by `changes`; empty lists omit the field. */
function withToolChanges(message: SystemMessage, { toolsAdded, toolsRemoved }: ToolStateChanges): SystemMessage {
	const { toolsAdded: _added, toolsRemoved: _removed, ...rest } = message;
	return {
		...rest,
		...(toolsAdded.length > 0 ? { toolsAdded } : {}),
		...(toolsRemoved.length > 0 ? { toolsRemoved } : {}),
	};
}

/** Finish a turn cancelled during preparation without dispatching an already-cancelled request. */
async function abortedResponse(
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
): Promise<AssistantMessage> {
	const message = failureMessage(config.model, "aborted", "Operation aborted");
	message.thinkingLevel = config.reasoning ?? "off";
	context.messages.push(message);
	await emit({ type: "message_start", message: { ...message } });
	await emit({ type: "message_end", message });
	return message;
}

/**
 * Stream an assistant response from the LLM.
 * This is where AgentMessage[] gets transformed to Message[] for the LLM.
 */
async function streamAssistantResponse(
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
	streamFunction: StreamFn,
	earlyToolCalls: EarlyToolCalls | undefined,
): Promise<AssistantMessage> {
	if (signal?.aborted) return abortedResponse(context, config, emit);
	// Apply context transform if configured (AgentMessage[] → AgentMessage[])
	let messages = context.messages;
	if (config.transformContext) {
		messages = await config.transformContext(messages, signal);
		if (signal?.aborted) return abortedResponse(context, config, emit);
	}

	// Convert to LLM-compatible messages (AgentMessage[] → Message[])
	let llmMessages = await config.convertToLlm(messages);
	if (signal?.aborted) return abortedResponse(context, config, emit);
	if ((llmMessages as readonly unknown[]) === context.messages) {
		// The reply is added to context.messages while it streams. The request gets a list of its own: a stream function
		// may read its context at any time, also after its first event.
		const meta = getTranscriptMeta(llmMessages);
		llmMessages = llmMessages.slice();
		if (meta) setTranscriptMeta(llmMessages, meta);
	}

	const llmContext = normalizeContext({ messages: llmMessages });

	// Resolve API key (important for expiring tokens)
	const resolvedApiKey =
		(config.getApiKey ? await config.getApiKey(config.model.provider) : undefined) || config.apiKey;
	if (signal?.aborted) return abortedResponse(context, config, emit);

	const response = await streamFunction(config.model, llmContext, {
		...config,
		apiKey: resolvedApiKey,
		identity: mergeClientIdentity(DEFAULT_AGENT_IDENTITY, config.identity),
		signal,
	});
	if (
		config.skipTextDeltas &&
		typeof (response as { suppressToolcallDeltas?: () => void }).suppressToolcallDeltas === "function"
	) {
		if (!earlyToolCalls) {
			(response as { suppressToolcallDeltas: () => void }).suppressToolcallDeltas();
		} else {
			earlyToolCalls.setOnClose(() => {
				(response as { suppressToolcallDeltas: () => void }).suppressToolcallDeltas();
			});
		}
	}
	// Record the requested level, whichever stream function answered.
	const result = async () => {
		const msg = await response.result();
		msg.thinkingLevel = config.reasoning ?? "off";
		return msg;
	};

	let partialMessage: AssistantMessage | null = null;
	let addedPartial = false;
	let terminalMessage: AssistantMessage | null = null;

	const handleStreamEvent = (event: AssistantMessageEvent): boolean | undefined | Promise<boolean> | Promise<void> => {
		switch (event.type) {
			case "start":
				partialMessage = event.partial;
				context.messages.push(partialMessage);
				addedPartial = true;
				return emit({ type: "message_start", message: { ...partialMessage } }) as Promise<void> | undefined;

			case "text_start":
			case "text_delta":
			case "text_end":
			case "thinking_start":
			case "thinking_delta":
			case "thinking_end":
			case "toolcall_start":
			case "toolcall_delta":
			case "toolcall_end":
				if (partialMessage) {
					partialMessage = event.partial;
					context.messages[context.messages.length - 1] = partialMessage;
					if (
						earlyToolCalls &&
						(event.type === "toolcall_start" || event.type === "toolcall_delta" || event.type === "toolcall_end")
					) {
						earlyToolCalls.observe(event);
					}
					// One event per delta: await only a sink that returned a promise.
					return emit({
						type: "message_update",
						assistantMessageEvent: event,
						message: { ...partialMessage },
					}) as Promise<void> | undefined;
				}
				return undefined;

			case "done":
			case "error":
				return result().then<boolean>(async (finalMessage) => {
					if (addedPartial) {
						context.messages[context.messages.length - 1] = finalMessage;
					} else {
						context.messages.push(finalMessage);
					}
					if (!addedPartial) {
						await emit({ type: "message_start", message: { ...finalMessage } });
					}
					await emit({ type: "message_end", message: finalMessage });
					terminalMessage = finalMessage;
					return false;
				});
		}
	};

	const consumable = response as {
		consume?: (
			onEvent: (event: AssistantMessageEvent) => boolean | undefined | Promise<boolean> | Promise<void>,
		) => Promise<void>;
	};
	if (typeof consumable.consume === "function") {
		await consumable.consume(handleStreamEvent);
	} else {
		for await (const event of response) {
			const res = handleStreamEvent(event);
			if (res !== undefined) {
				if (res === false) break;
				if (typeof (res as PromiseLike<unknown>).then === "function") {
					const awaited = await res;
					if (awaited === false) break;
				}
			}
		}
	}

	if (terminalMessage !== null) {
		return terminalMessage;
	}

	const finalMessage = await result();
	if (addedPartial) {
		context.messages[context.messages.length - 1] = finalMessage;
	} else {
		context.messages.push(finalMessage);
		await emit({ type: "message_start", message: { ...finalMessage } });
	}
	await emit({ type: "message_end", message: finalMessage });
	return finalMessage;
}

/**
 * Fail all tool calls from an assistant message that was truncated by the
 * output token limit. Streamed tool-call arguments are finalized with a
 * best-effort JSON salvage parser, so a truncated message can yield tool calls
 * whose arguments parse and validate but are silently incomplete. None of them
 * are safe to execute; report each as an error so the model can re-issue them.
 */
async function failToolCallsFromTruncatedMessage(
	toolCalls: AgentToolCall[],
	emit: AgentEventSink,
): Promise<ExecutedToolCallBatch> {
	const messages: ToolResultMessage[] = [];
	for (const toolCall of toolCalls) {
		await emit({
			type: "tool_execution_start",
			toolCallId: toolCall.id,
			toolName: toolCall.name,
			args: toolCall.arguments,
		});
		const finalized: FinalizedToolCallOutcome = {
			toolCall,
			result: createErrorToolResult(
				`Tool call "${toolCall.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`,
			),
			isError: true,
		};
		await emitToolExecutionEnd(finalized, emit);
		const toolResultMessage = createToolResultMessage(finalized);
		await emitToolResultMessage(toolResultMessage, emit);
		messages.push(toolResultMessage);
	}
	return { messages, terminate: false };
}

/**
 * Execute tool calls from an assistant message.
 */
async function executeToolCalls(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	toolCalls: ToolCall[],
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
	earlyToolCalls: EarlyToolCalls | undefined,
): Promise<ExecutedToolCallBatch> {
	if (config.toolExecution === "sequential") {
		return executeToolCallsSequential(
			currentContext,
			assistantMessage,
			toolCalls,
			config,
			signal,
			emit,
			earlyToolCalls,
		);
	}
	// A call to a sequential tool is a barrier (upstream #11950): the calls before it finish first, it runs alone,
	// and the calls after it start once it has finished. The calls between barriers still run in parallel, so
	// `bash, read, read, bash` runs as bash, both reads together, then bash; a read sees what the bash before it wrote.
	const messages: ToolResultMessage[] = [];
	let terminate = toolCalls.length > 0;
	for (const segment of splitAtSequentialToolCalls(currentContext, toolCalls)) {
		const execute = segment.mode === "sequential" ? executeToolCallsSequential : executeToolCallsParallel;
		const batch = await execute(
			currentContext,
			assistantMessage,
			segment.toolCalls,
			config,
			signal,
			emit,
			earlyToolCalls,
		);
		// No early exit on abort: later segments record an "Operation aborted" result for each call, so every call
		// keeps a result.
		messages.push(...batch.messages);
		terminate = terminate && batch.terminate;
	}
	return { messages, terminate };
}

type ToolCallSegment = {
	mode: ToolExecutionMode;
	toolCalls: AgentToolCall[];
};

/**
 * Split a message's tool calls into segments that run one after another: each call to a tool with
 * `executionMode: "sequential"` is a segment of its own, and each run of other calls between them is one parallel
 * segment.
 */
function buildToolMap(tools: readonly AgentTool<any>[] | undefined): Map<string, AgentTool<any>> | undefined {
	if (!tools || tools.length <= 8) return undefined;
	const map = new Map<string, AgentTool<any>>();
	for (let i = 0; i < tools.length; i++) {
		const t = tools[i]!;
		if (!map.has(t.name)) map.set(t.name, t);
	}
	return map;
}

function findTool(
	tools: readonly AgentTool<any>[],
	name: string,
	toolMap?: Map<string, AgentTool<any>>,
): AgentTool<any> | undefined {
	if (toolMap) return toolMap.get(name);
	for (let i = 0; i < tools.length; i++) {
		if (tools[i]!.name === name) return tools[i];
	}
	return undefined;
}

function splitAtSequentialToolCalls(currentContext: AgentContext, toolCalls: AgentToolCall[]): ToolCallSegment[] {
	const segments: ToolCallSegment[] = [];
	const tools = currentContext.tools ?? [];
	const toolMap = buildToolMap(tools);
	for (const toolCall of toolCalls) {
		const sequential = findTool(tools, toolCall.name, toolMap)?.executionMode === "sequential";
		const last = segments.at(-1);
		if (!sequential && last?.mode === "parallel") last.toolCalls.push(toolCall);
		else segments.push({ mode: sequential ? "sequential" : "parallel", toolCalls: [toolCall] });
	}
	return segments;
}

type ExecutedToolCallBatch = {
	messages: ToolResultMessage[];
	terminate: boolean;
};

async function executeToolCallsSequential(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	toolCalls: AgentToolCall[],
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
	earlyToolCalls: EarlyToolCalls | undefined,
): Promise<ExecutedToolCallBatch> {
	const finalizedCalls: FinalizedToolCallOutcome[] = [];
	const messages: ToolResultMessage[] = [];
	const tools = currentContext.tools ?? [];
	const toolMap = buildToolMap(tools);

	for (const toolCall of toolCalls) {
		earlyToolCalls?.startSegment();
		const startPending = emit({
			type: "tool_execution_start",
			toolCallId: toolCall.id,
			toolName: toolCall.name,
			args: toolCall.arguments,
		});
		if (startPending) await startPending;

		const preparation = await prepareToolCall(
			currentContext,
			assistantMessage,
			toolCall,
			config,
			signal,
			tools,
			toolMap,
		);
		let finalized: FinalizedToolCallOutcome;
		if (preparation.kind === "immediate") {
			earlyToolCalls?.drop(toolCall.id);
			finalized = {
				toolCall,
				result: preparation.result,
				isError: preparation.isError,
			};
		} else {
			const onUpdate = emitToolExecutionUpdate(toolCall, emit);
			const early = earlyToolCalls?.take(preparation, onUpdate);
			const executed = early ? await early : await executePreparedToolCall(preparation, signal, onUpdate);
			finalized = await finalizeExecutedToolCall(
				currentContext,
				assistantMessage,
				preparation,
				executed,
				config,
				signal,
			);
		}

		const endPending = emitToolExecutionEnd(finalized, emit);
		if (endPending) await endPending;
		const toolResultMessage = createToolResultMessage(finalized);
		const msgPending = emitToolResultMessage(toolResultMessage, emit);
		if (msgPending) await msgPending;
		finalizedCalls.push(finalized);
		messages.push(toolResultMessage);
	}

	return {
		messages,
		terminate: shouldTerminateToolBatch(finalizedCalls),
	};
}

async function executeToolCallsParallel(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	toolCalls: AgentToolCall[],
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
	earlyToolCalls: EarlyToolCalls | undefined,
): Promise<ExecutedToolCallBatch> {
	earlyToolCalls?.startSegment();
	const finalizedCalls: FinalizedToolCallEntry[] = [];
	const tools = currentContext.tools ?? [];
	const toolMap = buildToolMap(tools);

	for (const toolCall of toolCalls) {
		const startPending = emit({
			type: "tool_execution_start",
			toolCallId: toolCall.id,
			toolName: toolCall.name,
			args: toolCall.arguments,
		});
		if (startPending) await startPending;

		const preparation = await prepareToolCall(
			currentContext,
			assistantMessage,
			toolCall,
			config,
			signal,
			tools,
			toolMap,
		);
		if (preparation.kind === "immediate") {
			earlyToolCalls?.drop(toolCall.id);
			const finalized = {
				toolCall,
				result: preparation.result,
				isError: preparation.isError,
			} satisfies FinalizedToolCallOutcome;
			const endPending = emitToolExecutionEnd(finalized, emit);
			if (endPending) await endPending;
			finalizedCalls.push(finalized);
			continue;
		}

		finalizedCalls.push(async () => {
			if (signal?.aborted) {
				const finalized = {
					toolCall,
					result: createErrorToolResult("Operation aborted"),
					isError: true,
				} satisfies FinalizedToolCallOutcome;
				const endPending = emitToolExecutionEnd(finalized, emit);
				if (endPending) await endPending;
				return finalized;
			}
			const onUpdate = emitToolExecutionUpdate(toolCall, emit);
			const early = earlyToolCalls?.take(preparation, onUpdate);
			const executed = early ? await early : await executePreparedToolCall(preparation, signal, onUpdate);
			const finalized = await finalizeExecutedToolCall(
				currentContext,
				assistantMessage,
				preparation,
				executed,
				config,
				signal,
			);
			const endPending = emitToolExecutionEnd(finalized, emit);
			if (endPending) await endPending;
			return finalized;
		});
	}

	const runningCalls = finalizedCalls.map((entry) => (typeof entry === "function" ? entry() : Promise.resolve(entry)));
	let orderedFinalizedCalls: FinalizedToolCallOutcome[];
	try {
		orderedFinalizedCalls = await Promise.all(runningCalls);
	} catch (error) {
		// The run ends with this error, but not before the other tools: their events belong to it, not to the next run.
		await Promise.allSettled(runningCalls);
		throw error;
	}
	const messages: ToolResultMessage[] = [];
	for (const finalized of orderedFinalizedCalls) {
		const toolResultMessage = createToolResultMessage(finalized);
		const msgPending = emitToolResultMessage(toolResultMessage, emit);
		if (msgPending) await msgPending;
		messages.push(toolResultMessage);
	}

	return {
		messages,
		terminate: shouldTerminateToolBatch(orderedFinalizedCalls),
	};
}

type PreparedToolCall = {
	kind: "prepared";
	toolCall: AgentToolCall;
	tool: AgentTool<any>;
	args: unknown;
};

type ImmediateToolCallOutcome = {
	kind: "immediate";
	result: AgentToolResult<any>;
	isError: boolean;
};

type ExecutedToolCallOutcome =
	| ImmediateToolCallOutcome
	| {
			kind: "executed";
			result: AgentToolResult<any>;
			isError: boolean;
			durationMs: number;
	  };

type FinalizedToolCallOutcome = AgentToolCallOutcome;

/** The `beforeToolCall` and `afterToolCall` hooks of {@link AgentLoopConfig}, and its `missingToolError`. */
export type ToolCallHooks = Pick<AgentLoopConfig, "beforeToolCall" | "afterToolCall" | "missingToolError">;

type ToolUpdateSink = (partialResult: AgentToolResult<any>) => Promise<void> | void;

type FinalizedToolCallEntry = FinalizedToolCallOutcome | (() => Promise<FinalizedToolCallOutcome>);

function shouldTerminateToolBatch(finalizedCalls: FinalizedToolCallOutcome[]): boolean {
	return finalizedCalls.length > 0 && finalizedCalls.every((finalized) => finalized.result.terminate === true);
}

function prepareToolCallArguments(tool: AgentTool<any>, toolCall: AgentToolCall): AgentToolCall {
	if (!tool.prepareArguments) {
		return toolCall;
	}
	// A copy, as for validation, so a shim that modifies its input never modifies the tool call in the transcript.
	const preparedArguments = tool.prepareArguments(structuredClone(toolCall.arguments));
	return {
		...toolCall,
		arguments: preparedArguments as Record<string, any>,
	};
}

async function prepareToolCall(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	toolCall: AgentToolCall,
	config: ToolCallHooks,
	signal: AbortSignal | undefined,
	tools: readonly AgentTool<any>[] = currentContext.tools ?? [],
	toolMap?: Map<string, AgentTool<any>>,
): Promise<PreparedToolCall | ImmediateToolCallOutcome> {
	// Once aborted, skip preparation and the hooks; callers still record this result, so no call
	// is left without one (#9986).
	if (signal?.aborted) {
		return {
			kind: "immediate",
			result: createErrorToolResult("Operation aborted"),
			isError: true,
		};
	}
	const tool = findTool(tools, toolCall.name, toolMap);
	if (!tool) {
		let message: string | undefined;
		try {
			message = config.missingToolError?.(toolCall);
		} catch {
			// The call still gets its result, and the other calls of the message run.
		}
		return {
			kind: "immediate",
			result: createErrorToolResult(message ?? `Tool ${toolCall.name} not found`),
			isError: true,
		};
	}

	try {
		const preparedToolCall = prepareToolCallArguments(tool, toolCall);
		const validatedArgs = validateToolArguments(tool, preparedToolCall);
		if (config.beforeToolCall) {
			const beforeResult = await config.beforeToolCall(
				{
					assistantMessage,
					toolCall,
					args: validatedArgs,
					context: currentContext,
				},
				signal,
			);
			if (signal?.aborted) {
				return {
					kind: "immediate",
					result: createErrorToolResult("Operation aborted"),
					isError: true,
				};
			}
			if (beforeResult?.block) {
				const result = createErrorToolResult(beforeResult.reason || "Tool execution was blocked");
				if (beforeResult.terminate === true) {
					result.terminate = true;
				}
				return {
					kind: "immediate",
					result,
					isError: true,
				};
			}
		}
		return {
			kind: "prepared",
			toolCall,
			tool,
			args: validatedArgs,
		};
	} catch (error) {
		return {
			kind: "immediate",
			result: createErrorToolResult(error instanceof Error ? error.message : String(error)),
			isError: true,
		};
	}
}

function emitToolExecutionUpdate(toolCall: AgentToolCall, emit: AgentEventSink): ToolUpdateSink {
	return (partialResult) =>
		emit({
			type: "tool_execution_update",
			toolCallId: toolCall.id,
			toolName: toolCall.name,
			args: toolCall.arguments,
			partialResult,
		});
}

/** Options for {@link runToolCall}. */
export interface RunToolCallOptions extends ToolCallHooks {
	/** Tools the call resolves against. */
	tools: readonly AgentTool<any>[];
	/** Passed to the hooks as the message that issued the call. */
	assistantMessage: AssistantMessage;
	/** Passed to the hooks as the current agent context. */
	context: AgentContext;
	signal?: AbortSignal;
	onUpdate?: ToolUpdateSink;
}

/**
 * Run one tool call through the same steps as a model-issued call: argument preparation, schema
 * validation, `beforeToolCall`, execution, and `afterToolCall`. Emits no events and adds no
 * messages. Tools that call other tools use this so the hooks (for example permission checks)
 * apply to those calls too.
 *
 * Never rejects for tool failures: an aborted `signal`, unknown tools, validation errors, blocked
 * calls, and thrown errors come back as `isError: true`. An aborted `signal` is checked first,
 * before the hooks run.
 */
export async function runToolCall(toolCall: AgentToolCall, options: RunToolCallOptions): Promise<AgentToolCallOutcome> {
	const { assistantMessage, context, signal } = options;
	const preparation = await prepareToolCall(context, assistantMessage, toolCall, options, signal, options.tools);
	if (preparation.kind === "immediate") {
		return { toolCall, result: preparation.result, isError: preparation.isError };
	}
	const executed = await executePreparedToolCall(preparation, signal, options.onUpdate ?? (() => {}));
	return finalizeExecutedToolCall(context, assistantMessage, preparation, executed, options, signal);
}

/**
 * Deliver a progress update. A listener that fails must neither fail the tool call nor leave a rejection unhandled
 * while the tool still runs: Node and Bun end the process on an unhandled rejection (claim A9).
 */
function deliverUpdate(onUpdate: ToolUpdateSink, partialResult: AgentToolResult<any>): Promise<void> | undefined {
	try {
		const res = onUpdate(partialResult);
		if (res !== undefined && typeof (res as PromiseLike<void>).then === "function") {
			return Promise.resolve(res).catch(() => {});
		}
		return undefined;
	} catch {
		return undefined;
	}
}

async function executePreparedToolCall(
	prepared: PreparedToolCall,
	signal: AbortSignal | undefined,
	onUpdate: ToolUpdateSink,
): Promise<ExecutedToolCallOutcome> {
	// Cancelled since the call was prepared: a tool need not check the signal before it does its work.
	if (signal?.aborted) return { kind: "immediate", result: createErrorToolResult("Operation aborted"), isError: true };
	let inFlightUpdates: Set<Promise<void>> | undefined;
	let acceptingUpdates = true;
	const startedAt = performance.now();
	const elapsed = () => Math.round(performance.now() - startedAt);
	const drainUpdates = async (): Promise<void> => {
		if (inFlightUpdates && inFlightUpdates.size > 0) {
			await Promise.all(inFlightUpdates);
		}
	};

	try {
		const result = await prepared.tool.execute(
			prepared.toolCall.id,
			prepared.args as never,
			signal,
			(partialResult) => {
				if (!acceptingUpdates) return;
				const pending = deliverUpdate(onUpdate, partialResult);
				if (pending !== undefined) {
					inFlightUpdates ??= new Set();
					const tracked = pending.finally(() => {
						inFlightUpdates?.delete(tracked);
					});
					inFlightUpdates.add(tracked);
				}
			},
		);
		const durationMs = elapsed();
		acceptingUpdates = false;
		await drainUpdates();
		return { kind: "executed", result, isError: result.isError === true, durationMs };
	} catch (error) {
		const durationMs = elapsed();
		acceptingUpdates = false;
		await drainUpdates();
		return {
			kind: "executed",
			result: createErrorToolResult(error instanceof Error ? error.message : String(error)),
			isError: true,
			durationMs,
		};
	} finally {
		acceptingUpdates = false;
	}
}

async function finalizeExecutedToolCall(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	prepared: PreparedToolCall,
	executed: ExecutedToolCallOutcome,
	config: ToolCallHooks,
	signal: AbortSignal | undefined,
): Promise<FinalizedToolCallOutcome> {
	if (executed.kind === "immediate") {
		return { toolCall: prepared.toolCall, result: executed.result, isError: executed.isError };
	}
	let result = executed.result;
	let isError = executed.isError;

	if (config.afterToolCall) {
		try {
			const afterResult = await config.afterToolCall(
				{
					assistantMessage,
					toolCall: prepared.toolCall,
					args: prepared.args,
					result,
					isError,
					context: currentContext,
				},
				signal,
			);
			if (afterResult) {
				// Structured content not replaced along with the content may no longer match it.
				// (null is a value here, as in `details`: a hook takes data out with it.)
				const structuredContent =
					afterResult.structuredContent !== undefined || afterResult.content
						? afterResult.structuredContent
						: result.structuredContent;
				result = {
					...result,
					content: afterResult.content ?? result.content,
					details: afterResult.details === undefined ? result.details : afterResult.details,
					usage: afterResult.usage ?? result.usage,
					terminate: afterResult.terminate ?? result.terminate,
				};
				if (structuredContent === undefined) delete result.structuredContent;
				else result.structuredContent = structuredContent;
				isError = afterResult.isError ?? isError;
				if (isError !== (result.isError === true)) result.isError = isError;
			}
		} catch (error) {
			result = createErrorToolResult(error instanceof Error ? error.message : String(error));
			isError = true;
		}
	}

	return {
		toolCall: prepared.toolCall,
		result,
		isError,
		durationMs: executed.durationMs,
	};
}

function createErrorToolResult(message: string): AgentToolResult<any> {
	return {
		content: [{ type: "text", text: message }],
		details: {},
	};
}

function emitToolExecutionEnd(finalized: FinalizedToolCallOutcome, emit: AgentEventSink): Promise<void> | void {
	return emit({
		type: "tool_execution_end",
		toolCallId: finalized.toolCall.id,
		toolName: finalized.toolCall.name,
		result: finalized.result,
		isError: finalized.isError,
		...(finalized.durationMs === undefined ? {} : { durationMs: finalized.durationMs }),
	});
}

function createToolResultMessage(finalized: FinalizedToolCallOutcome): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: finalized.toolCall.id,
		toolName: finalized.toolCall.name,
		// Untyped tools (JS extensions) can return results without content; normalize
		// so the null never enters session history or provider payloads.
		content: finalized.result.content ?? [],
		details: finalized.result.details,
		usage: finalized.result.usage,
		isError: finalized.isError,
		...(finalized.durationMs === undefined ? {} : { durationMs: finalized.durationMs }),
		timestamp: Date.now(),
	};
}

function emitToolResultMessage(toolResultMessage: ToolResultMessage, emit: AgentEventSink): Promise<void> | void {
	const first = emit({ type: "message_start", message: toolResultMessage });
	if (first) {
		return first.then(() => emit({ type: "message_end", message: toolResultMessage }));
	}
	return emit({ type: "message_end", message: toolResultMessage });
}

type ToolCallStreamEvent = Extract<
	AssistantMessageEvent,
	{ type: "toolcall_start" } | { type: "toolcall_delta" } | { type: "toolcall_end" }
>;

/** A tool call started before its assistant message ended. */
type EarlyToolCall = {
	id: string;
	name: string;
	tool: AgentTool<any>;
	/** Unmutated snapshot of the call's raw arguments when started, for structural equality at toolcall_end. */
	argumentsSnapshot: unknown;
	/** Unmutated snapshot of the validated arguments it runs with, for structural equality at take(). */
	argsSnapshot: unknown;
	stillValid: () => boolean;
	controller: AbortController;
	outcome: Promise<ExecutedToolCallOutcome>;
	/** Where updates go once the loop reaches the call (`sink`); until then they are kept (`buffered`). */
	updates: { sink: ToolUpdateSink | undefined; buffered: AgentToolResult<any>[] };
};

/**
 * The tool calls of one assistant message that start while the message is still streaming (see
 * {@link EarlyToolExecution}). A call starts once its arguments are complete and every tool call before it in the
 * message has started; the first call that cannot start early ends early starts for the rest of the message.
 */
class EarlyToolCalls {
	private readonly tools: readonly AgentTool<any>[];
	private readonly toolMap: Map<string, AgentTool<any>> | undefined;
	private readonly decide: EarlyToolExecution;
	private readonly signal: AbortSignal | undefined;
	/** Streamed JSON arguments of calls whose arguments are not complete yet, by content index. */
	private readonly streamedArguments = new Map<
		number,
		{ json: string; depth: number; inString: boolean; escaped: boolean; startedObject: boolean }
	>();
	/** Calls with complete arguments, waiting for the calls before them to start, by content index. */
	private readonly complete = new Map<number, AgentToolCall>();
	/** Started calls by content index. */
	private readonly started = new Map<number, EarlyToolCall>();
	/** Started calls the loop has not reached yet, by tool call id. */
	private readonly runs = new Map<string, EarlyToolCall>();
	/** Content indexes of calls seen to be candidates (their tool may start early). */
	private readonly candidates = new Set<number>();
	/** Controllers of the runs that have not settled, taken or not: an abort of the agent run aborts them all. */
	private readonly unsettled = new Set<AbortController>();
	private closed = false;
	private listening = false;
	/** A call ran when the loop reached it, while early runs of later calls had started before it. */
	private outdated = false;
	private onCloseCallback: (() => void) | undefined;
	private readonly onAbort = () => {
		for (const controller of this.unsettled) controller.abort();
		this.discard();
	};

	constructor(tools: readonly AgentTool<any>[], decide: EarlyToolExecution, signal: AbortSignal | undefined) {
		this.tools = tools;
		this.toolMap = buildToolMap(tools);
		this.decide = decide;
		this.signal = signal;
	}

	setOnClose(cb: () => void): void {
		if (this.closed) cb();
		else this.onCloseCallback = cb;
	}

	/** Follow a tool call event of the streaming message. */
	observe(event: ToolCallStreamEvent): void {
		if (this.closed) return;
		const index = event.contentIndex;
		if (event.type === "toolcall_end") {
			this.streamedArguments.delete(index);
			const started = this.started.get(index);
			if (started) {
				// Started from its streamed arguments: keep it if the provider's final call is the same.
				if (
					started.id === event.toolCall.id &&
					started.name === event.toolCall.name &&
					plainJsonEqual(started.argumentsSnapshot, event.toolCall.arguments)
				) {
					return;
				}
				this.started.delete(index);
				this.drop(started.id);
			}
			const toolCall: AgentToolCall = { ...event.toolCall, arguments: clonePlainJson(event.toolCall.arguments) };
			this.complete.set(index, toolCall);
			this.startReady(event.partial);
			return;
		}
		if (this.started.has(index) || this.complete.has(index)) return;
		const block = event.partial.content[index];
		if (block?.type !== "toolCall") return;
		let streamed = this.streamedArguments.get(index);
		if (event.type === "toolcall_delta") {
			if (streamed === undefined) {
				streamed = { json: "", depth: 0, inString: false, escaped: false, startedObject: false };
				this.streamedArguments.set(index, streamed);
			}
			const delta = event.delta;
			streamed.json += delta;
			let depth = streamed.depth;
			let inString = streamed.inString;
			let escaped = streamed.escaped;
			let startedObject = streamed.startedObject;
			for (let i = 0; i < delta.length; i++) {
				const c = delta.charCodeAt(i);
				if (inString) {
					if (escaped) {
						escaped = false;
					} else if (c === 92) {
						escaped = true;
					} else if (c === 34) {
						inString = false;
					}
				} else if (c === 34) {
					inString = true;
				} else if (c === 123) {
					startedObject = true;
					depth++;
				} else if (c === 125) {
					depth--;
				}
			}
			streamed.depth = depth;
			streamed.inString = inString;
			streamed.escaped = escaped;
			streamed.startedObject = startedObject;
		}
		if (!block.name) return;
		if (!this.candidates.has(index)) {
			// A call that cannot start early means no later call may, so stop following the message.
			const tool = findTool(this.tools, block.name, this.toolMap);
			if (!tool || !this.decide(block, tool)) {
				this.close();
				return;
			}
			this.candidates.add(index);
		}
		// A complete JSON object cannot be continued: these are the call's arguments, unless the provider changes them.
		if (!streamed?.startedObject || streamed.depth !== 0 || streamed.inString || !block.id) return;
		let args: unknown;
		try {
			args = JSON.parse(streamed.json);
		} catch {
			return;
		}
		if (typeof args !== "object" || args === null || Array.isArray(args)) return;
		this.streamedArguments.delete(index);
		this.complete.set(index, { type: "toolCall", id: block.id, name: block.name, arguments: args as JsonObject });
		this.startReady(event.partial);
	}

	/**
	 * The early run of `prepared` in place of executing it, or undefined to execute it as usual. Updates the run
	 * reported so far go to `onUpdate` now, later ones as they come.
	 */
	take(prepared: PreparedToolCall, onUpdate: ToolUpdateSink): Promise<ExecutedToolCallOutcome> | undefined {
		const run = this.runs.get(prepared.toolCall.id);
		if (!run) {
			this.outdated = this.runs.size > 0;
			return undefined;
		}
		this.runs.delete(run.id);
		if (
			run.tool !== prepared.tool ||
			run.name !== prepared.toolCall.name ||
			this.signal?.aborted ||
			run.controller.signal.aborted ||
			!plainJsonEqual(run.argsSnapshot, prepared.args) ||
			!run.stillValid()
		) {
			run.controller.abort();
			this.outdated = this.runs.size > 0;
			return undefined;
		}
		run.updates.sink = onUpdate;
		const flushed = run.updates.buffered.map((partialResult) => deliverUpdate(onUpdate, partialResult));
		run.updates.buffered = [];
		return flushed.length === 0
			? run.outcome
			: run.outcome.then(async (outcome) => {
					await Promise.all(flushed);
					return outcome;
				});
	}

	/**
	 * The calls before this point have finished. When one of them had no usable early run, the runs that started before
	 * it may have read what it has changed since: abort them, so their calls run in order.
	 */
	startSegment(): void {
		if (!this.outdated) return;
		this.outdated = false;
		for (const run of this.runs.values()) run.controller.abort();
		this.runs.clear();
	}

	/** Abort the early run of a call that will not execute. */
	drop(toolCallId: string): void {
		const run = this.runs.get(toolCallId);
		if (!run) return;
		this.runs.delete(toolCallId);
		run.controller.abort();
	}

	/**
	 * Abort every early run the loop has not taken. Called when the message's tool calls are done (taken runs have
	 * settled then) or will not run.
	 */
	discard(): void {
		this.close();
		for (const run of this.runs.values()) run.controller.abort();
		this.runs.clear();
		if (this.listening) {
			this.listening = false;
			this.signal?.removeEventListener("abort", this.onAbort);
		}
	}

	private close(): void {
		if (this.closed) return;
		this.closed = true;
		this.streamedArguments.clear();
		this.complete.clear();
		this.onCloseCallback?.();
	}

	/** Start the calls with complete arguments whose earlier calls have all started, in message order. */
	private startReady(partial: AssistantMessage): void {
		const content = partial.content;
		for (let index = 0; index < content.length; index++) {
			if (content[index].type !== "toolCall" || this.started.has(index)) continue;
			const toolCall = this.complete.get(index);
			if (!toolCall) return;
			this.complete.delete(index);
			const run = this.start(toolCall);
			if (!run) {
				this.close();
				return;
			}
			this.started.set(index, run);
		}
	}

	private start(toolCall: AgentToolCall): EarlyToolCall | undefined {
		if (!toolCall.id || this.runs.has(toolCall.id) || this.signal?.aborted) return undefined;
		const tool = findTool(this.tools, toolCall.name, this.toolMap);
		if (!tool) return undefined;
		const stillValid = this.decide(toolCall, tool);
		if (!stillValid) return undefined;
		let args: unknown;
		try {
			args = validateToolArguments(tool, prepareToolCallArguments(tool, toolCall));
		} catch {
			return undefined;
		}
		if (this.signal && !this.listening) {
			this.listening = true;
			this.signal.addEventListener("abort", this.onAbort, { once: true });
		}
		const controller = new AbortController();
		const updates: EarlyToolCall["updates"] = { sink: undefined, buffered: [] };
		const argsSnapshot = clonePlainJson(args);
		this.unsettled.add(controller);
		const outcome = executePreparedToolCall(
			{ kind: "prepared", toolCall, tool, args },
			controller.signal,
			(partial) => {
				if (updates.sink) return updates.sink(partial);
				updates.buffered.push(partial);
			},
		);
		void outcome.then(() => this.unsettled.delete(controller));
		const run: EarlyToolCall = {
			id: toolCall.id,
			name: toolCall.name,
			tool,
			argumentsSnapshot: toolCall.arguments,
			argsSnapshot,
			stillValid,
			controller,
			outcome,
			updates,
		};
		this.runs.set(run.id, run);
		return run;
	}
}

function clonePlainJson<T>(value: T): T {
	if (value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) {
		const out = new Array<unknown>(value.length);
		for (let i = 0; i < value.length; i++) out[i] = clonePlainJson(value[i]);
		return out as T;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) {
		return JSON.parse(JSON.stringify(value));
	}
	const src = value as Record<string, unknown>;
	const out: Record<string, unknown> = proto === null ? Object.create(null) : {};
	for (const key in src) {
		if (Object.hasOwn(src, key)) {
			const v = src[key];
			if (v !== undefined) out[key] = clonePlainJson(v);
		}
	}
	return out as T;
}
