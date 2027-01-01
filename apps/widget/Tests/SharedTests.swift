/// What the app works out by itself. The numbers come from the server, and are tested there.
import Foundation
import Testing

private func answer() throws -> Summary {
  let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "summary.json")
  return try JSONDecoder().decode(Summary.self, from: Data(contentsOf: file))
}

private func code(_ json: String) -> String {
  Data(json.utf8).base64EncodedString().replacingOccurrences(of: "=", with: "")
    .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
}

@Test func readsAnAnswerOfTheServer() throws {
  let summary = try answer()
  #expect(summary.sides.real.made?.all == -38_200_000)
  #expect(summary.sides.paper.made == nil)
  #expect(summary.sides.paper.open?.pnl == nil)
  #expect(summary.unpriced == 2)
  #expect(summary.date == Date(timeIntervalSince1970: 1_798_754_400))
}

@Test func readsAnAnswerWithoutWhatABotHolds() throws {
  let known = try JSONEncoder().encode(answer())
  var json = try #require(JSONSerialization.jsonObject(with: known) as? [String: Any])
  var sides = try #require(json["sides"] as? [String: [String: Any]])
  sides["real"]?["open"] = NSNull()
  json["sides"] = sides
  let summary = try JSONDecoder().decode(
    Summary.self, from: JSONSerialization.data(withJSONObject: json))
  #expect(summary.sides.real.open == nil)
  #expect(summary.sides.paper.open != nil)
}

@Test func forgetsTheProfitOfTodayAtMidnightInNewYork() throws {
  let summary = try answer()
  let midnight = try #require(Calendar.newYork.midnight(after: summary.date))
  #expect(midnight == Date(timeIntervalSince1970: 1_798_779_600))
  #expect(summary.on(midnight.addingTimeInterval(-1)) == summary)
  let old = summary.on(midnight)
  #expect(old.sides.real.made?.today == nil)
  #expect(old.bots[0].made?.today == nil)
  #expect(old.sides.real.made?.week == 12_750_000)
}

@Test func saysHowTheBotsAre() throws {
  var summary = try answer()
  #expect(summary.standing(of: .real) == Standing(mark: .running, word: "Running"))
  #expect(summary.standing(of: .paper) == Standing(mark: .trouble, word: "Stopped itself"))
  summary.bots.append(summary.bots[1])
  summary.sides.paper.bots = 2
  summary.sides.paper.trading = 1
  #expect(summary.standing(of: .paper).word == "1 of 2 running")
  #expect(summary.standing(of: .paper).mark == .trouble)
}

@Test(arguments: [
  (4_090_000, "+$4.09", "+$4.09"), (-350_000, "−$0.35", "−$0.35"), (0, "$0.00", "$0.00"),
  (-4_000, "$0.00", "$0.00"), (99_990_000, "+$99.99", "+$99.99"),
  (99_996_000, "+$100.00", "+$100"), (1_234_560_000, "+$1,234.56", "+$1,235"),
  (-12_345_000_000, "−$12,345.00", "−$12.3K"), (150_000_000_000, "+$150,000.00", "+$150K"),
  (2_500_000_000_000, "+$2,500,000.00", "+$2.5M"),
])
func writesProfitWithItsSign(micros: Int, full: String, short: String) {
  #expect(Amount.text(micros) == full)
  #expect(Amount.text(micros, .short) == short)
}

@Test func saysWhatIsNotKnown() {
  #expect(Amount.text(nil) == "–")
  #expect(Amount.spoken(nil) == "not known")
  #expect(Amount.spoken(-350_000) == "down $0.35")
  #expect(Amount.spoken(1_000) == "no change")
}

@Test func takesASetupCode() throws {
  let made = #"{"address":"https://ktrader.test","token":"a?>made-up"}"#
  let access = try #require(Access(setupCode: "  \(code(made))\n"))
  #expect(access.address.host() == "ktrader.test")
  #expect(access.token == "a?>made-up")
}

@Test func opensThePagesWhereTheyAre() throws {
  let live = #"{"address":"https://api.ktrader.test","token":"a"}"#
  #expect(Site.home(for: Access(setupCode: code(live))) == Site.address)
  #expect(Site.home(for: nil) == Site.address)
  let local = try #require(Access(setupCode: code(#"{"address":"http://localhost:3000","token":"a"}"#)))
  #expect(Site.home(for: local).port == 3000)
}

@Test(arguments: [
  ("https://ktrader.app/bot?practice", Site.Place.here), ("HTTPS://KTRADER.APP/", .here),
  ("about:blank", .here), ("https://kalshi.com/markets", .outside),
  ("http://ktrader.app/", .outside), ("https://ktrader.app:8443/", .outside),
  ("https://ktrader.app.example.com/", .outside), ("https://ktrader.app@example.com/", .outside),
  ("mailto:somebody@example.com", .outside), ("file:///etc/hosts", .nowhere),
  ("javascript:alert(1)", .nowhere), ("somebodys-app://open", .nowhere),
])
func keepsOnlyPagesOfKtraderInTheApp(address: String, place: Site.Place) throws {
  #expect(Site.place(of: try #require(URL(string: address)), home: Site.address) == place)
}

@Test(arguments: [
  "", "hello", "not base64!", code("{}"),
  code(#"{"address":"http://ktrader.test","token":"a"}"#),
  code(#"{"address":"https://ktrader.test","token":""}"#),
])
func refusesWhatIsNoSetupCode(text: String) {
  #expect(Access(setupCode: text) == nil)
}
