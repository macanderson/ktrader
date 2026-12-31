/// The start of the app: the k of the start screen, which the system draws before any code runs,
/// becomes the whole name and makes way. The numbers are already being read behind it.
import SwiftUI

struct Splash: View {
  let done: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reducesMotion
  @State private var isWhole = false

  /// As `docs/brand/source/apple.py` draws the name: a k that is 56 points high, and its share of it.
  private static let name = CGSize(width: 288.59, height: 56.95)
  private static let k: CGFloat = 45.82

  var body: some View {
    Image("StartWordmark")
      .resizable().frame(width: Self.name.width, height: Self.name.height)
      .mask(alignment: .leading) { Rectangle().frame(width: isWhole ? Self.name.width : Self.k) }
      .offset(x: isWhole ? 0 : (Self.name.width - Self.k) / 2)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color("StartGround"))
      .ignoresSafeArea()
      .accessibilityHidden(true)
      .task {
        if !reducesMotion {
          try? await Task.sleep(for: .milliseconds(150))
          withAnimation(.timingCurve(0.2, 0.8, 0.2, 1, duration: 0.45)) { isWhole = true }
        }
        try? await Task.sleep(for: .milliseconds(800))
        done()
      }
  }
}
