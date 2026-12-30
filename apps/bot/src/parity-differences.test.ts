/**
 * Where the bot and the backtest differ on purpose. Both find the price of the turn at the
 * bot's own pace (`parity.test.ts`), so a difference needs a cause: an order that is late, a
 * stake that follows the measured edge, or a rule that acts between two full minutes. Each
 * test pins the size of one difference on made-up markets, so that a change of it is noticed.
 */
import type { Rule } from "@ktrader/core"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import {
  decisionsOf,
  filled,
  fillsOf,
  HALF_KELLY,
  linesOf,
  missingIn,
  runBoth,
  SECOND_LATE,
  TEN_CONTRACTS,
} from "./testing/replay-compare"
import type { BuyOrder } from "./testing/replay-backtest"
import { priceAt } from "./testing/replay-feed"
import { madeUpDays, MINUTE, SECOND } from "./testing/replay-markets"

const ruleOf = (id: string): Rule => {
  const version = STRATEGY_VERSIONS.find((one) => one.id === id)
  if (!version) throw new Error(`There is no ${id} in the catalog.`)
  return version.rule
}
const EVERY_MINUTE = ruleOf("learned-odds@2")
const LONG = 240_000

const quarterDay = madeUpDays({ seed: 1, windows: 24 })

it(
  "finds the price of its own second when it is late, and misses the orders whose price has passed the limit",
  async () => {
    const { backtest, bot } = await runBoth(
      quarterDay,
      EVERY_MINUTE,
      TEN_CONTRACTS,
      { between: "line" },
      SECOND_LATE
    )
    expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
    // A backtest on bars of a minute knows no price after the turn's, so it buys at that one.
    expect(backtest.orders.map(({ filledAt }) => filledAt)).toEqual(
      backtest.orders.map(({ price }) => price)
    )
    const found = backtest.orders.map(({ ticker, ts, book, price }) => {
      const market = quarterDay.traded.find((one) => one.ticker === ticker)
      if (!market) throw new Error(`There is no market ${ticker}.`)
      const isYes = book === "bid"
      const then = priceAt(market, isYes ? "ask" : "bid", ts + SECOND, "line")
      if (then === null || (isYes ? then > price : then < price)) return null
      return then
    })
    expect(bot.orders.map(({ filledAt }) => filledAt)).toEqual(found)
    const isMissed = (one: number | null): boolean => one === null
    expect(bot.orders).toHaveLength(175)
    expect(found.filter(isMissed)).toHaveLength(6)
    // The other five moved the bot's way. An order fills at the better price that is there.
    expect(
      found.filter(
        (one, i) => one !== null && one !== backtest.orders[i]?.price
      )
    ).toHaveLength(5)
  },
  LONG
)

it(
  "lets Kelly stakes follow the edge that its own trades brought in, where the backtest is told not to",
  async () => {
    const { backtest, bot } = await runBoth(
      quarterDay,
      EVERY_MINUTE,
      HALF_KELLY,
      { between: "line" },
      { followsEdge: true }
    )
    expect(bot.orders).toHaveLength(54)
    expect(decisionsOf(bot.orders)).toEqual(decisionsOf(backtest.orders))
    // Nothing is measured before the first trade. After that the tests of the strategy still count
    // as a thousand orders, so 54 orders move a stake by a part of a percent.
    const gaps = bot.orders.map(({ qty }, i) => {
      const tested = backtest.orders[i]?.qty ?? 0
      return Math.abs(qty - tested) / tested
    })
    expect(gaps[0]).toBe(0)
    expect(gaps.filter((gap) => gap > 0)).toHaveLength(50)
    expect(Math.max(...gaps)).toBeLessThan(0.005)
  },
  LONG
)

/** What was bought in each turn, by the bid and by the order after it together. */
const boughtIn = (orders: readonly BuyOrder[]): Map<string, number> => {
  const bought = new Map<string, number>()
  for (const { ticker, ts, book, filledQty } of orders) {
    const turn = `${ticker} ${Math.floor(ts / MINUTE)} ${book}`
    bought.set(turn, (bought.get(turn) ?? 0) + filledQty)
  }
  return bought
}

describe.each([
  { id: "learned-odds@6", turns: 28, bidsFilled: 13 },
  { id: "learned-odds@9", turns: 38, bidsFilled: 15 },
  { id: "learned-odds@12", turns: 31, bidsFilled: 10 },
])("with $id, which bids first", ({ id, turns, bidsFilled }) => {
  it(
    "buys the same in every turn, and part of it at the bid, which a backtest on bars of a minute never fills",
    async () => {
      const { backtest, bot } = await runBoth(
        quarterDay,
        ruleOf(id),
        TEN_CONTRACTS,
        { between: "line" }
      )
      const bought = boughtIn(bot.orders)
      expect(bought).toEqual(boughtIn(backtest.orders))
      expect([...bought.values()]).toEqual(Array(turns).fill(1_000))
      // The backtest sends a bid and then an order for all of it. The bot needs no second one after a bid that filled.
      expect(backtest.orders).toHaveLength(2 * turns)
      expect(bot.orders).toHaveLength(2 * turns - bidsFilled)
    },
    LONG
  )

  it(
    "sends the same orders while a price holds for its whole minute",
    async () => {
      const { backtest, bot } = await runBoth(
        quarterDay,
        ruleOf(id),
        TEN_CONTRACTS
      )
      // A backtest writes the second order down at its own moment, the bot at the turn that it belongs to.
      const tested = backtest.orders.map((order) => ({
        ...order,
        ts: Math.floor(order.ts / MINUTE) * MINUTE,
      }))
      expect(linesOf(bot.orders)).toEqual(linesOf(tested))
      expect(fillsOf(bot.orders)).toEqual(fillsOf(tested))
      expect(bot.end).toBe(backtest.account.end)
    },
    LONG
  )
})

it(
  "buys nothing in the turns whose price runs past its least edge while its bid waits, which a backtest on bars of a minute does not see",
  async () => {
    const { backtest, bot } = await runBoth(
      quarterDay,
      ruleOf("learned-odds@13"),
      TEN_CONTRACTS,
      { between: "line" }
    )
    const tested = boughtIn(backtest.orders)
    const bought = boughtIn(bot.orders)
    expect([...bought.keys()]).toEqual([...tested.keys()])
    expect([...tested.values()]).toEqual(Array(40).fill(1_000))
    const amounts = [...bought.values()]
    expect(amounts.filter((qty) => qty === 0)).toHaveLength(4)
    expect(amounts.filter((qty) => qty === 1_000)).toHaveLength(36)
  },
  LONG
)

describe("a rule that may buy at any moment", () => {
  const ONCE = ruleOf("learned-odds@1")

  it(
    "sends the same orders while a price holds for its whole minute",
    async () => {
      const { backtest, bot } = await runBoth(quarterDay, ONCE, HALF_KELLY)
      expect(bot.orders).toHaveLength(24)
      expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
      expect(bot.end).toBe(backtest.account.end)
    },
    LONG
  )

  it(
    "buys between two full minutes, and so earlier, in 8 of 24 windows when prices and odds move inside a minute",
    async () => {
      const { backtest, bot } = await runBoth(
        quarterDay,
        ONCE,
        TEN_CONTRACTS,
        {
          between: "line",
        },
        { oddsBetween: "line" }
      )
      const [tested, sent] = [backtest.orders, bot.orders].map(linesOf)
      expect(bot.orders).toHaveLength(24)
      expect(missingIn(tested ?? [], sent ?? [])).toBe(8)
      for (const { ticker, ts, lateMs } of bot.orders) {
        const other = backtest.orders.find((one) => one.ticker === ticker)
        expect(ts + lateMs).toBeLessThanOrEqual((other?.ts ?? 0) + 1_000)
      }
    },
    LONG
  )
})

it(
  "puts out a waiting order again seconds after the last one ended, where the backtest sits out a minute or two",
  async () => {
    const { backtest, bot } = await runBoth(
      madeUpDays({ seed: 1, kind: "above" }),
      ruleOf("patient-favorite@1"),
      TEN_CONTRACTS
    )
    expect(backtest.orders).toHaveLength(30)
    expect(bot.orders).toHaveLength(35)
    // The first order of every market is the same.
    const firstOf = (orders: readonly { ticker: string }[]) =>
      orders.filter(
        ({ ticker }, i) =>
          orders.findIndex((one) => one.ticker === ticker) === i
      )
    expect(linesOf(firstOf(bot.orders) as typeof bot.orders)).toEqual(
      linesOf(firstOf(backtest.orders) as typeof backtest.orders)
    )
    // On these markets it buys the same number of times.
    expect(filled(bot.orders)).toHaveLength(24)
    expect(filled(backtest.orders)).toHaveLength(24)
  },
  LONG
)
