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
import type { Micros, Price, Qty } from "../units"

/** Fewer than this say nothing yet, whatever the average. */
export const MIN_TRADES = 100
export const MIN_DAYS = 20
const MIN_DAYS_PER_HALF = 5
/** With fewer losing trades than this, nobody knows how bad a loss can get. */
export const MIN_LOSSES = 10

/** The trades of one New York day, added up so that they can be kept and joined with other days. */
export interface DayTally {
  /** As "2026-12-29". */
  day: string
  trades: number
  markets: number
  wins: number
  losses: number
  qty: Qty
  /** The sum of each trade's size squared, and what one contract lost at worst. Both go into the margin. */
  squares: number
  worstLoss: Price
  /** What was paid for the contracts, before fees. */
  paid: Micros
  fees: Micros
  pnl: Micros
}

/** What a trade counts under as one market: its contract, or for a ladder rule its hour. */
const marketOf = ({ market, ticker }: BacktestTrade): string => market ?? ticker

/** Adds the trades up by the New York day they began on, the first day first. */
export function tallyDays(trades: readonly BacktestTrade[]): DayTally[] {
  const days = new Map<string, DayTally & { names: Set<string> }>()
  for (const trade of trades) {
    const day = newYorkDay(trade.entryTs)
    const one = days.get(day) ?? {
      ...{ day, trades: 0, markets: 0, wins: 0, losses: 0, qty: 0 },
      ...{ squares: 0, worstLoss: 0, paid: 0, fees: 0, pnl: 0 },
      names: new Set<string>(),
    }
    one.trades++
    one.names.add(marketOf(trade))
    if (trade.pnl > 0) one.wins++
    if (trade.pnl < 0) one.losses++
    one.qty += trade.qty
    one.squares += trade.qty ** 2
    one.worstLoss = Math.max(one.worstLoss, -trade.pnl / trade.qty)
    one.paid += trade.entryPrice * trade.qty
    one.fees += trade.fees
    one.pnl += trade.pnl
    days.set(day, one)
  }
  return Array.from(days.values(), ({ names, ...day }) => ({
    ...day,
    markets: names.size,
  })).sort((a, b) => (a.day < b.day ? -1 : 1))
}

/** Two tallies of the same days or of others, the first day first. */
export function joinDays(
  a: readonly DayTally[],
  b: readonly DayTally[]
): DayTally[] {
  const days = new Map(a.map((one) => [one.day, one]))
  for (const more of b) {
    const one = days.get(more.day)
    days.set(
      more.day,
      one
        ? {
            day: one.day,
            trades: one.trades + more.trades,
            markets: one.markets + more.markets,
            wins: one.wins + more.wins,
            losses: one.losses + more.losses,
            qty: one.qty + more.qty,
            squares: one.squares + more.squares,
            worstLoss: Math.max(one.worstLoss, more.worstLoss),
            paid: one.paid + more.paid,
            fees: one.fees + more.fees,
            pnl: one.pnl + more.pnl,
          }
        : more
    )
  }
  return Array.from(days.values()).sort((x, y) => (x.day < y.day ? -1 : 1))
}

/** The worst fall of a running total from its highest point so far. */
function deepestFall(steps: readonly { pnl: Micros }[]): Micros {
  let total = 0
  let peak = 0
  let deepest = 0
  for (const { pnl } of steps) {
    total += pnl
    peak = Math.max(peak, total)
    deepest = Math.max(deepest, peak - total)
  }
  return deepest
}

/** Expects the trades in the order they ended. */
export const summarize = (trades: readonly BacktestTrade[]): BacktestStats => ({
  ...summarizeDays(tallyDays(trades)),
  // A market that is traded on both sides of midnight is one market.
  markets: new Set(trades.map(marketOf)).size,
  maxDrawdown: deepestFall(trades),
})

/**
 * What the profit of these days could still vary by, as a square, beyond how the days differ.
 * Buying at 97¢ wins 30 times in a row and shows nothing: the one loss that eats it all has not come
 * yet. So the losses that would even out the profit are counted as if they were still ahead, each as
 * bad as a loss can get. For trades held to the result this gives just what a fair price would.
 */
export function lossesAhead(days: readonly DayTally[]): number {
  const sum = (of: (day: DayTally) => number): number =>
    days.reduce((total, day) => total + of(day), 0)
  const qty = sum((day) => day.qty)
  const loss =
    sum((day) => day.losses) < MIN_LOSSES
      ? qty > 0
        ? sum((day) => day.paid) / qty
        : 0
      : Math.max(...days.map((day) => day.worstLoss))
  return (
    Math.max(
      0,
      sum((day) => day.pnl)
    ) *
    loss *
    (sum((day) => day.squares) / qty)
  )
}

/** The same from the days alone, the first day first. A fall within a day does not show. */
export function summarizeDays(days: readonly DayTally[]): BacktestStats {
  const sum = (of: (day: DayTally) => number): number =>
    days.reduce((total, day) => total + of(day), 0)
  const qty = sum((day) => day.qty)
  const pnl = sum((day) => day.pnl)
  const trades = sum((day) => day.trades)
  const count = days.length
  const net = qty > 0 ? pnl / qty : 0
  const avgPaid = qty > 0 ? sum((day) => day.paid) / qty : 0

  const spread = sum((day) => (day.pnl - net * day.qty) ** 2)
  const ahead = lossesAhead(days)
  const error =
    count < 2
      ? Number.POSITIVE_INFINITY
      : Math.sqrt((spread * count) / (count - 1) + ahead) / qty
  return {
    trades,
    markets: sum((day) => day.markets),
    days: count,
    net,
    // Nobody can be off by more than a whole contract.
    margin:
      count < 2 ? PRICE_ONE : Math.min(PRICE_ONE, errorsFor95(count) * error),
    t: error > 0 ? net / error : 0,
    winRate: trades > 0 ? sum((day) => day.wins) / trades : 0,
    avgPaid,
    pnl,
    fees: sum((day) => day.fees),
    maxDrawdown: deepestFall(days),
    worstDay: count > 0 ? Math.min(...days.map((day) => day.pnl)) : 0,
    bestDay: count > 0 ? Math.max(...days.map((day) => day.pnl)) : 0,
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
