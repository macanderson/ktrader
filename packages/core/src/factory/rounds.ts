/**
 * A round is everything in markets whose times overlap, and it ends when the last of them has closed. It is one
 * bet: no loss falls out of it because a shorter market beside it closed first. `FreezeLine.mostContracts` counts
 * by it, in the first reading as in the forward judge. Markets that never stop overlapping are one round that
 * never ends: nothing is ever proven by it.
 */
import type { BacktestTrade, MarketBars } from "../backtest"
import { CONTRACT } from "../units"

/** The trades of each round that has ended by `until`, by the moment that it ended. Rounds without a trade count too. */
export function roundsOf(
  markets: readonly Pick<MarketBars, "ticker" | "openTs" | "closeTs">[],
  trades: readonly BacktestTrade[],
  until: number
): Map<number, BacktestTrade[]> {
  const made = new Map<string, BacktestTrade[]>()
  for (const trade of trades) {
    const own = made.get(trade.ticker)
    if (own) own.push(trade)
    else made.set(trade.ticker, [trade])
  }
  const rounds: { end: number; trades: BacktestTrade[] }[] = []
  for (const { ticker, openTs, closeTs } of [...markets].sort(
    (a, b) => a.openTs - b.openTs
  )) {
    const own = made.get(ticker) ?? []
    const last = rounds.at(-1)
    if (last && openTs < last.end) {
      last.end = Math.max(last.end, closeTs)
      last.trades.push(...own)
    } else rounds.push({ end: closeTs, trades: [...own] })
  }
  return new Map(
    rounds.flatMap((one) =>
      one.end <= until ? [[one.end, one.trades] as const] : []
    )
  )
}

/** The most contracts that it bought in one round. */
export const mostInRound = (
  markets: Parameters<typeof roundsOf>[0],
  trades: readonly BacktestTrade[]
): number =>
  Math.max(
    0,
    ...Array.from(roundsOf(markets, trades, Infinity).values(), (round) =>
      round.reduce((sum, { qty }) => sum + qty / CONTRACT, 0)
    )
  )
