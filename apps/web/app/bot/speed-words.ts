/** The words about how fast the bot is. The numbers come from the bot's status. */
import { slowestStep } from "@ktrader/core/records/speed"
import type { SpeedKey, SpeedReport } from "@ktrader/core/records/speed"

/** What each row of the table measures. */
const NAMES: Record<SpeedKey, { name: string; what: string }> = {
  index: {
    name: "Index behind the price",
    what: "How much older the coin's newest reading was than the contract's price",
  },
  minute: {
    name: "Newest minute in the forecast",
    what: "Near 0 s the minute that just ended is in it. Near 59 s it is missing",
  },
  decided: { name: "Decision", what: "From the price to the decision" },
  saved: { name: "Writes", what: "Until the order was safely written down" },
  sent: { name: "Sending", what: "Until the order left" },
  answered: { name: "Exchange's answer", what: "Until the exchange answered" },
  tick: {
    name: "Index to order",
    what: "From the second of the index reading until the order left",
  },
  heard: {
    name: "The bot's part of it",
    what: "From when that reading came in until the order left",
  },
}

export const speedName = (key: SpeedKey): { name: string; what: string } =>
  NAMES[key]

/** "0.4 s". Times from ten seconds on are counted in whole seconds. */
export const secondsWords = (ms: number): string =>
  `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)} s`

/** Which clock counts when the one of the bot's computer is wrong. Null while it agrees with Kalshi's. */
export const clockWords = (gapMs: number | undefined): string | null =>
  gapMs === undefined
    ? null
    : `The clock of the bot's computer is ${secondsWords(Math.abs(gapMs))} ${gapMs > 0 ? "behind" : "ahead of"} Kalshi's. The bot goes by Kalshi's time, so there is nothing to do.`

/** One sentence: which step is the slowest, or what is known while there is only one. */
export function speedWords(report: Pick<SpeedReport, "day">): string {
  const { day } = report
  const slowest = slowestStep(report)
  const speed = slowest && day[slowest]
  if (speed)
    return `The slowest step is "${NAMES[slowest].name}": ${secondsWords(speed.middleMs)} in the middle.`
  if (day.index)
    return day.index.middleMs === 0
      ? "In the middle, the index was not behind the price."
      : `In the middle, the index was ${secondsWords(day.index.middleMs)} behind the price.`
  return "Nothing was measured in the last 24 hours."
}
