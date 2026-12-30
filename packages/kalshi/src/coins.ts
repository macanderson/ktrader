/**
 * What the rest of the code asks about the coins and their series of up-or-down
 * contracts. The facts themselves are the rows of `coin-rows.ts`: a new coin or
 * a series of another length is a row there, and nothing here changes.
 * Safe in the browser.
 */
import { COINS as COIN_ROWS, UPDOWN_SERIES as SERIES_ROWS } from "./coin-rows"
import type { Coin } from "./coin-rows"

export type { Coin } from "./coin-rows"

/** One series of contracts on whether a coin ends a window at or above where it began. */
export interface UpDownSeries {
  /** Kalshi's ticker of the series: "KXETH15M". */
  series: string
  coin: Coin
  /** How long one contract trades. Contracts close on every multiple of it. */
  minutes: number
  /** Kalshi's title of the series, which its links are made from. */
  title: string
  /** The id of its dataset on the Backtest page: "eth-15m". Stored with every run, so it never changes. */
  dataset: string
  /** Whether a rule was tested on this series' own history. */
  tested: boolean
}

/** A row that cannot be used is a mistake in the list, and nothing may run on it. */
function need<T>(found: T | undefined, what: string): T {
  if (found === undefined) throw new Error(`coin-rows.ts has no ${what}.`)
  return found
}

/** Every coin that is followed, Bitcoin first. */
export const COINS: readonly Coin[] = COIN_ROWS

const BY_ID = new Map(COINS.map((one) => [one.id, one]))

/** Every series of up-or-down contracts that is followed, Bitcoin's 15-minute one first. */
export const UPDOWN_SERIES: readonly UpDownSeries[] = SERIES_ROWS.map(
  ({ series, coin, minutes, title, tested = false }) => ({
    series,
    coin: need(BY_ID.get(coin), `coin ${coin}, which ${series} names`),
    minutes,
    title,
    dataset: `${coin.toLowerCase()}-${minutes}m`,
    tested,
  })
)

/**
 * The series that a rule was tested on, Bitcoin's first: the ones to offer where
 * a strategy is given a series to trade. The others are heard, kept and learned
 * from until a test of their own has run. A bot trades whatever series its
 * owner's plan names, tested or not.
 */
export const TESTED_SERIES: readonly UpDownSeries[] = UPDOWN_SERIES.filter(
  ({ tested }) => tested
)

const BY_SERIES = new Map(UPDOWN_SERIES.map((one) => [one.series, one]))

/** The coin for whoever names none. Its hourly contracts are followed too. */
export const BITCOIN: Coin = need(BY_ID.get("BTC"), "coin BTC")

/** Bitcoin's 15-minute contracts: the series for whoever names none. */
export const BITCOIN_15M: UpDownSeries = need(
  BY_SERIES.get("KXBTC15M"),
  "series KXBTC15M"
)

/** Bitcoin's hourly ladders. No other coin's are followed. */
export const BITCOIN_HOURLY = ["KXBTCD", "KXBTC"] as const

/** The coin with this symbol. Null when it is not followed. */
export const coinOf = (id: string): Coin | null => BY_ID.get(id) ?? null

/** What is known about a series of up-or-down contracts. Null for every other series. */
export const upDownOf = (series: string): UpDownSeries | null =>
  BY_SERIES.get(series) ?? null

/** The series that a series, event or market ticker begins with. */
export const seriesOf = (ticker: string): string => {
  const dash = ticker.indexOf("-")
  return dash < 0 ? ticker : ticker.slice(0, dash)
}

/** The up-or-down series that an event or a market belongs to, read off its ticker. Null when it is none of them. */
export const upDownOfTicker = (ticker: string): UpDownSeries | null =>
  upDownOf(seriesOf(ticker))

/**
 * The coin that a series, an event or a market is about, read off its ticker.
 * Null when it is none of ours.
 */
export function coinOfTicker(ticker: string): Coin | null {
  const series = seriesOf(ticker)
  if (BITCOIN_HOURLY.some((one) => one === series)) return BITCOIN
  return upDownOf(series)?.coin ?? null
}

/** The series that one stream of prices carries: Bitcoin's 15-minute contracts come with its hourly ladders. */
export const seriesWith = (of: UpDownSeries): readonly string[] =>
  of === BITCOIN_15M ? [of.series, ...BITCOIN_HOURLY] : [of.series]
