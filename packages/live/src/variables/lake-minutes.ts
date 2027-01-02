/**
 * Rows of the lake's table `candles_1m` as the event `minute` of the variables, at the time from which on a bot could have
 * known the bar. Kalshi's candle is put together again and read by the functions that read it from the API.
 */
import type { MarketEvent } from "@ktrader/core/variables/events"
import { minuteBar } from "@ktrader/kalshi/market-facts"
import { candleFrom } from "@ktrader/kalshi/normalize"
import {
  optional,
  parseJson,
  readQty,
  readText,
  WireError,
} from "@ktrader/kalshi/wire"
import type { Row } from "@ktrader/kalshi/wire"

/**
 * How long after the end of its minute a bar counts as known. This is the one place that says it.
 *
 * Nothing in the table does: a walk through the past fetched its rows, so `recv_ns` is the time of that walk and `sent_ms`
 * that of its answer. Ten seconds are an assumption and were not measured. They are the time that a bot waits before it asks for a
 * minute, because Kalshi's charts have the newest one only some seconds after its end (`GAP_SETTLES_MS` in
 * `apps/bot/src/package-models.ts`). Measure it on the live line before anybody trusts a column of minutes, and give
 * `ageSeconds.minutes` of the registry at least as much: with less, a bar is missing from the first seconds of its minute.
 */
export const MINUTE_KNOWN_AFTER_MS = 10_000

/**
 * The longest time from a contract's open to its close. What a contract did since its open needs its bars from there on.
 * The longest of these contracts trades for a week and an hour (`LONGEST` in `apps/recorder/src/families.ts`).
 */
export const LONGEST_OPEN_MS = 8 * 24 * 60 * 60_000

/** The moment from which on the bar of this row was known, in ms. */
export function minuteKnownTs(row: Row): number {
  const end = readText(row, "end_ts")
  if (!/^\d+$/.test(end)) throw new WireError(`end_ts is ${end}`)
  return Number(end) * 1_000 + MINUTE_KNOWN_AFTER_MS
}

const PRICES = ["open", "high", "low", "close"]

export function minuteEvent(row: Row): MarketEvent {
  const priceOf = (prefix: string): Row =>
    Object.fromEntries(
      PRICES.map((name) => [name, row[`${prefix}_${name}`] ?? null])
    )
  const candle = {
    yes_bid: priceOf("bid"),
    yes_ask: priceOf("ask"),
    price: priceOf("price"),
    volume: row.volume,
    open_interest: row.open_interest,
    // What a column could not hold to the last digit is here as Kalshi sent it.
    ...parseJson(readText(row, "extra"), "extra of a candle"),
    end_period_ts: Number(readText(row, "end_ts")),
  }
  const openInterest =
    optional(readQty, candle, "open_interest_fp") ??
    optional(readQty, candle, "open_interest")
  return {
    type: "minute",
    ticker: readText(row, "ticker"),
    bar: minuteBar(candleFrom(candle), openInterest),
    seenTs: minuteKnownTs(row),
  }
}
