/**
 * How the pages name the contracts that a strategy was tested or traded on. A
 * strategy for up-or-down contracts is followed on those of every coin, each by
 * itself, so every result says whose contracts it is about.
 *
 * `marketName` stands by itself: in a column, a list or a title. Within a sentence, or
 * before another word, `nameInSentence` puts brackets around what follows the coin.
 */
import type { Rule } from "@ktrader/core"
import { isLadder } from "@ktrader/core/rules/ladder"
import { coinOfTicker, upDownOf, UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

/** Which of a coin's contracts are meant, where the coin alone does not say it. */
function contractsOf(
  series: string,
  rule: Pick<Rule, "market"> | null
): string | null {
  const upDown = upDownOf(series)
  if (upDown !== null) {
    const { coin, minutes } = upDown
    const lengths = UPDOWN_SERIES.filter((one) => one.coin === coin).length
    return lengths > 1 ? `${minutes} minutes` : null
  }
  if (series === DEFAULT_SERIES.range) return "hourly ranges"
  if (series !== DEFAULT_SERIES.above) return null
  return rule !== null && isLadder(rule)
    ? "hourly levels, last 15 minutes"
    : "hourly levels"
}

/**
 * What a person calls the contracts of a series: "Ethereum", or "Bitcoin, hourly
 * levels". The coin alone means its 15-minute windows. Where a coin has windows of more
 * than one length, the length is said too. Anything else says its kind: "S&P 500, hourly
 * levels". A series that is in no list keeps
 * its ticker, so nothing is put down to a coin that it is not about.
 *
 * @param rule What trades them. A ladder rule trades only the last quarter of an hour, and the name says so.
 */
export function marketName(
  series: string,
  rule: Pick<Rule, "market"> | null = null
): string {
  const coin = coinOfTicker(series)?.name
  if (coin === undefined) {
    const { asset, kind } = factsOf(series)
    return asset.id === series
      ? series
      : `${asset.name}, ${kind.name.toLowerCase()}`
  }
  const contracts = contractsOf(series, rule)
  return contracts === null ? coin : `${coin}, ${contracts}`
}

/** A name of `marketName` within a sentence: "Bitcoin (hourly levels, last 15 minutes)". */
export function nameInSentence(name: string): string {
  const [coin, ...contracts] = name.split(", ")
  return contracts.length === 0 ? name : `${coin} (${contracts.join(", ")})`
}
