/** What a strategy's place against the bar (`@ktrader/core/strategy/proven`) reads as, for people and for agents. */
import { STRATEGY_VERSIONS, versionName } from "@ktrader/core/strategy/catalog"
import type { Standing } from "@ktrader/core/strategy/proven"

/** ", Learned odds 5". Nothing for a rule that is not in the catalog. */
function named(hash: string): string {
  const version = STRATEGY_VERSIONS.find((one) => one.hash === hash)
  return version ? `, ${versionName(version)}` : ""
}

export function standingWords(standing: Standing): string {
  switch (standing.kind) {
    case "alone":
      return "Within a tenth of the best strategy there."
    case "in_setup":
      return `Behind the best strategy there by itself, and part of a setup that is among the best: ${standing.setups.join(", ")}.`
    case "behind":
      return `More than a tenth behind the best strategy there${named(standing.bestHash)}, which has a K Profit Score of ${standing.best}.`
    case "made_nothing":
      return "Its test there made nothing."
    case "no_score":
      return "It has no K Profit Score there yet."
  }
}
