/**
 * Whether the live days of a candidate agree with its first reading. A lab that was early when the days were saved
 * shows a worthless program as a good one, and nothing that reads saved days sees it. No lab stands between a
 * program and a day that has not happened yet. So a first reading admits to paper, and the word for real money
 * also needs this. Decided by the lead session, 1 January 2027 (no ADR number: cloud session).
 */
import type { BacktestStats, BacktestTrade } from "../backtest"
import { MIN_TRADES } from "../sim/stats"
import { standardError } from "../tries"
import { readingStats } from "./reading"

const DAY = 86_400_000

/** The error that the bar counted: `readingStats` widens it only for a result above nothing. */
const errorOf = (stats: BacktestStats): number | null =>
  stats.pnl > 0 && stats.t > 0 ? stats.net / stats.t : standardError(stats)

/**
 * How many errors the live days lie below the first reading, for each contract and after all costs. Both are
 * `readingStats`. Null where one of them has no error yet: then nothing can be said.
 */
export function gapOf(
  first: BacktestStats,
  live: BacktestStats
): number | null {
  const errors = [errorOf(first), errorOf(live)]
  const [one, two] = errors
  if (one == null || two == null) return null
  const error = Math.hypot(one, two)
  return error > 0 && Number.isFinite(error)
    ? (first.net - live.net) / error
    : null
}

/**
 * Whether what it bought since its admission agrees with its first reading. One look: on the first day by which
 * `days` whole days and as many trades as a reading needs are there. Null until then. A look each day would need a
 * wider margin. Asked again later it says the same.
 */
export function agreementOf(
  first: BacktestStats,
  /** Of markets that opened at the admission or later. */
  live: readonly BacktestTrade[],
  /** Everything before `until` is there. */
  { admittedAt, until }: { admittedAt: number; until: number },
  { days, margin }: { days: number; margin: number }
): "agrees" | "in doubt" | null {
  const start = Math.ceil(admittedAt / DAY) * DAY
  for (let count = days; start + count * DAY <= until; count++) {
    const own = live.filter(
      ({ entryTs }) => entryTs >= start && entryTs < start + count * DAY
    )
    if (own.length < MIN_TRADES) continue
    const gap = gapOf(first, readingStats(own, count))
    if (gap !== null) return gap > margin ? "in doubt" : "agrees"
  }
  return null
}
