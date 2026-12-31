/// Colours from `docs/brand/tokens/ktrader.css`. Mint means money.
import SwiftUI

extension Color {
  static let ground = Color(light: 0xF7FAFA, dark: 0x05080B)
  static let card = Color(light: 0xFFFFFF, dark: 0x0D1318)
  static let ink = Color(light: 0x0A1216, dark: 0xF1F7F7)
  static let quiet = Color(light: 0x52636C, dark: 0x8497A2)
  static let up = Color(light: 0x007257, dark: 0x3DFFC9)
  static let down = Color(light: 0xC0233C, dark: 0xFF6B7D)
  static let warn = Color(light: 0x8A5A00, dark: 0xFFC857)

  static func profit(_ micros: Int?) -> Color {
    guard let micros else { return .quiet }
    // Less than half a cent shows as $0.00.
    return micros >= 5_000 ? .up : micros <= -5_000 ? .down : .ink
  }

  private init(light: UInt32, dark: UInt32) {
    #if os(macOS)
      self.init(
        nsColor: NSColor(name: nil) { look in
          NSColor(Color(look.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light))
        })
    #else
      self.init(uiColor: UIColor { UIColor(Color($0.userInterfaceStyle == .dark ? dark : light)) })
    #endif
  }

  private init(_ hex: UInt32) {
    self.init(
      .sRGB, red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255,
      blue: Double(hex & 0xFF) / 255)
  }
}
