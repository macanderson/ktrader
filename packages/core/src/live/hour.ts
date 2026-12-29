import type { ContractView, HourView } from "../desk"
import {
  findLocks,
  impliedDistribution,
  ladderBuckets,
} from "../pricing/ladder"
import { quoteAge } from "../market"
import type { Distribution } from "../pricing/fair-value"

/** Kalshi's prices are confirmed every second. One that was not for this long says nothing about now. */
export const QUOTE_MS = 15_000

/** Where a contract sits on the ladder. The lowest range has no floor. */
const height = ({ spec }: ContractView): number => spec.floorStrike ?? -Infinity

/**
 * Everything that settles on one number: the hourly contracts of one closing
 * time and, when there is one, the 15-minute window that ends with them.
 */
export function hourView(
  closeTs: number,
  contracts: readonly ContractView[],
  forecast: Distribution | null,
  now: number
): HourView {
  const highestFirst = [...contracts].sort((a, b) => height(b) - height(a))
  const above = highestFirst.filter(({ spec }) => spec.kind === "above")
  const ranges = highestFirst.filter(({ spec }) => spec.kind === "range")
  const ladder = [...above, ...ranges]
  const priced = above.filter(
    ({ quote }) => quote && quoteAge(quote, now) <= QUOTE_MS
  )
  return {
    // Kalshi lists "above" and range contracts as two events. The first is the better known one.
    eventTicker: ladder[0]?.spec.eventTicker ?? "",
    closeTs,
    above,
    ranges,
    buckets: ladderBuckets(
      ladder.map(({ spec }) => spec),
      forecast,
      impliedDistribution(priced)
    ),
    locks: findLocks(contracts, now),
  }
}
