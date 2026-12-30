/**
 * The one list of Kalshi's series: what each is about, which class that belongs
 * to, what its contracts ask and how long they last. With the assets and the
 * coins behind them. Safe in the browser.
 *
 * This file is data and nothing else. Two things follow from it:
 *
 * - **What the pages and the agent call a contract, and group it by**, for every
 *   row of `KALSHI_SERIES` (`contract-kinds.ts`). A new kind of contract is one row.
 *   Its asset is a coin of `COINS`, or one row of `ASSETS`.
 * - **What is heard, kept, learned from and may be traded**, for the rows that
 *   are up-or-down contracts of a coin of `COINS`, and for them alone
 *   (`UPDOWN_SERIES` in `coins.ts`). A coin has an official index, and all of
 *   that needs one. A series of any other asset is named here and no more:
 *   nothing reads its prices, and no bot trades it.
 *
 * So another coin is its row in `COINS` and the row of its series. A series of
 * another length, such as five minutes, is one more row of `KALSHI_SERIES`.
 *
 * Every fact is Kalshi's own and was read there: a series and its title from
 * `GET /series/<ticker>`, the id of an index from the documentation of the
 * `cfbenchmarks_value` channel, the decimals of a reading and the series that
 * draws the index from `GET /live_data/events/<event>`, and the decimals of a
 * result from the strikes and results of the series' settled markets.
 *
 * A row here says nothing about what a rule earns on a series. What a rule made
 * in its tests is on the pages that show results.
 */

/** The classes of what a contract is about, in the order of the pages. */
export const CLASSES = [
  { id: "crypto", name: "Crypto" },
  { id: "currencies", name: "Currencies" },
  { id: "stock-indexes", name: "Stock indexes" },
  { id: "commodities", name: "Commodities" },
  { id: "interest-rates", name: "Interest rates" },
] as const
export type ClassId = (typeof CLASSES)[number]["id"]

/** Something with a price that is no coin. */
export interface Asset {
  /** A short name of its own, also different from every `Coin.id`: "EURUSD". It stands in addresses. */
  id: string
  /** What a person reads: "Euro". */
  name: string
  class: ClassId
}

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

/**
 * What the contracts of a series ask: whether a price ends at or above where it
 * began, whether it ends above a level, or whether it ends within a range.
 */
export type ContractKind = "updown" | "above" | "range"

/** One of Kalshi's series of contracts. */
export interface KalshiSeries {
  /** Kalshi's ticker of the series: "KXETH15M". */
  series: string
  /** `Coin.id` or `Asset.id` of what it is about. */
  asset: string
  kind: ContractKind
  /**
   * The time from one close to the next. An up-or-down contract trades just as
   * long, and closes on a multiple of it. Levels and ranges can trade for longer.
   */
  minutes: number
  /** Kalshi's title of the series, which its links are made from. */
  title: string
  /**
   * True when a rule was tested on this series' own history. Left out: none
   * was yet. An up-or-down series of a coin is heard, kept and learned from
   * either way: `TESTED_SERIES` in `coins.ts` is the list for whoever offers
   * series to trade.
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

/** Everything else that a series here is about. */
export const ASSETS: readonly Asset[] = [
  { id: "EURUSD", name: "Euro", class: "currencies" },
  { id: "SPX", name: "S&P 500", class: "stock-indexes" },
  { id: "NDX", name: "Nasdaq-100", class: "stock-indexes" },
  { id: "GOLD", name: "Gold", class: "commodities" },
  { id: "SILVER", name: "Silver", class: "commodities" },
  { id: "WTI", name: "US oil", class: "commodities" },
  { id: "BRENT", name: "Brent oil", class: "commodities" },
  { id: "US10Y", name: "10-year Treasury", class: "interest-rates" },
]

/** Bitcoin's 15-minute series first: it is the series for whoever names none. */
export const KALSHI_SERIES: readonly KalshiSeries[] = [
  {
    series: "KXBTC15M",
    asset: "BTC",
    kind: "updown",
    minutes: 15,
    title: "BTC 15 min",
    tested: true,
  },
  {
    series: "KXETH15M",
    asset: "ETH",
    kind: "updown",
    minutes: 15,
    title: "ETH 15 min",
    tested: true,
  },
  {
    series: "KXSOL15M",
    asset: "SOL",
    kind: "updown",
    minutes: 15,
    title: "SOL 15 min",
    tested: true,
  },
  {
    series: "KXXRP15M",
    asset: "XRP",
    kind: "updown",
    minutes: 15,
    title: "XRP 15 min",
    tested: true,
  },
  {
    series: "KXDOGE15M",
    asset: "DOGE",
    kind: "updown",
    minutes: 15,
    title: "DOGE 15 min",
  },
  {
    series: "KXHYPE15M",
    asset: "HYPE",
    kind: "updown",
    minutes: 15,
    title: "HYPE 15 min",
  },
  {
    series: "KXBNB15M",
    asset: "BNB",
    kind: "updown",
    minutes: 15,
    title: "BNB 15 min",
  },
  {
    series: "KXZEC15M",
    asset: "ZEC",
    kind: "updown",
    minutes: 15,
    title: "Zcash 15min",
  },
  {
    series: "KXNEAR15M",
    asset: "NEAR",
    kind: "updown",
    minutes: 15,
    title: "NEAR 15m",
  },
  {
    series: "KXBTCD",
    asset: "BTC",
    kind: "above",
    minutes: 60,
    title: "Bitcoin price Above/below",
  },
  {
    series: "KXBTC",
    asset: "BTC",
    kind: "range",
    minutes: 60,
    title: "Bitcoin range",
  },
  {
    series: "KXEURUSD15M",
    asset: "EURUSD",
    kind: "updown",
    minutes: 15,
    title: "15-minute EURUSD",
  },
  {
    series: "KXEURUSDAH",
    asset: "EURUSD",
    kind: "above",
    minutes: 60,
    title: "EURUSD hourly",
  },
  {
    series: "KXINX15M",
    asset: "SPX",
    kind: "updown",
    minutes: 15,
    title: "S&P 500 15-minute",
  },
  {
    series: "KXINXU",
    asset: "SPX",
    kind: "above",
    minutes: 60,
    title: "S&P 500 above/below",
  },
  {
    series: "KXNDQ15M",
    asset: "NDX",
    kind: "updown",
    minutes: 15,
    title: "Nasdaq 100 15-minute",
  },
  {
    series: "KXGOLD15M",
    asset: "GOLD",
    kind: "updown",
    minutes: 15,
    title: "Gold 15-minute",
  },
  {
    series: "KXSILVER15M",
    asset: "SILVER",
    kind: "updown",
    minutes: 15,
    title: "Silver 15-minute",
  },
  {
    series: "KXWTI15M",
    asset: "WTI",
    kind: "updown",
    minutes: 15,
    title: "WTI 15-minute",
  },
  {
    series: "KXBRENT15M",
    asset: "BRENT",
    kind: "updown",
    minutes: 15,
    title: "Brent 15-minute",
  },
  {
    series: "KX10YRRATE15M",
    asset: "US10Y",
    kind: "updown",
    minutes: 15,
    title: "10-year Treasury yield 15-minute",
  },
]
