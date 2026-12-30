/**
 * Which contracts to follow. Pure: the listed contracts, the Bitcoin price and
 * the time go in, the few contracts worth a subscription come out.
 */
import { endingOf } from "@ktrader/core"
import type { MarketSpec } from "@ktrader/core"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

/** Hourly contracts on each side of the one nearest to the price. */
const REACH = 12
/** The middle stays put until the price is more than this many contracts away, so the ones at the edge do not come and go. */
const SLACK = 3
/** How long before the hour the next hour's contracts join. */
export const HOURLY_LEAD = 10 * MINUTE
/** Kalshi normally needs seconds for a 15-minute result and two minutes for an hourly one. */
export const RESULT_WAIT = 3 * MINUTE
/** A result stays listed this long, so that every listener gets to see it. */
const RESULT_SHOWN = 10 * SECOND
/** The next window's order book is asked for this long before it opens. */
const BOOK_LEAD = MINUTE

export interface Following {
  /** Soonest to close first, hourly contracts from the lowest strike up. */
  markets: MarketSpec[]
  /** The Bitcoin price each hourly event is centered on, by event ticker. */
  centers: ReadonlyMap<string, number>
  /** When each result was first seen, by ticker. */
  results: ReadonlyMap<string, number>
}

export const FOLLOWING_NOTHING: Following = {
  markets: [],
  centers: new Map(),
  results: new Map(),
}

/**
 * @param listed Everything known, whether or not it is worth following.
 * @param price Null while unknown: hourly events then wait, or stay where they were.
 * @param before What the last call returned.
 */
export function follow(
  listed: Iterable<MarketSpec>,
  price: number | null,
  now: number,
  before: Following
): Following {
  const windows: MarketSpec[] = []
  const hourly = new Map<string, MarketSpec[]>()
  const results = new Map<string, number>()
  for (const spec of listed) {
    if (endingOf(spec) !== null)
      results.set(spec.ticker, before.results.get(spec.ticker) ?? now)
    if (spec.kind === "updown") windows.push(spec)
    else if (spec.kind !== "other" && strikeOf(spec) !== null) {
      const event = hourly.get(spec.eventTicker)
      if (event) event.push(spec)
      else hourly.set(spec.eventTicker, [spec])
    }
  }

  /** True until the contract closes, and after that until its result has been out for a moment. */
  function needed({ ticker, closeTs }: MarketSpec): boolean {
    const deadline = closeTs + RESULT_WAIT
    const seen = results.get(ticker)
    return seen === undefined
      ? now < deadline
      : now < Math.min(seen, deadline) + RESULT_SHOWN
  }

  const markets: MarketSpec[] = []
  // The next window can be hours away: none closes during Kalshi's Thursday maintenance, or while its price is not made.
  const nextOpen = Math.min(
    ...windows.map(({ openTs }) => (openTs > now ? openTs : Infinity))
  )
  for (const spec of windows)
    if (spec.openTs === nextOpen || (spec.openTs <= now && needed(spec)))
      markets.push(spec)

  const centers = new Map<string, number>()
  const hourEnd = (Math.floor(now / HOUR) + 1) * HOUR
  const lastClose = hourEnd - now <= HOURLY_LEAD ? hourEnd + HOUR : hourEnd
  for (const [eventTicker, contracts] of hourly) {
    const ladder = contracts.sort((a, b) => strike(a) - strike(b))
    const center = centerOf(ladder, price, now, before.centers.get(eventTicker))
    if (center === null) continue
    const middle = nearest(ladder, center)
    const chosen = ladder
      .slice(Math.max(middle - REACH, 0), middle + REACH + 1)
      .filter((spec) => spec.closeTs <= lastClose && needed(spec))
    if (chosen.length === 0) continue
    centers.set(eventTicker, center)
    markets.push(...chosen)
  }

  markets.sort((a, b) => a.closeTs - b.closeTs)
  return { markets, centers, results }
}

/** The 15-minute contracts whose full order book is worth having: the one trading, and the next just before it opens. */
export const withBook = (
  markets: readonly MarketSpec[],
  now: number
): MarketSpec[] =>
  markets.filter(
    ({ kind, openTs, closeTs }) =>
      kind === "updown" && openTs - BOOK_LEAD <= now && now < closeTs
  )

/** Where a contract sits on the ladder. A range counts as its middle, an open-ended one as its only edge. */
function strikeOf({ floorStrike, capStrike }: MarketSpec): number | null {
  if (floorStrike === null) return capStrike
  return capStrike === null ? floorStrike : (floorStrike + capStrike) / 2
}

const strike = (spec: MarketSpec): number => strikeOf(spec) ?? 0

/** Counting in contracts instead of dollars works for every spacing Kalshi lists. */
function nearest(ladder: readonly MarketSpec[], price: number): number {
  const distances = ladder.map((spec) => Math.abs(strike(spec) - price))
  return distances.indexOf(Math.min(...distances))
}

function centerOf(
  ladder: readonly MarketSpec[],
  price: number | null,
  now: number,
  center: number | undefined
): number | null {
  if (center === undefined) return price
  // After the close the price no longer matters: the contracts followed then are the ones to settle.
  const closed = ladder.every(({ closeTs }) => closeTs <= now)
  if (price === null || closed) return center
  const moved = Math.abs(nearest(ladder, price) - nearest(ladder, center))
  return moved > SLACK ? price : center
}
