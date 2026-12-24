package opensec.pibolt.app

import opensec.pibolt.app.data.DeviceIdentity
import opensec.pibolt.app.data.DeviceKeyException
import opensec.pibolt.app.data.DeviceKeyVault
import java.io.File
import java.nio.file.Files
import java.security.KeyStoreException
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The phone's key: made once, never replaced because it could not be read, and replaced by a reset only. */
class DeviceIdentityTest {
    private class Vault : DeviceKeyVault {
        var current: SecretKey? = null
        var failing = false
        var created = 0

        override fun key(): SecretKey? = if (failing) throw KeyStoreException("busy") else current

        override fun create(): SecretKey {
            if (failing) throw KeyStoreException("busy")
            created++
            return KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().also { current = it }
        }
    }

    private val dir: File = Files.createTempDirectory("pibolt-identity").toFile()
    private val file = File(dir, "device-key.bin")
    private val vault = Vault()

    @AfterTest
    fun tearDown() {
        dir.deleteRecursively()
    }

    private fun identity() = DeviceIdentity(file, vault)

    @Test
    fun aKeyIsMadeOnceAndReadAgain() {
        val first = identity().keyPair()
        assertContentEquals(first.privateKey, identity().keyPair().privateKey)
        assertFalse(String(first.privateKey, Charsets.ISO_8859_1) in String(file.readBytes(), Charsets.ISO_8859_1), "sealed")
        assertEquals(1, vault.created)
    }

    @Test
    fun aKeystoreThatDoesNotAnswerKeepsTheKeyForLater() {
        val first = identity().keyPair()
        val stored = file.readBytes()
        vault.failing = true
        val again = identity()
        assertEquals(DeviceIdentity.UNREADABLE, assertFailsWith<DeviceKeyException> { again.keyPair() }.message)
        assertContentEquals(stored, file.readBytes())
        vault.failing = false
        assertContentEquals(first.privateKey, again.keyPair().privateKey)
        assertEquals(1, vault.created)
    }

    @Test
    fun aLostKeystoreKeyOrADamagedFileStaysUntilAReset() {
        val first = identity().keyPair()
        val stored = file.readBytes()
        vault.current = null
        assertFailsWith<DeviceKeyException> { identity().keyPair() }
        assertContentEquals(stored, file.readBytes())
        assertEquals(1, vault.created, "no new Keystore key while reading")

        for (damaged in listOf(ByteArray(0), byteArrayOf(12, 1, 2), stored.copyOf(stored.size - 1))) {
            file.writeBytes(damaged)
            val identity = identity()
            assertFailsWith<DeviceKeyException> { identity.keyPair() }
            assertContentEquals(damaged, file.readBytes())
            identity.reset()
            val fresh = identity.keyPair()
            assertFalse(first.privateKey.contentEquals(fresh.privateKey))
            assertContentEquals(fresh.privateKey, identity().keyPair().privateKey)
        }
    }

    @Test
    fun aKeyThatCannotBeSavedIsNotUsed() {
        vault.failing = true
        val identity = identity()
        assertEquals(DeviceIdentity.NOT_SAVED, assertFailsWith<DeviceKeyException> { identity.keyPair() }.message)
        assertFalse(file.exists())
        vault.failing = false
        assertContentEquals(identity.keyPair().privateKey, identity().keyPair().privateKey)
    }

    @Test
    fun aResetThatFailsKeepsTheKeyBefore() {
        val identity = identity()
        val first = identity.keyPair()
        vault.failing = true
        assertFailsWith<DeviceKeyException> { identity.reset() }
        assertContentEquals(first.privateKey, identity.keyPair().privateKey)
        vault.failing = false
        assertContentEquals(first.privateKey, identity().keyPair().privateKey)

        identity.reset()
        assertFalse(first.privateKey.contentEquals(identity.keyPair().privateKey))
        assertContentEquals(identity.keyPair().privateKey, identity().keyPair().privateKey)
        assertTrue(dir.listFiles()!!.all { it.name == file.name }, "no temporary file left")
    }
}
