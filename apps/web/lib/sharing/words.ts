/**
 * What a user reads of a strategy that is shared with them, in the words of somebody who never
 * traded. Every number comes from `@ktrader/core/strategy/shared`.
 */
import { MIN_DAYS } from "@ktrader/core/sim/stats"
import { type HowSure, TOLD_ON } from "@ktrader/core/strategy/shared"
import { betweenDollars, plainDollars } from "@ktrader/ui/lib/format"

import type { SharedBot, ToldResult } from "./api"

const counted = (count: number, one: string): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : `${one}s`}`

/** "For every $10 it put in, it made $0.42 on average. 812 trades on 70 days." */
export function madeWords({ onTen, trades, days }: ToldResult): string {
  if (onTen === null) return "No trade yet."
  const { average } = onTen
  const amount = plainDollars(Math.abs(average))
  const made =
    average === 0
      ? "it came out even"
      : `it ${average > 0 ? "made" : "lost"} ${amount}`
  return `For every ${plainDollars(TOLD_ON)} it put in, ${made} on average, after fees. ${counted(trades, "trade")} on ${counted(days, "day")}.`
}

const SURE: Record<HowSure, string> = {
  none: "Nobody knows yet how it does here.",
  lost: "It lost money here.",
  too_few: `Too few days to say anything. It takes at least ${MIN_DAYS}.`,
  could_be_luck: "Not sure. Luck alone can look like this.",
  beats_luck:
    "Fairly sure that it was more than luck. That says nothing certain about the days to come.",
}

/** How sure a result is, with the range that chance allows. */
export const sureWords = ({ sure, onTen }: ToldResult): string =>
  onTen && (sure === "could_be_luck" || sure === "beats_luck")
    ? `${SURE[sure]} By chance it could just as well have been ${betweenDollars(onTen.low, onTen.high)}.`
    : SURE[sure]

/** The same for the super user, in a few words. */
export const SURE_SHORT: Record<HowSure, string> = {
  none: "No trade yet",
  lost: "Lost money",
  too_few: "Too few days",
  could_be_luck: "Could be luck",
  beats_luck: "Better than luck",
}

export const RISK =
  "Any strategy can lose money, also one that did well before. Only use what you can afford to lose."

/** CFTC Rule 4.41(b)(1), for results that come from no real account. It stands beside them, and never behind an icon. */
export const SIMULATED_NOTICE =
  "These results are based on simulated or hypothetical performance results that have certain inherent limitations. Unlike the results shown in an actual performance record, these results do not represent actual trading. Also, because these trades have not actually been executed, these results may have under- or over-compensated for the impact, if any, of certain market factors, such as lack of liquidity. Simulated or hypothetical trading programs in general are also subject to the fact that they are designed with the benefit of hindsight. No representation is being made that any account will or is likely to achieve profits or losses similar to these being shown."

/** What a user's bot does right now: a word or two, and a sentence. */
export const STATE_WORDS: Record<
  SharedBot["state"],
  { title: string; text: string }
> = {
  on: {
    title: "On",
    text: "It buys by itself whenever its strategy finds something. That can take a while.",
  },
  waiting: {
    title: "Starting",
    text: "This takes up to a minute.",
  },
  silent: {
    title: "Not answering",
    text: "Your bot has not been heard of for over a minute. It may not trade right now. Ask the person who invited you.",
  },
  ended: {
    title: "No longer shared",
    text: "The person who shared this strategy has stopped sharing it with you. Your bot buys nothing new. What it still holds is handled by the strategy's own rule until it is over. You have nothing to do.",
  },
  limit: {
    title: "Stopped at your limit",
    text: "It lost as much as you allow, for the day or in all, so it buys nothing more. You can stop it and start again with a new limit.",
  },
  off: { title: "Off", text: "You stopped it. It buys nothing." },
}

/** "It has 2 open trades." */
export const holdsWords = (holds: number): string | null =>
  holds === 0
    ? null
    : `It has ${counted(holds, "open trade")}. ${holds === 1 ? "It" : "Each"} ends with its contract, mostly within the hour.`
