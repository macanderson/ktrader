/**
 * What the variables hear. The bot's socket and the rows of the lake are both turned into these
 * events, and from here on there is one code: `packages/kalshi/src/socket.ts` (`onMarketEvent`)
 * and `packages/live/src/variables/lake-events.ts`.
 *
 * `seenTs` is when the event arrived, in ms. Events are handed over in that order. `ts` is the
 * time that Kalshi gave it.
 */
import type { Levels } from "../flow/orderbook"
import type { MarketSpec, Print, Side } from "../market"
import type { BookSide } from "../orders"
import type { Price, Qty } from "../units"

/** A line of data that arrives by itself, and is late or broken by itself. */
export type Stream = "book" | "trades" | "index" | "facts" | "minutes"
export const STREAMS: readonly Stream[] = [
  "book",
  "trades",
  "index",
  "facts",
  "minutes",
]

/** One whole minute of a market, as Kalshi's candles have it. `minuteBar` in `@ktrader/kalshi` makes it. */
export interface MinuteBar {
  /** The moment the minute was over. Nothing in it was known before. */
  endTs: number
  /** The best prices at that moment. Null: nobody was there, or nobody knows. */
  bid: Price | null
  ask: Price | null
  /** The trades of the minute. Null when there were none. */
  price: { high: Price; low: Price; close: Price } | null
  qty: Qty
  /** Contracts that were open at that moment. Null when nobody said. */
  openInterest: Qty | null
}

/** What a contract says of itself, and where it stands in its event and its series. `marketFacts` in `@ktrader/kalshi` makes it. */
export interface MarketFacts extends Pick<
  MarketSpec,
  | "kind"
  | "openTs"
  | "closeTs"
  | "floorStrike"
  | "capStrike"
  | "floorInclusive"
  | "bands"
  | "fees"
> {
  /** How many decimals the number has that it settles on. */
  decimals: number
  /** The id of the official index that it settles on, "BRTI". Null: another price, or nobody here knows. */
  index: string | null
  /** Over how many seconds before the close that index is averaged, one reading a second. 1: the reading at the close alone. */
  averageSeconds: number
  /** When Kalshi listed it. Null when nobody said. */
  listedTs: number | null
  /** When the first contract of its series was listed. Null when nobody said. */
  seriesSinceTs: number | null
  /** The strikes of its event, its own among them: the floor of each, or the cap of one without a floor. Null when they are not known. */
  eventStrikes: readonly number[] | null
  /** How the contract of its series ended that closed when this one opened. Null until Kalshi has said it. */
  before: Side | null
}

interface Seen {
  seenTs: number
}

export type MarketEvent = Seen &
  (
    | {
        type: "book"
        ticker: string
        /** Kalshi dates a whole book only by when it was sent. Null when it did not say. */
        ts: number | null
        bids: Levels
        asks: Levels
      }
    | {
        type: "change"
        ticker: string
        ts: number
        side: BookSide
        price: Price
        delta: Qty
      }
    | { type: "print"; print: Print }
    /**
     * All that is known of a market's own facts, again with every change of one. `ts` is when Kalshi said it, or when it
     * was read: nobody knew it before. Saying the same again is no news.
     */
    | { type: "facts"; ticker: string; ts: number; facts: MarketFacts }
    /** A minute without a bar is not known. Who knows that nobody traded in it sends a bar that says so. */
    | { type: "minute"; ticker: string; bar: MinuteBar }
    /** `index` is the id of the index: "BRTI". */
    | { type: "index"; index: string; ts: number; value: number }
    /**
     * From here on the stream may lack something. A book is known again with its next whole
     * one, trades with the next `complete`, the facts of a market with its next `facts`. Null: every market.
     */
    | {
        type: "gap"
        stream: "book" | "trades" | "facts"
        tickers: readonly string[] | null
      }
    /** Every trade after `seenTs` arrives. Null: of every market. */
    | { type: "complete"; tickers: readonly string[] | null }
    /** Nobody follows the market any more: forget it. */
    | { type: "end"; ticker: string }
  )
