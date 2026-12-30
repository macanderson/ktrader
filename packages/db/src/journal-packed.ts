/**
 * The old days of the journal, moved out of Postgres. Three of its tables grow with every
 * contract that is followed and would fill the database: `predictions`, `tier_results` and
 * `whale_orders`. Each UTC day of them becomes one compressed file in the document store,
 * "journal-packed/2026-12-28.json.gz", with the rows as they were in the tables.
 *
 * WHO CALLS IT. The repair job (`packages/live/src/jobs/repair.ts`), once an hour, and only
 * when `JOURNAL_KEEP_DAYS` is set. Results, headlines and everything of the bot stay.
 *
 * NO ROW IS LOST, wherever this stops (`packDay`). The file is written and read back first.
 * The delete then hands over every row that it takes, and it only counts when each of them
 * is in the file, letter by letter.
 *
 * WHERE A ROW IS. The table `packed_days` says which days have a file: it is written in the
 * transaction that removes the rows. The oldest day goes first, and as a whole. Two kinds of
 * row of such a day are in Postgres: one that came in later, until the next run adds it to
 * the file, and every call to trade (`LEAVES`), which is in both. A reader takes each once.
 *
 * WHO NEEDS THE FILES. A reader learns from Postgres which days are packed, and opens the
 * file of a day only when its answer needs rows of it. So nothing within the kept days
 * depends on the document store. A file that cannot be read is an `OldDaysError`, never a
 * shorter answer.
 * - A list, newest first, goes on in the packed days: `newestOf`.
 * - A long list, oldest first, has them in front: `allSince`.
 * - A sum gets the table with the packed rows under it: `withPacked`.
 * All of them hand packed rows to Postgres as a table (`selectPacked`), so one query says
 * what counts, wherever a row is.
 *
 * COLUMNS. A file has the rows by the names of the columns in `schema.ts`. One that a later
 * migration adds is null in older files. One that is renamed or dropped would be null too, for
 * good: journal-packed.test.ts stops that.
 *
 * SPACE. Postgres uses the space of removed rows again and does not get smaller. Neon forgets
 * the counts that autovacuum goes by whenever it sleeps, so `freeSpace` has to say it.
 *
 * Below, in this order: the files, packing, space, reading.
 */
import { gunzipSync, gzipSync } from "node:zlib"

import {
  and,
  type Column,
  desc,
  getTableColumns,
  gt,
  gte,
  lt,
  lte,
  min,
  ne,
  type SQL,
  sql,
  Subquery,
} from "drizzle-orm"
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core"

import type { DocumentStore } from "./blob"
import { type Db, sqlState } from "./client"
import { type PageRequest, type Position, readCursor } from "./paging"
import { packedDays, predictions, tierResults, whaleOrders } from "./schema"

/* The files */

const DAY_MS = 86_400_000
const FOLDER = "journal-packed/"

const TABLES = { predictions, tierResults, whaleOrders }
type Part = keyof typeof TABLES
const PARTS = Object.keys(TABLES) as Part[]
const tableOf = (part: Part): PgTable => TABLES[part]
type Row<P extends Part> = (typeof TABLES)[P]["$inferSelect"]

/** The rows of one UTC day, as the tables had them. */
export type PackedDay = { [P in Part]: Row<P>[] }

/** By which column a row belongs to a day: when it was made, or when its market closed. */
const MOMENTS = {
  predictions: predictions.ts,
  tierResults: tierResults.closeTs,
  whaleOrders: whaleOrders.ts,
} as const satisfies Record<Part, Column>

/** The primary key of each table. */
const KEYS: { [P in Part]: (keyof Row<P> & string)[] } = {
  predictions: ["ticker", "minute"],
  tierResults: ["ticker", "tier"],
  whaleOrders: ["id"],
}
const keyOf = <P extends Part>(part: P, row: Row<P>): string =>
  KEYS[part].map((name) => String(row[name])).join(" ")

/**
 * Which rows leave Postgres. The calls to trade stay there as well: they are rare, and a list
 * of nothing else would open the files of every day to find the few that each of them has.
 */
const LEAVES: { [P in Part]?: SQL } = {
  predictions: ne(predictions.verdict, "trade"),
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

/** A packed day could not be read, so an answer would lack its rows. */
export class OldDaysError extends Error {
  override name = "OldDaysError"
}

/**
 * The first moment of every packed day that has rows between two moments, the newest first.
 * None in a database from before migration 0013: without this table no row can leave.
 */
export async function listPackedDays(
  db: Db,
  { from = -Infinity, to = Infinity }: { from?: number; to?: number } = {}
): Promise<number[]> {
  const { day } = packedDays
  const rows = await db
    .select()
    .from(packedDays)
    .where(
      and(
        Number.isFinite(from) ? gt(day, from - DAY_MS) : undefined,
        Number.isFinite(to) ? lte(day, to) : undefined
      )
    )
    .orderBy(desc(day))
    .catch((error: unknown) => {
      if (sqlState(error) === "42P01") return []
      throw error
    })
  return rows.map((row) => row.day)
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

/** The rows of a packed day. */
async function rowsOf<P extends Part>(
  store: DocumentStore,
  part: P,
  day: number
): Promise<Row<P>[]> {
  const problem = `${nameOf(day)} could not be read.`
  const found = await readDay(store, day).catch((cause: unknown) => {
    throw new OldDaysError(problem, { cause })
  })
  if (!found) throw new OldDaysError(problem)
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

/** The first moment of the oldest day that has rows to move. */
async function oldestDay(db: Db): Promise<number | null> {
  let oldest = Infinity
  for (const part of PARTS) {
    const [row] = await db
      .select({ ts: min(MOMENTS[part]) })
      .from(tableOf(part))
      .where(LEAVES[part])
    oldest = Math.min(oldest, row?.ts ?? Infinity)
  }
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
      saved?.rows[part].map((row) => [keyOf(part, row), JSON.stringify(row)])
    )
    for (const row of rows)
      if (texts.get(keyOf(part, row)) !== JSON.stringify(row))
        throw new Error(
          `${name} does not have ${keyOf(part, row)} of ${part} as it was saved.`
        )
    return rows
  }
  await dayOf((part) => checked(part, packed[part]))

  // A throw in here undoes all of it: readers then have the day from Postgres as before.
  await db.transaction(async (tx) => {
    await tx.insert(packedDays).values({ day }).onConflictDoNothing()
    await dayOf(async <P extends Part>(part: P) => {
      const rows = await tx
        .delete(tableOf(part))
        .where(and(isOn(part, day), LEAVES[part]))
        .returning()
      return checked(part, rows as Row<P>[])
    })
  })
}

/** The rows of both, each once. The one that Postgres has is the one that was read until now. */
function joined<P extends Part>(
  part: P,
  packed: Row<P>[],
  rows: Row<P>[]
): Row<P>[] {
  const known = new Set(rows.map((row) => keyOf(part, row)))
  return [...packed.filter((row) => !known.has(keyOf(part, row))), ...rows]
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

/* Space */

/** Lets new rows use the space of the ones that left. See `spaceProblem`. */
export async function freeSpace(db: Db): Promise<void> {
  for (const part of PARTS) await db.execute(sql`vacuum ${tableOf(part)}`)
}

/**
 * Why `freeSpace` does nothing here. Null when it works. Without the right to do it Postgres
 * does not fail: it skips the table with a warning that nobody sees, and the database grows on.
 */
export async function spaceProblem(db: Db): Promise<string | null> {
  const names = PARTS.map((part) => {
    const { schema, name } = getTableConfig(tableOf(part))
    return `${schema}.${name}`
  })
  // Before Postgres 17 only the owner may, and there is no right of this name to ask for.
  const [row] = await db
    .select({
      login: sql<string>`current_user`,
      may: sql<boolean>`bool_and(case
        when current_setting('server_version_num')::int >= 170000
        then has_table_privilege(oid, 'MAINTAIN')
        else pg_has_role(relowner, 'USAGE')
      end)`,
    })
    .from(sql`pg_class`)
    .where(sql`oid = any(${sql.param(names)}::regclass[])`)
  return row?.may === true
    ? null
    : `The space of the moved rows cannot be used again, so the database goes on growing. As the owner of the tables, run: grant maintain on ${names.join(", ")} to ${row?.login ?? "the app's login"}. That takes Postgres 17.`
}

/* Reading */

/** Where one question is asked: a table, or rows out of the files. `name` is what the query calls it. */
export type Source = (name: string) => Subquery
const sourceOf =
  (rows: SQL): Source =>
  (name) =>
    new Subquery(rows, {}, name)

/** Postgres looks through this `select`, so an index is used as before. */
export const inPostgres = (part: Part): Source =>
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

/** The packed rows of a day, and nothing else. */
const packedOn = async (
  store: DocumentStore,
  part: Part,
  day: number
): Promise<Source> =>
  sourceOf(selectPacked(part, await rowsOf(store, part, day)))

/** Rows of the table with packed ones. A row that is in both counts once, as Postgres has it. */
function joinedSource(
  part: Part,
  packed: readonly Row<Part>[],
  where: SQL = sql`true`
): Source {
  const columns = getTableColumns(tableOf(part)) as Record<string, Column>
  const isSame = KEYS[part].map((key) => {
    const name = sql.identifier(columns[key]!.name)
    return sql`kept.${name} = packed.${name}`
  })
  return sourceOf(sql`
    select * from ${tableOf(part)} where ${where}
    union all
    select * from (${selectPacked(part, packed)}) packed
    where not exists (
      select from ${tableOf(part)} kept where ${sql.join(isSame, sql` and `)}
    )`)
}

/**
 * One page of a list, newest first. `read` puts the question to one source at a time. Answers
 * with more than `size` rows when there are more, as `toPage` wants it. It opens the files of
 * the days that the page reaches into. A filter that few rows of a day pass makes that many
 * days, so for calls ask `inPostgres`, which has them all.
 *
 * Postgres comes first here and in `allSince`: a day that moves meanwhile is then in its file.
 */
export async function newestOf<T>(
  db: Db,
  store: DocumentStore,
  part: Part,
  {
    cursor,
    size,
    from,
    to = Infinity,
  }: Pick<PageRequest, "cursor"> & { size: number; from?: number; to?: number },
  read: (source: Source) => Promise<T[]>,
  positionOf: (row: T) => Position
): Promise<T[]> {
  let rows = await read(inPostgres(part))
  const newest = Math.min(readCursor(cursor)?.ts ?? Infinity, to)
  for (const day of await listPackedDays(db, { from, to: newest })) {
    const last = rows[size]
    if (last !== undefined && positionOf(last).ts >= day + DAY_MS) break
    const packed = await rowsOf(store, part, day)
    // Postgres orders a whole day at once: only it knows how it orders rows of the same moment.
    // A row that came in late and moves right now is left out of this one answer.
    const onDay = await read(joinedSource(part, packed, isOn(part, day)))
    rows = [
      ...rows.filter((row) => positionOf(row).ts >= day + DAY_MS),
      ...onDay,
      ...rows.filter((row) => positionOf(row).ts < day),
    ]
  }
  return rows
}

/** Every row since a moment, oldest first. `read` puts the question to one source at a time. */
export async function allSince<T>(
  db: Db,
  store: DocumentStore,
  part: Part,
  from: number,
  read: (source: Source) => Promise<T[]>,
  keyOfRow: (row: T) => string
): Promise<T[]> {
  let rows = await read(inPostgres(part))
  // A packed day comes in front of what Postgres has of it: only there every row is beside it.
  for (const day of await listPackedDays(db, { from }))
    rows = [...(await read(await packedOn(store, part, day))), ...rows]
  const found = new Map<string, T>()
  for (const row of rows)
    if (!found.has(keyOfRow(row))) found.set(keyOfRow(row), row)
  return [...found.values()]
}

/**
 * A table with the packed rows of a stretch under it, for a sum. A long stretch sends all of
 * its packed rows to Postgres. A day that moves between this and the sum is left out of that
 * one answer: no page adds up more than what stays in Postgres.
 */
export async function withPacked(
  db: Db,
  store: DocumentStore,
  part: Part,
  stretch: { from?: number; to?: number }
): Promise<Source> {
  const days = await listPackedDays(db, stretch)
  if (days.length === 0) return inPostgres(part)
  const packed: Row<Part>[] = []
  for (const day of days) packed.push(...(await rowsOf(store, part, day)))
  return joinedSource(part, packed)
}
