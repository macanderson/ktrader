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
 * What the recorder on its server records: every short market that a bot may
 * trade one day, because past order books cannot be had later. One file per
 * family and hour. The past index of these coins can be had from Kalshi, so only
 * the coins below have theirs recorded. Gold, silver and oil rest at weekends,
 * and their price comes from Pyth, which is not recorded.
 */
export const FAMILIES = [
  ...FIRST_FAMILIES,
  "KXBTC5M",
  "KXDOGE15M",
  "KXHYPE15M",
  "KXZEC15M",
  "KXBNB15M",
  "KXNEAR15M",
  "KXGOLD15M",
  "KXSILVER15M",
  "KXWTI15M",
  "KXBRENT15M",
] as const

/** The coins whose official index and exchange prices are recorded. */
export const COINS = ["BTC", "ETH", "SOL", "XRP"] as const
export type Coin = (typeof COINS)[number]

/** The official index of every coin, one reading a second. */
export const INDEX_STREAM = "INDEX"
/** Best prices on Kraken and Bitstamp. */
export const SPOT_STREAM = "SPOT"

/**
 * What Kalshi calls the official index of each coin on its socket. Only BRTI was
 * ever seen. The other three are the names CF Benchmarks gives its real-time
 * indexes: check them on the first run.
 */
export const INDEX_IDS: Readonly<Record<Coin, string>> = {
  BTC: "BRTI",
  ETH: "ETHUSD_RTI",
  SOL: "SOLUSD_RTI",
  XRP: "XRPUSD_RTI",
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
