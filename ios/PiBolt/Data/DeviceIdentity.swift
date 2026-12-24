import Foundation
import PiBoltProtocol
import Security

/// This phone's key could not be read from the Keychain or saved in it. `status` is the Keychain's answer.
enum DeviceKeyError: LocalizedError, Equatable {
    case unreadable(OSStatus)
    case notSaved(OSStatus)

    var errorDescription: String? {
        switch self {
        case let .unreadable(status): "This phone's key could not be read (Keychain \(status)). Unlock the phone and retry, or make a new device key and pair again."
        case let .notSaved(status): "This phone's key could not be saved (Keychain \(status)). Retry."
        }
    }
}

/// The Keychain calls the device key needs; tests pass ones that fail.
struct KeychainCalls: Sendable {
    var copy: @Sendable (CFDictionary, UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus = { SecItemCopyMatching($0, $1) }
    var add: @Sendable (CFDictionary) -> OSStatus = { SecItemAdd($0, nil) }
    var update: @Sendable (CFDictionary, CFDictionary) -> OSStatus = { SecItemUpdate($0, $1) }
}

/// This install's X25519 static key pair. The private key lives in the Keychain, readable only on this device after
/// the first unlock, and never in a backup: a restored backup on another phone is a new device that pairs again.
///
/// A key is used only once it is saved, and a stored key that cannot be read (before the first unlock, for example) is
/// an error, not a missing key: it stays as it is, and only `reset` replaces it.
final class DeviceIdentity: @unchecked Sendable {
    private let service: String
    private let account = "device-key"
    private let keychain: KeychainCalls
    private let lock = NSLock()
    private var cached: KeyPair?

    init(service: String = "in.opensec.pibolt.ios.identity", keychain: KeychainCalls = KeychainCalls()) {
        self.service = service
        self.keychain = keychain
    }

    /// The key pair, made on first use. Throws `DeviceKeyError`.
    func keyPair() throws -> KeyPair {
        try lock.withLock {
            if let cached { return cached }
            let pair: KeyPair
            if let stored = try load() {
                guard let read = try? KeyPair.fromPrivate(stored) else { throw DeviceKeyError.unreadable(errSecDecode) }
                pair = read
            } else {
                pair = .generate()
                try save(pair)
            }
            cached = pair
            return pair
        }
    }

    /// A new key: every computer has to pair again. When it cannot be saved this throws, and the key before it stays
    /// in use.
    func reset() throws {
        try lock.withLock {
            let pair = KeyPair.generate()
            try save(pair)
            cached = pair
        }
    }

    /// The first 8 characters of the public key, as `/remote-control devices` lists the phone. Nil when the key cannot
    /// be read.
    var keyId: String? { (try? keyPair()).map { String(Base64Url.encode($0.publicKey).prefix(8)) } }

    private func query() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    private func load() throws -> Data? {
        var q = query()
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = keychain.copy(q as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw DeviceKeyError.unreadable(status) }
        return data
    }

    /// In place of the stored key in one step, so a failure leaves that one as it was.
    private func save(_ pair: KeyPair) throws {
        let values: [String: Any] = [
            kSecValueData as String: pair.privateKey,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        var status = keychain.update(query() as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            status = keychain.add(query().merging(values) { _, new in new } as CFDictionary)
        }
        guard status == errSecSuccess else { throw DeviceKeyError.notSaved(status) }
    }
}
