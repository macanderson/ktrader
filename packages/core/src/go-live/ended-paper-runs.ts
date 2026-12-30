/**
 * What the paper runs that are over had shown. The bot keeps this list in its books,
 * because the count and the verdicts stand nowhere else: the trade record has the orders.
 */
import { z } from "zod"

import type { Micros } from "../units"
import type { PaperRecord, PaperTotals, PaperVerdict } from "./paper-record"
import { totalsOf } from "./paper-record"

export interface EndedPaperRun {
  /** When its paper account was asked for. No two runs share it. */
  openedTs: number
  /** When another paper account took the place of its own. */
  endedTs: number
  totals: PaperTotals
  /** The largest fall from the best point. */
  fall: Micros
  /** Oldest first. */
  verdicts: PaperVerdict[]
}

/** They are all in the status, which the bot writes twice a minute. */
const MOST = 10

/** The list with the run that ends now, oldest first. A run without a result leaves nothing. */
export const withEnded = (
  ended: readonly EndedPaperRun[],
  record: PaperRecord | null,
  endedTs: number
): EndedPaperRun[] => {
  if (record === null || record.tallies.length === 0) return [...ended]
  const { openedTs, tallies, fall, verdicts } = record
  const last = { openedTs, endedTs, totals: totalsOf(tallies), fall, verdicts }
  return [...ended, last].slice(-MOST)
}

const totals = z.object({
  orders: z.int(),
  qty: z.int(),
  days: z.int(),
  pnl: z.int(),
  perContract: z.int().nullable(),
  margin: z.int().nullable(),
}) satisfies z.ZodType<PaperTotals>

const endedRun = z.object({
  openedTs: z.int(),
  endedTs: z.int(),
  totals,
  fall: z.int(),
  verdicts: z.array(
    totals.extend({
      ts: z.int(),
      result: z.enum(["passed", "missed", "fell"]),
      fall: z.int(),
      lines: z.object({ perContract: z.int(), fall: z.int() }),
      since: totals,
    })
  ),
}) satisfies z.ZodType<EndedPaperRun>

/** The list as it was saved, without the runs that cannot be read. Null when there is no list. */
export const readEndedPaperRuns = (saved: unknown): EndedPaperRun[] | null =>
  Array.isArray(saved)
    ? saved.filter(
        (one): one is EndedPaperRun => endedRun.safeParse(one).success
      )
    : null
