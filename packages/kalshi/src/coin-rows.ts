/**
 * The underlyings, which are the prices that contracts are about, and the series of
 * contracts that ask whether such a price ends a stretch of minutes at or above where
 * it began. Safe in the browser.
 *
 * This file is data and nothing else. Tickers, datasets, what the app learns,
 * live prices, trading hours and what a bot may trade all follow from it. To follow
 * another underlying, add its row to `COINS` and the row of its series to
 * `UPDOWN_SERIES`. A series of another length, such as five minutes, is one more row
 * of `UPDOWN_SERIES`. `coins.ts` has the questions that the rest of the code asks.
 *
 * A row is followed only when its settling price is one that code here reads
 * (`isFollowed` in `coins.ts`). Any other is a row and nothing more: its contracts get
 * no odds and no order, and nothing takes them for a coin's.
 *
 * Every fact is Kalshi's own and was read there: a series and its title from
 * `GET /series/<ticker>`, the id of an index from the documentation of the
 * `cfbenchmarks_value` channel, the decimals of a reading and the series that
 * draws the index from `GET /live_data/events/<event>`, and the decimals of a
 * result from the strikes and results of the series' settled markets.
 *
 * A row here says nothing about what a rule earns on it. What a rule made
 * in its tests is on the pages that show results.
 */
import type { TradingHours } from "@ktrader/core/trading-hours"

/**
 * One underlying. All of them are coins today, and stored markets call its id
 * `coin`, so the name stays: a currency or a stock index with a row is a `Coin` too.
 */
export interface Coin {
  /** A short name of its own. For a coin, the symbol as Kalshi writes it in a series: "ETH". */
  id: string
  /** What a person reads: "Ethereum". */
  name: string
  /** What its price counts. A currency, a metal and oil are in dollars like a coin. */
  unit: "dollars" | "points" | "percent"
  /**
   * How many decimals of the unit Kalshi rounds the settling price to before it
   * becomes a strike or a result. More than a reading has for a coin that costs
   * little: there a whole cent is more than a usual move.
   */
  decimals: number
  /**
   * Who makes the price that settles its contracts. "cfbenchmarks" is Kalshi's
   * `cfbenchmarks_value` channel, and the only one that is read here so far.
   */
  source: string
  /** The id of that price at its source. */
  index: string
  /** How many decimals one reading of it has. */
  indexDecimals: number
  /** What settles a contract: the average of the 60 readings before its close, or the one reading at it. The odds know the average only. */
  settlesOn: "average" | "reading"
  /** When the price is made. Contracts close, and time counts for the forecast, in these hours alone. */
  tradingHours: TradingHours
  /**
   * The series whose events draw the index, which is where the index of the past
   * comes from. An hourly series draws three hours on each event, a series of
   * shorter contracts one hour. Hourly is the cheaper one to read.
   */
  chart: string
  /** What the exchanges call it in its pair with the dollar: "ETH". Null: they do not trade it, so nothing stands in for the index. */
  pair: string | null
  /**
   * The exchanges whose price of that pair stands in while the index is
   * missing: "kraken", "bitstamp". Left out: both, which list every coin here.
   */
  exchanges?: readonly string[]
  /**
   * True when that stand-in was checked against what the contracts settled on.
   * Only then may it be traded on. Left out: not checked, so the official index
   * alone is.
   */
  estimateChecked?: boolean
}

/** One series of contracts on whether a price ends a window at or above where it began. */
export interface UpDownSeries {
  /** Kalshi's ticker of the series: "KXETH15M". */
  series: string
  /** `Coin.id` of what it is about: the series is one of its families. */
  coin: string
  /** How long one contract trades. Contracts close on every multiple of it. */
  minutes: number
  /** Kalshi's title of the series, which its links are made from. */
  title: string
  /**
   * True when a rule was tested on this series' own history. Left out: none
   * was yet. Every series is heard, kept and learned from either way:
   * `TESTED_SERIES` in `coins.ts` is the list for whoever offers series to trade.
   */
  tested?: boolean
}

/** Bitcoin first: it is the coin for whoever names none. */
export const COINS: readonly Coin[] = [
  {
    id: "BTC",
    name: "Bitcoin",
    unit: "dollars",
    decimals: 2,
    source: "cfbenchmarks",
    index: "BRTI",
    indexDecimals: 2,
    settlesOn: "average",
    tradingHours: "always",
    chart: "KXBTCD",
    pair: "BTC",
    // On 91 settlements: see `index-estimate.ts` in the feeds package.
    estimateChecked: true,
  },
  {
    id: "ETH",
    name: "Ethereum",
    unit: "dollars",
    decimals: 2,
    source: "cfbenchmarks",
    index: "ETHUSD_RTI",
    indexDecimals: 2,
    settlesOn: "average",
    tradingHours: "always",
    chart: "KXETHD",
    pair: "ETH",
  },
  {
    id: "SOL",
    name: "Solana",
    unit: "dollars",
    decimals: 4,
    source: "cfbenchmarks",
    index: "SOLUSD_RTI",
    indexDecimals: 2,
    settlesOn: "average",
    tradingHours: "always",
    chart: "KXSOLD",
    pair: "SOL",
  },
  {
    id: "XRP",
    name: "XRP",
    unit: "dollars",
    decimals: 4,
    source: "cfbenchmarks",
    index: "XRPUSD_RTI",
    indexDecimals: 5,
    settlesOn: "average",
    tradingHours: "always",
    chart: "KXXRPD",
    pair: "XRP",
  },
  {
    id: "DOGE",
    name: "Dogecoin",
    unit: "dollars",
    // Kalshi cuts the strike's number to six decimals: `specFrom` takes the full one.
    decimals: 7,
    source: "cfbenchmarks",
    index: "DOGEUSD_RTI",
    indexDecimals: 6,
    settlesOn: "average",
    tradingHours: "always",
    chart: "KXDOGED",
    pair: "DOGE",
  },
  {
    id: "HYPE",
    name: "Hyperliquid",
    unit: "dollars",
    decimals: 4,
    source: "cfbenchmarks",
    index: "HYPEUSD_RTI",
    indexDecimals: 4,
    settlesOn: "average",
    tradingHours: "always",
    chart: "KXHYPED",
    pair: "HYPE",
  },
  {
    id: "BNB",
    name: "BNB",
    unit: "dollars",
    decimals: 2,
    source: "cfbenchmarks",
    index: "BNBUSD_RTI",
    indexDecimals: 3,
    settlesOn: "average",
    tradingHours: "always",
    chart: "KXBNBD",
    pair: "BNB",
  },
  // Kalshi lists no hourly contracts of Zcash or NEAR. Their own 15-minute events draw the index.
  {
    id: "ZEC",
    name: "Zcash",
    unit: "dollars",
    decimals: 4,
    source: "cfbenchmarks",
    index: "ZECUSD_RTI",
    indexDecimals: 4,
    settlesOn: "average",
    tradingHours: "always",
    chart: "KXZEC15M",
    pair: "ZEC",
  },
  {
    id: "NEAR",
    name: "NEAR",
    unit: "dollars",
    decimals: 4,
    source: "cfbenchmarks",
    index: "NEARUSD_RTI",
    indexDecimals: 4,
    settlesOn: "average",
    tradingHours: "always",
    chart: "KXNEAR15M",
    pair: "NEAR",
  },
]

/** Bitcoin's 15-minute series first: it is the series for whoever names none. */
export const UPDOWN_SERIES: readonly UpDownSeries[] = [
  {
    series: "KXBTC15M",
    coin: "BTC",
    minutes: 15,
    title: "BTC 15 min",
    tested: true,
  },
  {
    series: "KXETH15M",
    coin: "ETH",
    minutes: 15,
    title: "ETH 15 min",
    tested: true,
  },
  {
    series: "KXSOL15M",
    coin: "SOL",
    minutes: 15,
    title: "SOL 15 min",
    tested: true,
  },
  {
    series: "KXXRP15M",
    coin: "XRP",
    minutes: 15,
    title: "XRP 15 min",
    tested: true,
  },
  { series: "KXDOGE15M", coin: "DOGE", minutes: 15, title: "DOGE 15 min" },
  { series: "KXHYPE15M", coin: "HYPE", minutes: 15, title: "HYPE 15 min" },
  { series: "KXBNB15M", coin: "BNB", minutes: 15, title: "BNB 15 min" },
  { series: "KXZEC15M", coin: "ZEC", minutes: 15, title: "Zcash 15min" },
  { series: "KXNEAR15M", coin: "NEAR", minutes: 15, title: "NEAR 15m" },
]
