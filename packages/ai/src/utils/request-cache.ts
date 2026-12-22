/**
 * Reuses what each message of a conversation converted to in the conversation's previous requests.
 *
 * Every request converts the whole conversation into the provider's message objects again (transformMessages, then the
 * provider's converter), and request-body.ts then compares every converted message with the previous request's to
 * reuse its bytes. In a long session that is most of the CPU a request costs, although only the last few messages are
 * new. A converter asks a run (one request's use of the cache) for each part of the conversation it converts on its
 * own (a unit: one message, or a run of tool results that become one provider message) and gets the objects that unit
 * converted to before; request-body.ts sends those objects as the bytes they were sent as before, without comparing.
 *
 * Why a reused value is what converting again would give:
 * - Messages are not changed once they are in a conversation that was sent: the caller says so (`immutableMessages`;
 *   off by default). The coding agent does for its sessions, whose messages are written to the session file when they
 *   are added and only ever replaced by new objects (compaction, branches, edits, an extension's `context` handler),
 *   and only while every loaded extension is Pi's own or declares that it never changes a message it is handed. A unit's
 *   messages must be the same objects as before.
 *   The one message that does change in place, a reply while it streams (stop reason "pending"), is never reused.
 * - Everything else the conversion of a unit reads is the same: the run's context (model, compatibility settings, the
 *   options that affect conversion) and the unit's `extra` (what depends on its place in the conversation: an index,
 *   a remapped tool call id). What depends on a message's position among all of them (cache markers on the latest
 *   messages, held or inserted messages, roles that must alternate) is computed again for every request, outside the
 *   units.
 * - Nothing changes a value after its conversion. The cache is only used for a request without a payload hook
 *   (`onPayload`, which could change the payload in place), and the converters put cache markers on copies of the
 *   latest messages. The SDKs do not change the payload.
 *
 * A message's conversion is kept from the second request that converts it at the same place on, so messages that are
 * new objects on every request cost nothing (request-body.ts then reuses their bytes as before). Only what the latest
 * request used is kept (messages compacted away or on a branch left are dropped).
 */

import { registerSessionResourceCleanup } from "../session-resources.ts";
import type { StreamOptions } from "../types.ts";

/** Comma-prefixed JSON for one array item. A repeated tool result can share its quoted UTF-8 payload independently of its call ID. */
export type EncodedChunk = Uint8Array | Blob;
export type EncodedItem = EncodedChunk | [EncodedChunk, ...EncodedChunk[]];

/** A unit's conversion: the values it produced and what is needed to hand them out again. */
interface Entry {
	/** A single converted object can keep its bytes here instead of allocating a one-element bytes array. */
	singleItem?: unknown;
	singleBytes?: EncodedItem;
	/** The unit's messages, in order (the array the converter passed; not changed afterwards). */
	sources: readonly object[];
	extra: unknown;
	/** What the converter computed besides the values (a role, a flag); handed back with them. */
	meta: unknown;
	items: unknown[];
	/** The UTF-8 JSON of each item; made by request-body.ts when it first sends the item. */
	bytes: (EncodedItem | undefined)[] | undefined;
}

/** A value derived from one message, only read to convert it. */
interface Derived {
	extra: unknown;
	value: object;
}

/**
 * What one kind of request (units or derived values) asked for, in order: the message at each place and what was
 * kept for it. A run looks at the same place in the previous run: a value is reused when that place had the same
 * message, and a new conversion is kept only then. So the first request of a conversation keeps nothing, a message
 * that is a new object on every request (an extension's `context` handler copies them) costs nothing, and what the
 * latest request did not use (messages compacted away, a branch left) is dropped with the previous run's lists.
 * Messages that moved (after compaction, on a branch switch) convert again once.
 */
interface UnitOrderData {
	sources: object[];
	values: (Entry | null)[];
}

interface DerivedOrderData {
	sources: object[];
	values: (Derived | null)[];
}

/** Stage only the positions that differ. An in-flight conversion keeps its original order until it ends. */
class UnitOrder {
	private readonly base: UnitOrderData;
	private changes?: { at: number; source: object; value: Entry | null }[];
	length = 0;
	keepFirst = false;
	lastTakeStore = false;

	constructor(base: UnitOrderData) {
		this.base = base;
	}

	take(source: object): Entry | null {
		const at = this.length++;
		const isSettled = settled(source);
		if (this.base.sources[at] === source && isSettled) {
			this.lastTakeStore = true;
			const value = this.base.values[at];
			return value !== undefined && value !== null ? value : null;
		}
		this.set(at, source, null);
		this.lastTakeStore = this.keepFirst && isSettled;
		return null;
	}

	set(at: number, source: object, value: Entry | null): void {
		if (this.base.sources[at] === source && this.base.values[at] === value) return;
		this.changes ??= [];
		this.changes.push({ at, source, value });
	}

	finish(exclusive: boolean): UnitOrderData {
		const order = exclusive
			? this.base
			: {
					sources: this.base.sources.slice(0, this.length),
					values: this.base.values.slice(0, this.length),
				};
		const changes = this.changes;
		if (changes !== undefined) {
			for (let i = 0; i < changes.length; i++) {
				const change = changes[i]!;
				order.sources[change.at] = change.source;
				order.values[change.at] = change.value;
			}
		}
		order.sources.length = this.length;
		order.values.length = this.length;
		return order;
	}
}

/** Stage only the positions that differ for derived values. */
class DerivedOrder {
	private readonly base: DerivedOrderData;
	private changes?: { at: number; source: object; value: Derived | null }[];
	length = 0;
	keepFirst = false;
	lastTakeStore = false;

	constructor(base: DerivedOrderData) {
		this.base = base;
	}

	take(source: object): Derived | null {
		const at = this.length++;
		const isSettled = settled(source);
		if (this.base.sources[at] === source && isSettled) {
			this.lastTakeStore = true;
			const value = this.base.values[at];
			return value !== undefined && value !== null ? value : null;
		}
		this.set(at, source, null);
		this.lastTakeStore = this.keepFirst && isSettled;
		return null;
	}

	set(at: number, source: object, value: Derived | null): void {
		if (this.base.sources[at] === source && this.base.values[at] === value) return;
		this.changes ??= [];
		this.changes.push({ at, source, value });
	}

	finish(exclusive: boolean): DerivedOrderData {
		const order = exclusive
			? this.base
			: {
					sources: this.base.sources.slice(0, this.length),
					values: this.base.values.slice(0, this.length),
				};
		const changes = this.changes;
		if (changes !== undefined) {
			for (let i = 0; i < changes.length; i++) {
				const change = changes[i]!;
				order.sources[change.at] = change.source;
				order.values[change.at] = change.value;
			}
		}
		order.sources.length = this.length;
		order.values.length = this.length;
		return order;
	}
}

interface CachedOrder {
	readers: number;
	units: UnitOrderData;
	derived: DerivedOrderData;
}

interface Table {
	key: string;
	sessionId: string;
	order: CachedOrder;
	/** Where the latest request that made one stopped converting at a boundary; the next one may continue there. */
	checkpoint: Checkpoint | undefined;
	lastUse: number;
	lastTimeMs: number;
}

/**
 * A request's conversion as it stood at a boundary of its messages, from which the next request of the conversation
 * continues instead of converting the conversation from its start again.
 *
 * Problem: conversations only grow at the end, yet every request walked all their messages (looking every unit up in
 * the cache, pushing its values, keeping its place in the order), so a request at 8,000 messages cost ~3 ms where only
 * the last few messages were new. A converter (transformMessages, then the provider's own loop) is a walk over the
 * messages that carries a little state from one message to the next (a tool call's renamed id, the role before, the
 * number of system messages seen). At a boundary of the previous request (a user or assistant message, so every tool
 * call before it has its results before it) that state and the values converted so far are kept; the next request
 * whose messages before the boundary are the same objects, in the same order, with the same `extras` (what else the
 * converter read: the run's context covers the rest), takes the values as they are and converts from the boundary on.
 *
 * Why the values are what converting again would give: a converter's values for a message depend only on the message,
 * the run's context, the converter's state before it, and the `extras`; the messages before the boundary are the same
 * objects (not changed in place: the caller says so, as for every reuse here) and settled; the state at the boundary
 * is the state after those messages. The first message may be another leading system message (a prompt rebuilt for
 * every request): every converter converts a leading system message again for every request, outside the checkpoint,
 * and compares what it reads from it (its state after it) as `extras`. Nothing changes a converted value afterwards
 * (marks go on copies), so the values handed on are as they were made.
 */
export interface Checkpoint<S = unknown> {
	/** The messages before the boundary: a copy, since the caller may change its array. */
	readonly before: readonly object[];
	/** What the conversion before the boundary read besides those messages and the run's context. */
	readonly extras: readonly unknown[];
	/** Tool call ids renamed before the boundary (transformMessages). */
	readonly renames: ReadonlyMap<string, string> | undefined;
	/** Positions of the derived values and of the units at the boundary. */
	readonly derived: number;
	readonly units: number;
	/** What the messages before the boundary converted to, without what a leading system message converted to. */
	readonly output: readonly unknown[];
	/** The converter's own state at the boundary. Never changed: a converter that continues copies what it changes. */
	readonly state: S;
}

/** Where transformMessages put the boundary of a request, and what it knew there. */
export interface Boundary {
	before: object[];
	renames: ReadonlyMap<string, string> | undefined;
	derived: number;
	/** Index of the boundary's message in transformMessages' result. */
	index: number;
}

let runs = 0;
const stats = { units: 0, derived: 0, resumed: 0, skipped: 0 };

/** Whether a message may be reused: a reply still streaming changes in place. */
function settled(message: object): boolean {
	return (message as { stopReason?: unknown }).stopReason !== "pending";
}

function sameSources(a: readonly object[], b: readonly object[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

/** Whether two checkpoint extras are the same: identical, or sets with the same members (reasoning drops). */
function sameExtra(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
	for (const member of a) if (!b.has(member)) return false;
	return true;
}

/**
 * Whether a message can be at a checkpoint's boundary: a user message, or a reply that is kept (not failed, not
 * streaming). transformMessages puts the boundary only at such a message.
 */
export function isBoundaryMessage(message: object | undefined): boolean {
	const { role, stopReason } = (message ?? {}) as { role?: unknown; stopReason?: unknown };
	return (
		role === "user" ||
		(role === "assistant" && stopReason !== "error" && stopReason !== "aborted" && stopReason !== "pending")
	);
}

function isSystemMessage(message: object | undefined): boolean {
	return (message as { role?: unknown } | undefined)?.role === "system";
}

/**
 * For request-body.ts: the bytes of the values a run handed out, met in the order the run handed them out. An item of
 * the request that is not the next value (a message the converter made outside a unit, a copy with a cache marker) is
 * serialized as before.
 */
export class SentValues {
	private readonly entries: readonly Entry[];
	private nextEntry = 0;
	private nextItem = 0;
	private last: Entry | undefined;
	private lastIndex = 0;
	/** The values a converter continued with from a checkpoint, and the index of the first in the request. */
	private readonly continuedValues: readonly unknown[] | undefined;
	private readonly continuedAt: number = 0;
	/** Newly captured checkpoint output (immutableMessages + no onPayload), already trusted for serialization. */
	private readonly capturedValues: readonly unknown[] | undefined;
	private readonly explicitItems: readonly unknown[] | undefined;
	private readonly explicitIndexes: readonly number[] | undefined;
	private explicitNext = 0;

	/**
	 * Construct a cursor over the nonempty units handed out by one request, and the values its converter continued
	 * with from a checkpoint, placed from index `continuedAt` of the request's items.
	 */
	constructor(
		entries: readonly Entry[],
		continuedValues: readonly unknown[] | undefined,
		continuedAt: number,
		capturedValues?: readonly unknown[],
	);
	/** Read an explicit mapping of items to entry slots, as accepted by the public utility. */
	constructor(items: readonly unknown[], entries: readonly Entry[], indexes: readonly number[]);
	constructor(
		...args:
			| [readonly Entry[], readonly unknown[] | undefined, number, (readonly unknown[])?]
			| [readonly unknown[], readonly Entry[], readonly number[]]
	) {
		if (typeof args[2] === "number") {
			this.entries = args[0] as readonly Entry[];
			this.continuedValues = args[1] as readonly unknown[] | undefined;
			this.continuedAt = args[2];
			this.capturedValues = args[3] as readonly unknown[] | undefined;
			this.explicitItems = undefined;
			this.explicitIndexes = undefined;
			return;
		}
		this.continuedValues = undefined;
		this.capturedValues = undefined;
		this.explicitItems = args[0] as readonly unknown[];
		this.entries = args[1] as readonly Entry[];
		this.explicitIndexes = args[2] as readonly number[];
	}

	/**
	 * For the next item of the request: its bytes when it is a value the run handed out and was sent before, null
	 * when it is one sent for the first time (then `keep` its bytes), undefined for any other item.
	 */
	bytes(item: unknown): EncodedItem | null | undefined {
		const explicitItems = this.explicitItems;
		if (explicitItems !== undefined) {
			let at = this.explicitNext;
			if (at + 1 < explicitItems.length && explicitItems[at] !== item && explicitItems[at + 1] === item) at++;
			if (at >= explicitItems.length || explicitItems[at] !== item) return undefined;
			this.explicitNext = at + 1;
			const entry = this.entries[at]!;
			this.last = entry;
			this.lastIndex = this.explicitIndexes![at]!;
			return entry.bytes?.[this.lastIndex] ?? null;
		}
		let position = this.nextEntry;
		let index = this.nextItem;
		let entry = this.entries[position];
		if (!entry) return undefined;
		if (entry.singleItem !== undefined && entry.singleItem === item) {
			this.nextEntry = position + 1;
			this.last = entry;
			this.lastIndex = 0;
			return entry.singleBytes ?? null;
		}
		if (entry.items[index] !== item) {
			// A converter may replace one handed-out value with a copy carrying a cache marker.
			// Look ahead without consuming the original until the request matches a later value.
			if (++index === entry.items.length) {
				entry = this.entries[++position];
				index = 0;
			}
			if (!entry || entry.items[index] !== item) return undefined;
		}
		if (index + 1 === entry.items.length) {
			this.nextEntry = position + 1;
			this.nextItem = 0;
		} else {
			this.nextEntry = position;
			this.nextItem = index + 1;
		}
		this.last = entry;
		this.lastIndex = index;
		return (entry.singleItem === undefined ? entry.bytes?.[index] : entry.singleBytes) ?? null;
	}

	/** The first value the run handed out (the first `bytes` will look for), or undefined. */
	first(): unknown {
		if (this.explicitItems !== undefined) return this.explicitItems[0];
		const entry = this.entries[0];
		return entry === undefined ? undefined : entry.singleItem !== undefined ? entry.singleItem : entry.items[0];
	}

	/**
	 * Whether `item`, at `index` of the request's items, is a value the converter continued with from a checkpoint:
	 * made by an earlier request's conversion and never changed since (request-cache.ts, Checkpoint).
	 */
	continued(item: unknown, index: number): boolean {
		const values = this.continuedValues;
		if (values !== undefined) {
			const at = index - this.continuedAt;
			if (at >= 0 && at < values.length && values[at] === item) return true;
		}
		const captured = this.capturedValues;
		return captured !== undefined && index >= 0 && index < captured.length && captured[index] === item;
	}

	/** The bytes of the item `bytes` returned null for; returns a replacer so callers can swap in a coalesced slice. */
	keep(bytes: EncodedItem | undefined): ((nextBytes: EncodedItem | undefined) => void) | undefined {
		const entry = this.last;
		if (entry === undefined) return undefined;
		const index = this.lastIndex;
		if (this.explicitItems === undefined && entry.singleItem !== undefined) {
			entry.singleBytes = bytes;
			this.last = undefined;
			return (nextBytes: EncodedItem | undefined) => {
				entry.singleBytes = nextBytes;
			};
		}
		entry.bytes ??= new Array<EncodedItem | undefined>(entry.items.length);
		entry.bytes[index] = bytes;
		this.last = undefined;
		return (nextBytes: EncodedItem | undefined) => {
			if (entry.bytes) entry.bytes[index] = nextBytes;
		};
	}
}

/** One request's use of the cache: created before converting the request's messages. */
export class RequestCacheRun {
	readonly id: number;
	private readonly table: Table;
	/** Nonempty units handed out in request order. Each unit already owns its ordered items. */
	private readonly handedEntries: Entry[] = [];
	private active?: { base: CachedOrder; units: UnitOrder; derived: DerivedOrder };
	/** The checkpoint this run continues from (`resume`). */
	resumed: Checkpoint | undefined;
	/** Where the checkpoint's output went in the request's values (`pushResumed`). */
	private continuedValues: readonly unknown[] | undefined;
	private continuedAt = 0;
	/** Where transformMessages put this run's boundary, until the converter captures its checkpoint there. */
	private boundary: Boundary | undefined;
	private captured: Checkpoint | undefined;

	constructor(table: Table) {
		this.id = ++runs;
		this.table = table;
		const base = table.order;
		base.readers++;
		this.active = { base, units: new UnitOrder(base.units), derived: new DerivedOrder(base.derived) };
	}

	/**
	 * Continues from the conversation's checkpoint (see Checkpoint) when `input`, the messages the converter gives
	 * transformMessages, starts with the messages it covers and the converter read the same `extras` (compared with ===,
	 * sets by their members). Called first, before anything is converted. transformMessages then transforms the
	 * messages from the boundary on (its result starts there), and the caller starts from the checkpoint's output and
	 * state. Undefined, and nothing changes, otherwise.
	 */
	resume<S>(input: readonly object[], extras: readonly unknown[]): Checkpoint<S> | undefined {
		const active = this.active;
		const checkpoint = this.table.checkpoint;
		if (!active || !checkpoint || this.resumed || active.units.length > 0 || active.derived.length > 0)
			return undefined;
		const before = checkpoint.before;
		// The message at the boundary must be one too, closing the tool calls before it: a failed reply there is left
		// out, and the tool results after it would join those before it.
		if (!isBoundaryMessage(input[before.length]) || extras.length !== checkpoint.extras.length) return undefined;
		for (let i = 0; i < extras.length; i++) if (!sameExtra(extras[i], checkpoint.extras[i])) return undefined;
		if (input[0] !== before[0] && !(isSystemMessage(input[0]) && isSystemMessage(before[0]))) return undefined;
		for (let i = 1; i < before.length; i++) if (input[i] !== before[i]) return undefined;
		active.units.length = checkpoint.units;
		active.derived.length = checkpoint.derived;
		active.units.keepFirst = active.derived.keepFirst = true;
		this.resumed = checkpoint;
		stats.resumed++;
		stats.skipped += before.length;
		return checkpoint as Checkpoint<S>;
	}

	/** For transformMessages: the position of the next derived value. */
	derivedPosition(): number {
		return this.active?.derived.length ?? 0;
	}

	/** For transformMessages: where this run's boundary is (see Checkpoint). */
	markBoundary(boundary: Boundary): void {
		this.boundary = boundary;
	}

	/**
	 * The index in transformMessages' result of the message at which the converter captures its checkpoint (before it
	 * converts that message); undefined when this run has no boundary.
	 */
	boundaryIndex(): number | undefined {
		return this.boundary?.index;
	}

	/**
	 * Keeps the converter's checkpoint at the boundary, for the next request: `output` is what the messages before it
	 * converted to (without a leading system message's values; an array nothing changes afterwards), `state` the
	 * converter's own state, `extras` what it read besides (as for `resume`). Published when the run ends.
	 */
	capture<S>(extras: readonly unknown[], output: readonly unknown[], state: S): void {
		const boundary = this.boundary;
		if (!boundary || !this.active) return;
		this.boundary = undefined;
		this.captured = {
			before: boundary.before,
			extras,
			renames: boundary.renames,
			derived: boundary.derived,
			units: this.active.units.length,
			output,
			state,
		};
	}

	/**
	 * The values `sources` (one unit of the conversation, in order; a new array the caller does not change) converted
	 * to with `extra`, pushed onto `out`, and the meta value that conversion returned. `convert` pushes the unit's
	 * values onto the array it is given and returns the meta value; it runs when nothing can be reused, and what it
	 * pushes is kept for the next request. The unit's values must be new objects (they may share parts with the
	 * messages) that are put into the request as they are and that nothing changes afterwards.
	 */
	unit<M>(sources: readonly object[], extra: unknown, out: unknown[], convert: (out: unknown[]) => M): M {
		return this.unitWith(sources, extra, out, callConvert, convert, undefined, undefined);
	}

	/**
	 * `unit` with a `convert` that is given its inputs: a converter that converts every message of every request passes
	 * a module function and what it reads, and a reused unit costs no closure.
	 */
	unitWith<M, A, B, C>(
		sources: readonly object[],
		extra: unknown,
		out: unknown[],
		convert: (out: unknown[], a: A, b: B, c: C) => M,
		a: A,
		b: B,
		c: C,
	): M {
		if (!this.active || sources.length === 0) return convert(out, a, b, c);
		const order = this.active.units;
		const position = order.length;
		const entry = order.take(sources[0]);
		let canStore = order.lastTakeStore;
		for (let i = 1; canStore && i < sources.length; i++) {
			if (!settled(sources[i])) {
				order.set(position, sources[0], null);
				canStore = false;
			}
		}
		// Nothing to keep: converted straight into the request.
		if (!canStore) return convert(out, a, b, c);
		if (entry !== null && entry.extra === extra && sameSources(entry.sources, sources)) {
			return this.reuse(entry, out) as M;
		}
		if (entry !== null) order.set(position, sources[0], null);
		const items: unknown[] = [];
		const meta = convert(items, a, b, c);
		this.keepConversion(order, position, sources, extra, meta, items, out);
		return meta;
	}

	/**
	 * `unitWith` for a unit of one message (most of them): no array of its messages is made while its conversion is
	 * reused.
	 */
	unitOf<M, A, B, C>(
		source: object,
		extra: unknown,
		out: unknown[],
		convert: (out: unknown[], a: A, b: B, c: C) => M,
		a: A,
		b: B,
		c: C,
	): M {
		if (!this.active) return convert(out, a, b, c);
		const order = this.active.units;
		const position = order.length;
		const entry = order.take(source);
		if (!order.lastTakeStore) return convert(out, a, b, c);
		// (take() found `source` first in the kept unit, so a kept unit of one message is this one.)
		if (entry !== null && entry.extra === extra && entry.sources.length === 1) {
			return this.reuse(entry, out) as M;
		}
		if (entry !== null) order.set(position, source, null);
		const items: unknown[] = [];
		const meta = convert(items, a, b, c);
		this.keepConversion(order, position, [source], extra, meta, items, out);
		return meta;
	}

	/** A kept unit's values onto `out`; its meta value. */
	private reuse(entry: Entry, out: unknown[]): unknown {
		stats.units++;
		if (entry.singleItem !== undefined) {
			this.handedEntries.push(entry);
			out.push(entry.singleItem);
			return entry.meta;
		}
		const items = entry.items;
		if (items.length > 0) this.handedEntries.push(entry);
		for (let i = 0; i < items.length; i++) out.push(items[i]);
		return entry.meta;
	}

	/** Keeps a unit's new conversion for the next request (when its values are objects) and pushes them onto `out`. */
	private keepConversion(
		order: UnitOrder,
		position: number,
		sources: readonly object[],
		extra: unknown,
		meta: unknown,
		items: unknown[],
		out: unknown[],
	): void {
		let keep = true;
		for (let i = 0; keep && i < items.length; i++) {
			const item = items[i];
			if (typeof item !== "object" || item === null) keep = false;
		}
		if (keep) {
			const kept: Entry = {
				sources,
				extra,
				meta,
				items,
				bytes: undefined,
				singleItem: items.length === 1 ? items[0] : undefined,
				singleBytes: undefined,
			};
			order.set(position, sources[0], kept);
			if (items.length > 0) this.handedEntries.push(kept);
		}
		for (let i = 0; i < items.length; i++) out.push(items[i]);
	}

	/**
	 * Like `unit`, for a value derived from one message that is only read to convert it (a transformed copy of the
	 * message): `make` returns it, and the same object is returned while the message and `extra` are the same.
	 */
	derive<T extends object>(source: object, extra: unknown, make: () => T): T {
		return this.deriveWith(source, extra, callMake, make, undefined, undefined);
	}

	/**
	 * `derive` with a `make` that is given its inputs: a caller that converts every message of every request passes a
	 * module function and the message, and a reused value costs no closure.
	 */
	deriveWith<T extends object, A, B, C>(
		source: object,
		extra: unknown,
		make: (a: A, b: B, c: C) => T,
		a: A,
		b: B,
		c: C,
	): T {
		if (!this.active) return make(a, b, c);
		const order = this.active.derived;
		const position = order.length;
		const slot = order.take(source);
		const canStore = order.lastTakeStore;
		if (slot !== null && slot.extra === extra) {
			stats.derived++;
			return slot.value as T;
		}
		if (slot !== null) order.set(position, source, null);
		const value = make(a, b, c);
		if (canStore) order.set(position, source, { extra, value });
		return value;
	}

	/** The values this run handed out, for request-body.ts; a new reader on every call. */
	sentValues(): SentValues {
		return new SentValues(this.handedEntries, this.continuedValues, this.continuedAt, this.captured?.output);
	}

	/**
	 * For a converter continuing from `resumed`: pushes the checkpoint's output onto `out` (the request's values, where
	 * they go next), and notes where they went: request-body.ts sends them as the bytes they were sent as before.
	 */
	pushResumed(out: unknown[]): void {
		const resumed = this.resumed;
		if (!resumed) return;
		const src = resumed.output;
		const n = src.length;
		const base = out.length;
		this.continuedValues = src;
		this.continuedAt = base;
		out.length = base + n;
		for (let i = 0; i < n; i++) out[base + i] = src[i];
	}

	/** Call once the request's messages are converted (also when it failed): its lists are the next run's. */
	end(): void {
		const active = this.active;
		if (!active) return;
		this.active = undefined;
		const base = active.base;
		const exclusive = --base.readers === 0;
		// Another reader still needs the published version. Only that overlap requires a copy.
		const units = active.units.finish(exclusive);
		const derived = active.derived.finish(exclusive);
		this.table.order = exclusive ? base : { readers: 0, units, derived };
		// A run without a checkpoint of its own leaves the last one: it holds only for requests that start with its
		// messages, whatever came after them.
		if (this.captured) this.table.checkpoint = this.captured;
		this.captured = undefined;
		this.boundary = undefined;
	}
}

function callMake<T>(make: () => T): T {
	return make();
}

function callConvert<M>(out: unknown[], convert: (out: unknown[]) => M): M {
	return convert(out);
}

const MAX_TABLES = 128;
/** A table that none of the latest runs used is dropped. */
const MAX_IDLE_RUNS = 1024;
/** Drop cached conversion tables (and any UTF-8 Blob slices they retain) after 10 minutes idle. */
const MAX_IDLE_MS = 10 * 60 * 1000;

const tables = new Map<string, Table>();
let idleSweepTimer: ReturnType<typeof setTimeout> | undefined;
let disabled = false;

function scheduleIdleSweep(): void {
	if (idleSweepTimer !== undefined || tables.size === 0) return;
	idleSweepTimer = setTimeout(() => {
		idleSweepTimer = undefined;
		const now = Date.now();
		for (const [k, t] of tables) {
			if (now - t.lastTimeMs >= MAX_IDLE_MS) {
				tables.delete(k);
			}
		}
		if (tables.size > 0) scheduleIdleSweep();
	}, MAX_IDLE_MS);
	idleSweepTimer.unref?.();
}

/**
 * Starts a request's use of the cache. `converter` names the conversion, `context` everything besides the messages
 * that the conversion reads; values are shared only between runs with the same converter, session and JSON of the
 * context (Maps and Sets as their entries). Undefined, and the caller converts everything, unless the caller said its
 * messages are never changed in place (`immutableMessages`) and gave a session id; also with a payload hook
 * (`onPayload`, which could change values in place), when the context cannot be serialized, or when the cache is
 * disabled.
 */
function serializeContextValue(_key: string, value: unknown): unknown {
	return value instanceof Map ? [...value] : value instanceof Set ? [...value] : value;
}

export function beginRequestCache(
	converter: string,
	options: Pick<StreamOptions, "sessionId" | "onPayload" | "immutableMessages"> | undefined,
	context: readonly unknown[],
): RequestCacheRun | undefined {
	const conversation = options?.sessionId;
	if (
		disabled ||
		options?.immutableMessages !== true ||
		conversation === undefined ||
		options.onPayload !== undefined
	) {
		return undefined;
	}
	let key: string;
	try {
		key = `${converter}\u0000${conversation}\u0000${JSON.stringify(context, serializeContextValue)}`;
	} catch {
		return undefined;
	}
	const now = Date.now();
	// Evict stale head entries (Map iterates oldest-first since hits re-insert at tail).
	for (const [k, t] of tables) {
		if (runs - t.lastUse > MAX_IDLE_RUNS || now - t.lastTimeMs >= MAX_IDLE_MS) {
			tables.delete(k);
		} else {
			break;
		}
	}
	let table = tables.get(key);
	if (table) {
		tables.delete(key);
		tables.set(key, table);
	} else {
		table = {
			key,
			sessionId: conversation,
			order: { readers: 0, units: { sources: [], values: [] }, derived: { sources: [], values: [] } },
			checkpoint: undefined,
			lastUse: 0,
			lastTimeMs: now,
		};
		if (tables.size >= MAX_TABLES) {
			const oldest = tables.keys().next().value;
			if (oldest !== undefined) tables.delete(oldest);
		}
		tables.set(key, table);
	}
	table.lastTimeMs = now;
	scheduleIdleSweep();
	const run = new RequestCacheRun(table);
	table.lastUse = run.id;
	return run;
}

/** Release the message references for one finished session, or for every session when called without an ID. */
export function clearRequestCache(sessionId?: string): void {
	if (sessionId === undefined) {
		tables.clear();
	} else {
		for (const [k, t] of tables) {
			if (t.sessionId === sessionId) tables.delete(k);
		}
	}
	if (tables.size === 0 && idleSweepTimer !== undefined) {
		clearTimeout(idleSweepTimer);
		idleSweepTimer = undefined;
	}
}

registerSessionResourceCleanup(clearRequestCache, "request-cache");

/** Turns the cache off (every request converts everything) or on again, without forgetting anything. For tests. */
export function setRequestCacheEnabled(enabled: boolean): void {
	disabled = !enabled;
}

/**
 * How many units and derived values runs have reused so far, how many runs continued from a checkpoint, and how many
 * messages those runs skipped. For tests.
 */
export function requestCacheStats(): { units: number; derived: number; resumed: number; skipped: number } {
	return { units: stats.units, derived: stats.derived, resumed: stats.resumed, skipped: stats.skipped };
}
