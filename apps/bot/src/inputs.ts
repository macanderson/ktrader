/** What is said about what the odds rest on besides the stream. */
import type { EngineInputs } from "@ktrader/core/live/engine"

import type { Log } from "./log"

const HOUR_MS = 3_600_000

/**
 * What is wrong with what was learned, as one sentence. Null when all is well. A
 * series whose document is gone or damaged is left out of the read, and then its
 * odds fall back to Kalshi's price and the rule hardly buys there.
 */
export function learnedNews(): (
  read: EngineInputs["learned"]
) => string | null {
  const known = new Set<string>()
  return (read) => {
    for (const series of Object.keys(read)) known.add(series)
    if (known.size === 0)
      return "Nothing that was learned could be found, so the odds stay close to Kalshi's price and the rule hardly buys."
    const gone = [...known].filter((series) => !(series in read))
    return gone.length === 0
      ? null
      : `What was learned about ${gone.join(" and ")} is gone or damaged. The odds there fall back to Kalshi's price, so the rule hardly buys.`
  }
}

/** Says that an input fails, once an hour while it does, and that it works again. */
export function inputNews(
  log: Log,
  name: string
): (problem: string | null, now: number) => void {
  let toldAt: number | null = null
  return (problem, now) => {
    if (problem === null) {
      if (toldAt !== null)
        log("info", `${name} can be read again.`, { event: "inputs_read" })
      toldAt = null
      return
    }
    if (toldAt !== null && now - toldAt < HOUR_MS) return
    toldAt = now
    log("warn", `${name}: ${problem}`, { event: "inputs_failed" })
  }
}
