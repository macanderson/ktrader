/**
 * Kalshi's `clock` on a whole order book and on every change to one. It says
 * which of two messages about the same market is newer: a whole book holds every
 * change with a clock at or below its own, and none above it
 * (docs.kalshi.com/websockets/orderbook-updates). Several changes can share one.
 * The newest change in a book that was asked for often comes in no line of its
 * own: `OnlyInBook` in `contracts.ts`.
 * Clocks of two markets do not compare. Nor do clocks from before and after the
 * exchange's maintenance, when a market's clock can go down. The connection may
 * stay open through it, so `isIncluded` asks for the time of the change as well.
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

import { SECOND } from "./format"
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

/** What a whole book says about its own moment. */
export interface WholeMoment {
  clock: number
  /** When Kalshi sent it. */
  ts: number
}

/**
 * Kalshi stamps a change when it is recorded and a book when it is sent, perhaps
 * by two computers. So far a change can seem newer than the book that holds it.
 */
const STAMPS_APART = SECOND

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

/** Null when the book has no clock: then nothing says which changes it holds. */
export function momentOf(msg: Raw, ts: number): WholeMoment | null {
  const clock = clockOf(msg)
  return clock === null ? null : { clock, ts }
}

/**
 * Whether a change is already in a whole book that came before it. One that was
 * made after the book was sent never is, however low its clock: the clock went
 * down in between.
 */
export const isIncluded = (
  clock: number | null,
  ts: number,
  whole: WholeMoment | null
): boolean =>
  clock !== null &&
  whole !== null &&
  clock <= whole.clock &&
  ts <= whole.ts + STAMPS_APART

function readable<T>(read: () => T): T | null {
  try {
    return read()
  } catch (error) {
    if (error instanceof WireError) return null
    throw error
  }
}
