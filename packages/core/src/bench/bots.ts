/** The bots that have a leg of the bench, and what can be said of each: whether it is on, whether it trades, and when it was last heard. */
import type { BenchStake } from "./stake"

export interface BenchReport {
  /**
   * `silent`: the last report is too old to say that the run goes on. `none`: there is none,
   * or what is there is no report. `unread`: the storage did not answer.
   */
  how: "reports" | "silent" | "none" | "unread"
  /** When the last report came, in words for a person. Null when there is none to tell of. */
  last: string | null
}

/** A bot that trades the leg, or will from its next start on. */
export interface BenchBot {
  id: string
  name: string
  side: "paper" | "real"
  /** Whether it may trade now: started, and not stopped since. Null when its commands could not be read and no run that it reports says it. */
  isOn: boolean | null
  /** Whether the run under way trades the leg. */
  isRunning: boolean
  /** As the bot last said, also when that is long ago. */
  stake: BenchStake
  report: BenchReport
}

/** `"Heron" and "Wren"`. */
export const benchBotNames = (
  bots: readonly Pick<BenchBot, "name">[]
): string => {
  const names = bots.map(({ name }) => `"${name}"`)
  return names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")}, and ${names.at(-1) ?? ""}`
}

/**
 * Why nobody can count on the bot trading the leg at this moment, as a sentence. Null for one
 * that does trade it, and for one that is off: nobody waits for its report.
 *
 * @param name Left out where the sentence before it names the bot.
 */
export function benchBotNote(
  {
    isOn,
    isRunning,
    report: { how, last },
  }: Pick<BenchBot, "isOn" | "isRunning" | "report">,
  name?: string
): string | null {
  if (isOn === false || isRunning) return null
  const who = name === undefined ? "It" : `"${name}"`
  switch (how) {
    case "silent":
      return last === null
        ? `${who} does not report.`
        : `${who} has not reported since ${last}.`
    case "none":
      return `${who} has given no report yet that can be read.`
    case "unread":
      return `What ${name === undefined ? "it" : who} reports could not be read.`
    case "reports":
      return name === undefined
        ? "No run under way trades it."
        : `No run of ${who} trades it now.`
  }
}
