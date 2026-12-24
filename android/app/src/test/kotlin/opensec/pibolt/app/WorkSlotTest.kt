package opensec.pibolt.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import opensec.pibolt.app.update.WorkSlot
import java.util.Collections
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The update download's cancel and restart: the cancelled one neither publishes nor cleans up over the new one. */
class WorkSlotTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val slot = WorkSlot(scope)
    private val events: MutableList<String> = Collections.synchronizedList(ArrayList())

    @AfterTest
    fun tearDown() = scope.cancel()

    @Test
    fun workStartedAfterACancelWaitsForItsCleanup(): Unit = runBlocking {
        val running = CompletableDeferred<Unit>()
        val cleaning = CompletableDeferred<Unit>()
        val cleanup = CompletableDeferred<Unit>()
        val done = CompletableDeferred<Unit>()
        assertTrue(slot.start({ events += "first" }) {
            try {
                running.complete(Unit)
                awaitCancellation()
            } finally {
                withContext(NonCancellable) {
                    cleaning.complete(Unit)
                    cleanup.await()
                }
                if (isCancelled) events += "first cleaned up"
                publish { events += "first published" }
            }
        })
        withTimeout(5_000) { running.await() }
        assertFalse(slot.start({ events += "refused" }) {}, "one at a time")
        slot.cancel { events += "idle" }
        withTimeout(5_000) { cleaning.await() }

        // Started and cancelled while the first still cleans up: the third waits for the first all the same.
        assertTrue(slot.start({ events += "second" }) { events += "second ran" })
        slot.cancel { events += "idle" }
        assertTrue(slot.start({ events += "third" }) {
            publish { events += "third ran" }
            done.complete(Unit)
        })
        cleanup.complete(Unit)
        withTimeout(5_000) { done.await() }
        assertEquals(listOf("first", "idle", "second", "idle", "third", "first cleaned up", "third ran"), events.toList())
    }

    @Test
    fun workRunsAgainOnceTheLastEnded(): Unit = runBlocking {
        repeat(3) { round ->
            val done = CompletableDeferred<Unit>()
            withTimeout(5_000) {
                while (!slot.start({ events += "start $round" }) { done.complete(Unit) }) yield()
                done.await()
            }
        }
        assertEquals(listOf("start 0", "start 1", "start 2"), events.toList())
    }
}
