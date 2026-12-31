/**
 * Long lists, a page at a time: newest first, and by id within the same moment, so
 * no row is ever skipped or shown twice. An id is whatever tells rows of the same
 * moment apart.
 */
import { type Column, desc, type SQL, sql } from "drizzle-orm"

import { isId, isMoment } from "./check"

export interface PageRequest {
  /** `next` of the previous page. Nothing, or something unreadable, starts at the newest row. */
  cursor?: string | null
  limit?: number
}

export interface Page<T> {
  rows: T[]
  /** Null on the last page. */
  next: string | null
}

/** Between 1 and `most`. */
export function pageSize(limit = 50, most = 500): number {
  return Math.min(Math.max(Math.trunc(limit) || 1, 1), most)
}

export interface Position {
  ts: number
  id: string
}

export const newestFirst = (ts: Column, id: Column): SQL[] => [
  desc(ts),
  desc(id),
]

/** Only rows that come after the cursor. */
export function olderThan(
  ts: Column,
  id: Column,
  cursor: string | null | undefined
): SQL | undefined {
  const position = readCursor(cursor)
  if (!position) return undefined
  return sql`(${ts}, ${id}) < (${sql.param(position.ts, ts)}, ${sql.param(position.id, id)})`
}

/** Takes one row more than fits: that row only tells whether there is another page. */
export function toPage<T>(
  rows: T[],
  size: number,
  positionOf: (row: T) => Position
): Page<T> {
  const last = rows[size - 1]
  return rows.length > size && last !== undefined
    ? { rows: rows.slice(0, size), next: writeCursor(positionOf(last)) }
    : { rows, next: null }
}

/** What `readCursor` reads. */
export const writeCursor = ({ ts, id }: Position): string =>
  Buffer.from(`${ts}:${id}`).toString("base64url")

/** The row that a page comes after. Null for the first page, and for a cursor that cannot be read. */
export function readCursor(cursor: string | null | undefined): Position | null {
  const [, digits, id] =
    /^(\d+):(.+)$/s.exec(Buffer.from(cursor ?? "", "base64url").toString()) ??
    []
  const ts = Number(digits)
  return isMoment(ts) && isId(id) ? { ts, id } : null
}
