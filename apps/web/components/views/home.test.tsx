import type { PulseDay } from "@ktrader/core/records/pulse"
import type { Return } from "@ktrader/core/records/returns"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { BotTrading, Trading } from "@/app/trading/model"
import { pulsesOf } from "@/app/trading/pulses"

import { HomeView } from "./home"
import { AccountPulse } from "./home-account"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))
// The page keeps what it came with: nothing is asked again in a test.
vi.mock("@/lib/fresh", () => ({
  useFresh: <T,>(_: string, first: T) => ({ value: first, problem: null }),
}))

const DOLLAR = 1_000_000
const TODAY = "2027-01-02"

/** A day of two trades that cost ten dollars each, one of them won, with a dollar of fees. */
const day = (name: string, pnl: number): PulseDay => ({
  day: name,
  trades: 2,
  wins: 1,
  losses: 1,
  paid: 20 * DOLLAR,
  fees: DOLLAR,
  pnl: pnl * DOLLAR,
})

const NO_RETURN: Return = { trades: 0, wins: 0, pnl: 0, paid: 0, share: null }

const bot = (
  days: PulseDay[],
  given: Partial<BotTrading> = {}
): BotTrading => ({
  account: { total: 412_380_000, elsewhere: 0, ts: 0, isOld: false },
  word: "Running",
  dot: "live",
  isTrading: true,
  returns: {
    today: {
      trades: 2,
      wins: 1,
      pnl: -2 * DOLLAR,
      paid: 20 * DOLLAR,
      share: -0.1,
    },
    week: NO_RETURN,
    month: NO_RETURN,
    all: NO_RETURN,
  },
  open: 3,
  pulse: pulsesOf(days, TODAY),
  ...given,
})

/** Forty-four days of trading: one long ago, one two weeks ago, two in the last seven days. */
const TRADED = [
  day("2026-11-20", 10),
  day("2026-12-22", -1),
  day("2026-12-28", 5),
  day(TODAY, -2),
]

/** The words a reader gets, without the markup around them. */
const words = (element: React.ReactElement): string =>
  renderToStaticMarkup(element)
    // What stands behind an icon is not read with the page.
    .replace(/<div data-explain="[^"]*">.*?<\/div>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ")
    .trim()

describe("one account of the dashboard", () => {
  const account = (
    given: Partial<React.ComponentProps<typeof AccountPulse>>
  ) => (
    <AccountPulse
      side="real"
      label="Real money"
      bot={bot(TRADED)}
      span="week"
      {...given}
    />
  )

  it("shows the account of a backend that is older than this page, which sends no numbers to watch", () => {
    const { pulse, ...older } = bot(TRADED)
    expect(pulse).toBeDefined()
    const text = words(account({ bot: older }))
    expect(text).toContain("$412.38")
    expect(text).toContain("The charts are on their way")
  })

  it("leads to its bot and says what the account is worth, today's profit and the open trades", () => {
    const markup = renderToStaticMarkup(account({}))
    expect(markup).toMatch(/<h2[^>]*><a[^>]*href="\/bot"[^>]*>Real money/)
    expect(renderToStaticMarkup(account({ side: "paper" }))).toContain(
      'href="/bot?side=paper"'
    )
    const text = words(account({}))
    expect(text).toContain("Running")
    expect(text).toContain("Account $412.38")
    expect(text).toContain("Today −$2.00 −10.0%")
    expect(text).toContain("Open trades 3")
  })

  it("has the seven numbers of the period, each against the period before", () => {
    const text = words(account({}))
    for (const tile of [
      "Profit +$3.00 Better +$4.00 than vs the 7 days before",
      "Return +7.5% Better +12.5 points than vs the 7 days before",
      "Win rate 50.0% Same than vs the 7 days before",
      "Trades 4 More +2 than vs the 7 days before",
      "Profit per trade +$0.75 Better +$1.25 than vs the 7 days before",
      "Fees $2.00 More +$1.00 than vs the 7 days before",
      "Largest fall $2.00 Worse +$1.00 than vs the 7 days before",
    ])
      expect(text).toContain(tile)
    // What a number means stands behind its icon.
    expect(renderToStaticMarkup(account({}))).toContain(
      '<div data-explain="Largest fall">The most that the profit fell from a high of its own'
    )
    // In the order of `PULSE_KEYS`.
    expect(text.indexOf("Profit +")).toBeLessThan(text.indexOf("Return"))
    expect(text.indexOf("Fees")).toBeLessThan(text.indexOf("Largest fall"))
  })

  it("shows the period that was chosen", () => {
    const month = words(account({ span: "month" }))
    expect(month).toContain(
      "Profit +$2.00 Worse −$8.00 than vs the 30 days before"
    )
    // Its line begins at zero the day before the first trade of these days, and the bars show all thirty.
    expect(month).toMatch(
      /When Total Dec 21, 2026 \$0\.00 Dec 22, 2026 −\$1\.00 /
    )
    expect(month).toContain("Dec 4 Dec 18 Jan 2")
    const all = words(account({ span: "all" }))
    expect(all).toContain("Profit +$12.00 Since the first trade")
    expect(all).not.toContain("days before")
  })

  it("draws the profit as it added up and day by day, each with its numbers as a table", () => {
    const text = words(account({}))
    expect(text).toContain("Profit over time")
    expect(text).toContain("Profit each day")
    // The chart of the days reads the newest day, and its table leaves out the days without a trade.
    expect(text).toMatch(/Profit each day −\$2\.00/)
    expect(text).toMatch(
      /Day Made .*Jan 2, 2027 −\$2\.00 .*Dec 28, 2026 \+\$5\.00/
    )
    expect(text).not.toMatch(/Day Made .*Dec 29, 2026/)
    // The line has every day of the period, named without a time of day.
    expect(text).toMatch(
      /When Total Dec 27, 2026 \$0\.00 Dec 28, 2026 \+\$5\.00/
    )
    // The line ends where the profit of the period stands.
    expect(text).toMatch(/Profit over time \+\$3\.00/)
  })

  it("says so when no trade got its result in the period, and keeps the numbers that need none", () => {
    const text = words(account({ bot: bot([day("2026-11-20", 10)]) }))
    expect(text).toContain("No trade got its result in the last 7 days.")
    expect(text).toContain("Profit $0.00 No trades in these 7 days")
    expect(text).toContain("Win rate – not known yet No trades in these 7 days")
    expect(text).toContain("Trades 0 Same than vs the 7 days before")
    expect(text).not.toContain("Profit over time")
    // The 30 days before the last 30 had the trade.
    expect(
      words(account({ bot: bot([day("2026-11-20", 10)]), span: "month" }))
    ).toContain("Trades 0 Less −2 than vs the 30 days before")
  })

  it("has no numbers for a bot that never traded", () => {
    const text = words(
      account({
        bot: bot([], {
          word: "No bot yet",
          account: { total: null, ts: null, isOld: false },
          returns: {
            today: NO_RETURN,
            week: NO_RETURN,
            month: NO_RETURN,
            all: NO_RETURN,
          },
          open: 0,
        }),
      })
    )
    expect(text).toContain("No trades yet")
    expect(text).toContain("Account – not known yet")
    expect(text).toContain("Today No trades")
    expect(text).not.toContain("Profit")
  })
})

describe("the dashboard", () => {
  const trading: Trading = {
    now: Date.parse(`${TODAY}T17:00:00Z`),
    bots: {
      real: bot(TRADED),
      paper: bot([day(TODAY, 40)], { word: "Off", dot: "down" }),
    },
    contracts: [],
    classes: [],
    gone: [],
    scores: {} as Trading["scores"],
    problems: [],
  }

  it("shows real money before paper, each with its own numbers, and never a sum of the two", () => {
    const text = words(<HomeView first={trading} />)
    expect(text.indexOf("Real money")).toBeLessThan(text.indexOf("Paper"))
    expect(text).toContain("Profit +$3.00")
    expect(text).toContain("Profit +$40.00")
    expect(text).not.toContain("$43.00")
  })

  it("opens on the last seven days, with the other periods one press away", () => {
    const markup = renderToStaticMarkup(<HomeView first={trading} />)
    const pressed = [
      ...markup.matchAll(/<button[^>]*aria-pressed="(\w+)"[^>]*>([^<]*)</g),
    ].map(([, isPressed, name]) => [name, isPressed])
    expect(pressed).toEqual([
      ["7 days", "true"],
      ["30 days", "false"],
      ["All time", "false"],
    ])
  })

  it("leads to the reports and to the markets", () => {
    const markup = renderToStaticMarkup(<HomeView first={trading} />)
    expect(markup).toMatch(/<a[^>]*href="\/reports"[^>]*>Reports/)
    expect(markup).toMatch(/<a[^>]*href="\/markets"[^>]*>All markets/)
    expect(words(<HomeView first={trading} />)).toContain(
      "No market is being traded"
    )
  })
})
