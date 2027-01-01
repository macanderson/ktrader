/**
 * What is recorded: the contract families, the coins behind them and the names
 * of the streams that are not contracts.
 */
import { newYork } from "@ktrader/core"

/** The families of the owner's brief. A shift on Vercel records these and no more: each one costs there. */
export const FIRST_FAMILIES = [
  "KXBTC15M",
  "KXBTCD",
  "KXETH15M",
  "KXSOL15M",
  "KXXRP15M",
  "KXCRYPTOLEAD15M",
] as const

/**
 * Families that rest at night, at weekends or on holidays. One without an open
 * market is no fault then: its file for the hour is empty, no gap stays open and
 * the nightly line names it under "Expected". Every other family is on a coin and
 * trades at all hours: when Kalshi lists nothing for one, the line says so at once.
 */
const RESTING = ["KXGOLD15M", "KXSILVER15M", "KXWTI15M", "KXBRENT15M"] as const
const MORE_RESTING = [
  "KXNATGAS15M",
  "KXCOPPER15M",
  "KXPLATINUM15M",
  "KXPALLADIUM15M",
  "KXEURUSD15M",
  "KXUSDJPY15M",
  "KXGBPUSD15M",
  "KXUSDCAD15M",
  "KXAUDUSD15M",
  "KXUSDMXN15M",
  "KXINX15M",
  "KX2YRRATE15M",
  "KX5YRRATE15M",
  "KX10YRRATE15M",
  "KX30YRRATE15M",
  "KXGOLDH",
  "KXINXU",
] as const

/**
 * What the recorder on its server records when `RECORDER_FAMILIES` is not set:
 * short markets that a bot may trade one day, because past order books cannot be
 * had later. One file per family and hour. The index of every coin among them is
 * recorded too (`INDEX_IDS`). The prices behind the resting families are not.
 *
 * A merge that adds a name here switches it on at the server by itself ("New
 * versions" in docs/recorder-on-aws.md). It costs storage every month and takes
 * from the disk that the bots use too, so a new family goes to `MORE_FAMILIES`.
 *
 * After a lost connection the lists are read in this order.
 */
export const FAMILIES = [
  ...FIRST_FAMILIES,
  "KXBTC5M",
  "KXDOGE15M",
  "KXHYPE15M",
  "KXZEC15M",
  "KXBNB15M",
  "KXNEAR15M",
  ...RESTING,
] as const

/**
 * More short contracts that people trade. The server records them only when
 * `RECORDER_FAMILIES` there names them, which waits for the owner's yes to the
 * cost: "More families" in apps/recorder/README.md has the line to set.
 *
 * Left out: hourly ladders that hardly trade, such as those on yields,
 * currencies, silver and oil, the hourly ranges of a coin, whose rungs its
 * ladder has already, and `KXNASDAQ100U`. At night that one has more contracts
 * open than all of these together, and each book is read again in full every
 * `RECORDER_VERIFY_SECONDS`, which would hold up Bitcoin's changes on the same
 * connection. `apps/tape` stores every market.
 */
export const MORE_FAMILIES = ["KXETHD", "KXSOLD", ...MORE_RESTING] as const

/** Whether a family has days without a market. */
export const rests = (family: string): boolean =>
  [...RESTING, ...MORE_RESTING].some((one) => one === family)

/** The coins whose official index and exchange prices are recorded, on the server and in a shift on Vercel. */
export const COINS = ["BTC", "ETH", "SOL", "XRP"] as const
export type Coin = (typeof COINS)[number]

/**
 * The coins whose official index the server records: every coin with a family above.
 * A shift on Vercel keeps to `COINS`. The first four stay in front, because
 * `IndexFeed` lets go of the names at the end first when Kalshi does not take them all.
 */
export const INDEX_COINS = [
  ...COINS,
  "DOGE",
  "HYPE",
  "ZEC",
  "BNB",
  "NEAR",
] as const
export type IndexCoin = (typeof INDEX_COINS)[number]

/**
 * Whether a missing official index of this coin is a fault. Kalshi may not send that
 * of a coin outside `COINS`: health and the nightly line then say so as expected.
 */
export const needsIndex = (coin: string): boolean =>
  COINS.some((one) => one === coin)

/** The official index of every coin, one reading a second. */
export const INDEX_STREAM = "INDEX"
/** Best prices on Kraken and Bitstamp. */
export const SPOT_STREAM = "SPOT"

/**
 * What Kalshi calls the official index of each coin on its socket:
 * https://docs.kalshi.com/websockets/cfbenchmarks-value. It says too that an index in
 * its table may not be sent. Those of `COINS` were seen to arrive.
 */
export const INDEX_IDS: Readonly<Record<IndexCoin, string>> = {
  BTC: "BRTI",
  ETH: "ETHUSD_RTI",
  SOL: "SOLUSD_RTI",
  XRP: "XRPUSD_RTI",
  DOGE: "DOGEUSD_RTI",
  HYPE: "HYPEUSD_RTI",
  ZEC: "ZECUSD_RTI",
  BNB: "BNBUSD_RTI",
  NEAR: "NEARUSD_RTI",
}

/** The pair of each coin against the dollar, in Kraken's and in Bitstamp's words. */
export const KRAKEN_SYMBOLS: Readonly<Record<Coin, string>> = {
  BTC: "BTC/USD",
  ETH: "ETH/USD",
  SOL: "SOL/USD",
  XRP: "XRP/USD",
}
export const BITSTAMP_PAIRS: Readonly<Record<Coin, string>> = {
  BTC: "btcusd",
  ETH: "ethusd",
  SOL: "solusd",
  XRP: "xrpusd",
}

/** The family a market or event ticker belongs to: everything before the first hyphen. */
export const familyOf = (ticker: string): string =>
  ticker.split("-", 1)[0] ?? ""

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** The longest any of these contracts trades is a week and an hour. */
const LONGEST = 8 * 24 * HOUR
/**
 * Ladders with a new set of prices every hour, most of which nobody trades, and
 * how long their hourly contracts trade at most. Kalshi lists up to 300 prices
 * for each hour, two days ahead, and a list costs a request for every 1,000 of
 * them: read to the end every five minutes, these lists would take most of what
 * `RECORDER_REST_TOKENS_PER_SECOND` allows. Kalshi has contracts of a day or a week
 * under the same name, and `recordedFrom` says when those are recorded. Monday's
 * contracts on a stock index open on Friday, so that ladder is short anyway but its
 * contracts are not.
 */
const LADDERS: Readonly<Record<string, number>> = {
  KXETHD: 3 * HOUR,
  KXSOLD: 3 * HOUR,
  KXGOLDH: 3 * HOUR,
  KXINXU: LONGEST,
}

/** Whether most contracts of a family are never traded. */
export const isLadder = (family: string): boolean =>
  Object.hasOwn(LADDERS, family)

/** How far ahead a family's contracts are listed. The nightly check has to look as far as the recorder. */
export const horizonOf = (family: string): number => LADDERS[family] ?? LONGEST

/**
 * Whether a family can have contracts that trade longer than its lists reach. One
 * that is only named in the news may be such a contract.
 */
export const hasLonger = (family: string): boolean =>
  horizonOf(family) < LONGEST

/**
 * From when on a contract is recorded: from its opening, and at once (null) while
 * Kalshi has not said when that is (`hasLonger`).
 *
 * A ladder's contract of a day or a week is recorded in its last hour only. On Ether
 * and Solana Kalshi lists no hourly contract that closes at 17:00 in New York. That
 * of the day, or on Fridays that of the week, closes then in its place: without it,
 * that hour of every day would have no order book.
 */
export const recordedFrom = (
  family: string,
  openTs: number | null,
  closeTs: number | null
): number | null =>
  isLadder(family) &&
  openTs !== null &&
  closeTs !== null &&
  closeTs - openTs > horizonOf(family)
    ? closeTs - HOUR
    : openTs

/** Kalshi does not keep to the second. */
const MAINTENANCE_SLACK = 5 * MINUTE

/**
 * Kalshi's weekly maintenance: Thursdays from 3:00 to 5:00 AM in New York. The
 * exchange is down then, so a lost connection is no fault of ours. Five minutes
 * on each side.
 */
export function inMaintenance(ts: number): boolean {
  return [ts - MAINTENANCE_SLACK, ts, ts + MAINTENANCE_SLACK].some((moment) => {
    const { weekday, hour } = newYork(moment)
    return weekday === 4 && hour >= 3 && hour < 5
  })
}

/** The same times as stretches, for every maintenance that begins between two moments. */
export function maintenanceBetween(
  from: number,
  to: number
): { start: number; end: number }[] {
  const windows: { start: number; end: number }[] = []
  // New York is whole hours from UTC, so the maintenance begins on a full hour.
  for (let ts = Math.ceil(from / HOUR) * HOUR; ts < to; ts += HOUR) {
    const { weekday, hour } = newYork(ts)
    if (weekday === 4 && hour === 3)
      windows.push({
        start: ts - MAINTENANCE_SLACK,
        end: ts + 2 * HOUR + MAINTENANCE_SLACK,
      })
  }
  return windows
}
