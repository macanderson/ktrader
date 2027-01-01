/// The app that brings the widgets along. It takes the setup code, shows the same numbers live and
/// opens the whole site.
import SwiftUI
import WidgetKit

@main
struct KtraderApp: App {
  @State private var model = Model()

  var body: some Scene {
    #if os(macOS)
      Window("ktrader", id: "main") { MainView(model: model) }
        .defaultSize(width: 440, height: 560)
      Window("ktrader.app", id: "site") { SiteView(model: model) }
        .defaultSize(width: 1200, height: 800)
    #else
      WindowGroup { MainView(model: model) }
    #endif
  }
}

@MainActor @Observable
final class Model {
  private(set) var reading = Reading(summary: LastSummary.read())
  private(set) var isSetUp = (try? AccessStore.read()) != nil
  private(set) var isBusy = false
  /// Why the setup code was not taken.
  var setupProblem: String?

  let site = SitePage()
  var isSiteShown = false

  func openSite() { site.open(Site.home(for: try? AccessStore.read())) }

  func refresh() async {
    isBusy = true
    defer { isBusy = false }
    let new = await Reading.now()
    guard !Task.isCancelled else { return }
    reading = new
    isSetUp = new.problem != .notSetUp
  }

  /// Saves the code only once ktrader has taken it.
  func setUp(with code: String) async {
    guard let access = Access(setupCode: code) else {
      setupProblem = "That is not a setup code. Copy it again and paste it."
      return
    }
    isBusy = true
    defer { isBusy = false }
    do {
      let summary = try await Client(access: access).summary()
      try AccessStore.save(access)
      reading = Reading(summary: summary)
      isSetUp = true
      setupProblem = nil
      WidgetCenter.shared.reloadAllTimelines()
    } catch {
      setupProblem = error.localizedDescription
    }
  }

  func disconnect() {
    do {
      try AccessStore.remove()
      LastSummary.forget()
      reading = Reading(problem: .notSetUp)
      isSetUp = false
      WidgetCenter.shared.reloadAllTimelines()
      Task { await site.forget() }
    } catch {
      setupProblem = error.localizedDescription
    }
  }
}
