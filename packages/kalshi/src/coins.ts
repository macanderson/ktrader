/**
 * What the rest of the code asks about the coins and their series of up-or-down
 * contracts: all that is heard, kept, learned from and offered to a bot. The facts
 * themselves are the rows of `series-rows.ts`: a new coin or a series of another
 * length is a row there, and nothing here changes. A row that cannot be used stops
 * the load of this file. What a series of any asset is called is in
 * `contract-kinds.ts`. Safe in the browser.
 */
import { tradingHoursProblem } from "@ktrader/core/trading-hours"

import { ASSETS, COINS as COIN_ROWS, KALSHI_SERIES } from "./series-rows"
import type { Coin, KalshiSeries } from "./series-rows"

export type { Coin } from "./series-rows"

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
  /** What its market tickers end in. Left out: the minute of the close. */
  tickerEnd?: KalshiSeries["tickerEnd"]
}

/**
 * What all the code behind a coin takes for granted: a price from Kalshi's
 * `cfbenchmarks_value` channel, and the average of its last minute as the result. A
 * row without either is not followed, so its series are no series of ours and its
 * markets are of the kind "other".
 */
const isFollowed = ({ source, settlesOn }: Coin): boolean =>
  source === "cfbenchmarks" && settlesOn === "average"

/** A row that cannot be used is a mistake in the list, and nothing may run on it. */
function need<T>(found: T | undefined, what: string): T {
  if (found === undefined) throw new Error(`series-rows.ts has no ${what}.`)
  return found
}

for (const { name, tradingHours } of COIN_ROWS) {
  const problem = tradingHoursProblem(tradingHours)
  if (problem !== null)
    throw new Error(
      `The trading hours of ${name} in series-rows.ts: ${problem}`
    )
}

/** Every coin that is followed, Bitcoin first. */
export const COINS: readonly Coin[] = COIN_ROWS.filter(isFollowed)

const BY_ID = new Map(COINS.map((one) => [one.id, one]))

/** No code here prices these: the odds of a package are all that a rule can go by. */
const PACKAGE_BY_ID = new Map(
  COIN_ROWS.filter(({ source }) => source === "pyth").map((one) => [
    one.id,
    one,
  ])
)

/** Whether a day of the week has room for one contract. Without, the search for the next one would never end. */
const fits = ({ tradingHours }: Coin, minutes: number): boolean =>
  tradingHours === "always" ||
  tradingHours.week
    .flat()
    .some(([from, to]) => (Math.ceil(from / minutes) + 1) * minutes <= to)

/** The up-or-down series of these underlyings, in the order of the rows. */
const upDownAmong = (
  underlyings: ReadonlyMap<string, Coin>
): readonly UpDownSeries[] =>
  KALSHI_SERIES.flatMap(
    ({ series, asset, kind, minutes, title, tickerEnd, tested = false }) => {
      need(
        [...COIN_ROWS, ...ASSETS].find(({ id }) => id === asset),
        `asset ${asset}, which ${series} names`
      )
      const coin = underlyings.get(asset)
      if (!coin || kind !== "updown") return []
      if (!fits(coin, minutes))
        throw new Error(
          `The trading hours of ${coin.name} in series-rows.ts have no room for a contract of ${series}.`
        )
      const dataset = `${asset.toLowerCase()}-${minutes}m`
      return [
        {
          ...{ series, coin, minutes, title, dataset, tested },
          ...(tickerEnd !== undefined && { tickerEnd }),
        },
      ]
    }
  )

/** Every series of up-or-down contracts that is followed, Bitcoin's 15-minute one first. */
export const UPDOWN_SERIES = upDownAmong(BY_ID)

/**
 * The up-or-down series that a bot follows only for the odds of a package. Nothing is
 * kept, learned or tested of them, so they are not in `UPDOWN_SERIES`, and `coinOf`,
 * `upDownOf` and `coinOfTicker` do not know them.
 */
export const PACKAGE_SERIES = upDownAmong(PACKAGE_BY_ID)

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

const HEARD = new Map(
  [...UPDOWN_SERIES, ...PACKAGE_SERIES].map((one) => [one.series, one])
)

/**
 * The same for every series that a bot can follow, those of `PACKAGE_SERIES` too: for
 * whoever reads tickers and markets. Null for every other series.
 */
export const heardOf = (series: string): UpDownSeries | null =>
  HEARD.get(series) ?? null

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
