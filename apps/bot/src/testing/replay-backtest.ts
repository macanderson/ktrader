/**
 * The orders of a backtest, of one rule or of several in one account. A backtest only
 * tells its trades, and there every buy of a window is part of one trade. So this runs
 * the same account over the same markets and writes down each order as it goes out. That
 * it is the same run is proven by its result: the tests hold it to the one of
 * `runBacktest` or `runSetBacktest`.
 */
import type {
  AccountResult,
  AccountSettings,
  BacktestResult,
  Rule,
} from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import type { SetAccountResult } from "@ktrader/core/account"
import { learnFrom, trustOn } from "@ktrader/core/learning/trust"
import type { Night } from "@ktrader/core/learning/trust"
import type { PlanMarket } from "@ktrader/core/plan-legs"
import { STANDARD_FEES } from "@ktrader/core/risk/account"
import { runAccount, runSetAccount } from "@ktrader/core/sim/account"
import type { AccountPart } from "@ktrader/core/sim/account"
import {
  marketsFor,
  runBacktest,
  runSetBacktest,
} from "@ktrader/core/sim/backtest"
import { contractsOf } from "@ktrader/core/sim/ladder-hour"
import { startMarket } from "@ktrader/core/sim/replay"
import type { ReplaySettings } from "@ktrader/core/sim/replay"
import { FINE_TAILS, WHOLE_CENTS } from "@ktrader/core/ticks"

import type { Days } from "./replay-markets"

/** One order to get in, from either side. */
export interface SentOrder {
  /** The strategy of a set that sent it. */
  leg?: string
  ticker: string
  /** The full minute it was decided for, or the moment itself for a backtest. A bot tells it by its own clock. */
  ts: number
  book: "bid" | "ask"
  /** Its limit, as a YES price. */
  price: number
  qty: number
}

/** One order that left, with what became of it. */
export interface BuyOrder extends SentOrder {
  /** Whether it sold what was held. */
  isSale: boolean
  filledQty: number
  /** The average price of what filled, as a YES price. Null when nothing did. */
  filledAt: number | null
  fee: number
}

export interface BacktestOrders {
  orders: BuyOrder[]
  nights: Night[]
  result: BacktestResult
  account: AccountResult
}

/** One strategy of a set, with the days of the series that it trades. */
export interface SetPart extends Pick<PlanMarket, "share" | "grows"> {
  /** The name of its leg. */
  id: string
  rule: Rule
  days: Days
}

export interface SetBacktestOrders {
  orders: BuyOrder[]
  /** Of each strategy, in the order of the set. */
  nights: Night[][]
  result: ReturnType<typeof runSetBacktest>
  account: SetAccountResult
}

/** The days before the traded ones only teach. Markets that close after `lockedFrom` are the ones that count. */
const testOf = ({ all, traded }: Days) => ({
  dataset: {
    id: "made-up",
    version: "1",
    lockedFrom: traded[0]?.openTs ?? 0,
  },
  markets: all,
})

/** How the account replays the markets of a rule. Each order goes into `orders` as it leaves, with what it gets. */
const writtenDown =
  (
    rule: Rule,
    nights: readonly Night[],
    orders: BuyOrder[],
    { leg, gone }: { leg?: string; gone?: ReplaySettings["gone"] } = {}
  ): AccountPart["start"] =>
  (market, { sizeOf, fit }) => {
    const sent = new Map<string, BuyOrder>()
    let taken = 0
    const steps = startMarket(market, {
      rule,
      delayMs: BOT_REACTION.delayMs,
      fees: STANDARD_FEES,
      bands: market.kind === "updown" ? FINE_TAILS : WHOLE_CENTS,
      trust: trustOn(nights, market.openTs),
      isQuiet: () => false,
      ...{ sizeOf, gone },
      fit(order, ts, held, entries, hasArrived) {
        const qty = fit(order, ts, held, entries, hasArrived)
        if (qty === 0) return qty
        const one: BuyOrder = {
          ...(leg !== undefined && { leg }),
          ticker: order.ticker,
          ts,
          book: order.book,
          price: order.price,
          qty,
          isSale: rule.every !== undefined && order.reduceOnly,
          filledQty: 0,
          filledAt: null,
          fee: 0,
        }
        orders.push(one)
        sent.set(order.clientId, one)
        return qty
      },
    })
    return {
      ...steps,
      step() {
        const before = steps.positions()
        steps.step()
        // An order of a backtest fills in one piece.
        for (const fill of steps.fills().slice(taken)) {
          const { clientId, ticker, book, price, qty, fee } = fill
          taken++
          const order = sent.get(clientId)
          if (!order) continue
          const held = before.find((one) => one.ticker === ticker)?.qty ?? 0
          // Any rule without turns holds one side, and what makes that less is a sale. A rule that buys in turns sells at a stop line only: `fit` marked that order.
          const isLess = book === "bid" ? held < 0 : held > 0
          if (rule.every === undefined) order.isSale = isLess
          order.filledQty = qty
          order.filledAt = price
          order.fee = fee
        }
      },
    }
  }

/** @param gone Whether orders miss a price that the next bar no longer shows. For `orders` and `account` only: `result` never takes that case. */
export function ordersOfBacktest(
  days: Days,
  rule: Rule,
  settings: AccountSettings,
  gone?: ReplaySettings["gone"]
): BacktestOrders {
  const { all, traded } = days
  const result = runBacktest({
    ...testOf(days),
    rule,
    reaction: BOT_REACTION,
    locked: true,
    tried: 1,
    account: settings,
  })
  const { nights } = learnFrom(null, contractsOf(marketsFor(rule, all)))
  const orders: BuyOrder[] = []
  const account = runAccount({
    rule,
    markets: marketsFor(rule, traded),
    from: traded[0]?.openTs ?? 0,
    to: traded.at(-1)?.closeTs ?? 0,
    settings,
    fees: STANDARD_FEES,
    seed: 1,
    start: writtenDown(rule, nights, orders, { gone }),
  })
  return { orders, nights, result, account }
}

export function ordersOfSetBacktest(
  parts: readonly SetPart[],
  settings: AccountSettings
): SetBacktestOrders {
  const result = runSetBacktest({
    parts: parts.map(({ days, ...part }) => ({ ...part, ...testOf(days) })),
    reaction: BOT_REACTION,
    locked: true,
    account: settings,
  })
  const nights = parts.map(
    ({ rule, days }) =>
      learnFrom(null, contractsOf(marketsFor(rule, days.all))).nights
  )
  const orders: BuyOrder[] = []
  const account = runSetAccount({
    parts: parts.map(({ id, rule, days, share, grows }, i) => ({
      rule,
      share,
      ...(grows && { grows }),
      markets: marketsFor(rule, days.traded),
      fees: STANDARD_FEES,
      start: writtenDown(rule, nights[i] ?? [], orders, { leg: id }),
    })),
    from: result.from,
    to: result.to,
    settings,
    seed: 1,
  })
  return { orders, nights, result, account }
}
