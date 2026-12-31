import type { BacktestStats } from "@ktrader/core"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { trendOf } from "@ktrader/core/strategy/trend"
import { DOLLAR } from "@ktrader/core/units"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import type { StrategyRow } from "@/app/strategies/load"

import { StrategyResults } from "./results"

const stats = (net: number, pnl: number): BacktestStats => ({
  trades: 900,
  markets: 900,
  days: 45,
  net,
  margin: 210,
  t: 3,
  winRate: 0.67,
  avgPaid: 6_000,
  pnl,
  fees: DOLLAR,
  maxDrawdown: DOLLAR,
  worstDay: -DOLLAR,
  bestDay: DOLLAR,
})

const NO_TREND = trendOf([], Date.UTC(2026, 11, 28, 17))

/** Followed on two coins. The paper bot traded it on the first one. */
const row: StrategyRow = {
  ref: "version:learned-odds@2",
  title: "Learned odds 2: every minute",
  isDeleted: false,
  name: "Every minute",
  note: null,
  rule: EVERY_MINUTE,
  coins: [
    {
      series: "KXBTC15M",
      name: "Bitcoin",
      followed: {
        stats: stats(633, 57 * DOLLAR),
        from: Date.UTC(2026, 10, 13, 17),
        through: Date.UTC(2026, 11, 28, 17),
        tradesADay: 20,
        recent: [],
        weeks: [],
        trend: NO_TREND,
      },
      traded: {
        paper: {
          each: stats(440, 2.21 * DOLLAR),
          tradesADay: null,
          recent: [],
          weeks: [],
        },
        real: null,
      },
    },
    {
      series: "KXETH15M",
      name: "Ethereum",
      followed: {
        stats: stats(-650, -1_240.5 * DOLLAR),
        from: Date.UTC(2026, 11, 14, 17),
        through: Date.UTC(2026, 11, 28, 17),
        tradesADay: 8,
        recent: [],
        weeks: [],
        trend: NO_TREND,
      },
      traded: { paper: null, real: null },
    },
  ],
  nightly: [],
  backtested: null,
  assigned: ["paper"],
  trading: [],
  duty: [],
  stakes: [],
}

const html = renderToStaticMarkup(
  <StrategyResults row={row} title="Learned odds 2: every minute" />
)
/** The text of every cell, line by line. */
const lines = [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map(([, line]) =>
  [...(line ?? "").matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs)].map(([, cell]) =>
    (cell ?? "").replace(/<[^>]*>/g, "").trim()
  )
)

it("has a line for the test on each coin, and one for what bots traded there", () => {
  expect(lines.map(([name]) => name)).toEqual([
    "Whose result",
    "Bitcoin test",
    "Bitcoin on paper",
    "Ethereum test",
  ])
})

it("says every profit in dollars and cents, so that the numbers of a column line up", () => {
  const at = lines[0]?.indexOf("Profit in all") ?? -1
  expect(lines.slice(1).map((line) => line[at])).toEqual([
    "+$57.00",
    "+$2.21",
    "−$1,240.50",
  ])
})

it("names the box of the numbers for whoever reaches it by keyboard", () => {
  expect(html).toContain('aria-label="Results of Learned odds 2: every minute"')
})

it("shows the two scores of the newest backtest, with words for a screen reader", () => {
  const shown = renderToStaticMarkup(
    <StrategyResults
      row={{
        ...row,
        backtested: {
          count: 1,
          id: "run-1",
          datasetId: "test",
          series: null,
          market: null,
          ts: Date.UTC(2026, 11, 28),
          rule: EVERY_MINUTE,
          stats: stats(440, 2 * DOLLAR),
          tradesADay: null,
          account: {
            start: 100 * DOLLAR,
            end: 140 * DOLLAR,
            days: 45,
            kScores: {
              profit: 62,
              safety: 48,
              days: 90,
              paths: 2_000,
              start: 100 * DOLLAR,
              low: DOLLAR,
              middle: 1_740 * DOLLAR,
              high: 2_000 * DOLLAR,
              profitable: 0.91,
              dead: 0,
              fall: 0.47,
            },
          },
        },
      }}
      title="Every minute"
    />
  )
  expect(shown).toContain("K Profit Score")
  expect(shown).toContain("K Safety Score")
  expect(shown).toMatch(
    /62<span class="sr-only"> out of 100,<\/span> <span[^>]*>Fair</
  )
  // The range comes first and with its source. The middle is behind the icon, and one order of days comes last.
  const [range, mark, single] = [
    "In 90 days $100 became between $1 and $2,000",
    "From an older test that does not say what it rests on",
    "$100 became $140 in 45 days",
  ].map((words) => shown.indexOf(words))
  expect(range).toBeGreaterThan(-1)
  expect(mark).toBeGreaterThan(range ?? 0)
  expect(single).toBeGreaterThan(mark ?? 0)
  expect(shown).not.toContain("$1,740")
})

it("shows no scores for a strategy whose runs worked none out", () => {
  expect(html).not.toContain("K Profit Score")
  expect(html).toContain("K scores: not tested yet.")
})

it("says once why a strategy cannot be tested", () => {
  const problem = "This data does not say how large orders were."
  const shown = renderToStaticMarkup(
    <StrategyResults
      row={{
        ...row,
        coins: [],
        nightly: [
          {
            series: "KXBTC15M",
            market: "Bitcoin",
            line: { ts: Date.UTC(2026, 11, 28), problem },
          },
        ],
      }}
      title="Every minute"
    />
  )
  expect(shown.split(problem)).toHaveLength(2)
  expect(shown).toContain(`No test. ${problem}`)
  expect(shown).toContain("K scores: none.")
})
