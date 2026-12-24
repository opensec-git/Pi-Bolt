package opensec.pibolt.app.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import opensec.pibolt.protocol.noise.KeyPair
import java.io.File
import java.io.IOException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** This phone's key could not be read or saved. The message is for the user. */
class DeviceKeyException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** The AES key that seals the device key: the Android Keystore's on the phone, one in memory in tests. */
interface DeviceKeyVault {
    /** The key, or null when there is none. */
    fun key(): SecretKey?

    /** Makes a key, in place of the current one. */
    fun create(): SecretKey
}

/**
 * This install's X25519 static key pair. The private key is stored encrypted with an AES-256-GCM key that lives in the
 * Android Keystore and never leaves it, so a copy of the app's files does not give away the key.
 *
 * A stored key that cannot be read (the Keystore does not answer, the file is damaged) is an error, not a missing key:
 * it stays as it is, so a later attempt can still read it, and only [reset] replaces it.
 *
 * File layout: 1 byte IV length, IV, ciphertext (with tag).
 */
class DeviceIdentity(private val file: File, private val vault: DeviceKeyVault) {
    constructor(context: Context) : this(File(context.noBackupFilesDir, "device-key.bin"), KeystoreVault)

    @Volatile
    private var cached: KeyPair? = null

    /** The key pair, made on first use. Throws [DeviceKeyException] when it cannot be read, or a new one not saved. */
    @Synchronized
    fun keyPair(): KeyPair {
        cached?.let { return it }
        val pair = if (file.exists()) load() else KeyPair.generate().also(::save)
        cached = pair
        return pair
    }

    /**
     * Make a new key: every computer has to pair again. Throws [DeviceKeyException] when the new key cannot be saved;
     * the key before it then stays in use.
     */
    @Synchronized
    fun reset() {
        val pair = KeyPair.generate()
        save(pair)
        cached = pair
    }

    private fun load(): KeyPair = try {
        val bytes = file.readBytes()
        val ivLen = bytes[0].toInt()
        val iv = bytes.copyOfRange(1, 1 + ivLen)
        val ciphertext = bytes.copyOfRange(1 + ivLen, bytes.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, checkNotNull(vault.key()) { "no Keystore key" }, GCMParameterSpec(128, iv))
        KeyPair.fromPrivate(cipher.doFinal(ciphertext))
    } catch (e: Exception) {
        throw DeviceKeyException(UNREADABLE, e)
    }

    private fun save(pair: KeyPair) {
        try {
            // A Keystore key that no longer works is replaced: what it sealed could not be opened with it either.
            val sealed = vault.key()?.let { key -> runCatching { seal(pair, key) }.getOrNull() } ?: seal(pair, vault.create())
            val tmp = File(file.parentFile, file.name + ".tmp")
            tmp.writeBytes(sealed)
            if (!tmp.renameTo(file)) {
                tmp.delete()
                throw IOException("could not replace ${file.name}")
            }
        } catch (e: Exception) {
            throw DeviceKeyException(NOT_SAVED, e)
        }
    }

    private fun seal(pair: KeyPair, key: SecretKey): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val ciphertext = cipher.doFinal(pair.privateKey)
        val iv = cipher.iv
        return byteArrayOf(iv.size.toByte()) + iv + ciphertext
    }

    companion object {
        const val UNREADABLE = "This phone's key could not be read. Retry, or reset the device key in Settings and pair again."
        const val NOT_SAVED = "This phone's key could not be saved. Check the free storage and retry."
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
    }
}

private object KeystoreVault : DeviceKeyVault {
    private const val KEYSTORE = "AndroidKeyStore"
    private const val ALIAS = "pibolt-device-key"

    override fun key(): SecretKey? = KeyStore.getInstance(KEYSTORE).apply { load(null) }.getKey(ALIAS, null) as? SecretKey

    override fun create(): SecretKey {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }
}
