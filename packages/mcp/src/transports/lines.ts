import { StringDecoder } from "node:string_decoder";
import { type JsonRpcMessage, parseJsonRpcMessage } from "../protocol/jsonrpc.ts";
import { DEFAULT_MAX_MESSAGE_BYTES } from "./transport.ts";

const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;

export interface JsonRpcLineReaderOptions {
	maxMessageBytes?: number;
	maxStderrBytes?: number;
	/** Every stderr chunk, decoded as UTF-8. */
	onStderr?: (chunk: string) => void;
	onMessage(message: JsonRpcMessage): void;
	onError(error: unknown): void;
}

/**
 * Reads a program's output as MCP's stdio framing: newline-delimited JSON-RPC messages on stdout, and a bounded
 * tail of stderr for diagnostics.
 */
export class JsonRpcLineReader {
	private readonly options: JsonRpcLineReaderOptions;
	/** The bytes of the incomplete message received so far. */
	private stdoutChunks: Buffer[] = [];
	private stdoutPendingBytes = 0;
	/** The current message was reported as too large: its remaining bytes are dropped up to the newline. */
	private skippingMessage = false;
	private stderrChunks: Buffer[] = [];
	private stderrBytes = 0;
	private stderrDecoder?: StringDecoder;

	constructor(options: JsonRpcLineReaderOptions) {
		this.options = options;
	}

	/** The last `maxStderrBytes` of stderr. */
	get stderr(): string {
		if (this.stderrChunks.length === 0) return "";
		const maxStderrBytes = this.options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
		const joined = this.stderrChunks.length === 1 ? this.stderrChunks[0]! : Buffer.concat(this.stderrChunks);
		const trimmed = joined.length > maxStderrBytes ? joined.subarray(-maxStderrBytes) : joined;
		this.stderrChunks = [trimmed];
		this.stderrBytes = trimmed.length;
		return trimmed.toString("utf8");
	}

	/**
	 * Takes the next stdout bytes and reports every complete message, or the error parsing it. Bytes of an
	 * incomplete message are kept as chunks and joined once when its newline arrives, so a large message that
	 * arrives in many chunks is copied and scanned only once.
	 */
	readStdout(chunk: Uint8Array): void {
		const data = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
		const maxMessageBytes = this.options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
		let start = 0;
		while (true) {
			const newline = data.indexOf(0x0a, start);
			if (this.skippingMessage) {
				if (newline < 0) return;
				this.skippingMessage = false;
				start = newline + 1;
				continue;
			}
			if (newline < 0) {
				if (start < data.length) {
					// Copied, since the caller may reuse the chunk's memory.
					this.stdoutChunks.push(Buffer.from(data.subarray(start)));
					this.stdoutPendingBytes += data.length - start;
				}
				if (this.stdoutPendingBytes > maxMessageBytes) {
					this.stdoutChunks = [];
					this.stdoutPendingBytes = 0;
					this.skippingMessage = true;
					this.options.onError(new Error(`MCP stdio message exceeds ${maxMessageBytes} bytes`));
				}
				return;
			}
			let line = data.subarray(start, newline);
			if (this.stdoutChunks.length > 0) {
				this.stdoutChunks.push(line);
				line = Buffer.concat(this.stdoutChunks, this.stdoutPendingBytes + line.length);
				this.stdoutChunks = [];
				this.stdoutPendingBytes = 0;
			}
			start = newline + 1;
			if (line.length > maxMessageBytes) {
				this.options.onError(new Error(`MCP stdio message exceeds ${maxMessageBytes} bytes`));
				continue;
			}
			const text = line.toString("utf8").replace(/\r$/, "");
			if (!text.trim()) continue;
			try {
				this.options.onMessage(parseJsonRpcMessage(JSON.parse(text)));
			} catch (error) {
				this.options.onError(error);
			}
		}
	}

	/** Takes the next stderr bytes into the tail and passes them to `onStderr`. */
	readStderr(chunk: Uint8Array): void {
		const maxStderrBytes = this.options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
		const buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
		if (buf.length > 0) {
			if (buf.length >= maxStderrBytes) {
				this.stderrChunks = [Buffer.from(buf.subarray(-maxStderrBytes))];
				this.stderrBytes = maxStderrBytes;
			} else {
				this.stderrChunks.push(Buffer.from(buf));
				this.stderrBytes += buf.length;
				while (this.stderrChunks.length > 1 && this.stderrBytes - this.stderrChunks[0]!.length >= maxStderrBytes) {
					this.stderrBytes -= this.stderrChunks.shift()!.length;
				}
			}
		}
		if (this.options.onStderr) {
			this.stderrDecoder ??= new StringDecoder("utf8");
			const text = this.stderrDecoder.write(buf);
			if (text) this.options.onStderr(text);
		}
	}

	/** Ends stdout: a message without its newline is reported as an error and dropped. */
	end(): void {
		const trailing = this.stderrDecoder?.end();
		if (trailing) this.options.onStderr?.(trailing);
		if (Buffer.concat(this.stdoutChunks).toString("utf8").trim()) {
			this.options.onError(new Error("MCP stdio server closed with an incomplete JSON-RPC message"));
		}
		this.stdoutChunks = [];
		this.stdoutPendingBytes = 0;
		this.skippingMessage = false;
	}
}
