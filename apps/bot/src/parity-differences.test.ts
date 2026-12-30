/**
 * Where the bot and the backtest differ on purpose, at the pace of the real bot: it
 * looks four times a second, and an order needs a quarter of a second. The backtest
 * gives every order the price of one second after its decision. Each test pins the size
 * of one difference on made-up markets, so that a change of it is noticed.
 */
import type { Rule } from "@ktrader/core"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import {
  decisionsOf,
  HALF_KELLY,
  linesOf,
  missingIn,
  runBoth,
  SAME_SECOND,
  TEN_CONTRACTS,
} from "./testing/replay-compare"
import { madeUpDays } from "./testing/replay-markets"

const ruleOf = (id: string): Rule => {
  const version = STRATEGY_VERSIONS.find((one) => one.id === id)
  if (!version) throw new Error(`There is no ${id} in the catalog.`)
  return version.rule
}
const EVERY_MINUTE = ruleOf("learned-odds@2")
const LONG = 240_000
const DOLLARS = 1e6

describe("a day of 96 windows, bought every minute", () => {
  const day = madeUpDays({ seed: 1 })

  it(
    "sends the same 716 orders, and pays $1.11 less because it is there sooner",
    async () => {
      const { backtest, bot } = await runBoth(
        day,
        EVERY_MINUTE,
        TEN_CONTRACTS,
        { between: "line" }
      )
      expect(bot.orders).toHaveLength(716)
      expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
      const other = bot.orders.filter(
        ({ filledAt }, i) => filledAt !== backtest.fills[i]?.price
      )
      expect(other).toHaveLength(42)
      // The price moves a sixtieth of its way in a second, so it is never far off.
      expect((bot.end - backtest.account.end) / DOLLARS).toBeCloseTo(1.1068, 4)
    },
    LONG
  )

  it(
    "decides the same with stakes that follow the money, and sizes them within half a percent",
    async () => {
      const { backtest, bot } = await runBoth(day, EVERY_MINUTE, HALF_KELLY, {
        between: "line",
      })
      expect(bot.orders).toHaveLength(222)
      expect(decisionsOf(bot.orders)).toEqual(decisionsOf(backtest.orders))
      // Another price paid is another amount of money, and that is another size later on.
      const off = bot.orders.map(({ qty }, i) =>
        Math.abs(qty - (backtest.orders[i]?.qty ?? 0))
      )
      const all = bot.orders.reduce((sum, { qty }) => sum + qty, 0)
      expect(off.reduce((sum, qty) => sum + qty, 0) / all).toBeLessThan(0.005)
      expect(bot.end / backtest.account.end).toBeCloseTo(1, 2)
    },
    LONG
  )
})

it(
  "misses an order whose price has moved past its limit, where the backtest buys at the worse price",
  async () => {
    const { backtest, bot } = await runBoth(
      madeUpDays({ seed: 1, windows: 24 }),
      EVERY_MINUTE,
      TEN_CONTRACTS,
      { between: "line" },
      SAME_SECOND
    )
    expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
    expect(bot.orders).toHaveLength(175)
    expect(backtest.fills).toHaveLength(175)
    const worse = bot.orders.map(({ book, price }, i) => {
      const paid = backtest.fills[i]?.price ?? price
      return book === "bid" ? paid > price : paid < price
    })
    expect(worse.filter(Boolean)).toHaveLength(6)
    // It misses exactly those, and gets every other one at the price of the backtest.
    expect(bot.orders.map(({ filledQty }) => filledQty === 0)).toEqual(worse)
  },
  LONG
)

it(
  "lets Kelly stakes follow the edge that its own trades brought in, which a backtest does not know",
  async () => {
    const { backtest, bot } = await runBoth(
      madeUpDays({ seed: 1, windows: 24 }),
      EVERY_MINUTE,
      HALF_KELLY,
      { between: "line" },
      { ...SAME_SECOND, followsEdge: true }
    )
    expect(decisionsOf(bot.orders)).toEqual(decisionsOf(backtest.orders))
    // The tests count as a thousand orders, so a good quarter of a day moves two sizes by one contract.
    expect(bot.orders).toHaveLength(54)
    expect(missingIn(linesOf(backtest.orders), linesOf(bot.orders))).toBe(2)
    expect((bot.end - backtest.account.end) / DOLLARS).toBeCloseTo(-0.0197, 4)
  },
  LONG
)

// A backtest looks once a minute, so it never sees the end of a bid that waits five
// seconds, and it does not count one that short as filled. Once it does, this test has
// to say what is left of the difference. What the bid leaves is bought with the order
// that the turn decided at its start, so every turn buys here.
it.each([
  ["learned-odds@6", 28, 28],
  ["learned-odds@9", 38, 38],
])(
  "buys with %s, which bids first, where a backtest on bars of a minute buys nothing",
  async (id, turns, buys) => {
    const { backtest, bot } = await runBoth(
      madeUpDays({ seed: 1, windows: 24 }),
      ruleOf(id),
      TEN_CONTRACTS,
      { between: "line" }
    )
    expect(backtest.fills).toHaveLength(0)
    expect(new Set(bot.orders.map(({ ticker, ts }) => ticker + ts)).size).toBe(
      turns
    )
    expect(bot.orders.filter(({ filledQty }) => filledQty > 0)).toHaveLength(
      buys
    )
  },
  LONG
)

describe("a rule that may buy at any moment", () => {
  const quarterDay = madeUpDays({ seed: 1, windows: 24 })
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
    expect(bot.orders.filter(({ filledQty }) => filledQty > 0)).toHaveLength(24)
    expect(backtest.fills).toHaveLength(24)
  },
  LONG
)
