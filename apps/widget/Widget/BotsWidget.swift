/// The widgets: small, medium and large, on iPhone and Mac.
import AppIntents
import SwiftUI
import WidgetKit

@main
struct KtraderWidgets: WidgetBundle {
  var body: some Widget { BotsWidget() }
}

struct BotsWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "bots", provider: Provider()) { entry in
      BotsWidgetView(entry: entry).containerBackground(Color.ground, for: .widget)
    }
    .configurationDisplayName("Your bots")
    .description("What your bots made, with real money and on paper, and how they are.")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    .contentMarginsDisabled()
  }
}

struct Entry: TimelineEntry {
  var date: Date
  var reading: Reading
}

struct Provider: TimelineProvider {
  /// iOS grants a widget some 40 to 70 reloads a day and spreads what is asked for over them.
  private static let again: TimeInterval = 15 * 60
  private static let afterProblem: TimeInterval = 5 * 60

  func placeholder(in context: Context) -> Entry {
    Entry(date: .now, reading: Reading(summary: .sample))
  }

  func getSnapshot(in context: Context, completion: @escaping @Sendable (Entry) -> Void) {
    if context.isPreview { return completion(placeholder(in: context)) }
    Task { completion(Entry(date: .now, reading: await .now())) }
  }

  func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<Entry>) -> Void) {
    Task {
      let reading = await Reading.now()
      let wait = reading.problem == nil ? Self.again : Self.afterProblem
      // iOS can be late by hours. At midnight "today" must go even when no new answer came.
      let times = [Date.now, Calendar.newYork.midnight(after: .now)].compactMap(\.self)
      completion(
        Timeline(
          entries: times.map { Entry(date: $0, reading: reading) },
          policy: .after(.now.addingTimeInterval(wait))))
    }
  }
}

/// The button in the corner. WidgetKit asks for a new timeline once it has run, and that does not
/// count as one of the day's reloads.
struct RefreshIntent: AppIntent {
  static let title: LocalizedStringResource = "Refresh"
  static let isDiscoverable = false
  func perform() async throws -> some IntentResult { .result() }
}

struct BotsWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: Entry

  var body: some View {
    if let summary = entry.reading.summary?.on(entry.date) {
      Group {
        switch family {
        case .systemSmall: small(summary)
        case .systemLarge: large(summary)
        default: medium(summary)
        }
      }
      .padding(family == .systemSmall ? 12 : 16)
    } else {
      VStack(spacing: 8) {
        Image(systemName: entry.reading.problem == .notSetUp ? "key.fill" : "wifi.exclamationmark")
          .font(.title2).foregroundStyle(Color.ink)
        Text(entry.reading.problem?.errorDescription ?? "")
          .font(.system(size: 12)).foregroundStyle(Color.ink).multilineTextAlignment(.center)
        if entry.reading.problem != .notSetUp { refresh }
      }
      .padding(12)
    }
  }

  private var logo: some View {
    Image("Mark").resizable().scaledToFit().frame(height: 11).accessibilityHidden(true)
  }

  private var refresh: some View {
    Button(intent: RefreshIntent()) {
      Image(systemName: "arrow.clockwise").font(.system(size: 11, weight: .semibold))
        .foregroundStyle(Color.quiet).frame(width: 28, height: 20).contentShape(.rect)
    }
    .buttonStyle(.plain).accessibilityLabel("Refresh")
  }

  private func foot(_ summary: Summary) -> some View {
    HStack(spacing: 5) {
      logo
      ReadAt(summary: summary, problem: entry.reading.problem, at: entry.date)
      Spacer(minLength: 0)
      refresh
    }
  }

  private func small(_ summary: Summary) -> some View {
    VStack(spacing: 0) {
      SmallTable(summary: summary)
      Spacer(minLength: 2)
      foot(summary)
    }
  }

  private func medium(_ summary: Summary) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      SideBlock(summary: summary, money: .real)
      Spacer(minLength: 4)
      SideBlock(summary: summary, money: .paper)
      Spacer(minLength: 0)
    }
    .overlay(alignment: .topTrailing) {
      HStack(spacing: 0) {
        logo.padding(.trailing, 6)
        ReadAt(summary: summary, problem: entry.reading.problem, at: entry.date)
        refresh
      }
      .padding(.trailing, -6)
    }
  }

  private static let mostRows = 7

  private func large(_ summary: Summary) -> some View {
    let count = summary.bots.count
    // The line about the rest takes the place of a row.
    let shown = count > Self.mostRows ? Self.mostRows - 1 : count
    let rest = count - shown
    return VStack(alignment: .leading, spacing: 12) {
      medium(summary).frame(height: 122)
      Divider()
      VStack(alignment: .leading, spacing: count < Self.mostRows ? 9 : 6) {
        BotRow.head
        ForEach(summary.bots.prefix(shown)) { BotRow(bot: $0) }
        if rest > 0 {
          Text("And \(rest) more in the app").font(.system(size: 10)).foregroundStyle(Color.quiet)
        }
      }
      Spacer(minLength: 0)
    }
  }
}

#Preview("Small", as: .systemSmall) {
  BotsWidget()
} timeline: {
  Entry(date: .now, reading: Reading(summary: .sample))
  Entry(date: .now, reading: Reading(problem: .notSetUp))
}
#Preview("Medium", as: .systemMedium) {
  BotsWidget()
} timeline: {
  Entry(date: .now, reading: Reading(summary: .sample))
}
#Preview("Large", as: .systemLarge) {
  BotsWidget()
} timeline: {
  Entry(date: .now, reading: Reading(summary: .sample))
}
