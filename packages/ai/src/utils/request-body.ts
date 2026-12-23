/**
 * Sends a request body built from the bytes of the messages already sent in the conversation's previous request.
 *
 * Every request resends the whole conversation, and conversations grow at the end: request N+1 is request N's
 * messages plus a few new ones. Serializing the body walks and copies all of it, and fetch then copies the string again
 * to encode it as UTF-8: at 400 messages (9 MB) that is most of the CPU a model turn costs the client.
 *
 * sendJsonBodyAsBytes(client, items, key, conversation) makes the SDK client send the body that holds `items` (the
 * request's messages or input array) as a Blob of UTF-8 bytes. Each item is compared with a snapshot of the item at the
 * same index in the conversation's previous request; an equal item reuses that request's bytes, any other is
 * serialized again. Only the comparison walks the whole conversation, and it copies nothing. The parts are Blobs, and
 * the body is a Blob made of them: Pi-Bolt's runtime keeps such a Blob as its parts and fetch sends them one after the
 * other (other runtimes join them: one copy); fetch sends a Blob's bytes as they are (it would copy a string or a
 * Uint8Array once more).
 *
 * The bytes are the UTF-8 encoding of what JSON.stringify(body) returns, which is what the SDK would send:
 * - JSON.stringify of an array is "[" + the items' JSON joined with "," + "]", and an item's JSON depends only on the
 *   item. The rest of the body is serialized with a placeholder in place of the array.
 * - A snapshot keeps the item's structure (plain objects with their keys in order, arrays, primitives) and shares its
 *   strings. Items are compared with their snapshot, never with the previous request's objects, so a message changed in
 *   place (a cache marker added to the latest one, compaction, an extension) is not equal and is serialized again.
 * - Anything JSON.stringify treats specially (toJSON, raw JSON, boxed primitives, class instances) is never equal to
 *   a snapshot, so it is serialized every time. An item with a toJSON of its own, or a body or array that is not plain,
 *   sends the body as the SDK would.
 * - Values are read as plain data: a getter that returns something else on every read, or a Proxy, can make an item
 *   compare equal while it would now serialize differently.
 *
 * The client's own body encoding is wrapped (one wrapper per client): it uses the bytes only for a body whose array was
 * registered here and a client that sends with the runtime's own fetch (Bun's; Node's fetch is JavaScript, and any
 * other fetch may read the body as a string), keeps the headers the SDK sets for a JSON body, and on any error leaves
 * the body to the SDK.
 *
 * Conversations are told apart by a key (the session id); the last few keep their previous request's snapshots and
 * bytes, about one request's size each. A conversation not seen in the latest requests is dropped.
 *
 * An item that request-cache.ts handed out (a message converted for an earlier request and reused; nothing changes it)
 * is sent as the bytes it was first sent as, without a comparison.
 */

import { registerSessionResourceCleanup } from "../session-resources.ts";
import { cachedArrayToJSON, cacheJsonSerialization } from "./json-body.ts";
import type { EncodedItem, RequestCacheRun, SentValues } from "./request-cache.ts";

const { isRawJSON } = JSON as unknown as { isRawJSON?: (value: unknown) => boolean };

/**
 * Set at compile time by scripts/build-pi.sh when compiling with a runtime that implements
 * zero-copy composite `Blob::Parts` and early request-body release (#47790).
 */
declare const PIBOLT_BLOB_PARTS: boolean | undefined;

/**
 * Detect unpatched Bun 1.5+ where `Blob` flattens composite parts into a single native buffer and retains
 * it behind the JS wrapper until full GC. Using `Uint8Array` parts streamed via a coalesced ReadableStream
 * avoids 60-110 MB RSS spikes when running on stock Bun 1.5+. Patched Pi-Bolt runtimes set `PIBOLT_BLOB_PARTS`
 * and use zero-copy composite `Blob::Parts` instead.
 */
function isBun15OrNewer(): boolean {
	const g = globalThis as { Bun?: { version?: unknown } };
	const ver = g.Bun?.version;
	if (typeof ver !== "string") return false;
	const parts = ver.split(".");
	const major = Number.parseInt(parts[0] ?? "", 10);
	const minor = Number.parseInt(parts[1] ?? "", 10);
	return major > 1 || (major === 1 && minor >= 5);
}

const HAS_BLOB_PARTS = typeof PIBOLT_BLOB_PARTS !== "undefined" && PIBOLT_BLOB_PARTS;
const USE_UINT8_BODY = !HAS_BLOB_PARTS && isBun15OrNewer();
let streamBodies = USE_UINT8_BODY;

/**
 * Whether `error` is a redirect (307, 308) that needs a streamed body a second time. From then on bodies are sent in one
 * piece, which a redirect can repeat: the request can be sent again at once.
 */
export function sendBodiesWhole(error: unknown): boolean {
	if (!streamBodies || !(error instanceof Error)) return false;
	const { message } = error.cause instanceof Error ? error.cause : error;
	if (!/ReadableStream.*cannot be replayed/.test(message)) return false;
	streamBodies = false;
	return true;
}

/** Above this payload size on Bun 1.5+, stream coalesced Uint8Array chunks with explicit Content-Length instead of copying. */
const STREAM_BODY_MIN_BYTES = 256 * 1024;
const STREAM_COALESCE_BYTES = 512 * 1024;
/** Target bytes enqueued per ReadableStream pull() turn: bounds peak stream buffer to ~1 MiB while cutting pull() hops. */
const STREAM_PULL_BATCH_BYTES = 1024 * 1024;

/** UTF-8 bytes: an immutable Blob (for composite Blob runtimes) or Uint8Array (for Bun 1.5+). */
type Bytes = Blob | Uint8Array;
type EncodedBytesItem = Bytes | [Bytes, ...Bytes[]];

function byteSize(b: Bytes): number {
	return b instanceof Uint8Array ? b.byteLength : b.size;
}

function sliceBytes(b: Bytes, start: number, end?: number): Bytes {
	return b instanceof Uint8Array ? b.subarray(start, end) : b.slice(start, end);
}

function fromBuffer(buf: Uint8Array): Bytes {
	if (USE_UINT8_BODY) return buf;
	return new Blob([buf as Uint8Array<ArrayBuffer>]);
}

function assembleSmallUint8Body(parts: Bytes[], total: number): Uint8Array {
	if (parts.length === 1 && parts[0] instanceof Uint8Array) return parts[0];
	const target = new Uint8Array(total);
	let offset = 0;
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i]! as Uint8Array;
		target.set(part, offset);
		offset += part.byteLength;
	}
	return target;
}

/**
 * Stream cached Uint8Array parts to Bun 1.5+ fetch() with zero full-body copy. Each `pull()` batches up to ~1 MiB
 * of zero-copy >= 128 KiB chunks (merging smaller adjacent parts into ~256 KiB buffers), bounding peak stream memory
 * to ~1 MiB (flat ~24 MB own RAM at 75 prompts / 4.2M tokens) while cutting async pull() round-trips ~8x.
 */
function buildCoalescedStream(parts: Bytes[]): ReadableStream<Uint8Array> {
	const snapshot = parts.slice() as Uint8Array[];
	let index = 0;
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			let queued = 0;
			while (index < snapshot.length && queued < STREAM_PULL_BATCH_BYTES) {
				const first = snapshot[index]!;
				if (first.byteLength === 0) {
					index++;
					continue;
				}
				if (first.byteLength >= COALESCE_TARGET_BYTES) {
					index++;
					controller.enqueue(first);
					queued += first.byteLength;
					continue;
				}
				let end = index + 1;
				let sum = first.byteLength;
				while (end < snapshot.length) {
					const nextLen = snapshot[end]!.byteLength;
					if (nextLen >= COALESCE_TARGET_BYTES || sum + nextLen > STREAM_COALESCE_BYTES) break;
					sum += nextLen;
					end++;
				}
				if (end === index + 1) {
					index = end;
					controller.enqueue(first);
					queued += first.byteLength;
					continue;
				}
				const merged = new Uint8Array(sum);
				let offset = 0;
				for (let j = index; j < end; j++) {
					const p = snapshot[j]!;
					merged.set(p, offset);
					offset += p.byteLength;
				}
				index = end;
				controller.enqueue(merged);
				queued += sum;
			}
			if (index >= snapshot.length) controller.close();
		},
	});
}

function mergeContentLengthHeader(bodyHeaders: unknown, contentLength: number): Record<string, string> {
	const merged: Record<string, string> = {};
	if (bodyHeaders && typeof bodyHeaders === "object") {
		if (typeof (bodyHeaders as Headers).forEach === "function") {
			(bodyHeaders as Headers).forEach((value, key) => {
				merged[key] = value;
			});
		} else {
			for (const [k, v] of Object.entries(bodyHeaders as Record<string, unknown>)) {
				if (typeof v === "string") merged[k] = v;
			}
		}
	}
	merged["content-length"] = String(contentLength);
	return merged;
}

/** The structure of an object serialized before; strings are shared with it. */
class ObjectSnapshot {
	readonly keys: string[];
	readonly values: unknown[];
	constructor(keys: string[], values: unknown[]) {
		this.keys = keys;
		this.values = values;
	}
}

class ArraySnapshot {
	readonly items: unknown[];
	constructor(items: unknown[]) {
		this.items = items;
	}
}

/** A snapshot of something that is serialized again for every request. */
const UNCACHEABLE = Symbol("uncacheable");
/**
 * In place of a snapshot: an item that nothing changes (a value request-cache.ts handed out, or one a converter
 * continued with from a checkpoint), so the same object is the same bytes.
 */
const TRUSTED = Symbol("trusted");

function hasToJSON(value: object): boolean {
	return typeof (value as { toJSON?: unknown }).toJSON === "function";
}

function isPlainRecord(value: object): boolean {
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || (proto === null && !isRawJSON?.(value));
}

function snapshot(value: unknown): unknown {
	switch (typeof value) {
		case "string":
		case "number":
		case "boolean":
		case "undefined":
			return value;
		case "object": {
			if (value === null) return null;
			if (hasToJSON(value)) return UNCACHEABLE;
			if (Array.isArray(value)) {
				const items = new Array<unknown>(value.length);
				for (let i = 0; i < value.length; i++) {
					const item = snapshot(value[i]);
					if (item === UNCACHEABLE) return UNCACHEABLE;
					items[i] = item;
				}
				return new ArraySnapshot(items);
			}
			if (!isPlainRecord(value)) return UNCACHEABLE;
			const record = value as Record<string, unknown>;
			const keys = Object.keys(record);
			const values = new Array<unknown>(keys.length);
			for (let i = 0; i < keys.length; i++) {
				const item = snapshot(record[keys[i]]);
				if (item === UNCACHEABLE) return UNCACHEABLE;
				values[i] = item;
			}
			return new ObjectSnapshot(keys, values);
		}
		default:
			// Functions, symbols, bigints.
			return UNCACHEABLE;
	}
}

/** Whether `value` serializes as the value the snapshot was taken of did. */
function matches(snap: unknown, value: unknown): boolean {
	if (snap instanceof ObjectSnapshot) {
		if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
		if (!isPlainRecord(value) || hasToJSON(value)) return false;
		const { keys, values } = snap;
		const record = value as Record<string, unknown>;
		let i = 0;
		// for-in also lists inherited enumerable keys, which JSON.stringify skips: such an object is never equal.
		for (const key in record) {
			if (i >= keys.length || key !== keys[i] || !matches(values[i], record[key])) return false;
			i++;
		}
		return i === keys.length;
	}
	if (snap instanceof ArraySnapshot) {
		if (!Array.isArray(value) || hasToJSON(value)) return false;
		const { items } = snap;
		if (value.length !== items.length) return false;
		for (let i = 0; i < items.length; i++) {
			if (!matches(items[i], value[i])) return false;
		}
		return true;
	}
	return Object.is(snap, value);
}

interface CoalescedChunk {
	startItem: number;
	endItem: number;
	bytes: Bytes;
}

interface PendingChunkItem {
	text: string;
	byteLength: number;
	deferred?: boolean;
	replaceSent?: (nextBytes: EncodedItem | undefined) => void;
	toolContentKey?: string;
	toolContentBlobs?: Bytes[];
	toolContentByteLength?: number;
}

interface Conversation {
	key: string;
	/** The previous request's items (body[key]), and for each its snapshot (or UNCACHEABLE, TRUSTED) and bytes. */
	items: unknown[];
	snapshots: unknown[];
	bytes: EncodedBytesItem[];
	/** The previous request's body parts: the head's, the items' and the tail's; `ends[i]` follows item i's. */
	parts: Bytes[];
	ends: number[];
	/** Coalesced contiguous byte chunks (>= 128 KiB) covering stable ranges [startItem, endItem) with startItem >= 1. */
	chunks: CoalescedChunk[];
	/** Newly encoded raw JSON items after the last chunk awaiting coalescing (<= 128 KiB total). */
	pendingStartItem: number;
	pending: PendingChunkItem[];
	pendingByteLength: number;
	toolText?: Map<string, Bytes[]>;
	/** Recent complete encodings. Later versions may retain immutable slices of their Blobs. */
	toolVersions?: { content: string; bytes: Bytes; data?: Buffer<ArrayBuffer>; jsonSuffix?: Bytes }[];
	head: string;
	headBytes: Bytes;
	tail: string;
	tailBytes: Bytes;
	/** Snapshot of non-`key` top-level body fields to skip re-stringifying unchanged headers/tools on every turn. */
	bodyKey?: string;
	bodyKeys?: string[];
	bodySnapshots?: unknown[];
	bodyRefs?: unknown[];
	lastUse: number;
	lastTimeMs: number;
}

const MAX_CONVERSATIONS = 128;
/** A conversation that none of the latest requests used is dropped. */
const MAX_IDLE_REQUESTS = 1024;
/** Drop cached conversation UTF-8 blobs after 10 minutes idle so quiet sessions don't pin multi-MB Blobs forever. */
const MAX_IDLE_MS = 10 * 60 * 1000;
/** Target contiguous chunk size: 512 KiB on Bun 1.5+ (fewer ReadableStream enqueues), 128 KiB on composite-Blob runtimes. */
const COALESCE_TARGET_BYTES = USE_UINT8_BODY ? 512 * 1024 : 128 * 1024;
/**
 * The target after the first SMALL_CHUNKS chunks (1 MiB). Each chunk is a write of its own on composite-Blob runtimes: a
 * 17 MB request in 128 KiB chunks took 1 to 1.6 ms longer to send. A shorter conversation keeps the smaller ones, as the
 * items not in a chunk yet are sent as a part each.
 */
const COALESCE_LONG_TARGET_BYTES = 512 * 1024;
const SMALL_CHUNKS = 8;
const COALESCE_MIN_FLUSH_BYTES = 64 * 1024;
const COALESCE_MAX_ITEM_BYTES = USE_UINT8_BODY ? 512 * 1024 : 128 * 1024;

const conversations = new Map<string, Conversation>();
let idleSweepTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleIdleSweep(): void {
	if (idleSweepTimer !== undefined || conversations.size === 0) return;
	idleSweepTimer = setTimeout(() => {
		idleSweepTimer = undefined;
		const now = Date.now();
		for (const [k, c] of conversations) {
			if (now - c.lastTimeMs >= MAX_IDLE_MS) {
				conversations.delete(k);
			}
		}
		if (conversations.size > 0) scheduleIdleSweep();
	}, MAX_IDLE_MS);
	idleSweepTimer.unref?.();
}

registerSessionResourceCleanup((sessionId) => {
	if (sessionId === undefined) {
		conversations.clear();
		if (idleSweepTimer !== undefined) {
			clearTimeout(idleSweepTimer);
			idleSweepTimer = undefined;
		}
	} else {
		conversations.delete(sessionId);
		if (conversations.size === 0 && idleSweepTimer !== undefined) {
			clearTimeout(idleSweepTimer);
			idleSweepTimer = undefined;
		}
	}
}, "request-cache");

let requests = 0;
/** The UTF-8 bytes of `text`. */
const utf8 = (text: string): Bytes =>
	USE_UINT8_BODY && typeof Buffer !== "undefined" ? Buffer.from(text, "utf8") : new Blob([text]);
const EMPTY: Bytes = USE_UINT8_BODY ? new Uint8Array(0) : new Blob([]);

function isBytes(v: unknown): v is Bytes {
	return USE_UINT8_BODY ? v instanceof Uint8Array : v instanceof Blob;
}

function asEncodedBytes(item: EncodedItem): EncodedBytesItem | undefined {
	if (isBytes(item)) return item;
	if (Array.isArray(item)) {
		for (let i = 0; i < item.length; i++) {
			if (!isBytes(item[i])) return undefined;
		}
		return item as [Bytes, ...Bytes[]];
	}
	return undefined;
}

function conversationFor(key: string): Conversation {
	requests++;
	const now = Date.now();
	// Map is maintained oldest-first (hits re-insert at tail).
	for (const [k, c] of conversations) {
		if (requests - c.lastUse > MAX_IDLE_REQUESTS || now - c.lastTimeMs >= MAX_IDLE_MS) {
			conversations.delete(k);
		} else {
			break;
		}
	}
	let state = conversations.get(key);
	if (state) {
		conversations.delete(key);
		conversations.set(key, state);
	} else {
		state = {
			key,
			items: [],
			snapshots: [],
			bytes: [],
			parts: [],
			ends: [],
			chunks: [],
			pendingStartItem: 1,
			pending: [],
			pendingByteLength: 0,
			head: "",
			headBytes: EMPTY,
			tail: "",
			tailBytes: EMPTY,
			lastUse: 0,
			lastTimeMs: now,
		};
		if (conversations.size >= MAX_CONVERSATIONS) {
			const oldest = conversations.keys().next().value;
			if (oldest !== undefined) conversations.delete(oldest);
		}
		conversations.set(key, state);
	}
	state.lastUse = requests;
	state.lastTimeMs = now;
	scheduleIdleSweep();
	return state;
}

function materializePendingBlobs(state: Conversation, from = 0): void {
	const pending = state.pending;
	for (let j = from; j < pending.length; j++) {
		const entry = pending[j]!;
		if (!entry.deferred) continue;
		const blob = utf8(entry.text);
		const itemIndex = state.pendingStartItem + j;
		state.bytes[itemIndex] = blob;
		const partIndex = state.ends[itemIndex - 1];
		if (partIndex !== undefined && state.ends[itemIndex] === partIndex + 1) {
			state.parts[partIndex] = blob;
		}
		entry.replaceSent?.(blob);
		entry.deferred = false;
	}
}

function flushPendingChunk(state: Conversation): void {
	const pending = state.pending;
	if (pending.length === 0) return;
	let chunkBytes: Bytes;
	if (typeof Buffer !== "undefined") {
		const buf = Buffer.allocUnsafe(state.pendingByteLength);
		let writeOffset = 0;
		for (let j = 0; j < pending.length; j++) {
			const entry = pending[j]!;
			writeOffset += buf.write(entry.text, writeOffset, entry.byteLength, "utf8");
		}
		const finalBuf = writeOffset === buf.length ? buf : buf.subarray(0, writeOffset);
		chunkBytes = USE_UINT8_BODY ? finalBuf : new Blob([finalBuf as Uint8Array<ArrayBuffer>]);
	} else {
		let joined = "";
		for (let j = 0; j < pending.length; j++) joined += pending[j]!.text;
		chunkBytes = utf8(joined);
	}
	let offset = 0;
	for (let j = 0; j < pending.length; j++) {
		const entry = pending[j]!;
		const slice = sliceBytes(chunkBytes, offset, offset + entry.byteLength);
		const itemIndex = state.pendingStartItem + j;
		state.bytes[itemIndex] = slice;
		const partIndex = state.ends[itemIndex - 1];
		if (partIndex !== undefined && state.ends[itemIndex] === partIndex + 1) {
			state.parts[partIndex] = slice;
		}
		if (
			entry.toolContentKey !== undefined &&
			entry.toolContentBlobs !== undefined &&
			entry.toolContentByteLength !== undefined &&
			state.toolText?.get(entry.toolContentKey) === entry.toolContentBlobs
		) {
			const contentStart = offset + byteSize(TOOL_PREFIX);
			state.toolText.set(entry.toolContentKey, [
				sliceBytes(chunkBytes, contentStart, contentStart + entry.toolContentByteLength),
			]);
		}
		entry.replaceSent?.(slice);
		offset += entry.byteLength;
	}
	state.chunks.push({
		startItem: state.pendingStartItem,
		endItem: state.pendingStartItem + pending.length,
		bytes: chunkBytes,
	});
	state.pendingStartItem += pending.length;
	state.pending = [];
	state.pendingByteLength = 0;
}

/** Stands in for the array while the rest of the body is serialized; it cannot occur by chance. */
const PLACEHOLDER = `\u0000pi-request-body-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
const PLACEHOLDER_JSON = JSON.stringify(PLACEHOLDER);

/** Whether `items` is a plain array without a toJSON, or with json-body.ts's (which serializes to the same text). */
function isPlainItems(items: unknown[], allowedToJSON: unknown): boolean {
	if (Object.getPrototypeOf(items) !== Array.prototype) return false;
	const toJSON = (items as { toJSON?: unknown }).toJSON;
	return toJSON === undefined || toJSON === allowedToJSON;
}

const TOOL_PREFIX = utf8(',{"role":"tool","content":');
const MAX_TOOL_VERSIONS = 8;
const BLOCK_BYTES = 4096;
const HEADER_CHARS = 256;

function encodedByteLength(encoded: EncodedBytesItem): number {
	if (!Array.isArray(encoded)) return byteSize(encoded);
	let total = 0;
	for (let i = 0; i < encoded.length; i++) total += byteSize(encoded[i]!);
	return total;
}

/** Reuse unchanged leading and trailing bytes across edits, including insertions that shift all later offsets. */
function encodeToolText(content: string, state: Conversation): { blobs: Bytes[]; reused: boolean; jsonText?: string } {
	if (content.length <= 16 * 1024 || typeof Buffer === "undefined") {
		const jsonText = JSON.stringify(content);
		return { blobs: [utf8(jsonText)], reused: false, jsonText };
	}
	state.toolVersions ??= [];
	const versions = state.toolVersions;
	let data: Buffer<ArrayBuffer> | undefined;
	let contentJson: string | undefined;
	for (let v = 0; v < versions.length; v++) {
		const version = versions[v]!;
		// A quick rejection avoids allocating comparison buffers for unrelated files and exact rereads (handled by
		// toolText). The byte comparison below still validates every range that goes on the wire.
		const sameEnd = content.endsWith(version.content.slice(-HEADER_CHARS));
		if (!sameEnd && !content.startsWith(version.content.slice(0, HEADER_CHARS))) continue;
		const cut = HEADER_CHARS + content.length - version.content.length;
		const next = version.content.charCodeAt(HEADER_CHARS);
		// Joining separately quoted text across a surrogate pair could change its JSON escaping.
		if (
			sameEnd &&
			cut >= 0 &&
			cut <= 2 * HEADER_CHARS &&
			(next < 0xdc00 || next > 0xdfff) &&
			content.endsWith(version.content.slice(HEADER_CHARS))
		) {
			version.jsonSuffix ??= sliceBytes(
				version.bytes,
				Buffer.byteLength(JSON.stringify(version.content.slice(0, HEADER_CHARS))) - 1,
			);
			return {
				blobs: [utf8(JSON.stringify(content.slice(0, cut)).slice(0, -1)), version.jsonSuffix],
				reused: true,
			};
		}
		if (contentJson === undefined) contentJson = JSON.stringify(content);
		data ??= Buffer.from(contentJson);
		version.data ??= Buffer.from(JSON.stringify(version.content));
		const prior = version.data;
		const limit = Math.min(prior.length, data.length);
		let head = 0;
		let tail = 0;
		while (
			head + BLOCK_BYTES <= limit &&
			data.compare(prior, head, head + BLOCK_BYTES, head, head + BLOCK_BYTES) === 0
		) {
			head += BLOCK_BYTES;
		}
		while (head + tail + BLOCK_BYTES <= limit) {
			const priorEnd = prior.length - tail;
			const end = data.length - tail;
			if (data.compare(prior, priorEnd - BLOCK_BYTES, priorEnd, end - BLOCK_BYTES, end) !== 0) break;
			tail += BLOCK_BYTES;
		}
		if (head + tail < data.length / 2) continue;
		const parts: Bytes[] = [];
		if (head > 0) parts.push(sliceBytes(version.bytes, 0, head));
		if (head + tail < data.length) parts.push(fromBuffer(data.subarray(head, data.length - tail)));
		if (tail > 0) parts.push(sliceBytes(version.bytes, prior.length - tail));
		return { blobs: parts, reused: true };
	}
	if (contentJson === undefined) contentJson = JSON.stringify(content);
	const bytes = data ? fromBuffer(data) : utf8(contentJson);
	// Bound the comparison buffers even for text that expands several times over when JSON-escaped.
	if (byteSize(bytes) <= 128 * 1024) {
		if (versions.length === MAX_TOOL_VERSIONS) versions.shift();
		versions.push({ content, bytes });
	}
	return { blobs: [bytes], reused: false, jsonText: contentJson };
}

interface EncodeItemResult {
	encoded: EncodedBytesItem;
	rawText?: string;
	byteLength?: number;
	deferred?: boolean;
	toolContentKey?: string;
	toolContentBlobs?: Bytes[];
	toolContentByteLength?: number;
}

// Most OpenAI-compatible read results have this exact wire shape. Other shapes use the general serializer.
function encodeItem(item: unknown, state: Conversation, deferBlob: boolean): EncodeItemResult {
	if (item && typeof item === "object" && Object.hasOwn(item, "tool_call_id") && isPlainRecord(item)) {
		const keys = Object.keys(item);
		if (keys.length === 3 && keys[0] === "role" && keys[1] === "content" && keys[2] === "tool_call_id") {
			const role = Object.getOwnPropertyDescriptor(item, "role")?.value;
			const content: unknown = Object.getOwnPropertyDescriptor(item, "content")?.value;
			const id: unknown = Object.getOwnPropertyDescriptor(item, "tool_call_id")?.value;
			if (
				role === "tool" &&
				typeof content === "string" &&
				content.length >= 4096 &&
				content.length <= 65536 &&
				typeof id === "string"
			) {
				state.toolText ??= new Map<string, Bytes[]>();
				const texts = state.toolText;
				const cachedBytes = texts.get(content);
				if (cachedBytes !== undefined) {
					return { encoded: [TOOL_PREFIX, ...cachedBytes, utf8(`,"tool_call_id":${JSON.stringify(id)}}`)] };
				}
				if (deferBlob && content.length <= 16 * 1024 && typeof Buffer !== "undefined") {
					const jsonText = JSON.stringify(content);
					const suffixText = `,"tool_call_id":${JSON.stringify(id)}}`;
					const rawText = `,{"role":"tool","content":${jsonText}${suffixText}`;
					const byteLength = Buffer.byteLength(rawText, "utf8");
					if (byteLength > 0 && byteLength < COALESCE_MAX_ITEM_BYTES) {
						return { encoded: EMPTY, rawText, byteLength, deferred: true };
					}
					return { encoded: utf8(rawText), rawText, byteLength };
				}
				const toolResult = encodeToolText(content, state);
				const bytes = toolResult.blobs;
				// At most eight recent file-sized payloads per live conversation.
				if (texts.size === 8) texts.delete(texts.keys().next().value!);
				texts.set(content, bytes);
				const suffixText = `,"tool_call_id":${JSON.stringify(id)}}`;
				const encoded: [Bytes, ...Bytes[]] = [TOOL_PREFIX, ...bytes, utf8(suffixText)];
				if (!toolResult.reused && toolResult.jsonText !== undefined && bytes.length === 1) {
					return {
						encoded,
						rawText: `,{"role":"tool","content":${toolResult.jsonText}${suffixText}`,
						toolContentKey: content,
						toolContentBlobs: bytes,
						toolContentByteLength: byteSize(bytes[0]!),
					};
				}
				return { encoded };
			}
		}
	}
	const rawText = `,${JSON.stringify(item) ?? "null"}`;
	if (deferBlob && rawText.length < COALESCE_MAX_ITEM_BYTES && typeof Buffer !== "undefined") {
		const byteLength = Buffer.byteLength(rawText, "utf8");
		if (byteLength > 0 && byteLength < COALESCE_MAX_ITEM_BYTES) {
			return { encoded: EMPTY, rawText, byteLength, deferred: true };
		}
		return { encoded: utf8(rawText), rawText, byteLength };
	}
	return { encoded: utf8(rawText), rawText };
}

/**
 * The UTF-8 bytes of JSON.stringify(body) in parts, in order, reusing the conversation's previous bytes of each item
 * of body[key] that is unchanged; undefined when the body is not plain data this can serialize exactly.
 */
export function jsonBodyParts(
	body: Record<string, unknown>,
	key: string,
	conversation: string,
	allowedToJSON?: unknown,
	sent?: SentValues,
): Blob[] | undefined {
	const parts = jsonBodyPartsInternal(body, key, conversation, allowedToJSON, sent, true);
	if (!parts) return undefined;
	if (!USE_UINT8_BODY) return parts as Blob[];
	return parts.map((p) => (p instanceof Blob ? p : new Blob([p as Uint8Array<ArrayBuffer>])));
}

function matchesBodyHeader(state: Conversation, body: Record<string, unknown>, key: string): boolean {
	if (
		state.bodyKey !== key ||
		state.bodyKeys === undefined ||
		state.bodySnapshots === undefined ||
		state.bodyRefs === undefined
	) {
		return false;
	}
	const keys = state.bodyKeys;
	const snaps = state.bodySnapshots;
	const refs = state.bodyRefs;
	let i = 0;
	for (const k in body) {
		if (i >= keys.length || k !== keys[i]) return false;
		if (k !== key) {
			const val = body[k];
			if (typeof val !== "object" || val === null) {
				if (!Object.is(val, refs[i])) return false;
			} else if (snaps[i] === UNCACHEABLE || !matches(snaps[i], val)) {
				return false;
			}
		}
		i++;
	}
	return i === keys.length;
}

function captureBodyHeader(state: Conversation, body: Record<string, unknown>, key: string): void {
	const keys = Object.keys(body);
	const snaps = new Array<unknown>(keys.length);
	const refs = new Array<unknown>(keys.length);
	for (let i = 0; i < keys.length; i++) {
		const k = keys[i]!;
		if (k === key) continue;
		const val = body[k];
		refs[i] = val;
		snaps[i] = typeof val === "object" && val !== null ? snapshot(val) : val;
	}
	state.bodyKey = key;
	state.bodyKeys = keys;
	state.bodySnapshots = snaps;
	state.bodyRefs = refs;
}

function jsonBodyPartsInternal(
	body: Record<string, unknown>,
	key: string,
	conversation: string,
	allowedToJSON: unknown,
	sent: SentValues | undefined,
	copyResult: boolean,
): Bytes[] | undefined {
	const items = body[key];
	if (!Array.isArray(items) || !isPlainItems(items, allowedToJSON) || !isPlainRecord(body) || hasToJSON(body)) {
		return undefined;
	}
	const state = conversationFor(conversation);
	let head: string;
	let tail: string;
	let headBytes: Bytes;
	let tailBytes: Bytes;
	let headerChanged = false;
	if (state.head.length > 0 && matchesBodyHeader(state, body, key)) {
		head = state.head;
		tail = state.tail;
		headBytes = state.headBytes;
		tailBytes = state.tailBytes;
	} else {
		const text = JSON.stringify({ ...body, [key]: PLACEHOLDER });
		const at = text.indexOf(PLACEHOLDER_JSON);
		if (at < 0 || text.lastIndexOf(PLACEHOLDER_JSON) !== at) return undefined;
		head = `${text.slice(0, at)}[`;
		tail = `]${text.slice(at + PLACEHOLDER_JSON.length)}`;
		headBytes = head === state.head ? state.headBytes : utf8(head);
		tailBytes = tail === state.tail ? state.tailBytes : utf8(tail);
		headerChanged = true;
	}
	const { items: previousItems, snapshots, bytes, parts, ends } = state;

	// The items that have the bytes the previous request sent at the same places: a request almost always starts with
	// all of the previous one's. An item that is the same object and cannot change is taken as it is; any other is
	// compared with its snapshot (a leading system message is made again for every request). Their bytes and parts
	// are kept as they are, and only the rest is looked at below. The run's first handed-out value ends the walk, so
	// that `sent` is read in the run's order.
	const stop = sent?.first();
	const limit = Math.min(items.length, previousItems.length);
	let same = 0;
	for (; same < limit; same++) {
		const item = items[same];
		if (item === stop) break;
		const previous = snapshots[same];
		if (item === previousItems[same]) {
			if (previous === TRUSTED) continue;
			if (sent?.continued(item, same)) {
				snapshots[same] = TRUSTED;
				continue;
			}
		}
		if (previous === undefined || previous === UNCACHEABLE || previous === TRUSTED || !matches(previous, item)) break;
		previousItems[same] = item;
	}
	// By index, as JSON.stringify reads an array: an iterator of the array's own is never run. (The items above were
	// checked when they were first sent, and nothing has changed them since, or `matches` checked them.)
	for (let i = same; i < items.length; i++) {
		const item: unknown = items[i];
		// JSON.stringify passes an item's own toJSON its index as the key; serialized alone it would get "".
		if (item !== null && (typeof item === "object" || typeof item === "function") && hasToJSON(item))
			return undefined;
	}
	try {
		parts.length = same > 0 ? ends[same - 1] : 1;
		parts[0] = headBytes;
		const chunks = state.chunks;
		let firstChangedFrom1 = items.length;

		// The rest, in place: what the previous request sent at the same place is read before it is replaced.
		const previousLength = previousItems.length;
		for (let i = same; i < items.length; i++) {
			const item = items[i];
			const previous = i < previousLength ? snapshots[i] : undefined;
			// A value request-cache.ts handed out: the bytes it was first sent as, made below the first time.
			const cached = sent?.bytes(item);
			const cachedBytes = cached ? asEncodedBytes(cached) : undefined;
			let encoded: EncodedBytesItem;
			let rawText: string | undefined;
			let rawByteLength: number | undefined;
			let deferredBlob = false;
			let toolContentKey: string | undefined;
			let toolContentBlobs: Bytes[] | undefined;
			let toolContentByteLength: number | undefined;
			let kept: unknown;
			if (cachedBytes) {
				encoded = cachedBytes;
				kept = TRUSTED;
			} else if (
				previous === TRUSTED
					? item === previousItems[i]
					: previous !== undefined && previous !== UNCACHEABLE && matches(previous, item)
			) {
				encoded = bytes[i];
				kept = previous;
			} else {
				// An item that serializes to nothing (undefined, a function) is null in an array.
				// Keep the comma with the item. When the item will enter the pending coalescing buffer and
				// more items follow, defer individual Blob creation so flushPendingChunk UTF-8 encodes once.
				const deferBlob = i >= 1 && i === state.pendingStartItem + state.pending.length && items.length - i >= 2;
				const result = encodeItem(item, state, deferBlob);
				encoded = result.encoded;
				rawText = result.rawText;
				rawByteLength = result.byteLength;
				deferredBlob = result.deferred === true;
				toolContentKey = result.toolContentKey;
				toolContentBlobs = result.toolContentBlobs;
				toolContentByteLength = result.toolContentByteLength;
				// On a first send, the request cache owns these bytes and validates the item on later requests
				// (or captured it into an immutable checkpoint). A separate structural snapshot would be discarded immediately.
				kept = cached === null || sent?.continued(item, i) ? TRUSTED : snapshot(item);
			}
			const sameBytes = i < previousLength && !deferredBlob && encoded === bytes[i];
			if (i >= 1 && i < previousLength && !sameBytes) {
				if (i < firstChangedFrom1) firstChangedFrom1 = i;
				// Pop any previously coalesced chunk that covers this changed item before new chunks are flushed.
				while (chunks.length > 0 && chunks[chunks.length - 1]!.endItem > firstChangedFrom1) {
					chunks.pop();
				}
			}
			// A value handed out for the first time: request-cache.ts owns its bytes from now on.
			// When deferredBlob is true, pass undefined until materializePendingBlobs/flushPendingChunk
			// creates the real Blob so a throw later in the loop cannot leave EMPTY cached in request-cache.
			const replaceSent = cached === null ? sent?.keep(deferredBlob ? undefined : encoded) : undefined;
			if (cached === null || sent?.continued(item, i)) kept = TRUSTED;
			pushParts(parts, encoded, i);
			const endPos = parts.length;
			if (i < previousItems.length) {
				previousItems[i] = item;
				snapshots[i] = kept;
				bytes[i] = encoded;
				ends[i] = endPos;
			} else {
				previousItems.push(item);
				snapshots.push(kept);
				bytes.push(encoded);
				ends.push(endPos);
			}
			if (i >= 1) {
				const pendingEnd = state.pendingStartItem + state.pending.length;
				if (i >= state.pendingStartItem && i < pendingEnd) {
					if (sameBytes) {
						// Unchanged item already tracked in `state.pending` (e.g. `sent.first()` stopped `same` here):
						// keep it in `state.pending` so subsequent new items coalesce together with it.
						continue;
					}
					const keepCount = i - state.pendingStartItem;
					for (let j = keepCount; j < state.pending.length; j++) {
						state.pendingByteLength -= state.pending[j]!.byteLength;
					}
					state.pending.length = keepCount;
				}
				if (i === state.pendingStartItem + state.pending.length) {
					if (rawText !== undefined) {
						const byteLength = rawByteLength ?? encodedByteLength(encoded);
						if (byteLength > 0 && byteLength < COALESCE_MAX_ITEM_BYTES) {
							state.pending.push({
								text: rawText,
								byteLength,
								deferred: deferredBlob,
								replaceSent,
								toolContentKey,
								toolContentBlobs,
								toolContentByteLength,
							});
							state.pendingByteLength += byteLength;
							const target = chunks.length < SMALL_CHUNKS ? COALESCE_TARGET_BYTES : COALESCE_LONG_TARGET_BYTES;
							if (state.pendingByteLength >= target) {
								flushPendingChunk(state);
							}
						} else {
							if (state.pendingByteLength >= COALESCE_MIN_FLUSH_BYTES) flushPendingChunk(state);
							else {
								materializePendingBlobs(state);
								state.pending = [];
								state.pendingByteLength = 0;
							}
							state.pendingStartItem = i + 1;
						}
					} else {
						if (state.pendingByteLength >= COALESCE_MIN_FLUSH_BYTES) flushPendingChunk(state);
						else {
							materializePendingBlobs(state);
							state.pending = [];
							state.pendingByteLength = 0;
						}
						state.pendingStartItem = i + 1;
					}
				} else if (i > state.pendingStartItem + state.pending.length) {
					if (state.pendingByteLength >= COALESCE_MIN_FLUSH_BYTES) flushPendingChunk(state);
					else {
						materializePendingBlobs(state);
						state.pending = [];
						state.pendingByteLength = 0;
					}
					if (rawText !== undefined) {
						const byteLength = rawByteLength ?? encodedByteLength(encoded);
						if (byteLength > 0 && byteLength < COALESCE_MAX_ITEM_BYTES) {
							state.pendingStartItem = i;
							state.pending.push({
								text: rawText,
								byteLength,
								deferred: deferredBlob,
								replaceSent,
								toolContentKey,
								toolContentBlobs,
								toolContentByteLength,
							});
							state.pendingByteLength = byteLength;
						} else {
							state.pendingStartItem = i + 1;
						}
					} else {
						state.pendingStartItem = i + 1;
					}
				}
			}
		}
		if (state.pending.length > 0) {
			materializePendingBlobs(state);
		}
		while (chunks.length > 0 && chunks[chunks.length - 1]!.endItem > items.length) {
			chunks.pop();
		}
		if (items.length < state.pendingStartItem) {
			state.pendingStartItem = Math.max(1, items.length);
			state.pending = [];
			state.pendingByteLength = 0;
		} else if (items.length < state.pendingStartItem + state.pending.length) {
			const keepCount = items.length - state.pendingStartItem;
			for (let j = keepCount; j < state.pending.length; j++) {
				state.pendingByteLength -= state.pending[j]!.byteLength;
			}
			state.pending.length = keepCount;
		}
		if (previousItems.length !== items.length) {
			previousItems.length = items.length;
			snapshots.length = items.length;
			bytes.length = items.length;
			ends.length = items.length;
		}
		parts.push(tailBytes);

		state.head = head;
		state.headBytes = headBytes;
		state.tail = tail;
		state.tailBytes = tailBytes;
		if (headerChanged) captureBodyHeader(state, body, key);
		if (chunks.length === 0) return copyResult ? parts.slice() : parts;
		const out: Bytes[] = [headBytes];
		let cursorPart = 1;
		for (let c = 0; c < chunks.length; c++) {
			const chunk = chunks[c]!;
			const chunkStartPart = ends[chunk.startItem - 1]!;
			const chunkEndPart = ends[chunk.endItem - 1]!;
			for (let p = cursorPart; p < chunkStartPart; p++) out.push(parts[p]!);
			out.push(chunk.bytes);
			cursorPart = chunkEndPart;
		}
		for (let p = cursorPart; p < parts.length; p++) out.push(parts[p]!);
		return out;
	} catch (error) {
		for (let j = 0; j < state.pending.length; j++) {
			const entry = state.pending[j]!;
			if (entry.deferred) entry.replaceSent?.(undefined);
		}
		conversations.delete(conversation);
		if (conversations.size === 0 && idleSweepTimer !== undefined) {
			clearTimeout(idleSweepTimer);
			idleSweepTimer = undefined;
		}
		throw error;
	}
}

/** The body parts of an item's bytes; the first item has no comma before it. */
function pushParts(parts: Bytes[], encoded: EncodedBytesItem, index: number): void {
	if (Array.isArray(encoded)) {
		parts.push(index === 0 ? sliceBytes(encoded[0], 1) : encoded[0]);
		for (let j = 1; j < encoded.length; j++) parts.push(encoded[j]);
	} else parts.push(index === 0 ? sliceBytes(encoded, 1) : encoded);
}

interface Registration {
	key: string;
	conversation: string;
	allowedToJSON: unknown;
	cache: RequestCacheRun | undefined;
}

type BuildBody = (
	this: unknown,
	args: { options: { body?: unknown; headers?: unknown } },
) => {
	bodyHeaders?: unknown;
	body?: unknown;
};

const registered = new WeakMap<object, Registration>();
const wrappedClients = new WeakSet<object>();
const runtimeFetches = new WeakMap<object, boolean>();

/**
 * The property through which a wrapper of a fetch names the fetch it wraps, when it hands the request body to it
 * unchanged, as the HTTP idle timeout fetch Pi installs on Bun does (coding-agent's http-dispatcher.ts). A registered
 * symbol, so it is the same key in every copy of this module.
 */
export const RUNTIME_FETCH_WRAPPER: unique symbol = Symbol.for("pi-ai.runtimeFetchWrapper");

/**
 * Whether `fetch` is the runtime's own (Bun's), or a wrapper whose RUNTIME_FETCH_WRAPPER is: any other wrapper passed
 * to the SDK or installed as the global fetch may read the body as the string the SDK sends otherwise, so it gets that
 * string.
 */
function isRuntimeFetch(fetch: unknown): boolean {
	if (typeof fetch !== "function") return false;
	let native = runtimeFetches.get(fetch);
	if (native === undefined) {
		const wrapped = (fetch as { [RUNTIME_FETCH_WRAPPER]?: unknown })[RUNTIME_FETCH_WRAPPER];
		// Settled as not the runtime's first, so that wrappers that name each other end.
		runtimeFetches.set(fetch, false);
		native =
			wrapped !== undefined
				? isRuntimeFetch(wrapped)
				: // A bound function prints as native code too, but its name starts with "bound ".
					fetch.name === "fetch" && Function.prototype.toString.call(fetch).includes("[native code]");
		runtimeFetches.set(fetch, native);
	}
	return native;
}

function registrationFor(body: unknown): Registration | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const record = body as Record<string, unknown>;
	for (const key of ["messages", "input"]) {
		const items = record[key];
		if (typeof items === "object" && items !== null) {
			const registration = registered.get(items);
			if (registration?.key === key) return registration;
		}
	}
	return undefined;
}

/**
 * Makes `client` (an openai or @anthropic-ai/sdk client) send the request body whose `key` property is `items` as
 * UTF-8 bytes built by jsonBodyParts. `allowedToJSON` is a toJSON on `items` known to serialize the array as it is.
 * Does nothing to a client without the SDK's body encoding. Never throws.
 */
export function sendJsonBodyAsBytes(
	client: unknown,
	items: unknown,
	key: "messages" | "input",
	conversation: string | undefined,
	allowedToJSON?: unknown,
	cache?: RequestCacheRun,
): void {
	if (typeof client !== "object" || client === null || !Array.isArray(items)) return;
	const target = client as { buildBody?: unknown };
	const original = target.buildBody;
	if (typeof original !== "function" || typeof Blob !== "function") return;
	registered.set(items, { key, conversation: conversation ?? "", allowedToJSON, cache });
	if (wrappedClients.has(client)) return;
	const buildBody = original as BuildBody;
	try {
		Object.defineProperty(client, "buildBody", {
			value(this: unknown, args: Parameters<BuildBody>[0]): ReturnType<BuildBody> {
				const body = args?.options?.body;
				const registration = registrationFor(body);
				if (registration && isRuntimeFetch((this as { fetch?: unknown }).fetch)) {
					try {
						// The SDK's encoding of an empty JSON body gives the headers it sends with one.
						const probe = buildBody.call(this, { ...args, options: { ...args.options, body: {} } });
						if (probe?.body === "{}") {
							const parts = jsonBodyPartsInternal(
								body as Record<string, unknown>,
								registration.key,
								registration.conversation,
								registration.allowedToJSON,
								registration.cache?.sentValues(),
								false,
							);
							if (parts) {
								if (USE_UINT8_BODY) {
									let total = 0;
									for (let i = 0; i < parts.length; i++) total += byteSize(parts[i]!);
									if (streamBodies && total >= STREAM_BODY_MIN_BYTES && typeof ReadableStream === "function") {
										return {
											...probe,
											bodyHeaders: mergeContentLengthHeader(probe.bodyHeaders, total),
											body: buildCoalescedStream(parts),
										};
									}
									return { ...probe, body: assembleSmallUint8Body(parts, total) };
								}
								return { ...probe, body: new Blob(parts as Blob[]) };
							}
						}
					} catch {
						// Left to the SDK.
					}
				}
				return buildBody.call(this, args);
			},
			configurable: true,
			writable: true,
			enumerable: false,
		});
		wrappedClients.add(client);
	} catch {
		// Not wrapped; the SDK serializes the body as before.
	}
}

/**
 * Prepares a request's `items` (body[key]) for serialization: long strings reuse their JSON (json-body.ts), and the
 * body is sent as bytes that reuse the conversation's previous request (sendJsonBodyAsBytes) and, with `cache` (the
 * request's run of request-cache.ts), the bytes of the values the run handed out.
 */
export function cacheRequestBody(
	client: unknown,
	items: unknown,
	key: "messages" | "input",
	conversation: string | undefined,
	cache?: RequestCacheRun,
): void {
	const canSendAsBytes =
		typeof client === "object" &&
		client !== null &&
		typeof (client as { buildBody?: unknown }).buildBody === "function" &&
		typeof Blob === "function" &&
		isRuntimeFetch((client as { fetch?: unknown }).fetch);
	if (!canSendAsBytes) {
		cacheJsonSerialization(items, conversation);
	}
	sendJsonBodyAsBytes(client, items, key, conversation, canSendAsBytes ? undefined : cachedArrayToJSON, cache);
}
