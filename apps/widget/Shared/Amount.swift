/// Profit as text. Always with its sign, so that up and down are never colour alone.
import Foundation

enum Amount {
  enum Size {
    /// "+$1,234.56"
    case full
    /// At most seven characters: "+$41.12", "+$1,234", "+$12.3K".
    case short
  }

  static func text(_ micros: Int?, _ size: Size = .full) -> String {
    guard let micros else { return "–" }
    let cents = (Double(micros) / 10_000).rounded()
    let dollars = abs(cents) / 100
    let sign = cents > 0 ? "+" : cents < 0 ? "−" : ""
    return sign + "$" + digits(dollars, size)
  }

  /// What VoiceOver says: it reads the sign of a price badly.
  static func spoken(_ micros: Int?) -> String {
    guard let micros else { return "not known" }
    let text = text(abs(micros)).replacingOccurrences(of: "+", with: "")
    let isNothing = text == "$0.00"
    return isNothing ? "no change" : (micros > 0 ? "up " : "down ") + text
  }

  private static func digits(_ dollars: Double, _ size: Size) -> String {
    switch size {
    case .short where dollars >= 999_950: grouped(dollars / 1_000_000, 1) + "M"
    case .short where dollars >= 9_999.5: grouped(dollars / 1_000, dollars < 99_950 ? 1 : 0) + "K"
    case .short where dollars >= 99.995: grouped(dollars, 0)
    default: grouped(dollars, 2)
    }
  }

  /// American on every device: Kalshi counts in dollars and ktrader writes them so everywhere.
  private static func grouped(_ value: Double, _ decimals: Int) -> String {
    value.formatted(
      .number.precision(.fractionLength(decimals)).locale(Locale(identifier: "en_US")))
  }
}
