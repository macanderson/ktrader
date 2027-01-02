/**
 * The real trader against the backtest where the account is small, where a rule sells
 * before the end, and where a person takes money out. Same orders to the hundredth of
 * a contract, same money to the last unit of the books. Made-up markets only.
 *
 * `parity.test.ts` has the everyday cases, `parity-differences.test.ts` what differs.
 */
import { DEFAULT_EDGE, DOLLAR } from "@ktrader/core"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { expect, it } from "vitest"

import { ordersOfBacktest } from "./testing/replay-backtest"
import type { BuyOrder } from "./testing/replay-backtest"
import {
  accountWith,
  fillsOf,
  linesOf,
  runBoth,
} from "./testing/replay-compare"
import { madeUpDays, SECOND } from "./testing/replay-markets"

const LONG = 900_000
const quarterDay = madeUpDays({ seed: 1, windows: 24 })

const ruleOf = (id: string) => {
  const version = STRATEGY_VERSIONS.find((one) => one.id === id)
  if (!version) throw new Error(`No version ${id}.`)
  return version.rule
}
const EVERY_MINUTE = ruleOf("learned-odds@2")
const halfKelly = (start: number) =>
  accountWith({ kind: "kelly", fraction: 0.5 }, start)

const expectSame = (
  bot: readonly BuyOrder[],
  backtest: readonly BuyOrder[]
): void => {
  expect(linesOf(bot)).toEqual(linesOf(backtest))
  expect(fillsOf(bot)).toEqual(fillsOf(backtest))
  expect(bot.map(({ isSale }) => isSale)).toEqual(
    backtest.map(({ isSale }) => isSale)
  )
}

/*
 * The first order by hand. DOWN costs 42 cents and 0.07 x 0.42 x 0.58 = 1.7052 cents of fee, so 43.7052.
 * Our odds of DOWN are 57.7%. Kelly: (57.7 - 43.7052) / (100 - 43.7052) = 24.86% of the account, half of it 12.43%.
 * That buys 0.1243 / 0.437052 = 0.284 contracts for each dollar, and hundredths are rounded down.
 * The fee is rounded up to a hundredth of a cent: 0.28 x 1.7052 = 0.48 cents, 2.84 x 1.7052 = 4.85 cents.
 */
it.each([
  { start: 1, qty: 28, fee: 4_800 },
  { start: 10, qty: 284, fee: 48_500 },
])(
  "sends the same parts of a contract from a start of $start dollars",
  async ({ start, qty, fee }) => {
    const { backtest, bot } = await runBoth(
      quarterDay,
      EVERY_MINUTE,
      halfKelly(start),
      { between: "line" }
    )
    expect(bot.orders[0]).toMatchObject({ book: "ask", price: 5_800, qty, fee })
    expectSame(bot.orders, backtest.orders)
    expect(bot.end).toBe(backtest.account.end)
  },
  LONG
)

/*
 * As a new bot is set: the stakes follow the edge that the trades bring in. The odds of these days
 * are right about as often as they say, so the edge would never fall far. The prior of five orders
 * lets a few lost windows lower the stakes.
 */
it(
  "sends the same orders while the stakes of both follow the measured edge",
  async () => {
    const settings = halfKelly(100)
    const { backtest, bot } = await runBoth(
      quarterDay,
      EVERY_MINUTE,
      {
        ...settings,
        money: {
          ...settings.money,
          edge: { ...DEFAULT_EDGE, follows: true, priorOrders: 5 },
        },
      },
      { between: "line" }
    )
    // The edge moved the stakes, or the two could not differ in it.
    expect(backtest.account.edge?.lowest).toBeLessThan(0.9)
    expectSame(bot.orders, backtest.orders)
    expect(bot.end).toBe(backtest.account.end)
  },
  LONG
)

it(
  "sells the same before the end while a price holds for its whole minute",
  async () => {
    const plain = ruleOf("learned-odds@1")
    const { backtest, bot } = await runBoth(
      quarterDay,
      {
        ...plain,
        filters: { ...plain.filters, price: { min: 20, max: 80 } },
        exit: { ...plain.exit, stop: 6 },
      },
      halfKelly(100)
    )
    // It buys 28.40 DOWN at 42 cents. Two minutes later UP costs 65, so DOWN sells for 35, which is 7 cents down.
    // The fee of the sale: 28.40 x 7 x 0.35 x 0.65 = 45.227 cents, rounded up to 45.23.
    expect(bot.orders[1]).toMatchObject({
      isSale: true,
      qty: 2_840,
      filledQty: 2_840,
      filledAt: 6_500,
      fee: 452_300,
    })
    expect(bot.orders.filter(({ isSale }) => isSale)).toHaveLength(20)
    expectSame(bot.orders, backtest.orders)
    expect(bot.end).toBe(backtest.account.end)
  },
  LONG
)

it(
  "names a sale that waits at the target a sale, although it goes without `reduceOnly`",
  async () => {
    const plain = ruleOf("learned-odds@1")
    const { backtest, bot } = await runBoth(
      quarterDay,
      {
        ...plain,
        exit: { ...plain.exit, target: 6, targetStyle: "wait" },
      },
      halfKelly(100)
    )
    const sales = (orders: readonly BuyOrder[]) =>
      orders.filter(({ isSale, filledQty }) => isSale && filledQty > 0)
    expect(sales(backtest.orders).length).toBeGreaterThan(0)
    expect(sales(bot.orders)).toHaveLength(sales(backtest.orders).length)
  },
  LONG
)

it(
  "goes on like a backtest of what is left after a person takes 60 dollars out",
  async () => {
    const { all, traded } = quarterDay
    const [before, after] = [traded.slice(0, 12), traded.slice(12)]
    const [last, next] = [before.at(-1), after[0]]
    if (!last || !next) throw new Error("The day has too few markets.")
    const settings = halfKelly(100)
    const taken = 60 * DOLLAR
    const first = ordersOfBacktest(
      {
        all: all.filter(({ closeTs }) => closeTs <= last.closeTs),
        traded: before,
      },
      EVERY_MINUTE,
      settings
    )
    const second = ordersOfBacktest({ all, traded: after }, EVERY_MINUTE, {
      ...settings,
      start: first.account.end - taken,
    })
    const { bot } = await runBoth(
      quarterDay,
      EVERY_MINUTE,
      settings,
      { between: "line" },
      { withdrawal: { at: next.openTs + 20 * SECOND, amount: taken } }
    )
    expect(second.orders.length).toBeGreaterThan(0)
    expectSame(bot.orders, [...first.orders, ...second.orders])
    expect(bot.end).toBe(second.account.end)
  },
  LONG
)
