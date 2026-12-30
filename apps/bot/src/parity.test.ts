/**
 * The bot and the backtest are two programs. The owner reads the numbers of one and
 * trades with the other, so they have to send the same orders when they see the same
 * prices: the same market, minute, side, price, and size.
 *
 * Where they differ on purpose, a test here says by how much. Both get the same odds
 * here: `parity-odds.test.ts` compares those, and says what no test here proves.
 */
import { DOLLAR } from "@ktrader/core"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import {
  accountWith,
  fillsOf,
  HALF_KELLY,
  linesOf,
  runBoth,
  SAME_SECOND,
  TEN_CONTRACTS,
} from "./testing/replay-compare"
import { madeUpDays } from "./testing/replay-markets"

const versionOf = (id: string) => {
  const version = STRATEGY_VERSIONS.find((one) => one.id === id)
  if (!version) throw new Error(`There is no ${id} in the catalog.`)
  return version
}
const EVERY_MINUTE = versionOf("learned-odds@2").rule

/**
 * Rules that decide once a turn and buy at once. `parity-differences.test.ts` has the
 * others: those that may buy at any moment, and those that wait at the bid first.
 */
const inTurns = STRATEGY_VERSIONS.filter(
  ({ rule: { every, order } }) =>
    every !== undefined && order.kind === "take" && order.bidFirst === undefined
)
const quarterDay = madeUpDays({ seed: 1, windows: 24 })

const LONG = 240_000

describe("when both fill in the same second", () => {
  it.each(inTurns)(
    "$id sends the same orders and ends with the same money",
    async ({ rule }) => {
      const { backtest, bot } = await runBoth(
        quarterDay,
        rule,
        HALF_KELLY,
        { between: "line" },
        SAME_SECOND
      )
      // From the first order that misses on, the two have other money: see parity-differences.test.ts.
      const missed = bot.orders.findIndex(({ filledQty }) => filledQty === 0)
      const same = missed < 0 ? bot.orders.length : missed
      expect(same).toBeGreaterThan(5)
      expect(linesOf(bot.orders.slice(0, same))).toEqual(
        linesOf(backtest.orders.slice(0, same))
      )
      expect(fillsOf(bot.orders.slice(0, same))).toEqual(
        fillsOf(backtest.orders.slice(0, same))
      )
      // And these are the numbers that a backtest shows.
      expect(backtest.result.account?.end).toBe(backtest.account.end)
    },
    LONG
  )

  it.each([
    ["ten contracts", TEN_CONTRACTS],
    ["2% of the account", accountWith({ kind: "percent", percent: 2 })],
    ["$25 an order", accountWith({ kind: "dollars", dollars: 25 * DOLLAR })],
    ["half Kelly, 30 contracts at most", { ...HALF_KELLY, mostContracts: 30 }],
    [
      "more than the cash pays for",
      accountWith({ kind: "contracts", contracts: 40 }, 100),
    ],
  ])(
    "sends the same orders with %s, until one misses",
    async (_name, settings) => {
      const { backtest, bot } = await runBoth(
        quarterDay,
        EVERY_MINUTE,
        settings,
        { between: "line" },
        SAME_SECOND
      )
      // From the first order that misses on, the two have other money: see parity-differences.test.ts.
      const missed = bot.orders.findIndex(({ filledQty }) => filledQty === 0)
      const same = missed < 0 ? bot.orders.length : missed
      expect(same).toBeGreaterThan(5)
      expect(linesOf(bot.orders.slice(0, same))).toEqual(
        linesOf(backtest.orders.slice(0, same))
      )
      expect(fillsOf(bot.orders.slice(0, same))).toEqual(
        fillsOf(backtest.orders.slice(0, same))
      )
    },
    LONG
  )
})
