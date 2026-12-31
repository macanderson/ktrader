/// The numbers as the app and the widgets draw them. Each size shows both kinds of money.
import SwiftUI

/// A profit with its sign and colour.
struct AmountText: View {
  let micros: Int?
  var size = Amount.Size.full

  var body: some View {
    Text(Amount.text(micros, size))
      .foregroundStyle(Color.profit(micros))
      .monospacedDigit()
      .lineLimit(1)
      .minimumScaleFactor(0.6)
      .contentTransition(.numericText())
      .privacySensitive()
      .accessibilityLabel(Amount.spoken(micros))
  }
}

/// What the open trades would bring now. A word where there is no number, and a mark beside one
/// that leaves out a trade without a price.
struct OpenText: View {
  let open: Summary.Open?
  var size = Amount.Size.full

  var body: some View {
    if let open { known(open) } else { AmountText(micros: nil) }
  }

  @ViewBuilder private func known(_ open: Summary.Open) -> some View {
    if open.trades == 0 {
      Text("None").foregroundStyle(Color.quiet).lineLimit(1).minimumScaleFactor(0.6)
    } else if open.pnl == nil {
      Text("No price").foregroundStyle(Color.quiet).lineLimit(1).minimumScaleFactor(0.6)
    } else if open.unpriced > 0 {
      HStack(spacing: 1) {
        Image(systemName: "exclamationmark").imageScale(.small).foregroundStyle(Color.warn)
        AmountText(micros: open.pnl, size: size)
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("\(Amount.spoken(open.pnl)), without \(open.unpriced) that has no price")
    } else {
      AmountText(micros: open.pnl, size: size)
    }
  }
}

struct StandingMark: View {
  let standing: Standing

  var body: some View {
    switch standing.mark {
    case .running: Image(systemName: "circle.fill").imageScale(.small).foregroundStyle(Color.up)
    case .resting: Image(systemName: "pause.fill").foregroundStyle(Color.quiet)
    case .trouble: Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Color.warn)
    }
  }
}

/// Both kinds of money in one small table.
struct SmallTable: View {
  let summary: Summary

  var body: some View {
    Grid(alignment: .trailing, horizontalSpacing: 3, verticalSpacing: 6) {
      GridRow {
        Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
        head("Real", .real)
        head("Paper", .paper)
      }
      row("Today") { $0.today }
      row("7 days") { $0.week }
      row("All") { $0.all }
      GridRow {
        name("Open")
        OpenText(open: summary.sides.real.open, size: .short)
        OpenText(open: summary.sides.paper.open, size: .short)
      }
    }
    // Condensed, so that seven characters fit twice beside the names at one size.
    .font(.system(size: 13, weight: .semibold).width(.condensed))
  }

  private func head(_ title: String, _ money: Summary.Money) -> some View {
    let standing = summary.standing(of: money)
    return HStack(spacing: 2) {
      StandingMark(standing: standing).font(.system(size: 8))
      Text(title).foregroundStyle(Color.ink)
    }
    .lineLimit(1)
    .fixedSize()
    .frame(maxWidth: .infinity, alignment: .trailing)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(title), \(standing.word)")
  }

  private func name(_ text: String) -> some View {
    Text(text).font(.system(size: 12).width(.condensed)).foregroundStyle(Color.quiet)
      .lineLimit(1).fixedSize()
      .gridColumnAlignment(.leading)
  }

  private func row(_ title: String, _ part: (Summary.Made) -> Int?) -> some View {
    GridRow {
      name(title)
      AmountText(micros: summary.sides.real.made.flatMap(part), size: .short)
      AmountText(micros: summary.sides.paper.made.flatMap(part), size: .short)
    }
  }
}

/// One kind of money across the whole width: how its bots are, and the four numbers.
struct SideBlock: View {
  let summary: Summary
  let money: Summary.Money

  private var side: Summary.Side { money == .real ? summary.sides.real : summary.sides.paper }
  private var trades: Int { side.open?.trades ?? 0 }

  var body: some View {
    let standing = summary.standing(of: money)
    VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 6) {
        Text(money == .real ? "Real money" : "Paper")
          .font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.ink)
        StandingMark(standing: standing).font(.system(size: 9))
        Text(standing.word).font(.system(size: 11)).foregroundStyle(Color.quiet)
      }
      .lineLimit(1)
      .accessibilityElement(children: .combine)
      HStack(alignment: .top, spacing: 8) {
        cell("Today") { AmountText(micros: side.made?.today, size: .short) }
        cell("7 days") { AmountText(micros: side.made?.week, size: .short) }
        cell("All time") { AmountText(micros: side.made?.all, size: .short) }
        cell(trades > 0 ? "Open now (\(trades))" : "Open now") {
          OpenText(open: side.open, size: .short)
        }
      }
    }
  }

  private func cell(_ title: String, @ViewBuilder _ value: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 1) {
      Text(title).font(.system(size: 10)).foregroundStyle(Color.quiet)
        .lineLimit(1).minimumScaleFactor(0.8)
      value().font(.system(size: 16, weight: .semibold))
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

/// One bot in a line: how it is, what it made today and in all, or what its open trades stand at.
struct BotRow: View {
  let bot: Summary.Bot
  private static let column: CGFloat = 48

  var body: some View {
    HStack(spacing: 5) {
      StandingMark(standing: bot.standing).font(.system(size: 9)).frame(width: 12)
        .accessibilityLabel(bot.word)
      Text(bot.name).foregroundStyle(Color.ink)
        // Names often differ only at their end.
        .lineLimit(1).minimumScaleFactor(0.7).truncationMode(.middle)
        .frame(maxWidth: .infinity, alignment: .leading)
      AmountText(micros: bot.made?.today, size: .short).frame(width: Self.column, alignment: .trailing)
      AmountText(micros: bot.made?.all, size: .short).frame(width: Self.column, alignment: .trailing)
      OpenText(open: bot.open, size: .short).frame(width: Self.column, alignment: .trailing)
    }
    .font(.system(size: 13, weight: .medium).width(.condensed))
    .accessibilityElement(children: .combine)
  }

  /// The names of the columns, over the rows.
  static var head: some View {
    HStack(spacing: 5) {
      Text("Bot").frame(maxWidth: .infinity, alignment: .leading)
      Text("Today").frame(width: Self.column, alignment: .trailing)
      Text("All time").frame(width: Self.column, alignment: .trailing)
      Text("Open").frame(width: Self.column, alignment: .trailing)
    }
    .font(.system(size: 10)).foregroundStyle(Color.quiet)
    .accessibilityHidden(true)
  }
}

/// When the numbers were read. With a mark when no newer ones came, or a part is missing.
struct ReadAt: View {
  let summary: Summary
  let problem: Problem?
  var at = Date.now

  var body: some View {
    HStack(spacing: 3) {
      if problem != nil || !summary.problems.isEmpty {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Color.warn)
          .accessibilityLabel(problem?.errorDescription ?? summary.problems.joined(separator: " "))
      }
      // "Today" is a day in New York, so numbers of another day say which.
      if Calendar.newYork.isDate(summary.date, inSameDayAs: at) {
        Text(summary.date, format: .dateTime.hour().minute())
      } else {
        ViewThatFits(in: .horizontal) {
          Text(summary.date, format: .dateTime.month().day().hour().minute())
          Text(summary.date, format: .dateTime.month().day())
        }
      }
    }
    .font(.system(size: 10)).foregroundStyle(Color.quiet).lineLimit(1).monospacedDigit()
  }
}
