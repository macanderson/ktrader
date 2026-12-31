/**
 * What the capture ledger may show of a series, so that running tests stay fair (rule I12
 * of the money engine). A list of what is open, and never of what is shut: a series that
 * nobody has thought about is shut.
 *
 * Bitcoin shows only what the bot itself traded, until the January test of its 15-minute
 * windows has run. Its hourly levels are on the same price in the same minutes, so they
 * would tell what the windows did, and they wait with them. Every other series that is not
 * open shows nothing but its name.
 *
 * A series is opened by a pull request that names the result of its test, never by a date.
 */
import { BITCOIN_15M, BITCOIN_HOURLY } from "@ktrader/kalshi/coins"

export const OPEN_SERIES: readonly string[] = [
  "KXETH15M",
  "KXSOL15M",
  "KXXRP15M",
  "KXDOGE15M",
  "KXHYPE15M",
  "KXBNB15M",
  "KXZEC15M",
  "KXNEAR15M",
]

const OWN_TRADES_ONLY: readonly string[] = [
  BITCOIN_15M.series,
  ...BITCOIN_HOURLY,
]

export type Openness = "open" | "own_trades" | "shut"

export const opennessOf = (series: string): Openness =>
  OPEN_SERIES.includes(series)
    ? "open"
    : OWN_TRADES_ONLY.includes(series)
      ? "own_trades"
      : "shut"
