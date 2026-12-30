import type { BacktestStats } from "@ktrader/core"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import type { StrategyRow, Traded } from "@/app/strategies/load"

import {
  backtestWords,
  comparedSide,
  compareWords,
  comparisonOf,
  moneyWords,
  testAddress,
  testOf,
  testWords,
  tradingWords,
} from "./words"

const OCT_5 = Date.UTC(2026, 9, 5, 16)
const DEC_5 = Date.UTC(2026, 11, 5, 17)

const stats = (more: Partial<BacktestStats> = {}): BacktestStats => ({
  trades: 600,
  markets: 600,
  days: 60,
  net: 230,
  margin: 110,
  t: 4,
  winRate: 0.62,
  avgPaid: 5_900,
  pnl: 13.8 * DOLLAR,
  fees: DOLLAR,
  maxDrawdown: DOLLAR,
  worstDay: -DOLLAR,
  bestDay: DOLLAR,
  ...more,
})

const traded = (each: BacktestStats): Traded => ({
  runs: 1,
  newestTs: DEC_5,
  // The words go by `each` alone.
  stats: {} as Traded["stats"],
  each,
  tradesADay: null,
})

const row = (more: Partial<StrategyRow> = {}): StrategyRow => ({
  ref: "version:learned-odds@2",
  name: "Every minute",
  note: null,
  rule: EVERY_MINUTE,
  followed: null,
  backtested: null,
  traded: { paper: null, real: null },
  assigned: [],
  trading: [],
  ...more,
})

const followed = (more?: Partial<BacktestStats>): StrategyRow["followed"] => ({
  stats: stats(more),
  from: OCT_5,
  through: DEC_5,
  tradesADay: 9.8,
})

const backtested = (
  more?: Partial<BacktestStats>
): NonNullable<StrategyRow["backtested"]> => ({
  count: 2,
  id: "trial",
  datasetId: "sample",
  ts: DEC_5,
  rule: EVERY_MINUTE,
  stats: stats(more),
  tradesADay: null,
  account: null,
})

const sentence = (one: StrategyRow): string => {
  const side = comparedSide(one)
  return compareWords(comparisonOf(one, side), side)
}

describe("what the tests say", () => {
  it("is in dollars, with the range in words and the days it covers", () => {
    expect(testWords(row({ followed: followed() }))).toBe(
      "From Oct 5 to Dec 5 its test made $0.023 on each contract after fees, going by 60 days with a trade. The true average is most likely between $0.012 and $0.034."
    )
  })

  it("calls a loss a loss", () => {
    const words = testWords(row({ followed: followed({ net: -560 }) }))
    expect(words).toContain("lost $0.056 on each contract")
    expect(words).toContain("between a loss of $0.067 and a loss of $0.045")
  })

  it("claims no range from one day", () => {
    expect(
      testWords(row({ backtested: backtested({ days: 1, margin: 10_000 }) }))
    ).toBe(
      "The newest of its 2 backtests, on Dec 5, made $0.023 on each contract after fees, going by 1 day with a trade. One day cannot say how far off that is."
    )
    expect(
      testWords(row({ backtested: { ...backtested(), count: 1 } }))
    ).toContain("Its backtest on Dec 5 made $0.023 on each contract")
  })

  it("says when there is none yet, and what to do", () => {
    expect(testWords(row())).toContain(
      "No test of the last weeks yet. The scheduled jobs work them out"
    )
    expect(testWords(row({ ref: "saved:one" }))).toBe(
      "No saved test yet. Test it on the Backtest page."
    )
    expect(testWords(row({ followed: followed({ trades: 0 }) }))).toBe(
      "No trade in its test since Oct 5."
    )
    expect(testWords(row({ backtested: backtested({ trades: 0 }) }))).toBe(
      "Its newest backtest ended without a trade."
    )
  })

  it("takes the days that were followed before a backtest", () => {
    const both = row({ followed: followed(), backtested: backtested() })
    expect(testOf(both)?.kind).toBe("followed")
    const quiet = { ...both, followed: followed({ trades: 0 }) }
    expect(testOf(quiet)?.kind).toBe("backtest")
    expect(testOf(row())).toBeNull()
  })

  it("lists the backtests without a sign that needs explaining", () => {
    expect(backtestWords(backtested())).toBe(
      "2 backtests, the newest on Dec 5: $0.023 a contract after fees, between $0.012 and $0.034."
    )
    expect(backtestWords({ ...backtested({ trades: 0 }), count: 1 })).toBe(
      "1 backtest, the newest on Dec 5: no trades."
    )
    expect(backtestWords(null)).toBeNull()
  })
})

it("says what a sum of money became, when the run worked it out", () => {
  const account = { start: 100 * DOLLAR, end: 1_240 * DOLLAR, days: 180 }
  expect(moneyWords({ ...backtested(), account })).toBe(
    "$100 became $1,240 in 180 days"
  )
  expect(moneyWords(backtested())).toBeNull()
  expect(moneyWords(null)).toBeNull()
})

describe("the bots against the test", () => {
  const live = (more: Partial<BacktestStats>) =>
    traded(stats({ trades: 80, days: 9, margin: 300, ...more }))

  it("needs a test, then trades, then enough of them", () => {
    expect(sentence(row())).toBe(
      "There is no test to hold the bots against yet."
    )
    expect(sentence(row({ followed: followed() }))).toContain(
      "nothing to compare"
    )
    expect(
      sentence(
        row({
          followed: followed(),
          traded: { paper: live({ trades: 1, days: 1 }), real: null },
        })
      )
    ).toBe(
      "Too few trades to compare the paper bot with the test: 1 trade on 1 day so far. It takes 30 trades on 5 days."
    )
    expect(
      sentence(
        row({
          backtested: backtested({ days: 2 }),
          traded: { paper: live({}), real: null },
        })
      )
    ).toContain("The test is too short to compare with: 600 trades on 2 days.")
  })

  it("says in line, behind or ahead, with the difference in dollars", () => {
    const against = (net: number): string =>
      sentence(
        row({
          followed: followed(),
          traded: { paper: null, real: live({ net }) },
        })
      )
    expect(against(130)).toBe(
      "The real-money bot is in line with its test: it makes $0.010 less on each contract, which can be chance."
    )
    expect(against(230)).toContain("it makes the same on each contract")
    expect(against(-700)).toBe(
      "The real-money bot is behind its test: it makes $0.093 less on each contract. That is more than chance explains."
    )
    expect(against(900)).toContain("is ahead of its test: it makes $0.067 more")
  })

  it("is about real money, unless only the paper bot can say something", () => {
    const paper = live({})
    const few = live({ trades: 3, days: 2 })
    const both = (real: Traded | null) =>
      comparedSide(row({ followed: followed(), traded: { paper, real } }))
    expect(both(live({}))).toBe("real")
    expect(both(few)).toBe("paper")
    expect(both(null)).toBe("paper")
    expect(
      comparedSide(
        row({ followed: followed(), traded: { paper: null, real: few } })
      )
    ).toBe("real")
  })
})

describe("who trades it", () => {
  it("tells a bot that trades it from one that only will", () => {
    expect(tradingWords({ trading: [], assigned: [] })).toBe(
      "No bot trades it now."
    )
    expect(tradingWords({ trading: ["paper"], assigned: ["paper"] })).toBe(
      "The paper bot trades it now."
    )
    expect(
      tradingWords({ trading: ["paper"], assigned: ["paper", "real"] })
    ).toBe(
      "The paper bot trades it now. It is assigned to the real-money bot, which trades it from the next start on."
    )
    expect(tradingWords({ trading: [], assigned: ["paper", "real"] })).toBe(
      "No bot trades it now. It is assigned to the paper bot and the real-money bot, which trade it from the next start on."
    )
  })
})

it("links to the Backtest page only with a rule that the page can find", () => {
  expect(testAddress("version:learned-odds@2")).toBe(
    "/backtest?rule=version%3Alearned-odds%402"
  )
  expect(testAddress("saved:one")).toBe("/backtest?rule=saved%3Aone")
  expect(testAddress("run:one")).toBeNull()
  expect(testAddress("trial:one")).toBeNull()
})
