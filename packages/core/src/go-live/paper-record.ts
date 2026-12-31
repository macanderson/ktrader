/**
 * What the paper run has shown so far, and the verdicts on it.
 *
 * The run is judged by its profit after fees for each contract, after a set number
 * of orders, again and again. A verdict never ends the run and is never worked out
 * again: a later one can then show that an earlier one was wrong.
 *
 * It counts whole markets once they have their result. All orders of one market win
 * or lose together, so a verdict comes with the first market that reaches its number.
 */
import { errorsFor95, tradingDay } from "../learning/margins"
import type { Micros, Qty } from "../units"
import { CONTRACT } from "../units"

/** The orders after which the first verdicts are given. */
const FIRST_LOOKS = [1_000, 2_500, 5_000] as const
/** From the last of them on, there is one after every so many orders. */
const LOOK_EVERY = 5_000

/** The lines that a verdict goes by. They were set before the run began. */
export const PAPER_LINES = {
  /** It passes with more than this for each contract, after fees. One cent. */
  perContract: 10_000,
  /** A fall this far from the best point is a verdict of its own. The run goes on after it. */
  fall: 3_609_000_000,
} as const satisfies Record<string, Micros>

/** The markets of one trading day that lie between the same two verdicts. */
export interface PaperTally {
  day: string
  /** Verdicts by orders that were given before. */
  look: number
  orders: number
  qty: Qty
  /** After fees. */
  pnl: Micros
}

export interface PaperTotals {
  orders: number
  qty: Qty
  /** Trading days with a result. */
  days: number
  /** After fees. */
  pnl: Micros
  /** For each contract, after fees. Null without one. */
  perContract: Micros | null
  /** Plus or minus so much for each contract, 19 times in 20. Days are the unit, so it is null before the second one. */
  margin: Micros | null
}

export interface PaperVerdict extends PaperTotals {
  ts: number
  result: "passed" | "missed" | "fell"
  /** The largest fall from the best point up to then. */
  fall: Micros
  /** The lines that it went by. */
  lines: { perContract: Micros; fall: Micros }
  /** The orders after the last verdict by orders, by themselves. A deep fall starts no new count. */
  since: PaperTotals
}

export interface PaperRecord {
  /** When the paper account of the run was asked for. */
  openedTs: number
  /** The best profit so far. It starts at zero. */
  peak: Micros
  /** The largest fall from it. */
  fall: Micros
  tallies: PaperTally[]
  /** Oldest first. */
  verdicts: PaperVerdict[]
}

/** What the bot reports of it. */
export interface PaperRunSummary {
  openedTs: number
  totals: PaperTotals
  /** The largest fall from the best point. */
  fall: Micros
  /** The orders at which the next verdict is due. */
  nextLook: number
  verdicts: PaperVerdict[]
}

export const openPaperRecord = (openedTs: number): PaperRecord => ({
  openedTs,
  peak: 0,
  fall: 0,
  tallies: [],
  verdicts: [],
})

const looksOf = (verdicts: readonly PaperVerdict[]): number =>
  verdicts.filter(({ result }) => result !== "fell").length

/** The orders of the verdict that comes after `given` ones: 1,000, 2,500, 5,000, 10,000 and so on. */
export const lookAfter = (given: number): number =>
  FIRST_LOOKS[given] ?? LOOK_EVERY * (given - FIRST_LOOKS.length + 2)

export function totalsOf(tallies: readonly PaperTally[]): PaperTotals {
  const byDay = new Map<string, { qty: Qty; pnl: Micros }>()
  let orders = 0
  let qty = 0
  let pnl = 0
  for (const tally of tallies) {
    const day = byDay.get(tally.day) ?? { qty: 0, pnl: 0 }
    byDay.set(tally.day, {
      qty: day.qty + tally.qty,
      pnl: day.pnl + tally.pnl,
    })
    orders += tally.orders
    qty += tally.qty
    pnl += tally.pnl
  }
  const days = byDay.size
  if (qty === 0)
    return { orders, qty, days, pnl, perContract: null, margin: null }
  // The error of a ratio: how far each day is from what its contracts would make at the average.
  const spread = [...byDay.values()].reduce(
    (sum, day) => sum + (day.pnl - (pnl / qty) * day.qty) ** 2,
    0
  )
  return {
    orders,
    qty,
    days,
    pnl,
    perContract: Math.round((pnl / qty) * CONTRACT),
    margin:
      days < 2
        ? null
        : Math.round(
            ((errorsFor95(days) * Math.sqrt((spread * days) / (days - 1))) /
              qty) *
              CONTRACT
          ),
  }
}

/** Counts a market that has its result. Orders that bought nothing do not count. */
export function countMarket(
  record: PaperRecord,
  {
    ts,
    closeTs,
    orders,
    qty,
    pnl,
  }: { ts: number; closeTs: number; orders: number; qty: Qty; pnl: Micros }
): PaperRecord {
  if (orders === 0) return record
  const look = looksOf(record.verdicts)
  const day = tradingDay(closeTs)
  const known = record.tallies.find(
    (one) => one.day === day && one.look === look
  )
  const tally: PaperTally = {
    day,
    look,
    orders: (known?.orders ?? 0) + orders,
    qty: (known?.qty ?? 0) + qty,
    pnl: (known?.pnl ?? 0) + pnl,
  }
  const tallies = known
    ? record.tallies.map((one) => (one === known ? tally : one))
    : [...record.tallies, tally]
  const totals = totalsOf(tallies)
  const peak = Math.max(record.peak, totals.pnl)
  const fall = Math.max(record.fall, peak - totals.pnl)
  const verdict = (result: PaperVerdict["result"]): PaperVerdict => ({
    ...totals,
    ts,
    result,
    fall,
    lines: PAPER_LINES,
    since: totalsOf(tallies.filter((one) => one.look === look)),
  })
  const verdicts = [...record.verdicts]
  if (
    fall >= PAPER_LINES.fall &&
    !verdicts.some(({ result }) => result === "fell")
  )
    verdicts.push(verdict("fell"))
  if (totals.orders >= lookAfter(look))
    verdicts.push(
      verdict(
        // Not the rounded number: the line itself is not enough.
        totals.pnl * CONTRACT > PAPER_LINES.perContract * totals.qty
          ? "passed"
          : "missed"
      )
    )
  return { ...record, peak, fall, tallies, verdicts }
}

export const summaryOf = ({
  openedTs,
  tallies,
  fall,
  verdicts,
}: PaperRecord): PaperRunSummary => ({
  openedTs,
  totals: totalsOf(tallies),
  fall,
  nextLook: lookAfter(looksOf(verdicts)),
  verdicts,
})
