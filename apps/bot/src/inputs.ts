/** What the odds rest on besides the stream: how it is kept when a read fails, and what is said about it. */
import type { EngineInputs } from "@ktrader/core/live/engine"

import type { Log } from "./log"

type LearnedBySeries = EngineInputs["learned"]

const HOUR_MS = 3_600_000

/**
 * What was learned, from the newest read and the ones before it. A series whose
 * document is gone or damaged keeps what was known: without it the odds would
 * fall back to Kalshi's price, and the rule would hardly buy, without a word.
 */
export function learnedMemory(): (read: LearnedBySeries) => {
  learned: LearnedBySeries
  /** One sentence. Null when all is well. */
  problem: string | null
} {
  let known: LearnedBySeries = {}
  return (read) => {
    const gone = Object.keys(known).filter((series) => !(series in read))
    known = { ...known, ...read }
    const problem =
      gone.length > 0
        ? `What was learned about ${gone.join(" and ")} is gone or damaged. The bot goes on with what it knew before.`
        : Object.keys(known).length === 0
          ? "Nothing that was learned could be found, so the odds stay close to Kalshi's price and the rule hardly buys."
          : null
    return { learned: known, problem }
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
