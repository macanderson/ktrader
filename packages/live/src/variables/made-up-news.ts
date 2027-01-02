/**
 * Made-up messages about contracts themselves and made-up minute candles, in the form of Kalshi's documentation. Nobody has
 * compared them with real ones. The candles also as the lines of the walk through the past and as rows of the lake.
 */
import type { MarketEvent } from "@ktrader/core/variables/events"
import { minuteBar } from "@ktrader/kalshi/market-facts"
import { candleFrom } from "@ktrader/kalshi/normalize"
import { closeOf } from "@ktrader/kalshi/tickers"
import { readQty } from "@ktrader/kalshi/wire"

import type { LakeRow } from "./lake-events"
import type { News } from "./made-up-hour"

const QUARTER = 15 * 60_000

const eventOf = (ticker: string): string =>
  ticker.slice(0, ticker.lastIndexOf("-"))

const about = (
  ticker: string,
  type: string,
  seenTs: number,
  msg: Record<string, unknown>,
  sentTs?: number
): News => ({
  ...{ type: "news", kind: "market_lifecycle_v2", seenTs, sentTs },
  msg: { event_type: type, market_ticker: ticker, ...msg },
})

/** A contract of 15 minutes is listed, before anybody knows its strike. */
export const listed = (ticker: string, seenTs: number): News => {
  const closeTs = closeOf(ticker) ?? 0
  return about(ticker, "created", seenTs, {
    open_ts: (closeTs - QUARTER) / 1_000,
    close_ts: closeTs / 1_000,
    price_level_structure: "linear_cent",
    additional_metadata: {
      event_ticker: eventOf(ticker),
      yes_sub_title: "Target Price: TBD",
      strike_type: "greater_or_equal",
    },
  })
}

export const strikeSaid = (
  ticker: string,
  strike: number,
  seenTs: number,
  sentTs?: number
): News =>
  about(ticker, "metadata_updated", seenTs, { floor_strike: strike }, sentTs)

export const ended = (ticker: string, result: string, seenTs: number): News =>
  about(ticker, "determined", seenTs, { result })

/** The fees of an event change. The message names no market. */
export const feesSaid = (
  ticker: string,
  multiplier: number,
  seenTs: number
): News => ({
  ...{ type: "news", kind: "event_fee_update", seenTs },
  msg: {
    event_ticker: eventOf(ticker),
    fee_type_override: "quadratic",
    fee_multiplier_override: multiplier,
  },
})

export interface MadeUpCandle {
  ticker: string
  msg: Record<string, unknown> & { end_period_ts: number }
}

/** One for each whole minute after `from`. In every third one nobody traded, and the bid is gone in every fifth. */
export const candlesOf = (
  ticker: string,
  from: number,
  minutes: number
): MadeUpCandle[] =>
  Array.from({ length: minutes }, (_, i) => {
    const prices = (cents: number | null) =>
      Object.fromEntries(
        ["open", "low", "high", "close"].map((name, step) => [
          `${name}_dollars`,
          cents === null ? null : ((cents + step) / 100).toFixed(4),
        ])
      )
    return {
      ticker,
      msg: {
        end_period_ts: from / 1_000 + 60 * (i + 1),
        yes_bid:
          i % 5 === 4
            ? { ...prices(0), close_dollars: "0.0000" }
            : prices(40 + i),
        yes_ask: prices(44 + i),
        price: prices(i % 3 === 2 ? null : 42 + i),
        volume_fp: i % 3 === 2 ? "0.00" : `${10 * (i + 1)}.50`,
        open_interest_fp: `${100 + i}.00`,
      },
    }
  })

/** What a bot makes of it that gets it `after` ms after the end of its minute. */
export const minuteHeard = (
  { ticker, msg }: MadeUpCandle,
  after: number
): MarketEvent => ({
  ...{ type: "minute", ticker },
  bar: minuteBar(candleFrom(msg), readQty(msg, "open_interest_fp")),
  seenTs: msg.end_period_ts * 1_000 + after,
})

/** The walk fetched them three days later. */
const WALKED_AFTER = 3 * 24 * 60 * 60_000
const walkedNs = (from: number, line: number): string =>
  `${from + WALKED_AFTER}${String(line).padStart(6, "0")}`

/** The raw file that the walk makes of an hour of them. They have to be of one hour. */
export function walkOf(candles: readonly MadeUpCandle[]): [string, string] {
  const start = ((candles[0]?.msg.end_period_ts ?? 0) - 60) * 1_000
  const [date, hour] = new Date(start).toISOString().split(/[T:]/)
  const lines = candles.map(
    ({ ticker, msg }, i) =>
      `${walkedNs(start, i + 1)}\t${JSON.stringify({
        ...{ type: "candle", from: "/markets/candlesticks" },
        ...{ sent_ms: start + WALKED_AFTER, ticker, msg },
      })}\n`
  )
  return [
    `rest/v1/date=${date}/hour=${hour}/stream=past-candles/${Date.parse(`${date}T${hour}:00:00Z`)}000000.tsv`,
    lines.join(""),
  ]
}

/** The rows that the lake has of them. */
export const candleRowsOf = (candles: readonly MadeUpCandle[]): LakeRow[] =>
  candles.map(({ ticker, msg }, i) => {
    const columns = (prefix: string, field: string) =>
      Object.fromEntries(
        Object.entries(msg[field] as Record<string, string | null>).map(
          ([name, value]) => [
            `${prefix}_${name.replace("_dollars", "")}`,
            value === null ? null : String(Number(value)),
          ]
        )
      )
    return {
      ...{ table: "candles_1m", ticker, node: "rest", src_line: i + 1 },
      recv_ns: walkedNs(Number(msg.end_period_ts) * 1_000, i + 1),
      src_key: "rest/v1/hour=17/stream=past-candles/1.tsv.zst",
      end_ts: String(msg.end_period_ts),
      ...columns("bid", "yes_bid"),
      ...columns("ask", "yes_ask"),
      ...columns("price", "price"),
      volume: String(Number(msg.volume_fp)),
      open_interest: String(Number(msg.open_interest_fp)),
      extra: `{"_frame":{"from":"/markets/candlesticks"}}`,
    }
  })
