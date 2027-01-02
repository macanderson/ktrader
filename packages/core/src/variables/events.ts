/**
 * What the variables hear. The bot's socket and the rows of the lake are both turned into these
 * events, and from here on there is one code: `packages/kalshi/src/socket.ts` (`onMarketEvent`)
 * and `packages/live/src/variables/lake-events.ts`.
 *
 * `seenTs` is when the event arrived, in ms. Events are handed over in that order. `ts` is the
 * time that Kalshi gave it.
 */
import type { Levels } from "../flow/orderbook"
import type { Print } from "../market"
import type { BookSide } from "../orders"
import type { Price, Qty } from "../units"

/** A line of data that arrives by itself, and is late or broken by itself. */
export type Stream = "book" | "trades" | "index"
export const STREAMS: readonly Stream[] = ["book", "trades", "index"]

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
    /** `index` is the id of the index: "BRTI". */
    | { type: "index"; index: string; ts: number; value: number }
    /**
     * From here on the stream may lack something. A book is known again with its next whole
     * one, trades with the next `complete`. Null: every market.
     */
    | {
        type: "gap"
        stream: "book" | "trades"
        tickers: readonly string[] | null
      }
    /** Every trade after `seenTs` arrives. Null: of every market. */
    | { type: "complete"; tickers: readonly string[] | null }
    /** Nobody follows the market any more: forget it. */
    | { type: "end"; ticker: string }
  )
