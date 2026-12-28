/**
 * Markets that a sum or a list must not contain: those of one series that
 * closed after a moment. The rows are left out in Postgres, so that none of
 * them can end up in a total.
 */
import { and, type Column, not, or, type SQL, sql } from "drizzle-orm"

import { isMoment } from "./check"

export interface LeftOut {
  /** The first part of a Kalshi ticker, such as "KXBTC15M". */
  series: string
  /** Markets of the series that closed after this moment are left out. One that closed at the moment stays. */
  after: number
}

/**
 * The condition for the rows that may be read. Undefined when nothing is left out.
 *
 * @param ticker The column with the market's ticker.
 * @param closeTs When the row's market closed.
 * @param moment Any column that holds a moment: it says how to hand one to Postgres.
 */
export function without(
  leftOut: readonly LeftOut[] | undefined,
  ticker: Column,
  closeTs: SQL | Column,
  moment: Column
): SQL | undefined {
  if (!leftOut || leftOut.length === 0) return undefined
  for (const { series, after } of leftOut)
    // A date that cannot be read must not open what it was meant to close.
    if (!isMoment(after))
      throw new RangeError(
        `${series} cannot be left out after ${String(after)}: that is not a moment`
      )
  const closed = or(
    ...leftOut.map(({ series, after }) =>
      and(
        sql`split_part(${ticker}, '-', 1) = ${series}`,
        sql`${closeTs} > ${sql.param(after, moment)}`
      )
    )
  )
  return closed && not(closed)
}
