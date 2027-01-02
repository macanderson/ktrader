/**
 * The groups of the session list and the rows of each. Pure. It decides what a page gets, so that
 * no answer ever holds all sessions: about ten rows at first, and ten more for each "Read more".
 */
import { newYork, newYorkDayStart } from "@ktrader/core/time"
import { readCursor, writeCursor } from "@ktrader/db/paging"

import {
  type Grouping,
  MOST_ROWS,
  ROWS_A_PAGE,
  type SessionGroup,
  type SessionRow,
  type SessionsAsked,
  TOPIC_NAMES,
  TOPICS,
} from "../../lib/agent/sessions"

const DAY = 86_400_000
const MONTH = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
})

/** The start of the day in New York `days` days before. A day there can have 23 or 25 hours. */
const daysBefore = (now: number, days: number): number =>
  newYorkDayStart(newYorkDayStart(now) + DAY / 2 - days * DAY)

/** The group by time of something that last happened at `ts`, in New York time. */
export function timeGroupOf(
  ts: number,
  now: number
): { id: string; title: string } {
  if (ts >= newYorkDayStart(now)) return { id: "today", title: "Today" }
  if (ts >= daysBefore(now, 1)) return { id: "yesterday", title: "Yesterday" }
  if (ts >= daysBefore(now, 7)) return { id: "week", title: "Previous 7 days" }
  if (ts >= daysBefore(now, 30))
    return { id: "month", title: "Previous 30 days" }
  const { year, month } = newYork(ts)
  return {
    id: `m-${year}-${String(month).padStart(2, "0")}`,
    title: MONTH.format(Date.UTC(year, month - 1, 1)),
  }
}

const keyOf = ({ kind, id }: SessionRow): string => `${kind}.${id}`
/** The one order of every list. `pageOf` takes rows that are in it. */
export const newestFirst = (a: SessionRow, b: SessionRow): number =>
  b.updatedTs - a.updatedTs || (keyOf(a) < keyOf(b) ? -1 : 1)
const isAfter =
  ({ ts, id }: { ts: number; id: string }) =>
  (row: SessionRow): boolean =>
    row.updatedTs < ts || (row.updatedTs === ts && keyOf(row) > id)

/** Newest first, `limit` of them after the cursor, and the cursor of the ones after that. */
export function pageOf(
  rows: readonly SessionRow[],
  limit: number,
  cursor?: string
): Pick<SessionGroup, "rows" | "next"> {
  const from = readCursor(cursor)
  const rest = from === null ? rows : rows.filter(isAfter(from))
  const page = rest.slice(0, limit)
  const last = page.at(-1)
  return {
    rows: page,
    next:
      last && rest.length > page.length
        ? writeCursor({ ts: last.updatedTs, id: keyOf(last) })
        : null,
  }
}

/** Every group with all of its rows, in the order of the list. */
function sorted(
  rows: readonly SessionRow[],
  by: Grouping,
  withArchived: boolean,
  now: number
): { id: string; title: string; rows: SessionRow[] }[] {
  const groups = new Map<string, { title: string; rows: SessionRow[] }>()
  const put = (id: string, title: string, row?: SessionRow): void => {
    const group = groups.get(id) ?? { title, rows: [] }
    if (row) group.rows.push(row)
    groups.set(id, group)
  }
  // Empty ones fall out below. Put in first, they keep their place.
  put("waiting", "Waits for you")
  if (by === "topic")
    for (const topic of TOPICS) put(`topic-${topic}`, TOPIC_NAMES[topic])
  const archived: SessionRow[] = []
  for (const row of [...rows].sort(newestFirst)) {
    if (row.isArchived) archived.push(row)
    else if (row.status === "waiting") put("waiting", "", row)
    else if (by === "topic") put(`topic-${row.topic}`, "", row)
    else {
      const { id, title } = timeGroupOf(row.updatedTs, now)
      put(id, title, row)
    }
  }
  if (withArchived)
    groups.set("archived", { title: "Archived", rows: archived })
  return [...groups]
    .filter(([, group]) => group.rows.length > 0)
    .map(([id, group]) => ({ id, ...group }))
}

const statesOf = (rows: readonly SessionRow[]): SessionGroup["states"] => {
  const states = { working: 0, waiting: 0, failed: 0 }
  for (const { status } of rows)
    if (status in states) states[status as "failed"]++
  return states
}

/**
 * What the page shows. A group that the page does not name opens as long as ten rows are not full,
 * so the first answer holds about one screen.
 */
export function groupsOf(
  all: readonly SessionRow[],
  { kind, by, archived, rows, group, cursor, limit }: SessionsAsked,
  now: number
): { groups: SessionGroup[]; archived: number } {
  const meant = kind === "all" ? all : all.filter((row) => row.kind === kind)
  let room = ROWS_A_PAGE
  const groups = sorted(meant, by, archived, now)
    .filter(({ id }) => group === undefined || id === group)
    .map(({ id, title, rows: held }): SessionGroup => {
      const wished = group === undefined ? rows[id] : limit
      const most = Math.min(
        wished ?? (id === "archived" ? ROWS_A_PAGE : Math.max(room, 0)),
        MOST_ROWS
      )
      const page = pageOf(held, most, group === undefined ? undefined : cursor)
      room -= page.rows.length
      return {
        id,
        title,
        count: held.length,
        states: statesOf(held),
        ...page,
      }
    })
  return {
    groups,
    archived: meant.filter(({ isArchived }) => isArchived).length,
  }
}
