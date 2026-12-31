/**
 * The real trader against the backtest where the order book offers less than the strategies
 * want. Same orders to the hundredth of a contract, same money to the last unit of the books.
 * In the backtest every look at a book showed `DEPTH` (`AccountSettings.offers`), and on the
 * bot's exchange the best price has as many again in every minute. Made-up markets only.
 *
 * `packages/core/src/sim/book-looks.test.ts` has the cases of the backtest one by one.
 */
import type { AccountSettings } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { expect, it } from "vitest"

import type { BuyOrder, SetPart } from "./testing/replay-backtest"
import {
  accountWith,
  fillsOf,
  linesOf,
  runBoth,
  runSetBoth,
} from "./testing/replay-compare"
import { madeUpDays } from "./testing/replay-markets"

const LONG = 240_000
const DEPTH = 25

const ruleOf = (id: string) => {
  const version = STRATEGY_VERSIONS.find((one) => one.id === id)
  if (!version) throw new Error(`No version ${id}.`)
  return version.rule
}
/** Both buy in turns. They go by different odds, so on one market they often want different sides. */
const EVERY_PRICE = ruleOf("learned-odds@2")
const FAVORITES = ruleOf("learned-odds@10")

const days = madeUpDays({ seed: 1, windows: 24 })
const feed = { between: "line", depth: DEPTH, refills: true } as const
const held = (settings: AccountSettings): AccountSettings => ({
  ...settings,
  offers: { TEST: [DEPTH * CONTRACT] },
})

const expectSame = (
  bot: { orders: readonly BuyOrder[]; end: number },
  backtest: { orders: readonly BuyOrder[]; account: { end: number } }
): void => {
  expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
  expect(fillsOf(bot.orders)).toEqual(fillsOf(backtest.orders))
  expect(bot.end).toBe(backtest.account.end)
}

/** What each side of a market was asked for at each moment, in contracts. */
const askedOf = (orders: readonly BuyOrder[]): number[] => {
  const asked = new Map<string, number>()
  for (const { ticker, ts, book, qty } of orders) {
    const look = `${ticker} ${ts} ${book}`
    asked.set(look, (asked.get(look) ?? 0) + qty / CONTRACT)
  }
  return [...asked.values()]
}

it(
  "sends the same orders of one strategy whose stakes are larger than a look",
  async () => {
    const { backtest, bot } = await runBoth(
      days,
      EVERY_PRICE,
      held(accountWith({ kind: "kelly", fraction: 0.5 }, 300)),
      feed
    )
    expectSame(bot, backtest)
    expect(backtest.account.cutToBook).toBeGreaterThan(10)
  },
  LONG
)

it(
  "sends the same orders of a set, which buys no more of a look than one strategy alone",
  async () => {
    const parts: SetPart[] = [
      { id: "all", rule: EVERY_PRICE, days, share: 0.5 },
      { id: "fav", rule: FAVORITES, days, share: 1 },
      { id: "again", rule: EVERY_PRICE, days, share: 0.5 },
    ]
    const { backtest, bot } = await runSetBoth(
      parts,
      held(accountWith({ kind: "contracts", contracts: 40 }, 1_000)),
      feed
    )
    expectSame(bot, backtest)
    expect(backtest.result.account).toEqual(backtest.account)
    expect(backtest.account.cutToBook).toBeGreaterThan(10)
    const asked = askedOf(bot.orders)
    expect(Math.max(...asked)).toBe(DEPTH)
    // The last one wants 20, and finds what the first one with its 20 leaves.
    const again = bot.orders.filter(({ leg }) => leg === "again")
    expect(again.map(({ qty }) => qty / CONTRACT)).toContain(DEPTH - 20)
    // The second one wants 40. Where the account holds more than a look on the other side, all of its order is held to the look too.
    const holds = new Map<string, number>()
    const against: number[] = []
    for (const { leg, ticker, book, qty, filledQty } of bot.orders) {
      const before = holds.get(ticker) ?? 0
      const sign = book === "bid" ? 1 : -1
      if (leg === "fav" && before * sign < -DEPTH * CONTRACT)
        against.push(qty / CONTRACT)
      holds.set(ticker, before + sign * filledQty)
    }
    expect(against).toContain(DEPTH)
  },
  LONG
)
