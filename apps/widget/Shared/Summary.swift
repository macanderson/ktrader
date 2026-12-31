/// What `GET /api/bots/summary` answers: `BotsSummary` in
/// `apps/web/app/api/bots/summary/summary.ts`. `Tests/summary.json` is one answer, and tests on
/// both sides hold these types and that file to it.
///
/// Money is in micros, 1/1,000,000 dollar. The server adds up. This app only shows.
import Foundation

struct Summary: Codable, Equatable, Sendable {
  /// Milliseconds since 1970, by the server's clock.
  var now: Double
  var sides: Sides
  /// Real money first.
  var bots: [Bot]
  /// What the server could not read, a sentence each.
  var problems: [String]

  var date: Date { Date(timeIntervalSince1970: now / 1_000) }

  struct Sides: Codable, Equatable, Sendable {
    var real: Side
    var paper: Side
  }

  struct Side: Codable, Equatable, Sendable {
    var bots: Int
    var trading: Int
    var made: Made?
    var open: Open
  }

  struct Bot: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var name: String
    var side: Money
    var word: String
    var isTrading: Bool
    var trouble: Bool
    var made: Made?
    var open: Open
  }

  enum Money: String, Codable, Sendable {
    case real, paper
  }

  /// After fees. Nil in place of all three while the database is away.
  struct Made: Codable, Equatable, Sendable {
    var today: Int
    var week: Int
    var all: Int
  }

  struct Open: Codable, Equatable, Sendable {
    var trades: Int
    var unpriced: Int
    /// Nil when no open trade has a price.
    var pnl: Int?
  }
}

/// How a bot, or all bots of a side, are doing.
struct Standing: Equatable {
  enum Mark: Equatable { case running, resting, trouble }
  var mark: Mark
  var word: String
}

extension Summary {
  func standing(of money: Money) -> Standing {
    let own = bots.filter { $0.side == money }
    let side = money == .real ? sides.real : sides.paper
    let mark: Standing.Mark =
      own.contains(where: \.trouble) ? .trouble : side.trading > 0 ? .running : .resting
    if own.count == 1, let only = own.first { return Standing(mark: mark, word: only.word) }
    return Standing(
      mark: mark,
      word: side.bots == 0
        ? "No bots"
        : side.trading == side.bots
          ? "All \(side.bots) running" : "\(side.trading) of \(side.bots) running")
  }
}

extension Summary.Bot {
  var standing: Standing {
    Standing(mark: trouble ? .trouble : isTrading ? .running : .resting, word: word)
  }
}
