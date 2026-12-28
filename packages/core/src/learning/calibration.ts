/** Do things given 70% happen 70% of the time? */
import type { CalibrationBin, OddsSource } from "../journal"
import { oddsOf } from "../records/prediction"
import type { Resolved } from "../records/prediction"
import { averageByDay, errorsFor95, tradingDay } from "./margins"

const BINS = 10

/**
 * Wilson's 95% interval for how often YES wins. The predictions of one day hang
 * together, so they are worth fewer independent ones: at least one per day.
 */
function interval(rows: readonly { day: string; value: number }[]) {
  const { average, days, error } = averageByDay(rows)
  if (days < 2) return { low: 0, high: 1 }
  const worth = (average * (1 - average)) / error ** 2
  // When every prediction ended the same way the error is 0 and says nothing: fall back to the days.
  const n = Math.min(rows.length, Math.max(days, worth || days))
  const t2n = errorsFor95(days) ** 2 / n
  const middle = (average + t2n / 2) / (1 + t2n)
  const half = Math.sqrt(t2n * (average * (1 - average) + t2n / 4)) / (1 + t2n)
  return {
    low: Math.max(0, middle - half),
    high: Math.min(1, middle + half),
  }
}

/**
 * Sorts the predictions of one source into ten steps of odds and compares each
 * with what happened. Empty steps are left out.
 */
export function calibrationBins(
  resolved: readonly Resolved[],
  source: OddsSource
): CalibrationBin[] {
  const bins = Array.from({ length: BINS }, () => ({
    odds: 0,
    rows: [] as { day: string; value: number }[],
  }))
  for (const { prediction, outcome, won, weight } of resolved) {
    const odds = oddsOf(prediction, source)
    if (odds === null || weight === 0) continue
    const bin = bins[Math.min(BINS - 1, Math.floor(odds * BINS))]
    if (!bin) continue
    bin.odds += odds
    bin.rows.push({ day: tradingDay(outcome.closeTs), value: won })
  }
  return bins.flatMap(({ odds, rows }, i) =>
    rows.length === 0
      ? []
      : [
          {
            from: i / BINS,
            to: (i + 1) / BINS,
            n: rows.length,
            predicted: odds / rows.length,
            actual: rows.reduce((sum, row) => sum + row.value, 0) / rows.length,
            ...interval(rows),
          },
        ]
  )
}
