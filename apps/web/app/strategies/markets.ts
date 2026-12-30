/**
 * How the pages name the contracts that a strategy was tested or traded on. A
 * strategy for up-or-down contracts is followed on those of every coin, each by
 * itself, so every result says whose contracts it is about.
 */
import { coinOfTicker, upDownOf, UPDOWN_SERIES } from "@ktrader/kalshi/coins"

/**
 * What a person calls the contracts of a series: the coin. Where a coin has
 * up-or-down contracts of more than one length, the length is said too. A series
 * that ktrader does not follow keeps its ticker, so nothing is put down to a coin
 * that it is not about.
 */
export function marketName(series: string): string {
  const upDown = upDownOf(series)
  if (upDown === null) return coinOfTicker(series)?.name ?? series
  const { coin, minutes } = upDown
  const lengths = UPDOWN_SERIES.filter((one) => one.coin === coin).length
  return lengths > 1 ? `${coin.name}, ${minutes} minutes` : coin.name
}
