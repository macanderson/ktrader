/**
 * How good a result is, and how sure anyone can be of it.
 *
 * Trades made on one day are not independent: the same move of Bitcoin decides
 * many of them. So a New York day counts as one observation, however many trades
 * it holds. And whoever tries many rules will find one that looks good by luck
 * alone, so the bar rises with every rule that was tried.
 */
import type { BacktestStats, BacktestTrade, BacktestVerdict } from "../backtest"
import { errorsFor95 } from "../learning/margins"
import { normCdf, normInv } from "../math/normal"
import { studentInv } from "../math/student"
import { newYorkDay } from "../time"
import { PRICE_ONE } from "../units"

/** Fewer than this say nothing yet, whatever the average. */
export const MIN_TRADES = 100
export const MIN_DAYS = 20
const MIN_DAYS_PER_HALF = 5
/** With fewer losing trades than this, nobody knows how bad a loss can get. */
const MIN_LOSSES = 10

/** Expects the trades in the order they ended. */
export function summarize(trades: readonly BacktestTrade[]): BacktestStats {
  const days = new Map<string, { pnl: number; qty: number }>()
  let qty = 0
  let squares = 0
  let pnl = 0
  let fees = 0
  let paid = 0
  let wins = 0
  let losses = 0
  let worstLoss = 0
  let peak = 0
  let maxDrawdown = 0
  for (const trade of trades) {
    qty += trade.qty
    squares += trade.qty ** 2
    pnl += trade.pnl
    fees += trade.fees
    paid += trade.entryPrice * trade.qty
    if (trade.pnl > 0) wins++
    if (trade.pnl < 0) losses++
    worstLoss = Math.max(worstLoss, -trade.pnl / trade.qty)
    peak = Math.max(peak, pnl)
    maxDrawdown = Math.max(maxDrawdown, peak - pnl)
    const key = newYorkDay(trade.entryTs)
    const day = days.get(key) ?? { pnl: 0, qty: 0 }
    days.set(key, { pnl: day.pnl + trade.pnl, qty: day.qty + trade.qty })
  }
  const perDay = Array.from(days.values())
  const count = perDay.length
  const net = qty > 0 ? pnl / qty : 0
  const avgPaid = qty > 0 ? paid / qty : 0

  const spread = perDay.reduce((sum, d) => sum + (d.pnl - net * d.qty) ** 2, 0)
  // Buying at 97¢ wins 30 times in a row and shows nothing: the one loss that eats it all has not come
  // yet. So the losses that would even out the profit are counted as if they were still ahead, each as
  // bad as a loss can get. For trades held to the result this gives just what a fair price would.
  const loss = losses < MIN_LOSSES ? avgPaid : worstLoss
  const ahead = Math.max(0, pnl) * loss * (squares / qty)
  const error =
    count < 2
      ? Number.POSITIVE_INFINITY
      : Math.sqrt((spread * count) / (count - 1) + ahead) / qty
  return {
    trades: trades.length,
    markets: new Set(trades.map((trade) => trade.ticker)).size,
    days: count,
    net,
    // Nobody can be off by more than a whole contract.
    margin:
      count < 2 ? PRICE_ONE : Math.min(PRICE_ONE, errorsFor95(count) * error),
    t: error > 0 ? net / error : 0,
    winRate: trades.length > 0 ? wins / trades.length : 0,
    avgPaid,
    pnl,
    fees,
    maxDrawdown,
    worstDay: count > 0 ? Math.min(...perDay.map((day) => day.pnl)) : 0,
    bestDay: count > 0 ? Math.max(...perDay.map((day) => day.pnl)) : 0,
  }
}

/** Euler's constant. */
const GAMMA = 0.5772156649

/**
 * The t-value a result needs after `tried` different rules: what the luckiest of
 * that many worthless rules shows on average, plus the usual margin of 1.645.
 */
export function neededT(tried: number, days: number): number {
  const luckiest =
    tried <= 1
      ? 0
      : (1 - GAMMA) * normInv(1 - 1 / tried) +
        GAMMA * normInv(1 - 1 / (tried * Math.E))
  // With few days the same chance takes a larger value.
  const freedom = Math.max(3, days - 1)
  const chance = normCdf(1.645 + luckiest)
  return studentInv(chance, freedom) * Math.sqrt(freedom / (freedom - 2))
}

export function judge(
  all: BacktestStats,
  firstHalf: BacktestStats,
  secondHalf: BacktestStats,
  needed: number
): BacktestVerdict {
  if (
    all.trades < MIN_TRADES ||
    all.days < MIN_DAYS ||
    Math.min(firstHalf.days, secondHalf.days) < MIN_DAYS_PER_HALF
  )
    return "too_few"
  if (all.net <= 0) return "loses"
  // Over half the time, the same edge shows a t-value smaller by the square root of two.
  const neededInHalf = needed / Math.SQRT2
  return all.t >= needed &&
    firstHalf.t >= neededInHalf &&
    secondHalf.t >= neededInHalf
    ? "promising"
    : "could_be_luck"
}
