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

/** UTF-8 bytes: immutable Uint8Array slices reused across requests and streamed zero-copy on Bun. */
type Bytes = Uint8Array<ArrayBuffer>;
type EncodedBytesItem = Bytes | [Bytes, ...Bytes[]];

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
	replaceSent?: (nextBytes: EncodedItem) => void;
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
	/** Recent complete encodings. Later versions may retain immutable subarrays of their UTF-8 bytes. */
	toolVersions?: { content: string; bytes: Bytes; jsonSuffix?: Bytes }[];
	head: string;
	headBytes: Bytes;
	tail: string;
	tailBytes: Bytes;
	lastUse: number;
	lastTimeMs: number;
}

const MAX_CONVERSATIONS = 4;
/** A conversation that none of the latest requests used is dropped. */
const MAX_IDLE_REQUESTS = 32;
/** Drop cached conversation UTF-8 blobs after 10 minutes idle so quiet sessions don't pin multi-MB Blobs forever. */
const MAX_IDLE_MS = 10 * 60 * 1000;
/** Target contiguous chunk size (128 KiB) so stable prefixes coalesce early while direct streaming batches into 256 KiB writes. */
const COALESCE_TARGET_BYTES = 128 * 1024;
const COALESCE_MIN_FLUSH_BYTES = 64 * 1024;
const COALESCE_MAX_ITEM_BYTES = 128 * 1024;

const conversations: Conversation[] = [];
const utf8Encoder = new TextEncoder();
let idleSweepTimer: ReturnType<typeof setTimeout> | undefined;

function deleteConversation(key: string): void {
	for (let i = 0; i < conversations.length; i++) {
		if (conversations[i]!.key === key) {
			conversations.splice(i, 1);
			return;
		}
	}
}

function scheduleIdleSweep(): void {
	if (idleSweepTimer !== undefined || conversations.length === 0) return;
	idleSweepTimer = setTimeout(() => {
		idleSweepTimer = undefined;
		const now = Date.now();
		for (let i = conversations.length - 1; i >= 0; i--) {
			if (now - conversations[i]!.lastTimeMs >= MAX_IDLE_MS) {
				conversations.splice(i, 1);
			}
		}
		if (conversations.length > 0) scheduleIdleSweep();
	}, MAX_IDLE_MS);
	idleSweepTimer.unref?.();
}

registerSessionResourceCleanup((sessionId) => {
	if (sessionId === undefined) {
		conversations.length = 0;
		if (idleSweepTimer !== undefined) {
			clearTimeout(idleSweepTimer);
			idleSweepTimer = undefined;
		}
	} else {
		deleteConversation(sessionId);
		if (conversations.length === 0 && idleSweepTimer !== undefined) {
			clearTimeout(idleSweepTimer);
			idleSweepTimer = undefined;
		}
	}
}, "request-cache");

let requests = 0;
/** The UTF-8 bytes of `text`. */
const utf8 = (text: string): Bytes => utf8Encoder.encode(text);
const EMPTY: Bytes = new Uint8Array(0);
const blobForBytesCache = new WeakMap<Bytes, Blob>();
const blobForBufferCache = new WeakMap<ArrayBuffer, Blob>();

function toBlob(bytes: Bytes): Blob {
	let blob = blobForBytesCache.get(bytes);
	if (blob === undefined) {
		const isFullBuffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
		const parent = !isFullBuffer ? blobForBufferCache.get(bytes.buffer) : undefined;
		blob =
			parent !== undefined ? parent.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : new Blob([bytes]);
		blobForBytesCache.set(bytes, blob);
		if (isFullBuffer) blobForBufferCache.set(bytes.buffer, blob);
	}
	return blob;
}

function asEncodedBytes(item: EncodedItem): EncodedBytesItem | undefined {
	if (item instanceof Uint8Array) return item as Bytes;
	if (Array.isArray(item)) {
		for (let i = 0; i < item.length; i++) {
			if (!(item[i] instanceof Uint8Array)) return undefined;
		}
		return item as [Bytes, ...Bytes[]];
	}
	return undefined;
}

function conversationFor(key: string): Conversation {
	requests++;
	const now = Date.now();
	for (let i = conversations.length - 1; i >= 0; i--) {
		const c = conversations[i]!;
		if (requests - c.lastUse > MAX_IDLE_REQUESTS || now - c.lastTimeMs >= MAX_IDLE_MS) {
			conversations.splice(i, 1);
		}
	}
	let state: Conversation | undefined;
	for (let i = 0; i < conversations.length; i++) {
		if (conversations[i]!.key === key) {
			state = conversations[i]!;
			if (i !== conversations.length - 1) {
				conversations.splice(i, 1);
				conversations.push(state);
			}
			break;
		}
	}
	if (!state) {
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
		if (conversations.length >= MAX_CONVERSATIONS) {
			conversations.shift();
		}
		conversations.push(state);
	}
	state.lastUse = requests;
	state.lastTimeMs = now;
	scheduleIdleSweep();
	return state;
}

function flushPendingChunk(state: Conversation): void {
	const pending = state.pending;
	if (pending.length === 0) return;
	let joined = "";
	for (let j = 0; j < pending.length; j++) joined += pending[j]!.text;
	const chunkBytes = utf8(joined);
	let offset = 0;
	for (let j = 0; j < pending.length; j++) {
		const entry = pending[j]!;
		const slice = chunkBytes.subarray(offset, offset + entry.byteLength);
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
			const contentStart = offset + TOOL_PREFIX.byteLength;
			state.toolText.set(entry.toolContentKey, [
				chunkBytes.subarray(contentStart, contentStart + entry.toolContentByteLength),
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

function bytesEqual(a: Uint8Array, aOff: number, b: Uint8Array, bOff: number, len: number): boolean {
	for (let i = 0; i < len; i++) {
		if (a[aOff + i] !== b[bOff + i]) return false;
	}
	return true;
}

function encodedByteLength(encoded: EncodedBytesItem): number {
	if (encoded instanceof Uint8Array) return encoded.byteLength;
	let total = 0;
	for (let i = 0; i < encoded.length; i++) total += encoded[i]!.byteLength;
	return total;
}

/** Reuse unchanged leading and trailing bytes across edits, including insertions that shift all later offsets. */
function encodeToolText(content: string, state: Conversation): { blobs: Bytes[]; reused: boolean; jsonText?: string } {
	if (content.length <= 16 * 1024) {
		const jsonText = JSON.stringify(content);
		return { blobs: [utf8(jsonText)], reused: false, jsonText };
	}
	state.toolVersions ??= [];
	const versions = state.toolVersions;
	let data: Bytes | undefined;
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
			version.jsonSuffix ??= version.bytes.subarray(
				utf8Encoder.encode(JSON.stringify(version.content.slice(0, HEADER_CHARS))).byteLength - 1,
			);
			return {
				blobs: [utf8(JSON.stringify(content.slice(0, cut)).slice(0, -1)), version.jsonSuffix],
				reused: true,
			};
		}
		if (contentJson === undefined) contentJson = JSON.stringify(content);
		if (data === undefined) data = utf8Encoder.encode(contentJson);
		const prior = version.bytes;
		const limit = Math.min(prior.length, data.length);
		let head = 0;
		let tail = 0;
		while (head + BLOCK_BYTES <= limit && bytesEqual(data, head, prior, head, BLOCK_BYTES)) {
			head += BLOCK_BYTES;
		}
		while (head + tail + BLOCK_BYTES <= limit) {
			const priorEnd = prior.length - tail;
			const end = data.length - tail;
			if (!bytesEqual(data, end - BLOCK_BYTES, prior, priorEnd - BLOCK_BYTES, BLOCK_BYTES)) break;
			tail += BLOCK_BYTES;
		}
		if (head + tail < data.length / 2) continue;
		const parts: Bytes[] = [];
		if (head > 0) parts.push(version.bytes.subarray(0, head));
		if (head + tail < data.length) parts.push(data.slice(head, data.length - tail));
		if (tail > 0) parts.push(version.bytes.subarray(prior.length - tail));
		return { blobs: parts, reused: true };
	}
	if (contentJson === undefined) contentJson = JSON.stringify(content);
	const bytes = data ?? utf8(contentJson);
	// Bound the comparison buffers even for text that expands several times over when JSON-escaped.
	if (bytes.byteLength <= 128 * 1024) {
		if (versions.length === MAX_TOOL_VERSIONS) versions.shift();
		versions.push({ content, bytes });
	}
	return { blobs: [bytes], reused: false, jsonText: contentJson };
}

interface EncodeItemResult {
	encoded: EncodedBytesItem;
	rawText?: string;
	toolContentKey?: string;
	toolContentBlobs?: Bytes[];
	toolContentByteLength?: number;
}

// Most OpenAI-compatible read results have this exact wire shape. Other shapes use the general serializer.
function encodeItem(item: unknown, state: Conversation): EncodeItemResult {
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
						toolContentByteLength: bytes[0]!.byteLength,
					};
				}
				return { encoded };
			}
		}
	}
	const rawText = `,${JSON.stringify(item) ?? "null"}`;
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
	const parts = jsonBodyPartsInternal(body, key, conversation, allowedToJSON, sent, false);
	if (parts === undefined) return undefined;
	const blobs = new Array<Blob>(parts.length);
	for (let i = 0; i < parts.length; i++) blobs[i] = toBlob(parts[i]!);
	return blobs;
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
	const text = JSON.stringify({ ...body, [key]: PLACEHOLDER });
	const at = text.indexOf(PLACEHOLDER_JSON);
	if (at < 0 || text.lastIndexOf(PLACEHOLDER_JSON) !== at) return undefined;
	const head = `${text.slice(0, at)}[`;
	const tail = `]${text.slice(at + PLACEHOLDER_JSON.length)}`;

	const state = conversationFor(conversation);
	const headBytes = head === state.head ? state.headBytes : utf8(head);
	const tailBytes = tail === state.tail ? state.tailBytes : utf8(tail);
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
				// Keep the comma with the item. A long request then sends one native Blob part per
				// message, including when a previously encoded item moves to a different position.
				const result = encodeItem(item, state);
				encoded = result.encoded;
				rawText = result.rawText;
				toolContentKey = result.toolContentKey;
				toolContentBlobs = result.toolContentBlobs;
				toolContentByteLength = result.toolContentByteLength;
				// On a first send, the request cache owns these bytes and validates the item on later requests.
				// A separate structural snapshot would be discarded immediately.
				kept = cached === null ? TRUSTED : snapshot(item);
			}
			const sameBytes = i < previousLength && encoded === bytes[i];
			if (i >= 1 && i < previousLength && !sameBytes) {
				if (i < firstChangedFrom1) firstChangedFrom1 = i;
				// Pop any previously coalesced chunk that covers this changed item before new chunks are flushed.
				while (chunks.length > 0 && chunks[chunks.length - 1]!.endItem > firstChangedFrom1) {
					chunks.pop();
				}
			}
			// A value handed out for the first time: request-cache.ts owns its bytes from now on.
			const replaceSent = cached === null ? sent?.keep(encoded) : undefined;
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
						const byteLength = encodedByteLength(encoded);
						if (byteLength > 0 && byteLength < COALESCE_MAX_ITEM_BYTES) {
							state.pending.push({
								text: rawText,
								byteLength,
								replaceSent,
								toolContentKey,
								toolContentBlobs,
								toolContentByteLength,
							});
							state.pendingByteLength += byteLength;
							if (state.pendingByteLength >= COALESCE_TARGET_BYTES) {
								flushPendingChunk(state);
							}
						} else {
							if (state.pendingByteLength >= COALESCE_MIN_FLUSH_BYTES) flushPendingChunk(state);
							else {
								state.pending = [];
								state.pendingByteLength = 0;
							}
							state.pendingStartItem = i + 1;
						}
					} else {
						if (state.pendingByteLength >= COALESCE_MIN_FLUSH_BYTES) flushPendingChunk(state);
						else {
							state.pending = [];
							state.pendingByteLength = 0;
						}
						state.pendingStartItem = i + 1;
					}
				} else if (i > state.pendingStartItem + state.pending.length) {
					if (state.pendingByteLength >= COALESCE_MIN_FLUSH_BYTES) flushPendingChunk(state);
					else {
						state.pending = [];
						state.pendingByteLength = 0;
					}
					if (rawText !== undefined) {
						const byteLength = encodedByteLength(encoded);
						if (byteLength > 0 && byteLength < COALESCE_MAX_ITEM_BYTES) {
							state.pendingStartItem = i;
							state.pending.push({
								text: rawText,
								byteLength,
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
		deleteConversation(conversation);
		if (conversations.length === 0 && idleSweepTimer !== undefined) {
			clearTimeout(idleSweepTimer);
			idleSweepTimer = undefined;
		}
		throw error;
	}
}

/** The body parts of an item's bytes; the first item has no comma before it. */
function pushParts(parts: Bytes[], encoded: EncodedBytesItem, index: number): void {
	if (Array.isArray(encoded)) {
		parts.push(index === 0 ? encoded[0].subarray(1) : encoded[0]);
		for (let j = 1; j < encoded.length; j++) parts.push(encoded[j]);
	} else parts.push(index === 0 ? encoded.subarray(1) : encoded);
}

const DIRECT_STREAM_MIN_BYTES = 64 * 1024;
const DIRECT_STAGE_BYTES = 256 * 1024;

function createDirectByteStream(parts: readonly Bytes[]): unknown {
	return new ReadableStream({
		type: "direct" as unknown as undefined,
		async pull(controller: unknown) {
			const direct = controller as {
				write(chunk: Uint8Array): number | Promise<number>;
				close(): void;
			};
			const count = parts.length;
			let i = 0;
			while (i < count) {
				const first = parts[i]!;
				if (first.byteLength >= DIRECT_STAGE_BYTES) {
					const written = direct.write(first);
					if (written instanceof Promise) await written;
					i++;
					continue;
				}
				let batchEnd = i + 1;
				let batchBytes = first.byteLength;
				while (batchEnd < count && batchBytes + parts[batchEnd]!.byteLength <= DIRECT_STAGE_BYTES) {
					batchBytes += parts[batchEnd]!.byteLength;
					batchEnd++;
				}
				let chunk: Uint8Array;
				if (batchEnd === i + 1) {
					chunk = first;
				} else {
					const staged = new Uint8Array(batchBytes);
					let offset = 0;
					for (let j = i; j < batchEnd; j++) {
						const p = parts[j]!;
						staged.set(p, offset);
						offset += p.byteLength;
					}
					chunk = staged;
				}
				const written = direct.write(chunk);
				if (written instanceof Promise) await written;
				i = batchEnd;
			}
			direct.close();
		},
	} as unknown as ConstructorParameters<typeof ReadableStream>[0]);
}

const isBunRuntime = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";

function buildByteBody(parts: Bytes[], probeBodyHeaders: unknown): { bodyHeaders?: unknown; body: unknown } {
	let totalBytes = 0;
	for (let i = 0; i < parts.length; i++) totalBytes += parts[i]!.byteLength;
	if (isBunRuntime && typeof ReadableStream === "function" && totalBytes >= DIRECT_STREAM_MIN_BYTES) {
		let bodyHeaders: unknown;
		if (probeBodyHeaders instanceof Headers) {
			const next = new Headers(probeBodyHeaders);
			next.set("content-length", String(totalBytes));
			bodyHeaders = next;
		} else if (typeof probeBodyHeaders === "object" && probeBodyHeaders !== null) {
			bodyHeaders = { ...(probeBodyHeaders as Record<string, unknown>), "content-length": String(totalBytes) };
		} else {
			bodyHeaders = { "content-length": String(totalBytes) };
		}
		return { bodyHeaders, body: createDirectByteStream(parts.slice()) };
	}
	if (parts.length === 1) {
		return { bodyHeaders: probeBodyHeaders, body: parts[0]! };
	}
	if (isBunRuntime) {
		const joined = new Uint8Array(totalBytes);
		let offset = 0;
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i]!;
			joined.set(part, offset);
			offset += part.byteLength;
		}
		return { bodyHeaders: probeBodyHeaders, body: joined };
	}
	return { bodyHeaders: probeBodyHeaders, body: new Blob(parts) };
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
								const encoded = buildByteBody(parts, probe.bodyHeaders);
								return { ...probe, bodyHeaders: encoded.bodyHeaders, body: encoded.body };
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
	cacheJsonSerialization(items, conversation);
	sendJsonBodyAsBytes(client, items, key, conversation, cachedArrayToJSON, cache);
}
