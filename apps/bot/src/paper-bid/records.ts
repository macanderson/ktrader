/**
 * The lines that the paper bids write. Prices are 1/10,000 dollar and sizes 1/100 contract.
 * Prices named `bid`, `ask`, `tradePrice` and `offerPrice` are YES prices, `price` is that of `side`.
 */
import type { Ending, FeeSchedule, Price, Qty, Side } from "@ktrader/core"

import type { NoBid } from "./rule"

/** The form of the lines. A line without `form` is of form 1, which had no offered fills. */
export const FORM = 2

export type EndReason =
  | NoBid
  | "moved"
  | "filled"
  | "stale_data"
  | "missed_messages"
  | "not_trading"
  | "closing"
  | "stopped"
  /** The program ended without a word. What traded afterwards is not known. */
  | "restart"

export type BidEvent =
  | StrangerBid
  | ContractResult
  | {
      type: "placed" | "refused"
      id: string
      ticker: string
      side: Side
      price: Price
      qty: Qty
      /** When it reached the book, by Kalshi's clock. */
      ts: number
      /** The minute it was judged by, and the best prices at its end. */
      minuteTs: number
      minuteBid: Price | null
      minuteAsk: Price | null
      /** Our chance that `side` wins. */
      value: number
      /** The best prices when it reached the book. A refused one met an offer. */
      bid: Price | null
      ask: Price | null
      /** Contracts that stood at our price before us. */
      ahead: Qty
      /** The bid that this one takes the place of. */
      replaces: string | null
    }
  | {
      type: "fill"
      id: string
      ticker: string
      side: Side
      ts: number
      tradeId: string
      tradePrice: Price
      price: Price
      qty: Qty
      by: "through" | "at_price"
      /** The part of `qty` that still counts when offers count too: `filledWithOffers`. Form 1 has none. */
      withOffered?: Qty
    }
  | {
      /** An offer came down to our price or below. No trade shows it, so it is not in the strict count. */
      type: "fill"
      id: string
      ticker: string
      side: Side
      ts: number
      /** The best offer then, a YES price. */
      offerPrice: Price
      price: Price
      qty: Qty
      by: "offered"
    }
  | {
      type: "ended"
      id: string
      ts: number
      reason: EndReason
      /** What stood ahead of us and was not traded. This and the next three are null after a restart: nobody counted to the end. */
      ahead: Qty | null
      tradedAt: Qty | null
      tradedThrough: Qty | null
      /** The most that others offered at our price or below while the bid stood. */
      offered: Qty | null
      /** By trades alone: the strict count. */
      filled: Qty
      /** By offers and by trades, each contract of the bid once. */
      filledWithOffers: Qty
      /** Trades may be missing: the line to Kalshi had a hole. */
      isIncomplete: boolean
    }

/** A best bid of a stranger, from when it came into a book that the rule wanted to bid in. */
export interface StrangerBid {
  type: "stranger"
  ticker: string
  side: Side
  /** When it came, and what it was: the price is that of `side`. */
  ts: number
  price: Price
  qty: Qty
  /** Until a better bid came. Null: none by `endedTs`. */
  toppedMs: number | null
  /** Who would have had the next seller, had the bid stayed. Null: nobody came by `endedTs`. */
  next: "it" | "better" | null
  /** Until that seller came, and what it was. */
  nextMs: number | null
  nextBy: "trade" | "offer" | null
  /** When the watch was over. */
  endedTs: number
  /** Why it ended before both were known. Null: both are known. */
  reason: EndReason | null
  /** Data may be missing: leave it out. */
  isIncomplete: boolean
}

/** How a contract ended, written once for each that has a `placed` or a `stranger` line. */
export interface ContractResult {
  type: "result"
  ticker: string
  ts: number
  /** "yes", "no", or what one YES contract paid. */
  ending: Ending
  fees: FeeSchedule
}

/** A line as it is in the file. */
export type BidLine = BidEvent & { form?: typeof FORM }
