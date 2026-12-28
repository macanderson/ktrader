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
 * One line per source of odds. Only predictions made while Kalshi had a real
 * price count, so every source is compared on the same questions.
 */
export function scoreboard(resolved: readonly Resolved[]): ScoreLine[] {
  const comparable = resolved.filter((row) => row.weight > 0)
  return SOURCES.flatMap(({ source, label }) => {
    const rows = comparable.flatMap(({ prediction, outcome, won }) => {
      const odds = oddsOf(prediction, source)
      const market = oddsOf(prediction, "kalshi")
      if (odds === null || market === null) return []
      const loss = logLoss(odds, won)
      return [
        {
          day: tradingDay(outcome.closeTs),
          value: loss - logLoss(market, won),
          loss,
          brier: (odds - won) ** 2,
        },
      ]
    })
    if (rows.length === 0) return []
    const { average, days, error } = averageByDay(rows)
    return [
      {
        source,
        label,
        n: rows.length,
        days,
        brier: rows.reduce((sum, row) => sum + row.brier, 0) / rows.length,
        logLoss: rows.reduce((sum, row) => sum + row.loss, 0) / rows.length,
        versusMarket: average,
        margin: days < 2 ? WIDEST_MARGIN : errorsFor95(days) * error,
      },
    ]
  })
}
