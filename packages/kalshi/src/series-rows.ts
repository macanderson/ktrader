/**
 * The one list of Kalshi's series: what each is about, which class that belongs
 * to, what its contracts ask and how long they last. With the underlyings behind
 * them, which are the prices that contracts are about. Safe in the browser.
 *
 * This file is data and nothing else. Two things follow from it:
 *
 * - **What the pages and the agent call a contract, and group it by**, for every
 *   row of `KALSHI_SERIES` (`contract-kinds.ts`). A new kind of contract is one row.
 *   What it is about is a row of `COINS`, or one of `ASSETS`.
 * - **What is heard, kept, learned from and may be traded**, for the rows that
 *   are up-or-down contracts of a row of `COINS`, and for them alone
 *   (`UPDOWN_SERIES` in `coins.ts`): datasets, live prices, trading hours. A row of
 *   `ASSETS` is a name and no more. Its price is only saved for studies
 *   (`underlying-charts.ts`), and no bot trades it.
 *
 * So another underlying is its row in `COINS` and the row of its series. It leaves
 * `ASSETS` when it gets one. A series of another length, such as five minutes, is one
 * more row of `KALSHI_SERIES`. `coins.ts` has the questions that the rest of the code
 * asks.
 *
 * A row of `COINS` whose `source` is "pyth" is a third case (`PACKAGE_SERIES` in
 * `coins.ts`): a bot can follow it for the odds of a package, and no list of followed
 * series has it.
 *
 * A row of `COINS` is followed only when its settling price is one that code here reads
 * (`isFollowed` in `coins.ts`). Any other is a row and nothing more: its contracts get
 * no odds and no order, and nothing takes them for a coin's.
 *
 * Every fact is Kalshi's own and was read there: a series and its title from
 * `GET /series/<ticker>`, the id of an index from the documentation of the
 * `cfbenchmarks_value` channel, the decimals of a reading and the series that
 * draws the index from `GET /live_data/events/<event>`, the decimals of a
 * result from the strikes and results of the series' settled markets, and how a
 * ticker ends from `GET /markets?series_ticker=<ticker>`. Of KXNDQ15M no market was
 * found there, so how its tickers end is not known.
 *
 * A row here says nothing about what a rule earns on a series. What a rule made
 * in its tests is on the pages that show results.
 */
import type { TradingHours } from "@ktrader/core/trading-hours"

import { CURRENCIES } from "./underlying-charts"

/** The classes of what a contract is about, in the order of the pages. */
export const CLASSES = [
  { id: "crypto", name: "Crypto" },
  { id: "currencies", name: "Currencies" },
  { id: "stock-indexes", name: "Stock indexes" },
  { id: "commodities", name: "Commodities" },
  { id: "interest-rates", name: "Interest rates" },
] as const
export type ClassId = (typeof CLASSES)[number]["id"]

/** Something whose price no page, model or bot reads yet. Pages can name it. */
export interface Asset {
  /** A short name of its own, also different from every `Coin.id`: "EURUSD". It stands in addresses. */
  id: string
  /** What a person reads: "Euro". */
  name: string
  class: ClassId
}

/**
 * One underlying. All of them are coins today, and stored markets call its id
 * `coin`, so the name stays: a currency or a stock index with a row is a `Coin` too.
 */
export interface Coin {
  /** A short name of its own. For a coin, the symbol as Kalshi writes it in a series: "ETH". */
  id: string
  /** What a person reads: "Ethereum". */
  name: string
  /** The class that its contracts are grouped under. Left out: crypto. */
  class?: ClassId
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
   * `cfbenchmarks_value` channel, and the only one that `coins.ts` follows. "pyth" has
   * no channel here: such a row is for the odds of a package alone.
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
   * The digits that every market ticker of an up-or-down series ends in, where they are
   * not the minute of its close. Left out: they are that minute. Kalshi ends every
   * 15-minute currency contract in "-30": KXEURUSD15M-26DEC021245-30 closes at 12:45 PM.
   */
  tickerEnd?: "30"
  /**
   * True when a rule was tested on this series' own history. Left out: none
   * was yet. An up-or-down series of a coin is heard, kept and learned from
   * either way: `TESTED_SERIES` in `coins.ts` is the list for whoever offers
   * series to trade.
   */
  tested?: boolean
}

/**
 * An exchange rate, under the id of its chart in `underlying-charts.ts`. A contract is on
 * the one value at its close, and a result has the decimals that the contract's terms
 * name (a market says its own under `custom_strike`). Nothing reads `indexDecimals` of
 * such a row: they are the usual ones of the source's feed and were not checked.
 */
function currency(
  id: string,
  name: string,
  decimals: number,
  indexDecimals: number
): Coin {
  return {
    ...{ id, name, class: "currencies", unit: "dollars", source: "pyth" },
    ...{ decimals, indexDecimals, index: id, settlesOn: "reading" },
    ...{ tradingHours: CURRENCIES, chart: `KX${id}15M`, pair: null },
  }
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
  currency("EURUSD", "Euro", 4, 5),
  currency("USDJPY", "US dollar in Japanese yen", 2, 3),
  currency("GBPUSD", "British pound", 4, 5),
  currency("USDCAD", "US dollar in Canadian dollars", 4, 5),
  currency("AUDUSD", "Australian dollar", 4, 5),
]

/** Everything else that a series here is about. */
export const ASSETS: readonly Asset[] = [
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
  // The hourly levels of the other coins: a name and a link. No bot hears them (`BITCOIN_HOURLY` in `coins.ts`).
  {
    series: "KXETHD",
    asset: "ETH",
    kind: "above",
    minutes: 60,
    title: "Ethereum price Above/below",
  },
  {
    series: "KXSOLD",
    asset: "SOL",
    kind: "above",
    minutes: 60,
    title: "SOL Directional",
  },
  {
    series: "KXXRPD",
    asset: "XRP",
    kind: "above",
    minutes: 60,
    title: "XRP Price above/below",
  },
  {
    series: "KXDOGED",
    asset: "DOGE",
    kind: "above",
    minutes: 60,
    title: "Dogecoin price Above/below",
  },
  {
    series: "KXHYPED",
    asset: "HYPE",
    kind: "above",
    minutes: 60,
    title: "Hype Directional",
  },
  {
    series: "KXBNBD",
    asset: "BNB",
    kind: "above",
    minutes: 60,
    title: "BNB Directional",
  },
  {
    series: "KXEURUSD15M",
    asset: "EURUSD",
    kind: "updown",
    minutes: 15,
    title: "15-minute EURUSD",
    tickerEnd: "30",
  },
  {
    series: "KXEURUSDAH",
    asset: "EURUSD",
    kind: "above",
    minutes: 60,
    title: "EURUSD hourly",
  },
  {
    series: "KXUSDJPY15M",
    asset: "USDJPY",
    kind: "updown",
    minutes: 15,
    title: "Fifteen-min USDJPY",
    tickerEnd: "30",
  },
  {
    series: "KXGBPUSD15M",
    asset: "GBPUSD",
    kind: "updown",
    minutes: 15,
    title: "15-minute GBPUSD",
    tickerEnd: "30",
  },
  {
    series: "KXUSDCAD15M",
    asset: "USDCAD",
    kind: "updown",
    minutes: 15,
    title: "15-minute USDCAD",
    tickerEnd: "30",
  },
  {
    series: "KXAUDUSD15M",
    asset: "AUDUSD",
    kind: "updown",
    minutes: 15,
    title: "15-minute AUDUSD",
    tickerEnd: "30",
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
