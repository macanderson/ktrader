/**
 * Kalshi's `clock` on a whole order book and on every change to one. It says
 * which of two messages about the same market is newer: a whole book holds every
 * change with a clock at or below its own, and none above it
 * (docs.kalshi.com/websockets/orderbook-updates). Several changes can share one.
 * Clocks of two markets do not compare.
 */
import type { BookSide, Price, Qty } from "@ktrader/core"
import { LiveBook } from "@ktrader/core/flow/orderbook"
import {
  readLevels,
  readPrice,
  readQty,
  readSide,
  WireError,
} from "@ktrader/kalshi/wire"

import type { Raw } from "./format"

/** One change to a book. */
export interface Change {
  side: BookSide
  price: Price
  delta: Qty
  ts: number
  /** Null when Kalshi left it out, as in recordings from before it existed. */
  clock: number | null
}

export function clockOf({ clock }: Raw): number | null {
  return typeof clock === "number" && Number.isSafeInteger(clock) && clock >= 0
    ? clock
    : null
}

/** Null when the message cannot be read. */
export function bookFrom(
  ticker: string,
  msg: Raw,
  ts: number
): LiveBook | null {
  return readable(
    () =>
      new LiveBook(
        ticker,
        readLevels(msg, "yes_dollars_fp"),
        readLevels(msg, "no_dollars_fp"),
        ts
      )
  )
}

/** Null when the message cannot be read. */
export function changeFrom(msg: Raw, ts: number): Change | null {
  return readable(() => ({
    side: readSide(msg, "side") === "yes" ? "bid" : "ask",
    price: readPrice(msg, "price_dollars"),
    delta: readQty(msg, "delta_fp"),
    ts,
    clock: clockOf(msg),
  }))
}

/** False when the change does not fit: something was missed. */
export const applyTo = (
  book: LiveBook,
  { side, price, delta, ts }: Change
): boolean => book.change(side, price, delta, ts)

/** Whether a change with this clock is already in a whole book with that one. */
export const isIncluded = (
  change: number | null,
  whole: number | null
): boolean => change !== null && whole !== null && change <= whole

function readable<T>(read: () => T): T | null {
  try {
    return read()
  } catch (error) {
    if (error instanceof WireError) return null
    throw error
  }
}
