/**
 * The old days of the journal, moved out of Postgres. Three of its tables grow with every
 * contract that is followed and would fill the database: `predictions`, `tier_results` and
 * `whale_orders`. Each UTC day of them becomes one compressed file in the document store,
 * "journal-packed/2026-12-28.json.gz", with the rows as they were in the tables.
 *
 * WHO CALLS IT. The repair job (`packages/live/src/jobs/repair.ts`), once an hour, and only
 * when `JOURNAL_KEEP_DAYS` is set. Results, headlines and everything of the bot stay.
 *
 * NO ROW IS LOST, wherever this stops (`packDay`). The file is written, found in the list
 * and read back first. The delete then hands over every row that it takes, and it only
 * counts when each of them is in the file, letter by letter. Until then a day is in both
 * places, and whoever reads both takes each row once.
 *
 * WHERE A ROW IS. The oldest day always goes first, and as a whole. So each table has every
 * row from its oldest one on, and what is older is packed. A result that comes in for a
 * packed day is in Postgres until the next run adds it to the file. A reader asks Postgres
 * first.
 * - A list, newest first, goes on in the packed days where Postgres ends: `goOnInPacked`.
 * - A sum gets the table with the packed rows of its stretch under it: `withPacked`.
 * Both hand packed rows to Postgres as a table (`selectPacked`), so one query says what counts,
 * wherever a row is. A column that a later migration adds is null in older files.
 *
 * SPACE. Postgres uses the space of removed rows again and does not get smaller. Neon forgets
 * the counts that autovacuum goes by whenever it sleeps, so `freeSpace` has to say it.
 */
import { gunzipSync, gzipSync } from "node:zlib"

import {
  and,
  type Column,
  getTableColumns,
  gte,
  lt,
  min,
  type SQL,
  sql,
  Subquery,
} from "drizzle-orm"
import type { PgTable } from "drizzle-orm/pg-core"

import type { DocumentStore } from "./blob"
import type { Db } from "./client"
import { type PageRequest, type Position, readCursor } from "./paging"
import { predictions, tierResults, whaleOrders } from "./schema"

const DAY_MS = 86_400_000
const FOLDER = "journal-packed/"

const TABLES = { predictions, tierResults, whaleOrders }
const tableOf = (part: keyof typeof TABLES): PgTable => TABLES[part]
type Part = keyof typeof TABLES
type Row<P extends Part> = (typeof TABLES)[P]["$inferSelect"]

/** The rows of one UTC day, as the tables had them. */
export type PackedDay = { [P in Part]: Row<P>[] }

/** By which column a row belongs to a day: when it was made, or when its market closed. */
const MOMENTS = {
  predictions: predictions.ts,
  tierResults: tierResults.closeTs,
  whaleOrders: whaleOrders.ts,
} as const satisfies Record<Part, Column>

/** The primary key of a row. */
const KEYS: { [P in Part]: (row: Row<P>) => string } = {
  predictions: ({ ticker, minute }) => `${ticker} ${minute}`,
  tierResults: ({ ticker, tier }) => `${ticker} ${tier}`,
  whaleOrders: ({ id }) => id,
}

/** Asks for the rows of each table in turn. */
const dayOf = async (
  rowsOf: <P extends Part>(part: P) => Row<P>[] | Promise<Row<P>[]>
): Promise<PackedDay> => ({
  predictions: await rowsOf("predictions"),
  tierResults: await rowsOf("tierResults"),
  whaleOrders: await rowsOf("whaleOrders"),
})

/** "journal-packed/2026-12-28.json.gz" for a day by its first moment. */
const nameOf = (day: number): string =>
  `${FOLDER}${new Date(day).toISOString().slice(0, 10)}.json.gz`

/** The first moment of every packed day, the newest first. */
export async function listPackedDays(store: DocumentStore): Promise<number[]> {
  const days: number[] = []
  let next: string | null = null
  do {
    const page = await store.list(FOLDER, next)
    for (const { name } of page.documents) {
      const day = Date.parse(name.slice(FOLDER.length, -".json.gz".length))
      if (Number.isFinite(day) && nameOf(day) === name) days.push(day)
    }
    next = page.next
  } while (next !== null)
  return days.sort((a, b) => b - a)
}

/** Null when the day has no file. A damaged one throws, so that nobody takes the day for an empty one. */
async function readDay(
  store: DocumentStore,
  day: number
): Promise<{ rows: PackedDay; etag: string } | null> {
  const found = await store.read(nameOf(day))
  if (!found) return null
  try {
    const text = gunzipSync(found.body).toString("utf8")
    return { rows: JSON.parse(text) as PackedDay, etag: found.etag }
  } catch (cause) {
    throw new Error(`${nameOf(day)} is damaged.`, { cause })
  }
}

/** The rows of a day that is in the list. */
async function rowsOf<P extends Part>(
  store: DocumentStore,
  part: P,
  day: number
): Promise<Row<P>[]> {
  const found = await readDay(store, day)
  if (!found) throw new Error(`${nameOf(day)} could not be read.`)
  return found.rows[part]
}

/* Packing */

/** The Journal and the Flow page add up 30 days, from midnight in New York: that much stays in Postgres. */
export const LEAST_KEPT_DAYS = 31

/**
 * How many days stay in Postgres: `JOURNAL_KEEP_DAYS`, and never fewer than the pages add
 * up. Null without a usable one, and then no row leaves Postgres.
 */
export function keptDays(
  env: Readonly<Record<string, string | undefined>> = process.env
): number | null {
  const days = Number(env.JOURNAL_KEEP_DAYS?.trim() || NaN)
  return Number.isFinite(days) && days > 0
    ? Math.max(Math.ceil(days), LEAST_KEPT_DAYS)
    : null
}

const isOn = (part: Part, day: number): SQL | undefined =>
  and(gte(MOMENTS[part], day), lt(MOMENTS[part], day + DAY_MS))

/** When the oldest row of a table is from. Null when it is empty. */
async function oldestIn(db: Db, part: Part): Promise<number | null> {
  const [row] = await db.select({ ts: min(MOMENTS[part]) }).from(tableOf(part))
  return row?.ts ?? null
}

/** The first moment of the oldest day that a table still has rows of. */
async function oldestDay(db: Db): Promise<number | null> {
  const found: number[] = []
  for (const part of Object.keys(TABLES) as Part[])
    found.push((await oldestIn(db, part)) ?? Infinity)
  const oldest = Math.min(...found)
  return Number.isFinite(oldest) ? Math.floor(oldest / DAY_MS) * DAY_MS : null
}

/** Moves one day out of Postgres. When this throws, no row of it has left. */
async function packDay(
  db: Db,
  store: DocumentStore,
  day: number
): Promise<void> {
  const name = nameOf(day)
  // A run that was cut off can have left a file. What is in it stays in it.
  const before = await readDay(store, day)
  const packed = await dayOf(async <P extends Part>(part: P) => {
    const rows = await db.select().from(tableOf(part)).where(isOn(part, day))
    return joined(part, before?.rows[part] ?? [], rows as Row<P>[])
  })
  const body = gzipSync(JSON.stringify(packed))
  if ((await store.compareAndSwap(name, body, before?.etag ?? null)) === null)
    throw new Error(`${name} was written by another run at the same time.`)

  const saved = await readDay(store, day)
  const checked = <P extends Part>(part: P, rows: Row<P>[]): Row<P>[] => {
    const texts = new Map(
      saved?.rows[part].map((row) => [KEYS[part](row), JSON.stringify(row)])
    )
    for (const row of rows)
      if (texts.get(KEYS[part](row)) !== JSON.stringify(row))
        throw new Error(
          `${name} does not have ${KEYS[part](row)} of ${part} as it was saved.`
        )
    return rows
  }
  await dayOf((part) => checked(part, packed[part]))
  // Readers go by the list.
  if (!(await listPackedDays(store)).includes(day))
    throw new Error(`${name} is not in the list of the document store yet.`)

  // A throw in here undoes the delete: the day is then in both places.
  await db.transaction((tx) =>
    dayOf(async <P extends Part>(part: P) => {
      const rows = await tx
        .delete(tableOf(part))
        .where(isOn(part, day))
        .returning()
      return checked(part, rows as Row<P>[])
    })
  )
}

/** The rows of both, each once. The one that Postgres has is the one that was read until now. */
function joined<P extends Part>(
  part: P,
  packed: Row<P>[],
  rows: Row<P>[]
): Row<P>[] {
  const known = new Set(rows.map((row) => KEYS[part](row)))
  return [...packed.filter((row) => !known.has(KEYS[part](row))), ...rows]
}

/**
 * Moves the oldest day out of Postgres when all of it is over by `until`, and answers with
 * its first moment. Null when no day is that old.
 */
export async function packOldestDay(
  db: Db,
  store: DocumentStore,
  until: number
): Promise<number | null> {
  if (store.kind === "memory")
    throw new Error("Memory does not keep what leaves the database.")
  const day = await oldestDay(db)
  if (day === null || day + DAY_MS > until) return null
  await packDay(db, store, day)
  return day
}

/** Lets new rows use the space of the ones that left. Without the right to do it Postgres only warns. */
export async function freeSpace(db: Db): Promise<void> {
  for (const table of Object.values(TABLES))
    await db.execute(sql`vacuum ${table}`)
}

/* Reading */

/** Where one question is asked: a table, or what is packed of it. `name` is what the query calls it. */
export type Source = (name: string) => Subquery
const sourceOf =
  (rows: SQL): Source =>
  (name) =>
    new Subquery(rows, {}, name)

/** Postgres looks through this `select`, so an index is used as before. */
const inPostgres = (part: Part): Source =>
  sourceOf(sql`select * from ${tableOf(part)}`)

/** Packed rows as `select` gives them. They travel to Postgres as one value. */
function selectPacked(
  part: Part,
  rows: readonly Readonly<Record<string, unknown>>[]
): SQL {
  const columns: [string, Column][] = Object.entries(
    getTableColumns(tableOf(part))
  )
  const values = rows.map((row) =>
    Object.fromEntries(
      columns.map(([key, column]) => [
        column.name,
        row[key] == null ? null : column.mapToDriverValue(row[key]),
      ])
    )
  )
  return sql`select * from json_populate_recordset(null::${tableOf(part)}, ${JSON.stringify(values)}::json)`
}

/**
 * The rows of a list, newest first: those of Postgres, and those of the packed days where it
 * ends. `read` puts the question to one of them. Answers with more than `size` rows when
 * there are more, as `toPage` wants it.
 */
export async function goOnInPacked<T>(
  store: DocumentStore,
  part: Part,
  {
    cursor,
    size,
    from = -Infinity,
    to = Infinity,
  }: Pick<PageRequest, "cursor"> & { size: number; from?: number; to?: number },
  read: (source: Source) => Promise<T[]>,
  positionOf: (row: T) => Position
): Promise<T[]> {
  const rows = await read(inPostgres(part))
  if (rows.length > size) return rows
  const keyOf = (row: T): string => {
    const { ts, id } = positionOf(row)
    return `${ts} ${id}`
  }
  const found = new Map(rows.map((row) => [keyOf(row), row]))
  const newest = Math.min(readCursor(cursor)?.ts ?? Infinity, to)
  for (const day of await listPackedDays(store)) {
    if (day > newest) continue
    if (found.size > size || day + DAY_MS <= from) break
    const packed = selectPacked(part, await rowsOf(store, part, day))
    for (const row of await read(sourceOf(packed)))
      if (!found.has(keyOf(row))) found.set(keyOf(row), row)
  }
  // Postgres can have a row that came in for a packed day.
  return [...found.values()].sort((a, b) => positionOf(b).ts - positionOf(a).ts)
}

/**
 * The packed days that have rows of a stretch, the oldest first. None when Postgres has all
 * of it, and then the document store is not asked: that is so for everything a page adds up.
 */
async function packedWithin(
  db: Db,
  store: DocumentStore,
  part: Part,
  from: number | undefined,
  to = Infinity
): Promise<number[]> {
  if (from !== undefined) {
    const oldest = await oldestIn(db, part)
    if (oldest !== null && oldest <= from) return []
  }
  return (await listPackedDays(store))
    .filter((day) => day <= to && day + DAY_MS > (from ?? -Infinity))
    .reverse()
}

/** One source for each packed day of a stretch, the oldest first, and then the table. */
export async function sourcesOf(
  db: Db,
  store: DocumentStore,
  part: Part,
  from: number
): Promise<Source[]> {
  const sources: Source[] = []
  for (const day of await packedWithin(db, store, part, from)) {
    const packed = selectPacked(part, await rowsOf(store, part, day))
    sources.push(sourceOf(packed))
  }
  return [...sources, inPostgres(part)]
}

/**
 * A table with the packed rows of a stretch under it, for a sum. A long stretch sends all of
 * its packed rows to Postgres.
 */
export async function withPacked(
  db: Db,
  store: DocumentStore,
  part: Part,
  { from, to }: { from?: number; to?: number }
): Promise<Source> {
  const days = await packedWithin(db, store, part, from, to)
  if (days.length === 0) return inPostgres(part)
  const packed: Row<Part>[] = []
  for (const day of days) packed.push(...(await rowsOf(store, part, day)))
  // `union` takes a row once when its day is in both places.
  return sourceOf(
    sql`select * from ${tableOf(part)} union ${selectPacked(part, packed)}`
  )
}
