/// Where ktrader's pages are, and which addresses belong to them.
import Foundation

enum Site {
  static let address = URL(string: "https://ktrader.app")!

  /// A setup code names the backend, and the pages have an address of their own. Only a stand-in on
  /// this machine, which a Debug build takes, is both.
  static func home(for access: Access?) -> URL {
    guard let access, access.address.scheme == "http" else { return address }
    return access.address
  }

  enum Place: Equatable { case here, outside, nowhere }

  /// A page of ktrader stays in the app. Everything else goes to the browser or the app it belongs to.
  static func place(of url: URL, home: URL) -> Place {
    if url.absoluteString == "about:blank" { return .here }
    guard let scheme = url.scheme?.lowercased() else { return .nowhere }
    if scheme == home.scheme, url.host()?.lowercased() == home.host(), url.port == home.port {
      return .here
    }
    return ["https", "http", "mailto"].contains(scheme) ? .outside : .nowhere
  }
}
