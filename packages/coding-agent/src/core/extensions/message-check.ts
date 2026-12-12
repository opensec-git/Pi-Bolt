/**
 * `PI_CHECK_MESSAGES=1`: a check for extension authors that an extension declaring messages read-only
 * (docs/extensions.md#read-only-messages) leaves the message objects it is handed as they were.
 *
 * It records every object of every message of the conversation each request sends: an object's own enumerable property
 * values, an array's elements, a byte view's bytes. Strings and other primitives cannot change in place, so comparing
 * values with `Object.is` finds every change without hashing message text; the cost grows with the number of objects,
 * not with the conversation's size in bytes.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";

/** A tracked message that is not as it was recorded, and its index in the list it was recorded from. */
export interface MessageChange {
	message: AgentMessage;
	index: number;
}

type NodeState =
	| { kind: "object"; node: Record<string, unknown>; entries: unknown[] }
	| { kind: "array"; node: unknown[]; items: unknown[] }
	| { kind: "bytes"; node: ArrayBufferView; bytes: Uint8Array };

interface TrackedMessage {
	message: AgentMessage;
	nodes: NodeState[];
}

/** Records messages as they are and tells whether any of them changed since. */
export class MessageCheck {
	private tracked: TrackedMessage[] = [];

	/** Records `messages` as they are now, replacing what was recorded. */
	track(messages: readonly AgentMessage[]): void {
		this.tracked = messages.map((message) => ({ message, nodes: recordNodes(message) }));
	}

	/** Records the tracked messages again as they are now. */
	retrack(): void {
		this.track(this.tracked.map(({ message }) => message));
	}

	/** The first tracked message that changed since it was recorded. */
	findChange(): MessageChange | undefined {
		for (let index = 0; index < this.tracked.length; index++) {
			const { message, nodes } = this.tracked[index];
			if (nodes.some(changed)) return { message, index };
		}
		return undefined;
	}
}

function isObject(value: unknown): value is object {
	return typeof value === "object" && value !== null;
}

function recordNodes(message: AgentMessage): NodeState[] {
	const nodes: NodeState[] = [];
	const seen = new Set<object>();
	const pending: object[] = [message];
	while (pending.length > 0) {
		const node = pending.pop() as object;
		if (seen.has(node)) continue;
		seen.add(node);
		if (ArrayBuffer.isView(node)) {
			nodes.push({ kind: "bytes", node, bytes: copyBytes(node) });
		} else if (Array.isArray(node)) {
			const items = node.slice();
			nodes.push({ kind: "array", node, items });
			for (const item of items) if (isObject(item)) pending.push(item);
		} else {
			const record = node as Record<string, unknown>;
			const entries: unknown[] = [];
			for (const key of Object.keys(record)) {
				const value = record[key];
				entries.push(key, value);
				if (isObject(value)) pending.push(value);
			}
			nodes.push({ kind: "object", node: record, entries });
		}
	}
	return nodes;
}

function copyBytes(view: ArrayBufferView): Uint8Array {
	return new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();
}

function changed(state: NodeState): boolean {
	switch (state.kind) {
		case "object": {
			const keys = Object.keys(state.node);
			if (keys.length * 2 !== state.entries.length) return true;
			for (let i = 0; i < keys.length; i++) {
				if (keys[i] !== state.entries[i * 2] || !Object.is(state.node[keys[i]], state.entries[i * 2 + 1]))
					return true;
			}
			return false;
		}
		case "array":
			return (
				state.node.length !== state.items.length || state.items.some((item, i) => !Object.is(state.node[i], item))
			);
		case "bytes": {
			const now = new Uint8Array(state.node.buffer, state.node.byteOffset, state.node.byteLength);
			return now.length !== state.bytes.length || state.bytes.some((byte, i) => now[i] !== byte);
		}
	}
}
