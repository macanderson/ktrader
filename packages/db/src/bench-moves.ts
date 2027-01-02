/**
 * The log of moves of the bench in Postgres (`schema-bench.ts`). Rows are added and read, and
 * never changed or taken out: there is no function for it here, no right for it in the
 * database, and a trigger that refuses it to every login.
 *
 * Whoever reads rows for an agent leaves out those that it may not know yet: `BenchMovesKept`,
 * from `benchMovesKept` of `@ktrader/live/bench-moves-sealed`.
 */
import type { BenchMove, BenchMovesKept } from "@ktrader/core/bench/moves"
import { BENCH_STATES, type BenchState } from "@ktrader/core/bench/states"
import {
  and,
  desc,
  eq,
  getTableColumns,
  gte,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm"

import { type Db, sqlState } from "./client"
import { unlessMissing } from "./refusals"
import { accountOf } from "./row-owner"
import { omit } from "./rows"
import { benchMoves } from "./schema"
import type { Viewer } from "./viewer"

/** What every function answers in a database from before migration 0025, which the app runs without. */
export const NO_BENCH_LOG = "no_bench_log"
export type NoBenchLog = typeof NO_BENCH_LOG

const orNoLog = <T>(work: Promise<T>): Promise<T | NoBenchLog> =>
  unlessMissing(work, NO_BENCH_LOG)

const COLUMNS = omit(getTableColumns(benchMoves), "accountId")

const isOf = (viewer: Viewer, ...more: (SQL | undefined)[]) =>
  and(eq(benchMoves.accountId, accountOf(viewer)), ...more)

/** The newest row of every leg: where the log says that each of them stands. */
export const newestBenchMoves = (
  db: Db,
  viewer: Viewer
): Promise<BenchMove[] | NoBenchLog> =>
  orNoLog(
    db
      .selectDistinctOn([benchMoves.hash, benchMoves.series], COLUMNS)
      .from(benchMoves)
      .where(isOf(viewer))
      .orderBy(benchMoves.hash, benchMoves.series, desc(benchMoves.n))
      .then((rows) => rows)
  )

export interface BenchMovesAsked {
  /** Moves into this state and out of it. Null for all. */
  state: BenchState | null
  series: string | null
  /** What to leave out. It is left out before `most` counts, so that nobody can count it. */
  kept: readonly BenchMovesKept[]
  most: number
}

/** The furthest state first, as on the bench. */
const byState = sql`array_position(array[${sql.raw(BENCH_STATES.map((state) => `'${state}'`).join(", "))}], ${benchMoves.to})`

/** The newest moves first. Those of one look at the bench have one time, and the furthest comes first. */
export const listBenchMoves = (
  db: Db,
  viewer: Viewer,
  { state, series, kept, most }: BenchMovesAsked
): Promise<BenchMove[] | NoBenchLog> =>
  orNoLog(
    db
      .select(COLUMNS)
      .from(benchMoves)
      .where(
        isOf(
          viewer,
          state === null
            ? undefined
            : or(eq(benchMoves.to, state), eq(benchMoves.from, state)),
          series === null ? undefined : eq(benchMoves.series, series),
          ...kept.map((one) =>
            not(
              and(
                eq(benchMoves.hash, one.hash),
                eq(benchMoves.series, one.series),
                gte(benchMoves.at, one.from)
              )!
            )
          )
        )
      )
      .orderBy(desc(benchMoves.at), byState, benchMoves.hash, benchMoves.series)
      .limit(most)
      .then((rows) => rows)
  )

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0]

/** Rows in one statement: Postgres takes 65,535 values in one, and a row has 16. */
const AT_ONCE = 1_000

/** One that somebody else added first is left as it is: it says the same of the same leg (`BenchMove.n`). */
async function insertInto(
  tx: Tx,
  viewer: Viewer,
  moves: readonly BenchMove[]
): Promise<number> {
  const accountId = accountOf(viewer)
  let added = 0
  for (let at = 0; at < moves.length; at += AT_ONCE)
    added += (
      await tx
        .insert(benchMoves)
        .values(
          moves.slice(at, at + AT_ONCE).map((move) => ({ ...move, accountId }))
        )
        .onConflictDoNothing()
        .returning({ n: benchMoves.n })
    ).length
  return added
}

/** Adds rows, all or none, and says how many. */
export const addBenchMoves = (
  db: Db,
  viewer: Viewer,
  moves: readonly BenchMove[]
): Promise<number | NoBenchLog> =>
  orNoLog(db.transaction((tx) => insertInto(tx, viewer, moves)))

/** It fits every rule that a row has to keep, and no leg has its name. */
const MADE_UP: BenchMove = {
  ...{ hash: "made-up", series: "made-up", version: null, name: "Made up" },
  ...{ n: 1, from: null, to: "idle", at: 0, by: "logBenchMoves" },
  ...{ condition: "no_bot_trades_it", numbers: {}, why: "Nobody reads it." },
  ...{ candidate: null, experiment: null, bots: [] },
}

class TakenBack extends Error {}

/** Whether `work` was written. What Postgres refused is undone, and the transaction goes on. */
const isWritten = (
  tx: Tx,
  work: (part: Tx) => Promise<unknown>
): Promise<boolean> =>
  tx.transaction(work).then(
    () => true,
    (error: unknown) => {
      // No word of Postgres: the connection is gone, and with it the transaction.
      if (sqlState(error) === null) throw error
      return false
    }
  )

/** Any number, as long as no other lock of the app has it (`MIGRATION_LOCK`, `LEDGER_LOCK`). */
const BENCH_LOG_LOCK = 5_842_919

/**
 * Adds rows, and fails only for what has nothing to do with them, so that whoever hears of a
 * failure learns nothing of what moved (`@ktrader/live/bench-moves-sealed`).
 *
 * All of it is one transaction, whatever there is to add. First a row that is made up, which is
 * taken back: where the log takes none, that fails, with moves and without. Then the rows. One
 * that Postgres refuses is left out and named nowhere, and the others are written one by one. An
 * outage after the first row ends the transaction once, and one without rows just the same.
 *
 * The lock comes first. When the connection falls silent, Postgres keeps the transaction open for
 * minutes, and the next run would wait for its rows, so only where there were some. Now it waits
 * for the lock, with rows and without.
 */
export const logBenchMoves = (
  db: Db,
  viewer: Viewer,
  moves: readonly BenchMove[]
): Promise<"logged" | NoBenchLog> =>
  orNoLog(
    db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${BENCH_LOG_LOCK})`)
      await tx
        .transaction(async (part) => {
          await insertInto(part, viewer, [MADE_UP])
          throw new TakenBack()
        })
        .catch((error: unknown) => {
          if (!(error instanceof TakenBack)) throw error
        })
      const add = (some: readonly BenchMove[]): Promise<boolean> =>
        isWritten(tx, (part) => insertInto(part, viewer, some))
      if (!(await add(moves))) for (const move of moves) await add([move])
      return "logged" as const
    })
  )
