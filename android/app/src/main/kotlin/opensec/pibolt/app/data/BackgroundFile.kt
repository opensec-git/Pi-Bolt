package opensec.pibolt.app.data

import android.content.Context
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred

/**
 * One small app file, read and written on its own background thread so constructing a store at startup never
 * touches the disk on the main thread. [awaitLoaded] blocks only until the first read finished (a few ms after
 * launch); writes are queued in order (tmp file + rename). [open] names the file, on that thread.
 */
class BackgroundFile(name: String, open: () -> File, onLoad: (String?) -> Unit) {
    constructor(context: Context, name: String, onLoad: (String?) -> Unit) : this(name, { File(context.applicationContext.filesDir, name) }, onLoad)

    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "file-$name").apply { isDaemon = true } }
    private val loaded = CountDownLatch(1)
    private val file by lazy(open)

    init {
        io.execute {
            try {
                onLoad(runCatching { if (file.exists()) file.readText() else null }.getOrNull())
            } finally {
                loaded.countDown()
            }
        }
    }

    fun awaitLoaded() = loaded.await()

    /** Queues [text] to be written. For what may be lost when the process ends at once; else [change]. */
    fun write(text: String) {
        io.execute { save(text) }
    }

    /**
     * Runs [block] on the file's thread, after the first read and every change before it. Its parameter writes the file
     * and says whether that worked, so a store can show a change only once it is saved.
     */
    fun <T> change(block: (save: (String) -> Boolean) -> T): Deferred<T> {
        val result = CompletableDeferred<T>()
        io.execute {
            try {
                result.complete(block(::save))
            } catch (e: Throwable) {
                result.completeExceptionally(e)
            }
        }
        return result
    }

    private fun save(text: String): Boolean = replaceText(file, text)

    companion object {
        /** Replaces [file]'s text in one step (tmp file + rename). False when it could not be written. Blocking. */
        fun replaceText(file: File, text: String): Boolean = runCatching {
            val tmp = File(file.parentFile, file.name + ".tmp")
            tmp.writeText(text)
            if (!tmp.renameTo(file)) {
                file.writeText(text)
                tmp.delete()
            }
        }.isSuccess
    }
}
