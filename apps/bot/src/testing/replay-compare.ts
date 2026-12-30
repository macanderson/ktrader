/** Runs one rule both ways over the same days, and holds the orders next to each other. */
import type { AccountSettings, BotMoney, Rule } from "@ktrader/core"
import { DEFAULT_EDGE, DOLLAR } from "@ktrader/core"

import { ordersOfBacktest } from "./replay-backtest"
import type { BacktestOrders, BuyOrder, SentOrder } from "./replay-backtest"
import { runBot } from "./replay-bot"
import type { BotResult, BotRun } from "./replay-bot"
import { feedOf } from "./replay-feed"
import type { FeedOptions } from "./replay-feed"
import { MINUTE } from "./replay-markets"
import type { Days } from "./replay-markets"

/** An account with $1,000 and no smallest and no largest trade. Its stakes do not follow the measured edge, as with `runBot`. */
export const accountWith = (
  sizing: BotMoney["sizing"],
  start = 1_000
): AccountSettings => ({
  start: start * DOLLAR,
  money: {
    sizing,
    minTrade: 0,
    maxTrade: null,
    edge: { ...DEFAULT_EDGE, follows: false },
  },
  mostContracts: null,
})

export const TEN_CONTRACTS = accountWith({ kind: "contracts", contracts: 10 })
export const HALF_KELLY = accountWith({ kind: "kelly", fraction: 0.5 })

/**
 * A slower bot: it looks 760 ms after the turn, and its order takes 250 ms. So it finds the
 * price of the second after the turn, where a backtest and the bot at its own pace find the turn's.
 */
export const SECOND_LATE = { phaseMs: 760, everyMs: 1_000 } as const

export interface Both {
  backtest: BacktestOrders
  bot: BotResult
}

export async function runBoth(
  days: Days,
  rule: Rule,
  settings: AccountSettings,
  feed: FeedOptions = {},
  pace: Partial<BotRun> = {}
): Promise<Both> {
  const backtest = ordersOfBacktest(days, rule, settings)
  const bot = await runBot({
    arrivals: feedOf(days.traded, feed),
    markets: days.traded,
    nights: backtest.nights,
    rule,
    settings,
    limits: { maxOrderContracts: settings.mostContracts },
    ...pace,
  })
  return { backtest, bot }
}

/** An order as one line: market, minutes since midnight, side, price, and contracts. */
export const lineOf = ({ ticker, ts, book, price, qty }: SentOrder): string =>
  `${ticker} ${(ts / MINUTE) % 1_440} ${book === "bid" ? "yes" : "no"} ${price / 100}¢ ${qty / 100}`

export const linesOf = (orders: readonly SentOrder[]): string[] =>
  orders.map(lineOf)

/** What each order got: contracts, average price, and fee. */
export const fillsOf = (
  orders: readonly BuyOrder[]
): [number, number | null, number][] =>
  orders.map(({ filledQty, filledAt, fee }) => [filledQty, filledAt, fee])

/** The orders that got something. */
export const filled = <T extends BuyOrder>(orders: readonly T[]): T[] =>
  orders.filter(({ filledQty }) => filledQty > 0)

/** The same without the contracts. */
export const decisionsOf = (orders: readonly SentOrder[]): string[] =>
  orders.map((order) => lineOf({ ...order, qty: 0 }))

/** How many of `orders` are not among `others`. */
export function missingIn(
  orders: readonly string[],
  others: readonly string[]
): number {
  const there = new Set(others)
  return orders.filter((order) => !there.has(order)).length
}
