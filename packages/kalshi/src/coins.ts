/**
 * What the rest of the code asks about the coins and their series of up-or-down
 * contracts. The facts themselves are the rows of `coin-rows.ts`: a new coin or
 * a series of another length is a row there, and nothing here changes. A row that
 * cannot be used stops the load of this file.
 * Safe in the browser.
 */
import { tradingHoursProblem } from "@ktrader/core/trading-hours"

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
  if (found === undefined) throw new Error(`coin-rows.ts has no ${what}.`)
  return found
}

for (const { name, tradingHours } of COIN_ROWS) {
  const problem = tradingHoursProblem(tradingHours)
  if (problem !== null)
    throw new Error(`The trading hours of ${name} in coin-rows.ts: ${problem}`)
}

/** Every coin that is followed, Bitcoin first. */
export const COINS: readonly Coin[] = COIN_ROWS.filter(isFollowed)

const BY_ID = new Map(COINS.map((one) => [one.id, one]))

/** Whether a day of the week has room for one contract. Without, the search for the next one would never end. */
const fits = ({ tradingHours }: Coin, minutes: number): boolean =>
  tradingHours === "always" ||
  tradingHours.week
    .flat()
    .some(([from, to]) => (Math.ceil(from / minutes) + 1) * minutes <= to)

/** Every series of up-or-down contracts that is followed, Bitcoin's 15-minute one first. */
export const UPDOWN_SERIES: readonly UpDownSeries[] = SERIES_ROWS.flatMap(
  ({ series, coin: id, minutes, title, tested = false }) => {
    need(
      COIN_ROWS.find((one) => one.id === id),
      `coin ${id}, which ${series} names`
    )
    const coin = BY_ID.get(id)
    if (!coin) return []
    if (!fits(coin, minutes))
      throw new Error(
        `The trading hours of ${coin.name} in coin-rows.ts have no room for a contract of ${series}.`
      )
    const dataset = `${id.toLowerCase()}-${minutes}m`
    return [{ series, coin, minutes, title, dataset, tested }]
  }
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
