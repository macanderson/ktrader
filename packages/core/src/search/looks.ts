/**
 * The saved markets laid out for the search: one row for each look at which a rule could
 * buy one side of a contract. `README.md` in this folder has the map of the search.
 *
 * A look is the end of a bar, and every bar but the last has one: what is decided at the
 * end of the last bar comes after the close. Each look has two rows, YES first. So
 * `row = (market × looks + look) × 2 + (side is NO ? 1 : 0)`, and a rule is one set of
 * conditions on rows: a rise of YES and a fall of NO are the same thing, said once.
 *
 * Nothing in here knows a variable. Those are in `variables.ts`.
 */
import type { MarketBars } from "../backtest"
import { trustOn } from "../learning/trust"
import type { Trust } from "../learning/trust"
import type { FeeSchedule, PriceBand } from "../market"
import { marketsWith } from "../pricing/nightly"
import { STANDARD_FEES } from "../risk/account"
import { FINE_TAILS } from "../ticks"
import { newYorkDay } from "../time"
import { startLearning } from "../sim/backtest"
import { PRICE_ONE } from "../units"
import type { Price } from "../units"

export interface Looks {
  /** Oldest first. All with the same number of bars of the same length. */
  markets: readonly MarketBars[]
  /** Looks in one market. */
  each: number
  /** Rows in all: markets × looks × 2. */
  rows: number
  stepMs: number
  /** From a decision to its order, in milliseconds. */
  delayMs: number
  fees: FeeSchedule
  bands: PriceBand[]
  /** New York days that have a look, the first one first. */
  days: readonly string[]
  /** The place in `days` of an order that is sent at a look: one entry for each look, both sides together. */
  dayOf: Uint16Array
  /** How far the nightly odds were trusted when a market opened, by what was settled before. Null without `learnFrom`. */
  trustOf: ((market: MarketBars) => Trust) | null
}

export interface LookSettings {
  delayMs?: number
  fees?: FeeSchedule
  bands?: PriceBand[]
  /** Every market from the first day on, these included: what the blend of odds and price learns from, night by night. */
  learnFrom?: readonly MarketBars[]
}

const HOUR = 3_600_000

/**
 * Lays markets out. Throws when they are not all of one length: two lengths are two
 * searches, because "4 minutes left" is another moment in each.
 */
export function looksOf(
  given: readonly MarketBars[],
  settings: LookSettings = {}
): Looks {
  const markets = given.toSorted((a, b) => a.openTs - b.openTs)
  const [first] = markets
  if (!first) throw new Error("A search needs at least one market.")
  const { stepMs } = first
  const bars = first.bid.length
  const odd = markets.find(
    (one) => one.stepMs !== stepMs || one.bid.length !== bars
  )
  if (odd)
    throw new Error(
      `${odd.ticker} has ${odd.bid.length} bars of ${odd.stepMs} ms, and ${first.ticker} has ${bars} of ${stepMs} ms. Search them apart.`
    )
  const each = bars - 1
  const delayMs = settings.delayMs ?? 250
  const dayOf = new Uint16Array(markets.length * each)
  const days: string[] = []
  const placeOf = new Map<string, number>()
  // A New York day only changes at a full hour, and asking for it takes long.
  const byHour = new Map<number, number>()
  markets.forEach((market, at) => {
    for (let look = 0; look < each; look++) {
      const ts = endOfLook(market, look) + delayMs
      const hour = Math.floor(ts / HOUR)
      let place = byHour.get(hour)
      if (place === undefined) {
        const day = newYorkDay(ts)
        place = placeOf.get(day) ?? days.push(day) - 1
        placeOf.set(day, place)
        byHour.set(hour, place)
      }
      dayOf[at * each + look] = place
    }
  })
  return {
    markets,
    each,
    rows: markets.length * each * 2,
    stepMs,
    delayMs,
    fees: settings.fees ?? STANDARD_FEES,
    bands: settings.bands ?? FINE_TAILS,
    days,
    dayOf,
    trustOf: settings.learnFrom ? trustFrom(settings.learnFrom) : null,
  }
}

/** As `startReplays` learns it: a market sees only the nights that were over when it opened. */
function trustFrom(all: readonly MarketBars[]): (market: MarketBars) => Trust {
  const learning = startLearning()
  learning.add(
    marketsWith(
      "nightly",
      all.filter(({ nightly }) => nightly)
    ).toSorted((a, b) => a.closeTs - b.closeTs)
  )
  // Asked row by row, so the last answer is usually the next one too.
  let last: { openTs: number; trust: Trust } | null = null
  return ({ openTs }) => {
    if (last?.openTs !== openTs)
      last = { openTs, trust: trustOn(learning.nights, openTs) }
    return last.trust
  }
}

/** The moment of a look. */
export const endOfLook = (
  { openTs, stepMs }: Pick<MarketBars, "openTs" | "stepMs">,
  look: number
): number => openTs + (look + 1) * stepMs

export type RowSide = 0 | 1

/** What the buyer of a side pays at the end of a bar. Zero when nobody offers. */
export function offerAt(bars: MarketBars, bar: number, side: RowSide): Price {
  if (side === 0) return bars.ask[bar] ?? 0
  const bid = bars.bid[bar] ?? 0
  return bid > 0 ? PRICE_ONE - bid : 0
}

/** What the seller of a side gets at the end of a bar. Zero when nobody bids. */
export function bidAt(bars: MarketBars, bar: number, side: RowSide): Price {
  if (side === 0) return bars.bid[bar] ?? 0
  const ask = bars.ask[bar] ?? 0
  return ask > 0 ? PRICE_ONE - ask : 0
}

/** How far bid and ask are apart, as the filters of a rule measure it: a side without an order is at its end of the scale. */
export const spreadAt = (bars: MarketBars, bar: number): number =>
  (bars.ask[bar] || PRICE_ONE) - (bars.bid[bar] ?? 0)
