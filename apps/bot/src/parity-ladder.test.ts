/**
 * A ladder rule, which trades an hour of price levels as one market: the real trader
 * against its backtest. Both choose the same strike in the same minute, pay the same for
 * the same number of contracts, and end with the same money. Made-up markets only.
 *
 * `parity.test.ts` holds the rules on single contracts to their backtests. It also says
 * what no test here proves. Two things the bot meets that a backtest cannot: a strike
 * without a price, and less on offer than the stake (`ladder-above-98.test.ts`,
 * `ladder-real.test.ts`).
 */
import type { Rule } from "@ktrader/core"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { expect, it } from "vitest"

import type { BuyOrder } from "./testing/replay-backtest"
import {
  filled,
  fillsOf,
  HALF_KELLY,
  linesOf,
  missingIn,
  runBoth,
  runSetBoth,
  SECOND_LATE,
  TEN_CONTRACTS,
} from "./testing/replay-compare"
import type { BotResult } from "./testing/replay-bot"
import { madeUpHours } from "./testing/replay-markets"
import type { Days, Hours } from "./testing/replay-markets"

const LONG = 240_000

const day = madeUpHours({ seed: 1 })
const halfDay = madeUpHours({ seed: 1, hours: 12 })

/** What the bot of a ladder rule is shown: the levels, and the windows that say which of them it looks at. */
const shown = ({ windows, levels }: Hours): Days => {
  const both = (key: keyof Days) =>
    [...windows[key], ...levels[key]].sort((a, b) => a.openTs - b.openTs)
  return { all: both("all"), traded: both("traded") }
}

/** Something to buy in nearly every hour: the favorites from 60 cents up. */
const FROM_60: Rule = {
  ...LADDER_ABOVE_98,
  filters: { ...LADDER_ABOVE_98.filters, price: { min: 60, max: 99.8 } },
}

const FIVE_TIMES: Rule = { ...FROM_60, maxEntries: 5 }

/** How many orders there are, on how many hours, and on how many strikes of them. */
function countOf(orders: BotResult["orders"]) {
  const namesOf = (nameOf: (order: BuyOrder) => string) =>
    new Set(orders.map(nameOf)).size
  return {
    orders: orders.length,
    hours: namesOf(({ ticker }) => ticker.replace(/-T.*$/, "")),
    strikes: namesOf(({ ticker }) => ticker),
  }
}

it.each([
  {
    name: "the rule of the catalog",
    ...{ rule: LADDER_ABOVE_98, hours: day },
    count: { orders: 7, hours: 7, strikes: 7 },
  },
  {
    name: "one that may buy five times an hour, on more than one strike",
    ...{ rule: FIVE_TIMES, hours: halfDay },
    count: { orders: 38, hours: 9, strikes: 19 },
  },
])(
  "sends the same orders and ends with the same money: $name",
  async ({ rule, hours, count }) => {
    const { backtest, bot } = await runBoth(shown(hours), rule, HALF_KELLY, {
      between: "line",
    })
    expect(countOf(bot.orders)).toEqual(count)
    expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
    expect(fillsOf(bot.orders)).toEqual(fillsOf(backtest.orders))
    expect(bot.end).toBe(backtest.account.end)
    // And these are the numbers that a backtest shows.
    expect(backtest.result.account?.end).toBe(backtest.account.end)
  },
  LONG
)

// The price jumps away while an order is on its way. Ten contracts each: a stake by the edge would go by what the orders before it got.
it.each([
  {
    ...{ rule: LADDER_ABOVE_98, hours: day },
    ...{ sent: 7, filledByBot: 4, filledInTest: 4 },
  },
  {
    ...{ rule: FIVE_TIMES, hours: halfDay },
    ...{ sent: 41, filledByBot: 26, filledInTest: 39 },
  },
])(
  "counts an order that found its price gone as one of the hour's $rule.maxEntries",
  async ({ rule, hours, sent, filledByBot, filledInTest }) => {
    const { backtest, bot } = await runBoth(
      shown(hours),
      rule,
      TEN_CONTRACTS,
      { between: "jump" },
      SECOND_LATE
    )
    expect(bot.orders).toHaveLength(sent)
    expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
    const got = linesOf(filled(bot.orders))
    const expected = linesOf(filled(backtest.orders))
    expect([got.length, expected.length]).toEqual([filledByBot, filledInTest])
    // An order with room above the price it saw fills in a backtest. The bot can find a price past that room.
    expect(missingIn(got, expected)).toBe(0)
  },
  LONG
)

it(
  "shares the money with a strategy on the 15-minute windows as in the backtest of both",
  async () => {
    const { windows, levels } = halfDay
    const { backtest, bot } = await runSetBoth(
      [
        { id: "btc", rule: EVERY_MINUTE, days: windows, share: 0.5 },
        { id: "hour", rule: FROM_60, days: levels, share: 0.5, grows: true },
      ],
      HALF_KELLY,
      { between: "line" }
    )
    const sentBy = (id: string) => bot.orders.filter(({ leg }) => leg === id)
    expect(countOf(sentBy("btc"))).toMatchObject({ orders: 50 })
    expect(countOf(sentBy("hour"))).toMatchObject({ orders: 9, hours: 9 })
    expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
    expect(fillsOf(bot.orders)).toEqual(fillsOf(backtest.orders))
    expect(bot.end).toBe(backtest.account.end)
    // And this is the account that `runSetBacktest` shows.
    expect(backtest.result.account).toEqual(backtest.account)
  },
  LONG
)
