/**
 * What a strategy made on one contract in the last 7, 28, and 90 days, each with its
 * margin. The same numbers for a test and for a bot's own purchases, so that the two
 * stand side by side on the Strategies page. `propose.ts` goes by them.
 *
 * A window ends with the New York day of `through` and holds that many calendar days.
 * A window that reaches further back than the days at hand holds the days that there
 * are: `stats.days` says how many of them had a trade.
 */
import type { BacktestStats } from "../backtest"
import { type DayTally, summarizeDays } from "../sim/stats"
import { newYorkDay } from "../time"

export const RECENT_DAYS = [7, 28, 90] as const
export type RecentDays = (typeof RECENT_DAYS)[number]

export interface RecentEdge {
  /** How many calendar days the window holds. */
  days: RecentDays
  stats: BacktestStats
}

const DAY = 86_400_000

/**
 * @param days The days with a trade, as `tallyDays` makes them.
 * @param through The moment up to which those days are counted.
 */
export const recentEdges = (
  days: readonly DayTally[],
  through: number
): RecentEdge[] =>
  RECENT_DAYS.map((count) => {
    const before = newYorkDay(through - count * DAY)
    return {
      days: count,
      stats: summarizeDays(days.filter(({ day }) => day > before)),
    }
  })

/** The window of that many days. Null for a list that does not hold it. */
export const edgeOf = (
  recent: readonly RecentEdge[],
  days: RecentDays
): BacktestStats | null =>
  recent.find((one) => one.days === days)?.stats ?? null
