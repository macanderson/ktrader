/** Do things given 70% happen 70% of the time? */
import type { CalibrationBin, OddsSource } from "../journal"
import { oddsOf } from "../records/prediction"
import type { Resolved } from "../records/prediction"
import { shareInterval, tradingDay } from "./margins"

const BINS = 10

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
            ...shareInterval(rows),
          },
        ]
  )
}
