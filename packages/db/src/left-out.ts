/**
 * Markets that a sum or a list must not contain: those of a series that close
 * after a moment. For data that is set aside and may not be read yet. The rows
 * are left out in Postgres, so that none of them can end up in a total.
 */
import { and, type Column, not, or, type SQL, sql } from "drizzle-orm"

import { isMoment } from "./check"
import { outcomes } from "./schema"

/**
 * By series, the first part of a Kalshi ticker such as "KXBTC15M": its markets
 * that close after this moment, in epoch ms, are left out. One that closes at
 * the moment stays.
 */
export type LeftOut = Readonly<Record<string, number>>

/** The series of a market, read from its ticker: "KXBTC15M-26DEC281215-15" is of "KXBTC15M". */
export const seriesOfTicker = (ticker: Column): SQL =>
  sql`split_part(${ticker}, '-', 1)`

/** Any column that holds a moment says how to hand one to Postgres. */
const moment = (ts: number) => sql.param(ts, outcomes.closeTs)

/**
 * The condition for the rows that may be read. Undefined when nothing is left out.
 *
 * @param series The series of the row's market: a column, or `seriesOfTicker`.
 * @param closeTs When the row's market closes: a column, or a moment worked out from others.
 */
export function without(
  leftOut: LeftOut | undefined,
  series: Column | SQL,
  closeTs: Column | SQL
): SQL | undefined {
  const sealed = Object.entries(leftOut ?? {})
  for (const [name, after] of sealed)
    // A date that cannot be read must not open what it was meant to close.
    if (!isMoment(after))
      throw new RangeError(
        `${name} cannot be left out after ${String(after)}: that is not a moment`
      )
  const closed = or(
    ...sealed.map(([name, after]) =>
      and(sql`${series} = ${name}`, sql`${closeTs} > ${moment(after)}`)
    )
  )
  return closed && not(closed)
}
