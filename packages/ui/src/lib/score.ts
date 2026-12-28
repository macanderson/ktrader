import { opposite } from "@ktrader/core/units"

import type { Price, Quote, Score, Side } from "@ktrader/ui/lib/contract"

/**
 * The side to name when there is room for one: the call, or else the side with
 * the better edge. Null while neither has one, because then nothing is better.
 */
export function betterSide({
  verdict,
  edgeYes,
  edgeNo,
}: Pick<Score, "verdict" | "edgeYes" | "edgeNo">): Side | null {
  if (verdict.kind === "trade") return verdict.side
  if (edgeYes === null && edgeNo === null) return null
  return (edgeNo ?? -Infinity) > (edgeYes ?? -Infinity) ? "no" : "yes"
}

/** The odds that a contract for one side pays, or null while they are unknown. */
export const oddsOf = (
  side: Side,
  { blended }: Pick<Score, "blended">
): number | null => (blended === null || side === "yes" ? blended : 1 - blended)

/** What a contract for one side costs right now, or null when nobody offers it. */
export function priceOf(
  side: Side,
  quote: Pick<Quote, "bid" | "ask"> | null
): Price | null {
  if (!quote) return null
  if (side === "yes") return quote.ask
  return quote.bid === null ? null : opposite(quote.bid)
}
