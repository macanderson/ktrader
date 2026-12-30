/**
 * A ladder rule, which trades an hour of price levels as one market: the real trader
 * against its backtest. Both choose the same strike in the same minute, pay the same for
 * the same number of contracts, and end with the same money. Made-up markets only.
 *
 * `parity.test.ts` holds the rules on single contracts to their backtests. It also says
 * what no test here proves. How the bot trades an hour by itself: `ladder-*.test.ts`.
 */
import type { Rule } from "@ktrader/core"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { expect, it } from "vitest"

import type { BuyOrder } from "./testing/replay-backtest"
import {
  fillsOf,
  HALF_KELLY,
  linesOf,
  runBoth,
  runSetBoth,
} from "./testing/replay-compare"
import { madeUpHours } from "./testing/replay-markets"
import type { Days } from "./testing/replay-markets"

const LONG = 240_000

const { windows, levels } = madeUpHours({ seed: 1 })
/** What the bot of a ladder rule is shown: the levels, and the windows that say which of them it looks at. */
const both = (key: keyof Days) =>
  [...windows[key], ...levels[key]].sort((a, b) => a.openTs - b.openTs)
const shown: Days = { all: both("all"), traded: both("traded") }

const hourOf = ({ ticker }: Pick<BuyOrder, "ticker">): string =>
  ticker.replace(/-T.*$/, "")

/** The same choice at every price from 60 cents up, so that nearly every hour has something to buy. */
const FROM_60: Rule = {
  ...LADDER_ABOVE_98,
  filters: { ...LADDER_ABOVE_98.filters, price: { min: 60, max: 99.8 } },
}

it.each<[string, Rule]>([
  ["the rule of the catalog", LADDER_ABOVE_98],
  ["at every price from 60 cents up", FROM_60],
  ["up to five times an hour", { ...FROM_60, maxEntries: 5 }],
])(
  "buys the same strikes and ends with the same money: %s",
  async (_name, rule) => {
    const { backtest, bot } = await runBoth(shown, rule, HALF_KELLY, {
      between: "line",
    })
    console.log(linesOf(bot.orders), linesOf(backtest.orders))
    expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
    expect(fillsOf(bot.orders)).toEqual(fillsOf(backtest.orders))
    expect(bot.end).toBe(backtest.account.end)
    // And these are the numbers that a backtest shows.
    expect(backtest.result.account?.end).toBe(backtest.account.end)
    expect(new Set(bot.orders.map(hourOf)).size).toBeGreaterThan(0)
  },
  LONG
)

it(
  "shares the money with a strategy on the 15-minute windows as in the backtest of both",
  async () => {
    const { backtest, bot } = await runSetBoth(
      [
        { id: "btc", rule: EVERY_MINUTE, days: windows, share: 0.5 },
        { id: "hour", rule: FROM_60, days: levels, share: 0.5, grows: true },
      ],
      HALF_KELLY,
      { between: "line" }
    )
    console.log(linesOf(bot.orders).length, linesOf(backtest.orders).length)
    expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
    expect(fillsOf(bot.orders)).toEqual(fillsOf(backtest.orders))
    expect(bot.end).toBe(backtest.account.end)
    expect(backtest.result.account).toEqual(backtest.account)
  },
  LONG
)
