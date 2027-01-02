/**
 * The ledger of the factory in Postgres (`@ktrader/core/factory/ledger`): adding rows, and what its loop, an agent and
 * the daily copy read of it. Server only, and for the system alone: it is ktrader's own research.
 *
 * Writers take turns under `LEDGER_LOCK`, so each row follows on the one before it. Somebody who changes a thing that
 * another one changed meanwhile is told so and writes nothing (`moved`): read again and decide again.
 */
import type { Draft, LedgerRow, Link } from "@ktrader/core/factory/ledger"
import { nextRows } from "@ktrader/core/factory/ledger-chain"
import type { Budget, LoopView, Spent } from "@ktrader/core/factory/loop"
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  max,
  or,
  sql,
} from "drizzle-orm"

import type { Db } from "./client"
import { unlessMissing } from "./refusals"
import { chunks, ROWS_AT_ONCE } from "./rows"
import { factoryLedger, factoryLinks } from "./schema"

/** The database has no ledger yet: migration 0021 has not run. */
export const NO_FACTORY_LEDGER = "no_factory_ledger"
export type NoFactoryLedger = typeof NO_FACTORY_LEDGER

/** Any fixed number that no other lock has (`MIGRATION_LOCK` in `client.ts`). */
const LEDGER_LOCK = 5_842_918

type Stored = typeof factoryLedger.$inferSelect
/** What was written was checked (`draftProblem`), and only the writer below writes. */
const asRows = (rows: readonly Stored[]): LedgerRow[] => rows as LedgerRow[]

export interface Addition {
  draft: Draft
  links?: readonly Link[]
}
export type Added =
  | { added: true; rows: LedgerRow[] }
  /** The things that somebody else changed meanwhile. Nothing was written. */
  | { added: false; moved: string[] }

/**
 * Adds all of it or nothing. Throws for a draft that does not fit its kind. With `isSafeToRepeat`, what is there
 * already in its first revision is left out: for lines of the judge, which come in more than once.
 */
export const addToLedger = (
  db: Db,
  additions: readonly Addition[],
  now: number,
  { isSafeToRepeat = false }: { isSafeToRepeat?: boolean } = {}
): Promise<Added | NoFactoryLedger> =>
  unlessMissing(
    db.transaction(async (tx): Promise<Added> => {
      await tx.execute(sql`select pg_advisory_xact_lock(${LEDGER_LOCK})`)
      const revs = await revsOf(tx, [
        ...new Set(additions.map(({ draft }) => draft.id)),
      ])
      const wanted = isSafeToRepeat
        ? additions.filter(({ draft }) => !revs.has(draft.id))
        : additions
      const moved: string[] = []
      for (const { draft } of wanted) {
        if (draft.rev !== (revs.get(draft.id) ?? 0) + 1) moved.push(draft.id)
        revs.set(draft.id, draft.rev)
      }
      if (moved.length > 0) return { added: false, moved }
      const [last] = await tx
        .select({
          place: factoryLedger.place,
          ts: factoryLedger.ts,
          hash: factoryLedger.hash,
        })
        .from(factoryLedger)
        .orderBy(desc(factoryLedger.place))
        .limit(1)
      const rows = nextRows(
        last ?? null,
        wanted.map(({ draft }) => draft),
        now
      )
      for (const some of chunks(rows, ROWS_AT_ONCE))
        await tx.insert(factoryLedger).values(some)
      const links = wanted.flatMap((one) =>
        (one.links ?? []).map(({ from, to, how }) => ({
          ...{ fromId: from, toId: to, how },
        }))
      )
      for (const some of chunks(links, ROWS_AT_ONCE))
        await tx.insert(factoryLinks).values(some).onConflictDoNothing()
      return { added: true, rows }
    }),
    NO_FACTORY_LEDGER
  )

async function revsOf(
  db: Db,
  ids: readonly string[]
): Promise<Map<string, number>> {
  const revs = new Map<string, number>()
  for (const some of chunks(ids, ROWS_AT_ONCE))
    for (const { id, rev } of await db
      .select({ id: factoryLedger.id, rev: max(factoryLedger.rev) })
      .from(factoryLedger)
      .where(inArray(factoryLedger.id, some))
      .groupBy(factoryLedger.id))
      if (rev !== null) revs.set(id, rev)
  return revs
}

/* What the loop goes by */

const since = (ts: number) =>
  sql`${factoryLedger.ts} >= ${new Date(ts).toISOString()}`

/** What was spent from `from` on, and how many rows do not say it. */
const spent = (what: "cost" | "usage", from: number) => ({
  sum: sql<number>`coalesce(sum(${factoryLedger[what]}) filter (where ${since(from)}), 0)`.mapWith(
    Number
  ),
  unsaid:
    sql<number>`count(*) filter (where ${since(from)} and ${factoryLedger[what]} is null)`.mapWith(
      Number
    ),
})

/** All that the loop decides by: the newest row of each thing, and the money. */
export const readFactory = (
  db: Db,
  now: number
): Promise<LoopView | NoFactoryLedger> =>
  unlessMissing(
    // One moment for all of it, or a row between two queries would count once in one and not in the other.
    db.transaction(
      async (tx): Promise<LoopView> => {
        const at = new Date(now)
        const month = Date.UTC(at.getUTCFullYear(), at.getUTCMonth())
        const day = Date.UTC(
          at.getUTCFullYear(),
          at.getUTCMonth(),
          at.getUTCDate()
        )
        const rows = await tx
          .selectDistinctOn([factoryLedger.id])
          .from(factoryLedger)
          .orderBy(factoryLedger.id, desc(factoryLedger.rev))
        const parts = {
          dayCost: spent("cost", day),
          monthCost: spent("cost", month),
          dayUsage: spent("usage", day),
          monthUsage: spent("usage", month),
        }
        const sums: Partial<Record<keyof Budget, Spent>> = {}
        for (const name of Object.keys(parts) as (keyof Budget)[]) {
          const [sum] = await tx
            .select(parts[name])
            .from(factoryLedger)
            .where(gte(factoryLedger.ts, month))
          sums[name] = sum
        }
        const [most] = await tx
          .select({
            cost: max(factoryLedger.cost),
            usage: max(factoryLedger.usage),
          })
          .from(factoryLedger)
        const [lastTest] = await tx
          .select({ ts: max(factoryLedger.ts) })
          .from(factoryLedger)
          .where(
            and(
              eq(factoryLedger.kind, "ticket"),
              eq(factoryLedger.state, "done"),
              sql`${factoryLedger.body} ->> 'job' = 'test'`
            )
          )
        const [lastIdea] = await tx
          .select({ ts: max(factoryLedger.ts) })
          .from(factoryLedger)
          .where(and(eq(factoryLedger.kind, "idea"), eq(factoryLedger.rev, 1)))
        return {
          rows: asRows(rows).sort((a, b) => a.place - b.place),
          spent: sums as Record<keyof Budget, Spent>,
          // A row that cost nothing says nothing about the next one.
          dearest: { cost: most?.cost || null, usage: most?.usage || null },
          last: { test: lastTest?.ts ?? null, idea: lastIdea?.ts ?? null },
        }
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    ),
    NO_FACTORY_LEDGER
  )

/* One thing, and the rows by their place */

export interface LedgerThing {
  /** Every row of it, the first one first. */
  rows: LedgerRow[]
  /** What it points at, and what points at it. */
  links: Link[]
}

export const readLedgerThing = (
  db: Db,
  id: string
): Promise<LedgerThing | NoFactoryLedger> =>
  unlessMissing(
    (async () => {
      const rows = await db
        .select()
        .from(factoryLedger)
        .where(eq(factoryLedger.id, id))
        .orderBy(asc(factoryLedger.rev))
      const links = await db
        .select({
          from: factoryLinks.fromId,
          to: factoryLinks.toId,
          how: factoryLinks.how,
        })
        .from(factoryLinks)
        .where(or(eq(factoryLinks.fromId, id), eq(factoryLinks.toId, id)))
        .orderBy(asc(factoryLinks.fromId), asc(factoryLinks.toId))
        .limit(1_000)
      return { rows: asRows(rows), links }
    })(),
    NO_FACTORY_LEDGER
  )

/** The rows after `place` from before `before`, in their order. For the daily copy and the check of the chain. */
export const listLedger = (
  db: Db,
  { after, before, limit }: { after: number; before: number; limit: number }
): Promise<LedgerRow[] | NoFactoryLedger> =>
  unlessMissing(
    db
      .select()
      .from(factoryLedger)
      .where(and(gt(factoryLedger.place, after), lt(factoryLedger.ts, before)))
      .orderBy(asc(factoryLedger.place))
      .limit(limit)
      .then(asRows),
    NO_FACTORY_LEDGER
  )

/** The links that begin or end at one of these rows. */
export const listLinks = async (
  db: Db,
  ids: readonly string[]
): Promise<Link[]> => {
  const found: Link[] = []
  for (const some of chunks(ids, ROWS_AT_ONCE))
    found.push(
      ...(await db
        .select({
          from: factoryLinks.fromId,
          to: factoryLinks.toId,
          how: factoryLinks.how,
        })
        .from(factoryLinks)
        .where(inArray(factoryLinks.fromId, some)))
    )
  return found
}

/** The ids of these that the ledger has: a link may only point at one of them, or at an address. */
export const knownIds = (
  db: Db,
  ids: readonly string[]
): Promise<Set<string> | NoFactoryLedger> =>
  unlessMissing(
    revsOf(db, ids).then((revs) => new Set(revs.keys())),
    NO_FACTORY_LEDGER
  )
