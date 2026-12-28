/**
 * A signal: one strategy says that one side of one contract is worth buying now.
 *
 * It is the same for every subscriber and never changes once it is written. How many
 * contracts a customer buys is worked out in the customer's own bot or browser.
 */
import type { Side } from "../market"
import type { Price, Qty } from "../units"

/** `odds`, `price`, `maxPrice` and `edge` are those of `side`, like in a `Verdict`. For NO they are not YES prices. */
export interface Signal {
  /** `signalId` of this signal. */
  id: string
  contractTypeId: string
  strategyId: string
  strategyVersion: number
  ticker: string
  eventTicker: string
  ts: number
  /** From this moment on nobody may act on it. */
  expiresTs: number
  side: Side
  /** The chance that `side` wins, 0 to 1. */
  odds: number
  /** What `side` costs now. */
  price: Price
  /** The most that is still worth paying for `side`. */
  maxPrice: Price
  /** Expected profit per contract after the fee, in price units (100 = 1¢). */
  edge: number
  /** What the order book can take, for all bots together, before the edge is gone. */
  capacity: Qty
  modelVersion: string
  /** `checksum` of the strategy package. */
  strategyChecksum: string
}

/** The same signal always gets the same id, so writing it twice changes nothing. */
export const signalId = ({
  strategyId,
  ticker,
  ts,
}: Pick<Signal, "strategyId" | "ticker" | "ts">): string =>
  `${strategyId}:${ticker}:${ts}`
