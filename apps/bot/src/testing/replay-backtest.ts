/**
 * The orders of a backtest. `runBacktest` only tells its trades, and there every buy of
 * a window is part of one trade. So this runs the same account over the same markets
 * and writes down each order as it goes out. That it is the same run is proven by its
 * result, which has to be the one of `runBacktest` to the last micro-dollar.
 */
import type {
  AccountResult,
  AccountSettings,
  BacktestResult,
  MarketBars,
  Rule,
} from "@ktrader/core"
import { BOT_REACTION, PRICE_ONE } from "@ktrader/core"
import { learnFrom, trustOn } from "@ktrader/core/learning/trust"
import type { Night } from "@ktrader/core/learning/trust"
import { STANDARD_FEES } from "@ktrader/core/risk/account"
import { runAccount } from "@ktrader/core/sim/account"
import { marketsFor, runBacktest } from "@ktrader/core/sim/backtest"
import { startReplay } from "@ktrader/core/sim/replay"
import { FINE_TAILS, WHOLE_CENTS } from "@ktrader/core/ticks"

import type { Days } from "./replay-markets"

/** One order to get in, from either side. */
export interface SentOrder {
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

export function ordersOfBacktest(
  { all, traded }: Days,
  rule: Rule,
  settings: AccountSettings
): BacktestOrders {
  const from = traded[0]?.openTs ?? 0
  const to = traded.at(-1)?.closeTs ?? 0
  const result = runBacktest({
    rule,
    reaction: BOT_REACTION,
    // The days before the traded one only teach. Markets that close after this are the ones that count.
    dataset: { id: "made-up", version: "1", lockedFrom: from },
    markets: all,
    locked: true,
    tried: 1,
    account: settings,
  })
  const { nights } = learnFrom(null, marketsFor(rule, all))
  const orders: BuyOrder[] = []
  const account = runAccount({
    rule,
    markets: marketsFor(rule, traded),
    from,
    to,
    settings,
    fees: STANDARD_FEES,
    seed: 1,
    start(market: MarketBars, { sizeOf, fit }) {
      const steps = startReplay(market, {
        rule,
        delayMs: BOT_REACTION.delayMs,
        fees: STANDARD_FEES,
        bands: market.kind === "updown" ? FINE_TAILS : WHOLE_CENTS,
        trust: trustOn(nights, market.openTs),
        isQuiet: () => false,
        sizeOf,
        fit(order, ts, held, entries, hasArrived) {
          const qty = fit(order, ts, held, entries, hasArrived)
          // The account is asked once more when an order finds a worse price. It is still one order.
          if (qty > 0 && !hasArrived)
            orders.push({
              ticker: market.ticker,
              ts,
              book: order.book,
              price: order.price,
              qty,
              isSale: false,
              filledQty: 0,
              filledAt: null,
              fee: 0,
            })
          return qty
        },
      })
      return {
        ...steps,
        step() {
          const before = steps.position()
          const isResult = (steps.nextTs() ?? 0) >= market.closeTs
          steps.step()
          const after = steps.position()
          const change = after.qty - before.qty
          if (change === 0 || isResult) return
          const qty = Math.abs(change)
          // A buy of the other side ends pairs of YES and NO, and each pair pays a dollar at once.
          const pairs =
            before.qty * change < 0 ? Math.min(Math.abs(before.qty), qty) : 0
          const got =
            after.realized - after.cost - (before.realized - before.cost)
          const paid = (pairs * PRICE_ONE - got) / qty
          // A market has one order out at a time, so the fill is of its last one.
          const order = orders.findLast((one) => one.ticker === market.ticker)
          if (!order) return
          order.filledQty += qty
          // A rule that buys in turns never sells. Any other one holds one side, and what makes that less is a sale.
          order.isSale = rule.every === undefined && before.qty * change < 0
          order.filledAt = change > 0 ? paid : PRICE_ONE - paid
          order.fee += after.fees - before.fees
        },
      }
    },
  })
  return { orders, nights, result, account }
}
