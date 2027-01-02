/** The trades of a bot by the strategy that made them, for a chart: together exactly what the bot made. */
import { mergeTallies, tradeOf } from "../records/bot-trades"
import { talliesByStrategy } from "../strategy/compare"
import { type LegTally, legRuns } from "../strategy/run-legs"
import { type ChartTrade, settledForChart } from "./trades"

/**
 * One market is one trade of each strategy that bought there, on the day and hour of its
 * last fill by any of them. What no strategy can be named for is there without one.
 *
 * @param whole The same trades with one for each market (`settledForChart`).
 * @param nameOf What a strategy is called, from the `bodyHash` of its rule.
 */
export function splitByStrategy(
  whole: readonly ChartTrade[],
  runs: Parameters<typeof legRuns>[0],
  tallies: readonly LegTally[],
  nameOf: (strategy: string) => string
): ChartTrade[] {
  const markets = new Map(whole.map((trade) => [trade.ticker, trade]))
  const named = new Map<ChartTrade, ChartTrade[]>()
  const split = legRuns(runs, tallies)
  for (const [strategy, own] of talliesByStrategy(split.runs, split.tallies))
    for (const tally of mergeTallies(own)) {
      const market = markets.get(tally.ticker)
      if (!market) continue
      const [part] = settledForChart([tradeOf(tally)], () => ({
        ...market.names,
        strategy: nameOf(strategy),
      }))
      if (!part) continue
      const parts = named.get(market)
      if (parts) parts.push({ ...part, ts: market.ts })
      else named.set(market, [{ ...part, ts: market.ts }])
    }
  return whole.flatMap((market) => {
    const parts = named.get(market)
    if (!parts) return [market]
    const left = (key: "pnl" | "paid" | "fees" | "qty"): number =>
      parts.reduce((rest, part) => rest - part[key], market[key])
    const rest: ChartTrade = {
      ...market,
      ...{ pnl: left("pnl"), fees: left("fees") },
      ...{ paid: left("paid"), qty: left("qty") },
      count: 0,
    }
    return rest.pnl === 0 && rest.fees === 0 ? parts : [...parts, rest]
  })
}
