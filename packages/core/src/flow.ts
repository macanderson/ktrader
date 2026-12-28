/** Who is buying what: public prints grouped into orders, and orders into size classes. */
import type { Side } from "./market"
import type { Micros, Price, Qty } from "./units"

/**
 * Size classes by effective size. The tape carries no names, so a class describes
 * the size of one order, never a person.
 */
export type SizeTier = "retail" | "mid" | "whale" | "mega"
export const SIZE_TIERS: readonly SizeTier[] = [
  "retail",
  "mid",
  "whale",
  "mega",
]

/** Smallest effective size of each class. Recomputed from each series' recent orders; these are the cold-start values. */
export interface TierThresholds {
  mid: Micros
  whale: Micros
  mega: Micros
}

/** Every print one incoming order produced: same market, same taker side, same instant. */
export interface ParentOrder {
  /** Id of its first print. */
  id: string
  ticker: string
  ts: number
  taker: Side
  qty: Qty
  /** Size-weighted average YES price, not rounded to a tick. */
  avgPrice: number
  /** The worst YES price it accepted: how far it walked the book. */
  worstPrice: Price
  /** Dollars the taker put up. */
  cost: Micros
  /** The smaller of what the taker risks and what they can win, so near-certain contracts do not look like whales. */
  effective: Micros
  tier: SizeTier
  prints: number
  levels: number
  /** Took out at least three price levels. */
  sweep: boolean
  /** Paid 90¢ or more, or 10¢ or less. */
  tail: boolean
  /** +1 if it wins when Bitcoin rises, -1 if it wins when Bitcoin falls, 0 for range buckets. */
  direction: 1 | -1 | 0
  msToClose: number
}

export interface TierFlow {
  /** Dollars spent buying YES. */
  yes: Micros
  /** Dollars spent buying NO. */
  no: Micros
  orders: number
}

export interface FlowStats {
  ticker: string
  ts: number
  /** Length of the look-back in milliseconds; 0 means since the market opened. */
  spanMs: number
  tiers: Record<SizeTier, TierFlow>
  /** -1 (everyone buying NO) to +1 (everyone buying YES), by effective size, tails excluded. */
  imbalance: number
  sweeps: number
  ordersPerSecond: number
  /** Dollars spent at 90¢ or more, or 10¢ or less. */
  tailCost: Micros
}
