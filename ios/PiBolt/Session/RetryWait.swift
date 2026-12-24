import Foundation

/// The pause before the next connection attempt: over after its seconds, or at once with `resume()`. Each wait has its
/// own timer, which ends with it, so an earlier wait's timer never cuts a later one short.
@MainActor
final class RetryWait {
    private let sleep: @Sendable (Int) async throws -> Void
    private var waiter: CheckedContinuation<Void, Never>?
    private var timer: Task<Void, Never>?

    init(sleep: @escaping @Sendable (Int) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0) * 1_000_000_000) }) {
        self.sleep = sleep
    }

    /// Waits `seconds`, or until `resume()` (nil: only that).
    func wait(seconds: Int?) async {
        resume()
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            waiter = continuation
            guard let seconds else { return }
            timer = Task { [weak self, sleep] in
                try? await sleep(seconds)
                // Cancelled: the wait it belongs to is over.
                if !Task.isCancelled { self?.resume() }
            }
        }
    }

    /// Ends the wait, if any.
    func resume() {
        timer?.cancel()
        timer = nil
        let waiter = waiter
        self.waiter = nil
        waiter?.resume()
    }
}
