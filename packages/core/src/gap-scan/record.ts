/**
 * What the gap scanner writes down: every gap, every try to fill one on paper, and the totals of
 * each day. All of it is of paper: nothing here ever was an order.
 */
import { DOLLAR } from "../units"
import type { Micros, Price, Qty } from "../units"
import type { Relation } from "./line"
import type { Certainty, Side } from "./payout"

export interface GapLeg {
  ticker: string
  side: Side
  /** The worst price that was needed for `qty`, in the prices of that side. */
  price: Price
  /** What was on offer up to that price, and what was needed of it. */
  offered: Qty
  /** How long ago the book of this leg last changed, when the gap opened. */
  ageMs: number
}

/** Why a gap ended. */
export const ENDINGS = [
  "offer_gone",
  "price_moved",
  "closed",
  "paused",
  "stale",
  "book_wrong",
  "stopped",
] as const
export type Ending = (typeof ENDINGS)[number]

export interface Gap {
  id: string
  line: string
  family: string
  version: number
  relation: Relation
  certainty: Certainty
  why: string | null
  /** Whole dollars that one of each leg pays at least. */
  floor: number
  legs: GapLeg[]
  /** Of each leg: what could be bought at a profit when it opened. */
  qty: Qty
  cost: Micros
  fees: Micros
  profit: Micros
  /** The most it could have made at any moment while it was open. */
  bestProfit: Micros
  openedTs: number
  closedTs: number | null
  ending: { why: Ending; ticker: string | null } | null
  /** When Kalshi expects to pay: until then the cost is tied up. */
  payTs: number
  /** Whether a fresh copy of the books from Kalshi showed the same. Null while none has come. */
  isConfirmed: boolean | null
}

/** How long an order takes to get there. `bot`: about what the bot needs. `slow`: much longer. */
export const PACES = ["bot", "slow"] as const
export type Pace = (typeof PACES)[number]

/** When the first order arrives after the gap was seen, and how long after it each other leg does. */
export const DELAYS: Readonly<
  Record<Pace, { firstMs: number; nextMs: number }>
> = {
  bot: { firstMs: 100, nextMs: 50 },
  slow: { firstMs: 1_000, nextMs: 250 },
}

/** The accounts that the tries are made with, in whole dollars. */
export const PURSES = [100, 1_000] as const
export type PurseSize = (typeof PURSES)[number]

export interface TryLeg {
  ticker: string
  side: Side
  limit: Price
  filled: Qty
  paid: Micros
  /** What was filled beyond the other legs, and what selling it again at once brought in. */
  lone: Qty
  soldFor: Micros
}

/** `full`: every leg whole. `part`: some of each. `lone`: legs without the others, and no whole group. */
export type TryEnd = "full" | "part" | "lone" | "none"

export interface Try {
  id: string
  gap: string
  relation: Relation
  certainty: Certainty
  pace: Pace
  purse: PurseSize
  seenTs: number
  doneTs: number
  wanted: Qty
  /** Whole groups that were filled. */
  sets: Qty
  floor: number
  end: TryEnd
  legs: TryLeg[]
  /** What the whole groups leave at least, with the cost of the lone legs left out. */
  setsProfit: Micros
  /** What the lone legs brought when sold at once at the bid, less what they cost. Zero or a loss, nearly always. */
  loneIfSold: Micros
  /** What the lone legs bring when held to the result. Null until it is known. */
  loneIfHeld: Micros | null
  /** What the whole groups really paid, less their cost. Null until the results are known. */
  setsPaid: Micros | null
  payTs: number
}

/** The upper ends of the spans in which the length of a gap is counted, in milliseconds. Longer ones are in one more. */
export const SPANS_MS = [
  50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 30_000, 60_000, 300_000,
  1_800_000, 3_600_000,
] as const

export interface GapTotals {
  gaps: number
  /** Of them those that had closed. */
  closed: number
  /** Gaps by how long they were open, one count for each of `SPANS_MS` and one for longer. */
  spans: number[]
  /** Added up over all gaps, as they opened. */
  qty: Qty
  profit: Micros
  cost: Micros
  /** Those with at least one dollar to make. */
  overADollar: number
  unconfirmedByKalshi: number
}

export interface TryTotals {
  tries: number
  ends: Record<TryEnd, number>
  sets: Qty
  paid: Micros
  setsProfit: Micros
  loneIfSold: Micros
  /** Of the tries whose results are known. */
  settled: number
  loneIfHeld: Micros
  setsPaid: Micros
}

/** What was not looked at as a gap, and how often. */
export const IGNORED = ["stale", "crossed", "book_wrong", "paused"] as const
export type Ignored = (typeof IGNORED)[number]

export interface ScanDay {
  /** UTC, such as 2027-01-03. */
  day: string
  /** How long the scanner watched on this day. */
  watchedMs: number
  gaps: Record<string, GapTotals>
  tries: Record<string, TryTotals>
  ignored: Record<Ignored, number>
}

/** Every total is kept by relation and by how sure it is, so that nothing sure is added to what is not. */
export const gapKey = (relation: Relation, certainty: Certainty): string =>
  `${relation}/${certainty}`
export const tryKey = (
  certainty: Certainty,
  pace: Pace,
  purse: PurseSize
): string => `${certainty}/${pace}/${String(purse)}`

export const emptyDay = (day: string): ScanDay => ({
  day,
  watchedMs: 0,
  gaps: {},
  tries: {},
  ignored: { stale: 0, crossed: 0, book_wrong: 0, paused: 0 },
})

const noGaps = (): GapTotals => ({
  gaps: 0,
  closed: 0,
  spans: Array.from({ length: SPANS_MS.length + 1 }, () => 0),
  qty: 0,
  profit: 0,
  cost: 0,
  overADollar: 0,
  unconfirmedByKalshi: 0,
})

const noTries = (): TryTotals => ({
  tries: 0,
  ends: { full: 0, part: 0, lone: 0, none: 0 },
  sets: 0,
  paid: 0,
  setsProfit: 0,
  loneIfSold: 0,
  settled: 0,
  loneIfHeld: 0,
  setsPaid: 0,
})

const gapTotals = (day: ScanDay, gap: Gap): GapTotals =>
  (day.gaps[gapKey(gap.relation, gap.certainty)] ??= noGaps())
const tryTotals = (day: ScanDay, one: Try): TryTotals =>
  (day.tries[tryKey(one.certainty, one.pace, one.purse)] ??= noTries())

export const spanOf = (ms: number): number => {
  const at = SPANS_MS.findIndex((most) => ms <= most)
  return at === -1 ? SPANS_MS.length : at
}

export function countOpened(day: ScanDay, gap: Gap): void {
  const all = gapTotals(day, gap)
  all.gaps++
  all.qty += gap.qty
  all.profit += gap.profit
  all.cost += gap.cost
  if (gap.profit >= DOLLAR) all.overADollar++
}

/** A gap is counted on the day on which it opened, so give that one. */
export function countClosed(day: ScanDay, gap: Gap): void {
  if (gap.closedTs === null) return
  const all = gapTotals(day, gap)
  all.closed++
  const at = spanOf(gap.closedTs - gap.openedTs)
  all.spans[at] = (all.spans[at] ?? 0) + 1
  if (gap.isConfirmed === false) all.unconfirmedByKalshi++
}

export function countTry(day: ScanDay, one: Try): void {
  const all = tryTotals(day, one)
  all.tries++
  all.ends[one.end]++
  all.sets += one.sets
  all.paid += one.legs.reduce((sum, { paid }) => sum + paid, 0)
  all.setsProfit += one.setsProfit
  all.loneIfSold += one.loneIfSold
}

/** The results of every leg are known. */
export function countPaid(day: ScanDay, one: Try): void {
  const all = tryTotals(day, one)
  all.settled++
  all.loneIfHeld += one.loneIfHeld ?? 0
  all.setsPaid += one.setsPaid ?? 0
}
