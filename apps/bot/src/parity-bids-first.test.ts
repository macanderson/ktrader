/**
 * The rules that bid first and buy what is left at the ask: a backtest on bars of a minute never
 * fills a bid, and the bot's can. What else differs on purpose: `parity-differences.test.ts`.
 */
import type { Rule } from "@ktrader/core"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import {
  fillsOf,
  linesOf,
  runBoth,
  TEN_CONTRACTS,
} from "./testing/replay-compare"
import type { BuyOrder } from "./testing/replay-backtest"
import { madeUpDays, MINUTE } from "./testing/replay-markets"

const ruleOf = (id: string): Rule => {
  const version = STRATEGY_VERSIONS.find((one) => one.id === id)
  if (!version) throw new Error(`There is no ${id} in the catalog.`)
  return version.rule
}
const LONG = 240_000

const quarterDay = madeUpDays({ seed: 1, windows: 24 })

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
    expect([...tested.values()]).toEqual(Array(9).fill(1_000))
    const amounts = [...bought.values()]
    expect(amounts.filter((qty) => qty === 0)).toHaveLength(2)
    expect(amounts.filter((qty) => qty === 1_000)).toHaveLength(7)
  },
  LONG
)
