import { endingOf, endingProblem, payoutOf } from "@ktrader/core"
import type { MarketSpec, Price } from "@ktrader/core"
import type { KalshiRest } from "@ktrader/kalshi/rest"

/**
 * Asks Kalshi what one YES contract paid on a market that the stream no longer shows:
 * $1 for yes, nothing for no, or a value in between. Null while there is no result.
 * A bot that was off for months finds the result in Kalshi's archive.
 *
 * @param tell Hears it when Kalshi has decided a market and does not say what it paid.
 * The market stays in the books then and is asked for again, so each one is told of once.
 */
export function resultFinder(
  rest: Pick<KalshiRest, "event" | "markets">,
  tell: (problem: string) => void
): (spec: Pick<MarketSpec, "ticker" | "eventTicker">) => Promise<Price | null> {
  const told = new Set<string>()
  return async ({ ticker, eventTicker }) => {
    const isAsked = (row: { spec: MarketSpec }): boolean =>
      row.spec.ticker === ticker
    const { markets } = await rest.event(eventTicker)
    // Some months after its result Kalshi moves a market into its archive. The event then still answers, without its markets.
    const found =
      markets.find(isAsked) ??
      (await rest.markets({ eventTicker, archive: true })).find(isAsked)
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
