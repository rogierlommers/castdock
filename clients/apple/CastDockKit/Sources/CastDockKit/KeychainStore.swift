import Foundation
import Security

/// Where the server address and optional credentials are kept between launches.
protocol ConfigurationStore: Sendable {
    func load() -> ServerConfiguration?
    func save(_ configuration: ServerConfiguration) throws
    func clear()
}

/// The Keychain: the data-protection keychain on iOS, the login keychain on macOS.
struct KeychainStore: ConfigurationStore {
    private let service: String
    private let account = "server-configuration"

    init(service: String = "org.rogierlommers.castdock") {
        self.service = service
    }

    func load() -> ServerConfiguration? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(ServerConfiguration.self, from: data)
    }

    func save(_ configuration: ServerConfiguration) throws {
        let data = try JSONEncoder().encode(configuration)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        var attributes: [String: Any] = [kSecValueData as String: data]
        #if os(iOS)
        // Accessibility classes belong to the data-protection keychain; the macOS login keychain has none.
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        #endif
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = query
            attributes.forEach { item[$0.key] = $0.value }
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw APIError.keychain }
        } else if status != errSecSuccess {
            throw APIError.keychain
        }
    }

    func clear() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(query as CFDictionary)
    }
}
