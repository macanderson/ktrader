/** What the edge of an asset class says, in one sentence. The numbers come from `model.ts`. */
import { COMPARE_DAYS, COMPARE_TRADES } from "@ktrader/core/strategy/compare"
import { signedDollars } from "@ktrader/ui/lib/format"

import type { ClassEdge } from "./model"

const counted = (count: number, one: string): string =>
  `${count.toLocaleString("en-US")} ${one}${count === 1 ? "" : "s"}`

export function togetherWords({
  live,
  made,
  promised,
  comparison,
}: Pick<ClassEdge, "live" | "made" | "promised" | "comparison">): string {
  if (comparison.kind === "no_test")
    return "None of these strategies has been tested on these contracts, so there is nothing to compare."
  if (live === null)
    return "No trade has a result yet. The first one starts the comparison."
  const both = `${counted(live.trades, "trade")} made ${signedDollars(made)}. By their tests they would have made ${signedDollars(promised)}.`
  if (comparison.kind !== "too_few") return both
  return comparison.side === "live"
    ? `${both} It takes ${COMPARE_TRADES} trades on ${COMPARE_DAYS} days to tell more.`
    : `${both} The tests are too short to tell more.`
}
