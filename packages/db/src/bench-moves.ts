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

import type { Db } from "./client"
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

/** It fits every rule that a row has to keep, and no leg has its name. */
const MADE_UP: BenchMove = {
  ...{ hash: "made-up", series: "made-up", version: null, name: "Made up" },
  ...{ n: 1, from: null, to: "idle", at: 0, by: "tryBenchLog" },
  ...{ condition: "no_bot_trades_it", numbers: {}, why: "Nobody reads it." },
  ...{ candidate: null, experiment: null, bots: [] },
}

class TakenBack extends Error {}

/**
 * Whether the log takes rows now: writes one that is made up and takes it back. It fails as
 * `addBenchMoves` would, also when there is nothing to add. Nobody ever reads the row.
 */
export const tryBenchLog = (
  db: Db,
  viewer: Viewer
): Promise<"ready" | NoBenchLog> =>
  orNoLog(
    db
      .transaction(async (tx) => {
        await tx
          .insert(benchMoves)
          .values({ ...MADE_UP, accountId: accountOf(viewer) })
        throw new TakenBack()
      })
      .catch((error: unknown) => {
        if (!(error instanceof TakenBack)) throw error
        return "ready" as const
      })
  )

/** Rows in one statement: Postgres takes 65,535 values in one, and a row has 16. */
const AT_ONCE = 1_000

/**
 * Adds rows, and says how many. One that somebody else added first is left as it is: it says the
 * same of the same leg (`BenchMove.n`).
 */
export const addBenchMoves = (
  db: Db,
  viewer: Viewer,
  moves: readonly BenchMove[]
): Promise<number | NoBenchLog> =>
  orNoLog(
    db.transaction(async (tx) => {
      const account = accountOf(viewer)
      let added = 0
      for (let at = 0; at < moves.length; at += AT_ONCE)
        added += (
          await tx
            .insert(benchMoves)
            .values(
              moves
                .slice(at, at + AT_ONCE)
                .map((move) => ({ ...move, accountId: account }))
            )
            .onConflictDoNothing()
            .returning({ n: benchMoves.n })
        ).length
      return added
    })
  )
