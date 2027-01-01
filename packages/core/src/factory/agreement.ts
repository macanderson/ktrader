/**
 * Whether the live days of a candidate agree with its first reading. A lab that was early when the days were saved
 * shows a worthless program as a good one, and nothing that reads saved days sees it. No lab stands between a
 * program and a day that has not happened yet. So a first reading admits to paper, and the word for real money
 * also needs this. Decided by the lead session, 1 January 2027 (no ADR number: cloud session).
 */
import type { BacktestStats } from "../backtest"
import { standardError } from "../tries"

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
