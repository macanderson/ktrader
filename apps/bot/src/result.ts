import { endingOf, endingProblem, payoutOf } from "@ktrader/core"
import type { MarketSpec, Price } from "@ktrader/core"
import type { KalshiRest } from "@ktrader/kalshi/rest"

/**
 * Asks Kalshi what one YES contract paid on a market that the stream no longer shows:
 * $1 for yes, nothing for no, or a value in between. Null while there is no result.
 *
 * @param tell Hears it when Kalshi has decided a market and does not say what it paid.
 * The market stays in the books then and is asked for again, so each one is told of once.
 */
export function resultFinder(
  rest: Pick<KalshiRest, "event">,
  tell: (problem: string) => void
): (spec: Pick<MarketSpec, "ticker" | "eventTicker">) => Promise<Price | null> {
  const told = new Set<string>()
  return async ({ ticker, eventTicker }) => {
    const { markets } = await rest.event(eventTicker)
    const found = markets.find((row) => row.spec.ticker === ticker)
    if (!found) return null
    const ending = endingOf(found.spec)
    if (ending !== null) return payoutOf(ending)
    const problem = endingProblem(found.spec)
    if (problem !== null && !told.has(ticker)) {
      told.add(ticker)
      tell(problem)
    }
    return null
  }
}
