export interface CombinedAbortSignal {
	signal?: AbortSignal;
	cleanup: () => void;
}

export function combineAbortSignals(signals: readonly (AbortSignal | undefined)[]): CombinedAbortSignal {
	const activeSignals = signals.filter((signal): signal is AbortSignal => signal !== undefined);
	if (activeSignals.length === 0) {
		return { cleanup: () => {} };
	}
	if (activeSignals.length === 1) {
		return { signal: activeSignals[0], cleanup: () => {} };
	}

	const controller = new AbortController();
	const listeners: Array<{ signal: AbortSignal; listener: () => void }> = [];
	const abort = (signal: AbortSignal) => {
		if (!controller.signal.aborted) {
			controller.abort(signal.reason);
		}
	};

	for (const signal of activeSignals) {
		if (signal.aborted) {
			abort(signal);
			break;
		}
		const listener = () => abort(signal);
		signal.addEventListener("abort", listener, { once: true });
		listeners.push({ signal, listener });
	}

	return {
		signal: controller.signal,
		cleanup: () => {
			for (const { signal, listener } of listeners) {
				signal.removeEventListener("abort", listener);
			}
		},
	};
}

export interface HeaderTimeoutSignal extends CombinedAbortSignal {
	/** Ends the timeout: from here on only the caller's signal cancels the request. */
	headersReceived: () => void;
}

/**
 * The signal of a request that `timeout` cancels only while its response headers are awaited, and the caller's `signal`
 * until `cleanup`. Without a timeout it is the caller's signal itself.
 */
export function withHeaderTimeout(
	signal: AbortSignal | undefined,
	timeout: AbortSignal | undefined,
): HeaderTimeoutSignal {
	if (!timeout) return { signal, headersReceived: () => {}, cleanup: () => {} };
	const controller = new AbortController();
	const link = (source: AbortSignal | undefined): (() => void) => {
		const abort = () => controller.abort(source?.reason);
		if (source?.aborted) abort();
		else source?.addEventListener("abort", abort, { once: true });
		return () => source?.removeEventListener("abort", abort);
	};
	const unlinkSignal = link(signal);
	const unlinkTimeout = link(timeout);
	return {
		signal: controller.signal,
		headersReceived: unlinkTimeout,
		cleanup: () => {
			unlinkTimeout();
			unlinkSignal();
		},
	};
}
