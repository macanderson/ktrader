/**
 * The bot and the backtest are two programs. The owner reads the numbers of one and
 * trades with the other, so they have to send the same orders when they see the same
 * prices: the same market, minute, side, price, and size.
 *
 * Where they differ on purpose, a test here says by how much. Both get the same odds
 * here: `parity-odds.test.ts` compares those, and says what no test here proves.
 */
import { DOLLAR } from "@ktrader/core"
import { followsChanges } from "@ktrader/core/rule"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import {
  accountWith,
  fillsOf,
  HALF_KELLY,
  linesOf,
  runBoth,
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
 * Rules that decide once a turn and buy at once. `parity-differences.test.ts` has those
 * that may buy at any moment, and `parity-bids-first.test.ts` those that wait at the bid first.
 */
// `above-98.test.ts` holds the one that buys above 98¢: on these days nothing costs that much.
// `parity-ladder.test.ts` holds the one that trades whole hours. A rule that follows every change has
// no backtest to agree with: the history has one price a minute (`barsProblem` in `sim/backtest.ts`).
const inTurns = STRATEGY_VERSIONS.filter(
  ({ rule: { every, order, filters, ...rule } }) =>
    every !== undefined &&
    !followsChanges(rule) &&
    order.kind === "take" &&
    order.bidFirst === undefined &&
    filters.price.min <= 80
)
const quarterDay = madeUpDays({ seed: 1, windows: 24 })

const LONG = 240_000

describe("at the pace of the real bot, while prices move inside a minute", () => {
  it.each(inTurns)(
    "$id sends the same orders and ends with the same money",
    async ({ rule }) => {
      const { backtest, bot } = await runBoth(quarterDay, rule, HALF_KELLY, {
        between: "line",
      })
      expect(bot.orders.length).toBeGreaterThan(5)
      expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
      expect(fillsOf(bot.orders)).toEqual(fillsOf(backtest.orders))
      expect(bot.end).toBe(backtest.account.end)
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
    "sends the same orders with %s",
    async (_name, settings) => {
      const { backtest, bot } = await runBoth(
        quarterDay,
        EVERY_MINUTE,
        settings,
        { between: "line" }
      )
      expect(bot.orders.length).toBeGreaterThan(5)
      expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
      expect(fillsOf(bot.orders)).toEqual(fillsOf(backtest.orders))
      expect(bot.end).toBe(backtest.account.end)
    },
    LONG
  )
})

it.each([
  ["ten contracts", TEN_CONTRACTS, 716],
  ["half Kelly", HALF_KELLY, 222],
])(
  "sends the same orders over a whole day of 96 windows with %s",
  async (_name, settings, orders) => {
    const { backtest, bot } = await runBoth(
      madeUpDays({ seed: 1 }),
      EVERY_MINUTE,
      settings,
      { between: "line" }
    )
    expect(bot.orders).toHaveLength(orders)
    expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
    expect(fillsOf(bot.orders)).toEqual(fillsOf(backtest.orders))
    expect(bot.end).toBe(backtest.account.end)
  },
  LONG
)
