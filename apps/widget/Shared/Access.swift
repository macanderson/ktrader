/// Where ktrader is and the two passwords that let the widgets in. `scripts/agent-access.mjs
/// --widget` makes them and hands them over as one setup code.
import Foundation
import Security

struct Access: Codable, Equatable, Sendable {
  var address: URL
  /// `KTRADER_WIDGET_TOKEN`: opens the summary of the bots and nothing else.
  var token: String
  /// Gets a request past Vercel's own login. Nil where ktrader is not behind one.
  var bypass: String?

  /// The setup code is this in JSON, as base64 without padding and safe for an address.
  init?(setupCode: String) {
    var code = setupCode.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    code += String(repeating: "=", count: (4 - code.count % 4) % 4)
    guard let data = Data(base64Encoded: code),
      let found = try? JSONDecoder().decode(Access.self, from: data),
      found.isSafe, !found.token.isEmpty
    else { return nil }
    self = found
  }

  /// The passwords only leave this device encrypted.
  private var isSafe: Bool {
    guard let host = address.host() else { return false }
    #if DEBUG
      if address.scheme == "http", ["localhost", "127.0.0.1"].contains(host) { return true }
    #endif
    return address.scheme == "https"
  }
}

/// Keeps the access in the Keychain. The app writes it and the widgets read it: both name the same
/// single group in their entitlements, and the Keychain takes the first group when none is named.
enum AccessStore {
  private static var query: [CFString: Any] {
    [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: "ktrader",
      kSecAttrAccount: "widgets",
      // The Mac has an older keychain too, which knows no groups.
      kSecUseDataProtectionKeychain: true,
    ]
  }

  /// Throws when the Keychain does not answer, as before the first unlock after a restart.
  static func read() throws -> Access? {
    var asked = query
    asked[kSecReturnData] = true
    var found: CFTypeRef?
    let status = SecItemCopyMatching(asked as CFDictionary, &found)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = found as? Data else { throw KeychainProblem(status) }
    return try? JSONDecoder().decode(Access.self, from: data)
  }

  static func save(_ access: Access) throws {
    try remove()
    var item = query
    item[kSecValueData] = try JSONEncoder().encode(access)
    // A widget draws while the phone is locked. The item never leaves this device.
    item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(item as CFDictionary, nil)
    guard status == errSecSuccess else { throw KeychainProblem(status) }
  }

  static func remove() throws {
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw KeychainProblem(status)
    }
  }
}

struct KeychainProblem: LocalizedError {
  let status: OSStatus
  init(_ status: OSStatus) { self.status = status }
  var errorDescription: String? {
    "The Keychain did not answer (\(status)). Unlock this device and try again."
  }
}
