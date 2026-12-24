package opensec.pibolt.app.update

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * One piece of work at a time, which can be cancelled and started again at once: new work waits until cancelled work
 * has cleaned up, and cancelled work can no longer publish anything.
 */
internal class WorkSlot(private val scope: CoroutineScope) {
    private val lock = Any()
    private val running = Mutex()
    private var current: Job? = null

    /** Runs [begin], then [work] in the scope. False, and nothing runs, while other work is active. */
    fun start(begin: () -> Unit, work: suspend Run.() -> Unit): Boolean = synchronized(lock) {
        if (current?.isActive == true) return false
        begin()
        current = scope.launch { running.withLock { Run(coroutineContext.job).work() } }
        true
    }

    /** Cancels the work, then runs [end]: nothing the cancelled work publishes comes after it. */
    fun cancel(end: () -> Unit) = synchronized(lock) {
        current?.cancel()
        end()
    }

    /** The running work, as it sees itself. */
    inner class Run(private val job: Job) {
        val isCancelled: Boolean get() = job.isCancelled

        /** Ends the work (CancellationException) once it is cancelled. */
        fun ensureActive() = job.ensureActive()

        /** Runs [change] while this work is not cancelled; ends the work as [ensureActive] does. */
        fun publish(change: () -> Unit) = synchronized(lock) {
            job.ensureActive()
            change()
        }
    }
}
