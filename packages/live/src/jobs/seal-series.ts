/**
 * Which series the seal of `seal.ts` covers: every market on Bitcoin's price that runs 15
 * minutes or less, also one that has Bitcoin among several coins. The rows of Kalshi's series
 * (`series-rows.ts`) decide where there is one, and the name of the series everywhere else. So
 * a series that nobody has written down here is covered from its first day.
 *
 * Where the name leaves it open, it is covered: Bitcoin without a length, and a short length
 * without a word on whose price. A name that says neither, such as that of an election, is
 * "unsaid": whoever has the market itself at hand asks `isShortMarket` too.
 */
import { ASSETS, COINS, KALSHI_SERIES } from "@ktrader/kalshi/series-rows"

const MINUTE = 60_000
const BITCOIN = "BTC"
/** The longest market that is covered, in minutes. */
const LONGEST = 15

const ROWS = new Map(KALSHI_SERIES.map((row) => [row.series, row]))

/** Bitcoin by name, or a word for coins in general. */
const WITH_BITCOIN = /BTC|XBT|BITCOIN|CRYPTO|COIN/
/** "15M", "5MIN". Not the 10M of "10MOVIES". */
const MINUTES = /(\d+)M(?:INS?|INUTES?)?(?![A-Z])/
/** Prices that are not Bitcoin's, as Kalshi writes them in front of the length. */
const OTHERS: ReadonlySet<string> = new Set([
  ...[...COINS, ...ASSETS].map(({ id }) => id).filter((id) => id !== BITCOIN),
  ..."INX NASDAQ100 NATGAS COPPER PLATINUM PALLADIUM".split(" "),
  ..."USDJPY GBPUSD USDCAD AUDUSD USDMXN".split(" "),
  ..."2YRRATE 5YRRATE 10YRRATE 30YRRATE".split(" "),
])

export type SeriesSays = "covered" | "not" | "unsaid"

export function saysOf(series: string): SeriesSays {
  const row = ROWS.get(series)
  if (row)
    return row.asset === BITCOIN && row.minutes <= LONGEST ? "covered" : "not"
  const name = series.toUpperCase().replace(/^KX/, "")
  const length = MINUTES.exec(name)
  const isLong = length !== null && Number(length[1]) > LONGEST
  if (isLong) return "not"
  if (WITH_BITCOIN.test(name)) return "covered"
  if (length === null) return "unsaid"
  return OTHERS.has(name.slice(0, length.index)) ? "not" : "covered"
}

/** Whether a market is open for no longer than those that are covered. */
export const isShortMarket = ({
  openTs,
  closeTs,
}: {
  openTs: number
  closeTs: number
}): boolean => closeTs - openTs <= LONGEST * MINUTE

/** The covered series that have a row, for a query or a list that needs names. */
export const COVERED_ROWS: readonly string[] = [...ROWS.keys()].filter(
  (series) => saysOf(series) === "covered"
)
