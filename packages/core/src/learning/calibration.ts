/** Do things given 70% happen 70% of the time? */
import type { CalibrationBin, OddsSource } from "../journal"
import { oddsOf } from "../records/prediction"
import type { Resolved } from "../records/prediction"
import { shareInterval, tradingDay } from "./margins"
import type { DayRow } from "./margins"

const BINS = 10

/**
 * Sorts the predictions of one source into ten steps of odds and compares each
 * with what happened. Empty steps are left out. `n` counts predictions, and the
 * averages count each by its weight, so those about one event count as one
 * result between them.
 */
export function calibrationBins(
  resolved: readonly Resolved[],
  source: OddsSource
): CalibrationBin[] {
  const bins = Array.from({ length: BINS }, () => ({
    odds: 0,
    weight: 0,
    rows: [] as (DayRow & { weight: number; event: string })[],
  }))
  for (const { prediction, outcome, won, weight } of resolved) {
    const odds = oddsOf(prediction, source)
    if (odds === null || weight === 0) continue
    const bin = bins[Math.min(BINS - 1, Math.floor(odds * BINS))]
    if (!bin) continue
    bin.odds += weight * odds
    bin.weight += weight
    bin.rows.push({
      day: tradingDay(outcome.closeTs),
      value: won,
      weight,
      event: prediction.eventTicker,
    })
  }
  return bins.flatMap(({ odds, weight, rows }, i) =>
    rows.length === 0
      ? []
      : [
          {
            from: i / BINS,
            to: (i + 1) / BINS,
            n: rows.length,
            predicted: odds / weight,
            actual:
              rows.reduce((sum, row) => sum + row.weight * row.value, 0) /
              weight,
            ...shareInterval(rows),
          },
        ]
  )
}
