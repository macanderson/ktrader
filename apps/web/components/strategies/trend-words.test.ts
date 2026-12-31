import type { Trend, TrendWeek } from "@ktrader/core/strategy/trend"
import { CENT } from "@ktrader/core/units"
import { expect, it } from "vitest"

import type { OnCoin } from "@/app/strategies/load"

import { trendsOf, trendWords } from "./trend-words"

const average = (cents: number, trades = 100): Trend["recent"] => ({
  ...{ trades, days: trades > 0 ? 20 : 0, net: cents * CENT, margin: CENT },
})
const trend = (kind: Trend["kind"], more: Partial<Trend> = {}): Trend => ({
  ...{ kind, recent: average(6.9), before: average(-3.1) },
  ...{ difference: 10 * CENT, margin: 2 * CENT, ...more },
})

it("says both averages, and what they are worth", () => {
  const both =
    "+6.9¢ a contract in the last 4 weeks, −3.1¢ in the 8 weeks before."
  expect(trendWords(trend("improving"))).toBe(both)
  expect(trendWords(trend("fading"))).toBe(both)
  expect(trendWords(trend("steady"))).toBe(
    `${both} That is within what chance alone can do.`
  )
  expect(trendWords(trend("too_early"))).toBe(
    `${both} It takes 30 trades on 5 days in each to say more.`
  )
  expect(trendWords(trend("too_early", { recent: average(0, 0) }))).toContain(
    "no trades in the last 4 weeks, −3.1¢ in the 8 weeks before."
  )
})

const week = (trades: number): TrendWeek => ({
  ...{ last: "2026-12-30", trades, net: CENT },
})
const coin = (series: string, more: Partial<OnCoin>): OnCoin => ({
  ...{ series, name: series, followed: null },
  ...{ traded: { paper: null, real: null }, ...more },
})

it("has a chart for each contract type with a trade in the last weeks", () => {
  const followed = (trades: number) =>
    ({ weeks: [week(trades)], trend: trend("steady") }) as OnCoin["followed"]
  const traded = (trades: number) =>
    ({ weeks: [week(trades)] }) as OnCoin["traded"]["paper"]
  const found = trendsOf([
    coin("TESTED", { followed: followed(3) }),
    coin("LONG_AGO", { followed: followed(0) }),
    coin("BOTH", {
      followed: followed(3),
      traded: { paper: traded(2), real: traded(0) },
    }),
    coin("BOT_ALONE", { traded: { paper: null, real: traded(1) } }),
  ])
  expect(
    found.map(({ series, weeks, bots }) => [
      ...[series, weeks !== null],
      bots.map(({ label }) => label),
    ])
  ).toEqual([
    ["TESTED", true, []],
    ["BOTH", true, ["Paper"]],
    ["BOT_ALONE", false, ["Real money"]],
  ])
})
