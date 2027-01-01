/// The start of the app. The system draws the k before any code runs. Here its arm strikes again,
/// the rest of the name follows, and it makes way. The numbers are already being read behind it.
import SwiftUI

struct Splash: View {
  let done: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reducesMotion
  @State private var arm = Arm()
  @State private var isWhole = false

  /// As `docs/brand/source/apple.py` draws the name: a k that is 56 points high, and its share of it.
  private static let name = CGSize(width: 288.59, height: 56.95)
  private static let k: CGFloat = 45.82

  var body: some View {
    ZStack(alignment: .topLeading) {
      Image("StartWordmark").resizable()
        .mask(alignment: .leading) {
          Rectangle().frame(width: isWhole ? Self.name.width - Self.k : 0).offset(x: Self.k)
        }
      Piece.stem.fill(Color.ink)
      Piece.leg.fill(Color.ink)
      arm.fill(Color.up)
    }
    .frame(width: Self.name.width, height: Self.name.height)
    .offset(x: isWhole ? 0 : (Self.name.width - Self.k) / 2)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color("StartGround"))
    .ignoresSafeArea()
    // The system draws it dark on every phone, before it knows the theme.
    .environment(\.colorScheme, .dark)
    .contentShape(.rect)
    .onTapGesture(perform: done)
    .accessibilityHidden(true)
    .task {
      if !reducesMotion {
        await pause(120)
        withAnimation(.easeIn(duration: 0.18)) { arm.start = 1 }
        await pause(240)
        arm = Arm(start: 0, end: 0)
        withAnimation(.timingCurve(0.1, 0.9, 0.2, 1, duration: 0.32)) { arm.end = 1 }
        await pause(160)
        withAnimation(.timingCurve(0.2, 0.8, 0.2, 1, duration: 0.5)) { isWhole = true }
      }
      await pause(850)
      if !Task.isCancelled { done() }
    }
  }

  private func pause(_ milliseconds: Int) async {
    try? await Task.sleep(for: .milliseconds(milliseconds))
  }
}

/// The stem and the leg of the k, from `docs/brand/source/brand.py`.
private struct Piece: Shape {
  static let stem = Piece(corners: [(0, 0), (18, 0), (18, 88), (0, 88)])
  static let leg = Piece(corners: [(41.4, 71.4), (52, 58.1), (72, 88), (51.4, 88)])
  static let scale: CGFloat = 56 / 88

  let corners: [(CGFloat, CGFloat)]

  func path(in rect: CGRect) -> Path {
    Path { path in
      path.addLines(corners.map { CGPoint(x: $0.0 * Self.scale, y: $0.1 * Self.scale) })
      path.closeSubpath()
    }
  }
}

/// The arm of the k, or the part of it between `start`, down at the stem, and `end`, up at the tip.
private struct Arm: Shape {
  var start: CGFloat = 0
  var end: CGFloat = 1

  var animatableData: AnimatablePair<CGFloat, CGFloat> {
    get { AnimatablePair(start, end) }
    set { (start, end) = (newValue.first, newValue.second) }
  }

  func path(in rect: CGRect) -> Path {
    func left(_ share: CGFloat) -> (CGFloat, CGFloat) { (26 + 24.4 * share, 54 - 30.5 * share) }
    func right(_ share: CGFloat) -> (CGFloat, CGFloat) {
      (39.17 + 32.83 * share, 64.54 - 41.04 * share)
    }
    return Piece(corners: [left(start), left(end), right(end), right(start)]).path(in: rect)
  }
}
