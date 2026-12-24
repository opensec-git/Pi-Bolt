package opensec.pibolt.app

import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.runBlocking
import opensec.pibolt.app.data.Host
import opensec.pibolt.app.data.HostStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HostStoreTest {
    private val folder = Files.createTempDirectory("hosts").toFile()
    private val file = File(folder, "hosts.json")

    private fun store() = HostStore { file }
    private fun host(id: String, at: Long) = Host(id = id, name = id, endpoints = listOf("ws://192.168.1.2:48123/rc"), pairedAt = at, lastConnectedAt = at)

    /** The file cannot be replaced while a folder with something in it has its name. */
    private fun <T> unwritable(block: () -> T): T {
        val kept = file.readText()
        file.delete()
        File(file, "x").mkdirs()
        try {
            return block()
        } finally {
            file.deleteRecursively()
            file.writeText(kept)
        }
    }

    @Test
    fun aChangeIsInTheFileWhenItIsDone() = runBlocking {
        val store = store()
        assertTrue(store.upsert("a") { host("a", 1) }.await())
        assertTrue(store.upsert("b") { host("b", 2) }.await())
        assertTrue(store.update("a") { it.copy(alias = "studio", lastConnectedAt = 3) }.await())
        assertEquals(listOf("a", "b"), store().also { it.get("a") }.hosts.value.map { it.id })
        assertEquals("studio", store().get("a")?.alias)
        assertTrue(store.remove("a").await())
        assertNull(store().get("a"))
    }

    @Test
    fun aChangeThatIsNotSavedIsNotMade() = runBlocking {
        val store = store()
        store.upsert("a") { host("a", 1) }.await()
        val before = store.hosts.value
        unwritable {
            runBlocking {
                assertFalse(store.remove("a").await())
                assertFalse(store.upsert("b") { host("b", 2) }.await())
                assertFalse(store.update("a") { it.copy(alias = "x") }.await())
                assertNull(store.clear().await())
            }
        }
        assertEquals(before, store.hosts.value)
        assertEquals(before, store().also { it.get("a") }.hosts.value)
    }

    @Test
    fun clearedComputersCanBePutBack() = runBlocking {
        val store = store()
        store.upsert("a") { host("a", 1) }.await()
        store.upsert("b") { host("b", 2) }.await()
        val before = store.hosts.value
        assertEquals(before, store.clear().await())
        assertEquals(emptyList<Host>(), store.hosts.value)
        assertTrue(store.restore(before).await())
        assertEquals(before, store().also { it.get("a") }.hosts.value)
    }
}
