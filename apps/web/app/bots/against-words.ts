/** Whether a bot finds what the tests of its strategies found, in words. The numbers come from `@ktrader/core/strategy/against-test`. */
import type {
  AgainstTest,
  TradeRatio,
} from "@ktrader/core/strategy/against-test"
import { COMPARE_DAYS, COMPARE_TRADES } from "@ktrader/core/strategy/compare"

import type { RunAgainst, RunTotals } from "./api"

export const NO_STRATEGY =
  "No strategy of this run is set to trade these contracts, so there is nothing to compare with."

export const PACE_WORDS: Record<TradeRatio["verdict"], string> = {
  too_early: "Too early to tell",
  fewer: "Fewer than tested",
  in_line: "As many as tested",
  more: "More than tested",
}

/** A count that is mostly no whole number: "46", and "3.4" while it is small. */
export const countWords = (count: number): string =>
  count.toLocaleString("en-US", {
    maximumFractionDigits: count < 10 ? 1 : 0,
  })

/** "0.92×": what was found for each one that was expected. */
export const ratioWords = ({ ratio }: Pick<TradeRatio, "ratio">): string =>
  `${ratio.toFixed(2)}×`

/** "46 of 50". */
export const foundWords = ({
  found,
  expected,
}: Pick<TradeRatio, "found" | "expected">): string =>
  `${countWords(found)} of ${countWords(expected)}`

/** What the profit is above what the tests had promised for the same contracts. Null without a test or a trade that is over. */
export const overOrUnder = (
  against: Pick<AgainstTest, "money"> | null
): number | null =>
  against?.money ? against.money.made - against.money.promised : null

/** Why one of the numbers is not there, or how long until it says more. Null when there is nothing to add. */
export function againstNote(
  against: RunAgainst,
  { stats: { settled } }: Pick<RunTotals, "stats">
): string | null {
  if (against === "no_strategy") return NO_STRATEGY
  if (against === null)
    return "The tests could not be read right now, so there is nothing to compare with."
  if (against.testedEdge === null)
    return "These strategies had no test on these contracts before the run began, so there is nothing to compare with."
  if (settled === 0)
    return "No trade is over yet. The first one starts the comparison."
  if (against.profit.kind !== "too_few") return null
  return against.profit.side === "live"
    ? `It takes ${COMPARE_TRADES} trades on ${COMPARE_DAYS} days to tell luck from a difference.`
    : "The tests are too short to tell luck from a difference."
}
