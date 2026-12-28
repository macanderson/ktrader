/**
 * Size classes. How big an order has to be to stand out depends on how busy a
 * series is, so the limits follow the series' own recent orders.
 */
import { z } from "zod"

import type { ParentOrder, SizeTier, TierThresholds } from "../flow"
import { DOLLAR } from "../units"
import type { Micros } from "../units"

/** Used until enough orders have been seen. */
export const COLD_START: TierThresholds = {
  mid: 300 * DOLLAR,
  whale: 1_000 * DOLLAR,
  mega: 5_000 * DOLLAR,
}

/** However small a series' orders are, no limit drops below the cold-start value divided by this. */
const FLOOR_DIVISOR = 3
/** Share of recent orders that are at least mid-size, and at least a whale. */
const MID_SHARE = 0.01
const WHALE_SHARE = 0.001
/** Too few orders are bigger than a whale to measure where "mega" starts, so it keeps its distance. */
const MEGA_PER_WHALE = COLD_START.mega / COLD_START.whale
/** Below this many recent orders fewer than ten would be whales: too few to place the limit. */
const ENOUGH_ORDERS = 10_000
/** An order counts half as much after this long. */
const HALF_LIFE_MS = 6 * 3_600_000

/**
 * Sizes are counted in bands 3% apart, from the lowest limit any class can have
 * to about a million dollars. Band 0 holds everything smaller.
 */
const SMALLEST: Micros = COLD_START.mid / FLOOR_DIVISOR
const STEP = Math.log(1.03)
const LAST_BAND = Math.ceil(Math.log((1_000_000 * DOLLAR) / SMALLEST) / STEP)

/**
 * How big a series' recent orders were. Old ones fade out and the number of
 * bands is fixed, so it never grows. Plain data: it can be saved as JSON.
 */
export interface SizeHistory {
  /** Time of the newest order counted. */
  ts: number
  /** Orders per band, smallest first. An older order counts for less than one. */
  bands: number[]
}

const sizeHistory = z.object({
  ts: z.number(),
  bands: z.array(z.number().nonnegative()).length(LAST_BAND + 1),
}) satisfies z.ZodType<SizeHistory>

export const newSizeHistory = (): SizeHistory => ({
  ts: 0,
  bands: Array<number>(LAST_BAND + 1).fill(0),
})

/** Checks a saved history. Null when it is missing or unusable: start a new one. */
export function readSizeHistory(saved: unknown): SizeHistory | null {
  return sizeHistory.safeParse(saved).data ?? null
}

function bandOf(size: Micros): number {
  if (size < SMALLEST) return 0
  return Math.min(LAST_BAND, 1 + Math.floor(Math.log(size / SMALLEST) / STEP))
}

type Sized = Pick<ParentOrder, "ts" | "effective">

/** Adds orders to a history. `replaced` holds the earlier versions of orders that have since grown. */
export function countSizes(
  history: SizeHistory,
  orders: readonly Sized[],
  replaced: readonly Sized[] = []
): SizeHistory {
  const ts = orders.reduce((max, order) => Math.max(max, order.ts), history.ts)
  const fade = (from: number) => 0.5 ** ((ts - from) / HALF_LIFE_MS)
  const old = fade(history.ts)
  const bands = history.bands.map((count) => count * old)
  const count = (order: Sized, sign: 1 | -1) => {
    const band = bandOf(order.effective)
    // Taking out what was put in can leave a rounding error below zero.
    bands[band] = Math.max(0, (bands[band] ?? 0) + sign * fade(order.ts))
  }
  for (const order of orders) count(order, 1)
  for (const order of replaced) count(order, -1)
  return { ts, bands }
}

/** The size that this share of the counted orders reach. */
function sizeReachedBy(share: number, bands: readonly number[]): Micros {
  let left = share * bands.reduce((sum, count) => sum + count, 0)
  for (let band = LAST_BAND; band > 0; band--) {
    const count = bands[band] ?? 0
    // The limit is inside this band: treat its orders as evenly spread.
    if (count >= left) return SMALLEST * Math.exp((band - left / count) * STEP)
    left -= count
  }
  return 0
}

/** Where each class starts for a series: roughly its top 1% and top 0.1% of recent orders. */
export function tierThresholds(history: SizeHistory): TierThresholds {
  const { bands } = history
  if (bands.reduce((sum, count) => sum + count, 0) < ENOUGH_ORDERS)
    return COLD_START
  // Rounded up to whole dollars: nobody needs a limit of $1,183.47.
  const limit = (share: number, coldStart: Micros) =>
    Math.ceil(
      Math.max(coldStart / FLOOR_DIVISOR, sizeReachedBy(share, bands)) / DOLLAR
    ) * DOLLAR
  const whale = limit(WHALE_SHARE, COLD_START.whale)
  return {
    mid: limit(MID_SHARE, COLD_START.mid),
    whale,
    mega: whale * MEGA_PER_WHALE,
  }
}

export function tierOf(effective: Micros, limits: TierThresholds): SizeTier {
  if (effective >= limits.mega) return "mega"
  if (effective >= limits.whale) return "whale"
  if (effective >= limits.mid) return "mid"
  return "retail"
}
