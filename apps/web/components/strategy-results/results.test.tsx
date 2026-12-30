import type { BacktestStats } from "@ktrader/core"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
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

/** Followed on two coins. The paper bot traded it on the first one. */
const row: StrategyRow = {
  ref: "version:learned-odds@2",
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
      },
      traded: {
        paper: { each: stats(440, 2.21 * DOLLAR), tradesADay: null },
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
      },
      traded: { paper: null, real: null },
    },
  ],
  backtested: null,
  assigned: ["paper"],
  trading: [],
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

it("has a line for the test on each coin, and one for each bot that traded there", () => {
  expect(lines.map(([name]) => name)).toEqual([
    "Whose result",
    "Bitcoin test",
    "Bitcoin paper bot",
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
