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
    /// Nil when nobody can tell what is held.
    var open: Open?
  }

  struct Bot: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var name: String
    var side: Money
    var word: String
    var isTrading: Bool
    var trouble: Bool
    var made: Made?
    /// Nil when nobody can tell what is held.
    var open: Open?
  }

  enum Money: String, Codable, Sendable {
    case real, paper
  }

  /// After fees. Nil in place of all three while the database is away.
  struct Made: Codable, Equatable, Sendable {
    /// Nil once that day is over: see `Summary.on`.
    var today: Int?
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

extension Summary {
  /// What still holds at that time. Profit "today" is that of a day in New York, so once it is
  /// over nobody knows the new one until the next answer.
  func on(_ time: Date) -> Summary {
    guard !Calendar.newYork.isDate(date, inSameDayAs: time) else { return self }
    var old = self
    old.sides.real.made?.today = nil
    old.sides.paper.made?.today = nil
    for index in old.bots.indices { old.bots[index].made?.today = nil }
    return old
  }

  /// Open trades that the numbers leave out.
  var unpriced: Int { (sides.real.open?.unpriced ?? 0) + (sides.paper.open?.unpriced ?? 0) }
}

extension Calendar {
  static let newYork: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "America/New_York") ?? .gmt
    return calendar
  }()

  /// When the next day begins.
  func midnight(after time: Date) -> Date? {
    date(byAdding: .day, value: 1, to: startOfDay(for: time))
  }
}
