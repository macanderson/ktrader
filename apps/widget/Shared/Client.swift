/// Asks ktrader how the bots do, and remembers the last answer for when it cannot be reached.
import Foundation

enum Problem: LocalizedError, Equatable {
  case notSetUp, refused, busy, away, unreadable

  var errorDescription: String? {
    switch self {
    case .notSetUp: "Open ktrader and paste your setup code."
    case .refused: "ktrader does not take this setup code. Make a new one and paste it."
    case .busy: "ktrader was asked too often. Try again in a minute."
    case .away: "ktrader cannot be reached. Check your connection and try again."
    case .unreadable: "This app is too old for ktrader's answer. Install it again."
    }
  }
}

struct Client: Sendable {
  var access: Access
  var session: URLSession = .shared

  /// Both passwords go to the one address they were made for: a redirect is not followed.
  private final class StaysHere: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession, task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
    ) async -> URLRequest? { nil }
  }

  func summary() async throws -> Summary {
    var request = URLRequest(url: access.address.appending(path: "api/bots/summary"))
    request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
    request.timeoutInterval = 25
    request.httpShouldHandleCookies = false
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue("Bearer \(access.token)", forHTTPHeaderField: "Authorization")
    if let bypass = access.bypass {
      request.setValue(bypass, forHTTPHeaderField: "x-vercel-protection-bypass")
    }
    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await session.data(for: request, delegate: StaysHere())
    } catch let error as URLError where error.code == .cancelled {
      throw CancellationError()
    } catch is URLError {
      throw Problem.away
    }
    switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
    case 200: break
    // Vercel sends whoever it does not know to its login.
    case 300..<400, 401, 403: throw Problem.refused
    case 429: throw Problem.busy
    default: throw Problem.away
    }
    guard let summary = try? JSONDecoder().decode(Summary.self, from: data) else {
      throw Problem.unreadable
    }
    LastSummary.save(summary)
    return summary
  }
}

/// The newest answer that came. The app and the widgets each keep their own.
enum LastSummary {
  private static let key = "last-summary"

  static func read() -> Summary? {
    UserDefaults.standard.data(forKey: key)
      .flatMap { try? JSONDecoder().decode(Summary.self, from: $0) }
  }
  static func save(_ summary: Summary) {
    UserDefaults.standard.set(try? JSONEncoder().encode(summary), forKey: key)
  }
  static func forget() { UserDefaults.standard.removeObject(forKey: key) }
}

/// What there is to show: numbers, a problem, or old numbers with the problem beside them.
struct Reading: Equatable, Sendable {
  var summary: Summary?
  var problem: Problem?

  /// Never throws: whoever draws it shows the problem.
  static func now() async -> Reading {
    do {
      guard let access = try AccessStore.read() else {
        LastSummary.forget()
        return Reading(problem: .notSetUp)
      }
      return Reading(summary: try await Client(access: access).summary())
    } catch {
      return Reading(summary: LastSummary.read(), problem: error as? Problem ?? .away)
    }
  }
}
