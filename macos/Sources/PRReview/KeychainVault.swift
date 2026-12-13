import Foundation
import Security
import PRReviewCore

actor KeychainVault: SessionVault {
    private func query(_ service: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "dev.prreview.mac.session", kSecAttrAccount as String: service]
    }
    func load(service: String) throws -> Credentials? {
        var attributes = query(service); attributes[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw VaultError(status) }
        return try JSONDecoder().decode(Credentials.self, from: data)
    }
    func save(_ value: Credentials?, service: String) throws {
        let attributes = query(service)
        if let value {
            let data = try JSONEncoder().encode(value)
            let status = SecItemUpdate(attributes as CFDictionary, [kSecValueData as String: data] as CFDictionary)
            if status == errSecItemNotFound {
                var added = attributes; added[kSecValueData as String] = data
                added[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
                let result = SecItemAdd(added as CFDictionary, nil)
                if result != errSecSuccess { throw VaultError(result) }
            } else if status != errSecSuccess { throw VaultError(status) }
        } else {
            let result = SecItemDelete(attributes as CFDictionary)
            if result != errSecSuccess && result != errSecItemNotFound { throw VaultError(result) }
        }
    }
}
struct VaultError: LocalizedError {
    let status: OSStatus
    init(_ status: OSStatus) { self.status = status }
    var errorDescription: String? { SecCopyErrorMessageString(status, nil) as String? ?? "Keychain error \(status)" }
}
