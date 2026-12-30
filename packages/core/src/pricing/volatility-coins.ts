/**
 * The numbers of the price model, coin by coin.
 *
 * Every coin has its own daily rhythm, its own memory and its own size of an
 * ordinary move. Bitcoin's numbers were fitted first and stay as they are.
 * research/model/export_coins.py fits the other coins on their own official
 * index and writes volatility-coins.json.
 *
 * A coin without numbers has no odds of its own. Bitcoin's would be wrong for it.
 * `modelProblem` says so in words. A market whose price nobody here knows has no coin
 * at all: `coinOf` gives null for it, and never Bitcoin.
 */
import type { MarketSpec } from "../market"
import fitted from "./volatility-coins.json" with { type: "json" }
import bitcoin from "./volatility-params.json" with { type: "json" }

export interface CoinModel {
  /** How lively each hour usually is, UTC: 0 to 23 on weekdays, 24 to 47 at weekends. 1 is average. */
  hours: readonly number[]
  /** The same for each minute of the hour. */
  minutes: readonly number[]
  /** How many minutes back each average of past moves looks. */
  lags: readonly number[]
  /** A recent average counts as at least this share of the 24-hour average. */
  quietFloor: number
  /** And so does the forecast. */
  levelFloor: number
  /** For each horizon in minutes: a constant, then one weight for each of `lags`. */
  horizons: readonly { minutes: number; weights: readonly number[] }[]
  /** One standard deviation over 15 minutes on an ordinary day, as a share of the price. */
  ordinaryMove: number
  /** Strikes further apart than this many dollars are different bets. */
  twinGap: number
  /**
   * How far our own estimate of the index is from the official average, as a share
   * of the price (one standard deviation). The official index has no such error.
   */
  estimateError: number
}

/** A market of a known kind that names no coin is a Bitcoin market. See `coinOf` for one of an unknown kind. */
export const BITCOIN = "BTC"

/**
 * Bitcoin's rhythm and memory are in volatility-params.json. Its ordinary move
 * is 0.18% of the price. Its twin gap comes from the study of the hourly levels.
 * Its estimate error was measured on 94 settled windows with Kraken and Bitstamp
 * prices.
 */
export const BITCOIN_MODEL: CoinModel = {
  ...bitcoin,
  ordinaryMove: 0.0018,
  twinGap: 15,
  estimateError: 0.7e-4,
}

const others: Readonly<Record<string, CoinModel>> = fitted
const MODELS: ReadonlyMap<string, CoinModel> = new Map([
  ...Object.entries(others),
  [BITCOIN, BITCOIN_MODEL],
])

/** The coins that have numbers, Bitcoin first. */
export const MODELLED_COINS: readonly string[] = [
  BITCOIN,
  ...Object.keys(others).filter((coin) => coin !== BITCOIN),
]

/**
 * The numbers of one coin, named as Kalshi names it in a series: "BTC", "ETH",
 * "SOL". Null for a coin that has none yet: fit it with
 * research/model/export_coins.py. Null too for what `coinOf` does not know.
 */
export const modelOf = (coin: string | null = BITCOIN): CoinModel | null =>
  coin === null ? null : (MODELS.get(coin) ?? null)

/** Why a market of an unknown kind gets neither odds nor an order. The order check and the pages say it too. */
export const UNKNOWN_PRICE =
  "ktrader does not know which price decides this contract, so it has no odds for it and buys nothing there."

/**
 * Why a coin gets no odds of our own, in words for a person. Null when it has
 * numbers. Show it wherever a coin is chosen for the bot or for a test on the
 * past: without it such a coin only looks quiet. Null for a coin is what `coinOf` says
 * of a market whose price is not known.
 */
export const modelProblem = (coin: string | null = BITCOIN): string | null =>
  coin === null
    ? UNKNOWN_PRICE
    : MODELS.has(coin)
      ? null
      : `The price model has no numbers for ${coin} yet, so ${coin} gets no odds of our own. Fit them with research/model/export_coins.py.`

/**
 * The coin a market is about, or null when nobody here knows it.
 *
 * Bitcoin's markets are saved without a coin, and so is a market of a series that this
 * code has no row for. The kind tells them apart: only a series with a row has one
 * (`specFrom` in packages/kalshi/src/normalize.ts). Taking the second for Bitcoin would
 * give a contract on oil the odds of Bitcoin's price.
 */
export const coinOf = ({
  coin,
  kind,
}: Pick<MarketSpec, "coin" | "kind">): string | null =>
  coin ?? (kind === "other" ? null : BITCOIN)
