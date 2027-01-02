import SwiftUI
import WidgetKit

struct MainView: View {
  @Bindable var model: Model
  @State private var isStarting = true

  var body: some View {
    Group {
      if model.isSetUp { BotsView(model: model) } else { SetupView(model: model) }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color.ground)
    .overlay {
      if isStarting {
        Splash { withAnimation(.easeOut(duration: 0.25)) { isStarting = false } }
          .transition(.opacity.combined(with: .scale(scale: 1.08)))
      }
    }
    #if os(macOS)
      .frame(minWidth: 380, minHeight: 420)
    #else
      .fullScreenCover(isPresented: $model.isSiteShown) { SiteView(model: model) }
    #endif
  }
}

struct SetupView: View {
  let model: Model

  var body: some View {
    VStack(spacing: 18) {
      Image("Wordmark").accessibilityLabel("ktrader").padding(.bottom, 12)
      Text("See how your bots do")
        .font(.title2.bold()).foregroundStyle(Color.ink)
      Text("On your Mac, run this in your ktrader folder. It copies a setup code.")
        .foregroundStyle(Color.quiet)
      Text("node scripts/agent-access.mjs --widget")
        .font(.system(.footnote, design: .monospaced)).foregroundStyle(Color.ink)
        .textSelection(.enabled)
        .padding(12).background(Color.card, in: .rect(cornerRadius: 10))
      PasteCode(model: model)
      if model.isBusy { ProgressView() }
      Text("The code only lets this app read. It cannot start, stop or change a bot.")
        .font(.footnote).foregroundStyle(Color.quiet)
      OpenSiteButton(model: model, isSecond: true).padding(.top, 12)
    }
    .multilineTextAlignment(.center)
    .frame(maxWidth: 420).padding(24)
  }
}

/// The button that takes the setup code, and what was wrong with the code.
struct PasteCode: View {
  let model: Model

  var body: some View {
    PasteButton(payloadType: String.self) { codes in
      guard let code = codes.first else { return }
      Task { @MainActor in await model.setUp(with: code) }
    }
    .buttonBorderShape(.capsule).tint(Color.ink)
    .disabled(model.isBusy)
    if let problem = model.setupProblem {
      Label(problem, systemImage: "exclamationmark.triangle.fill").foregroundStyle(Color.warn)
    }
  }
}

struct BotsView: View {
  let model: Model
  @Environment(\.scenePhase) private var phase
  @State private var asksToDisconnect = false

  private static let pause = Duration.seconds(30)

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        head
        if let problem = model.reading.problem { warning(problem.localizedDescription) }
        if model.reading.problem == .refused { PasteCode(model: model) }
        if let summary = model.reading.summary?.on(.now) {
          ForEach(summary.problems, id: \.self) { warning($0) }
          if summary.unpriced > 0 {
            warning(
              summary.unpriced == 1
                ? "One open trade has no price right now. The profit is without it."
                : "\(summary.unpriced) open trades have no price right now. The profit is without them.")
          }
          card { SideBlock(summary: summary, money: .real) }
          card { SideBlock(summary: summary, money: .paper) }
          card {
            VStack(alignment: .leading, spacing: 12) {
              BotRow.head
              ForEach(summary.bots) { BotRow(bot: $0) }
            }
          }
          Text(
            "After fees. A trade counts once it has a result. Open is what the open trades would bring if you sold them now, before the fee of the sale."
          )
          .font(.footnote).foregroundStyle(Color.quiet)
        } else if model.reading.problem == nil {
          ProgressView().frame(maxWidth: .infinity).padding(40)
        }
        foot
      }
      .frame(maxWidth: 560).padding(20).frame(maxWidth: .infinity)
    }
    .refreshable { await model.refresh() }
    .safeAreaInset(edge: .bottom) {
      OpenSiteButton(model: model).padding(.horizontal, 20).padding(.vertical, 10)
        .frame(maxWidth: .infinity).background(Color.ground)
    }
    .task(id: phase) {
      guard phase == .active else {
        if phase == .background { WidgetCenter.shared.reloadAllTimelines() }
        return
      }
      while !Task.isCancelled {
        await model.refresh()
        try? await Task.sleep(for: Self.pause)
      }
    }
    .confirmationDialog("Disconnect this device?", isPresented: $asksToDisconnect) {
      Button("Disconnect", role: .destructive) { model.disconnect() }
    } message: {
      Text(
        "The widgets go empty until you paste a setup code again, and you are signed out of ktrader in this app. Your bots go on."
      )
    }
  }

  private var head: some View {
    HStack {
      Image("Wordmark").accessibilityLabel("ktrader").accessibilityAddTraits(.isHeader)
      Spacer()
      if let summary = model.reading.summary {
        ReadAt(summary: summary, problem: model.reading.problem)
      }
      Button("Refresh", systemImage: "arrow.clockwise") { Task { await model.refresh() } }
        .labelStyle(.iconOnly).buttonStyle(.borderless).foregroundStyle(Color.quiet)
        .frame(minWidth: 32, minHeight: 32).disabled(model.isBusy)
    }
  }

  private var foot: some View {
    HStack {
      Spacer()
      Button("Disconnect") { asksToDisconnect = true }.buttonStyle(.borderless)
    }
    .font(.footnote).tint(Color.ink)
  }

  private func warning(_ text: String) -> some View {
    Label(text, systemImage: "exclamationmark.triangle.fill")
      .font(.footnote).foregroundStyle(Color.warn)
  }

  private func card(@ViewBuilder _ content: () -> some View) -> some View {
    content().padding(14).frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.card, in: .rect(cornerRadius: 14))
  }
}
