/** Which source of odds has done best, and whether that is more than luck. */
import type { OddsSource, ScoreLine } from "../journal"
import { oddsOf } from "../records/prediction"
import type { Resolved } from "../records/prediction"
import { averageByDay, errorsFor95, tradingDay } from "./margins"
import { LEAST_ODDS, logLoss } from "./odds"

const SOURCES: readonly { source: OddsSource; label: string }[] = [
  { source: "blended", label: "Both combined" },
  { source: "kalshi", label: "Kalshi's price" },
  { source: "model", label: "ktrader's own odds" },
]

/** The largest difference in log loss there can be. Stands for "nothing is known yet" where a margin needs a number. */
const WIDEST_MARGIN = logLoss(LEAST_ODDS, 1)

/**
 * One line per source of odds. Only predictions with odds of our own, made while Kalshi
 * had a real price, count, so every source is compared on the same questions.
 */
export function scoreboard(resolved: readonly Resolved[]): ScoreLine[] {
  const comparable = resolved.filter(
    ({ weight, prediction }) => weight > 0 && prediction.model !== null
  )
  return SOURCES.flatMap(({ source, label }) => {
    const rows = comparable.flatMap(({ prediction, outcome, won, weight }) => {
      const odds = oddsOf(prediction, source)
      const market = oddsOf(prediction, "kalshi")
      if (odds === null || market === null) return []
      const loss = logLoss(odds, won)
      return [
        {
          day: tradingDay(outcome.closeTs),
          weight,
          value: loss - logLoss(market, won),
          loss,
          brier: (odds - won) ** 2,
        },
      ]
    })
    if (rows.length === 0) return []
    const { average, days, error } = averageByDay(rows)
    const meanOf = (key: "brier" | "loss"): number =>
      rows.reduce((sum, row) => sum + row.weight * row[key], 0) /
      rows.reduce((sum, row) => sum + row.weight, 0)
    return [
      {
        source,
        label,
        n: rows.length,
        days,
        brier: meanOf("brier"),
        logLoss: meanOf("loss"),
        versusMarket: average,
        margin: days < 2 ? WIDEST_MARGIN : errorsFor95(days) * error,
      },
    ]
  })
}
