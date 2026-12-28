/**
 * What is recorded: the contract families, the coins behind them and the names
 * of the streams that are not contracts.
 */
import { newYork } from "@ktrader/core"

/** The contract families of the owner's brief. One file per family and hour. */
export const FAMILIES = [
  "KXBTC15M",
  "KXBTCD",
  "KXETH15M",
  "KXSOL15M",
  "KXXRP15M",
  "KXCRYPTOLEAD15M",
] as const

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

/**
 * Kalshi's weekly maintenance: Thursdays from 3:00 to 5:00 AM in New York. The
 * exchange is down then, so a lost connection is no fault of ours. Five minutes
 * on each side, because Kalshi does not keep to the second.
 */
export function inMaintenance(ts: number): boolean {
  const slack = 5 * MINUTE
  return [ts - slack, ts, ts + slack].some((moment) => {
    const { weekday, hour } = newYork(moment)
    return weekday === 4 && hour >= 3 && hour < 5
  })
}
