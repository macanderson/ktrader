/// Made-up numbers, for the gallery of widgets and for previews.
import Foundation

extension Summary {
  static let sample: Summary = {
    let none = Open(trades: 0, unpriced: 0, pnl: 0)
    let one = Open(trades: 1, unpriced: 0, pnl: 640_000)
    func bot(_ id: String, _ name: String, _ side: Money, _ made: Made, _ open: Open) -> Bot {
      Bot(
        id: id, name: name, side: side, word: "Running", isTrading: true, trouble: false,
        made: made, open: open)
    }
    let real = Made(today: 4_100_000, week: 12_750_000, all: 38_200_000)
    let paper = Made(today: -2_350_000, week: 41_080_000, all: 1_204_500_000)
    return Summary(
      now: Date.now.timeIntervalSince1970 * 1_000,
      sides: Sides(
        real: Side(bots: 1, trading: 1, made: real, open: one),
        paper: Side(bots: 2, trading: 2, made: paper, open: none)),
      bots: [
        bot("real", "Real money", .real, real, one),
        bot("paper", "Paper", .paper, Made(today: 0, week: 0, all: 0), none),
        bot("b00001", "Second", .paper, paper, none),
      ],
      problems: [])
  }()
}
