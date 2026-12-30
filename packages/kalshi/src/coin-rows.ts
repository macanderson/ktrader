/**
 * The coins ktrader follows, and their series of contracts that ask whether a
 * coin ends a stretch of minutes at or above where it began. Safe in the browser.
 *
 * This file is data and nothing else. Tickers, datasets, what the app learns,
 * live prices and what a bot may trade all follow from it. To follow another
 * coin, add its row to `COINS` and the row of its series to `UPDOWN_SERIES`. A
 * series of another length, such as five minutes, is one more row of
 * `UPDOWN_SERIES`. `coins.ts` has the questions that the rest of the code asks.
 *
 * Every fact is Kalshi's own and was read there: a series and its title from
 * `GET /series/<ticker>`, the id of an index from the documentation of the
 * `cfbenchmarks_value` channel, the decimals of a reading and the series that
 * draws the index from `GET /live_data/events/<event>`, and the decimals of a
 * result from the strikes and results of the series' settled markets.
 *
 * A row here says nothing about what a rule earns on a coin. What a rule made
 * in its tests is on the pages that show results.
 */

export interface Coin {
  /** The symbol as Kalshi writes it in a series: "ETH". */
  id: string
  /** What a person reads: "Ethereum". */
  name: string
  /** The id of its official index on Kalshi's `cfbenchmarks_value` channel. */
  index: string
  /** How many decimals one reading of that index has. */
  indexDecimals: number
  /**
   * How many decimals of a dollar Kalshi rounds the average of 60 readings to
   * before it becomes a strike or a result. More than a reading has for a coin
   * that costs little: there a whole cent is more than a usual move.
   */
  decimals: number
  /**
   * The series whose events draw the index, which is where the index of the past
   * comes from. An hourly series draws three hours on each event, a series of
   * shorter contracts one hour. Hourly is the cheaper one to read.
   */
  chart: string
  /**
   * The exchanges whose price of the coin in dollars stands in while the index
   * is missing: "kraken", "bitstamp". Left out: both, which list every coin here.
   */
  exchanges?: readonly string[]
  /**
   * True when that stand-in was checked against what the coin's contracts
   * settled on. Only then may it be traded on. Left out: not checked, so the
   * coin is traded on the official index alone.
   */
  estimateChecked?: boolean
}

/** One series of contracts on whether a coin ends a window at or above where it began. */
export interface UpDownSeries {
  /** Kalshi's ticker of the series: "KXETH15M". */
  series: string
  /** `Coin.id` of the coin it is about. */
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
    index: "BRTI",
    indexDecimals: 2,
    decimals: 2,
    chart: "KXBTCD",
    // On 91 settlements: see `index-estimate.ts` in the feeds package.
    estimateChecked: true,
  },
  {
    id: "ETH",
    name: "Ethereum",
    index: "ETHUSD_RTI",
    indexDecimals: 2,
    decimals: 2,
    chart: "KXETHD",
  },
  {
    id: "SOL",
    name: "Solana",
    index: "SOLUSD_RTI",
    indexDecimals: 2,
    decimals: 4,
    chart: "KXSOLD",
  },
  {
    id: "XRP",
    name: "XRP",
    index: "XRPUSD_RTI",
    indexDecimals: 5,
    decimals: 4,
    chart: "KXXRPD",
  },
  {
    id: "DOGE",
    name: "Dogecoin",
    index: "DOGEUSD_RTI",
    indexDecimals: 6,
    // Kalshi cuts the strike's number to six decimals: `specFrom` takes the full one.
    decimals: 7,
    chart: "KXDOGED",
  },
  {
    id: "HYPE",
    name: "Hyperliquid",
    index: "HYPEUSD_RTI",
    indexDecimals: 4,
    decimals: 4,
    chart: "KXHYPED",
  },
  {
    id: "BNB",
    name: "BNB",
    index: "BNBUSD_RTI",
    indexDecimals: 3,
    decimals: 2,
    chart: "KXBNBD",
  },
  // Kalshi lists no hourly contracts of Zcash or NEAR. Their own 15-minute events draw the index.
  {
    id: "ZEC",
    name: "Zcash",
    index: "ZECUSD_RTI",
    indexDecimals: 4,
    decimals: 4,
    chart: "KXZEC15M",
  },
  {
    id: "NEAR",
    name: "NEAR",
    index: "NEARUSD_RTI",
    indexDecimals: 4,
    decimals: 4,
    chart: "KXNEAR15M",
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
