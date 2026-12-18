/**
 * The agent sessions open in this process, so a reader can find one by its file: remote control and RPC mode follow a
 * subagent's session (the subagents extension runs each agent as its own session here) while a phone shows it.
 *
 * The set lives on `globalThis` so every copy of this module (an extension's host module loaded through jiti) shares it,
 * and holds weak references: a session never disposed is still collected.
 */

import type { AgentSession } from "./agent-session.ts";

const REGISTRY_KEY = Symbol.for("@earendil-works/pi-coding-agent:liveSessions");
const REFS_KEY = Symbol.for("@earendil-works/pi-coding-agent:liveSessionRefs");

function registry(): Set<WeakRef<AgentSession>> {
	const holder = globalThis as Record<symbol, Set<WeakRef<AgentSession>> | undefined>;
	let set = holder[REGISTRY_KEY];
	if (!set) {
		set = new Set();
		holder[REGISTRY_KEY] = set;
	}
	return set;
}

function sessionRefs(): WeakMap<AgentSession, WeakRef<AgentSession>> {
	const holder = globalThis as Record<symbol, WeakMap<AgentSession, WeakRef<AgentSession>> | undefined>;
	let map = holder[REFS_KEY];
	if (!map) {
		map = new WeakMap();
		holder[REFS_KEY] = map;
	}
	return map;
}

export function registerLiveSession(session: AgentSession): void {
	const ref = new WeakRef(session);
	registry().add(ref);
	sessionRefs().set(session, ref);
}

export function unregisterLiveSession(session: AgentSession): void {
	const refs = sessionRefs();
	const ref = refs.get(session);
	if (ref !== undefined) {
		registry().delete(ref);
		refs.delete(session);
		return;
	}
	for (const entry of registry()) {
		const live = entry.deref();
		if (live === undefined || live === session) registry().delete(entry);
	}
}

/** The open sessions, oldest first. */
export function liveSessions(): AgentSession[] {
	const sessions: AgentSession[] = [];
	for (const ref of registry()) {
		const live = ref.deref();
		if (live) sessions.push(live);
		else registry().delete(ref);
	}
	return sessions;
}
