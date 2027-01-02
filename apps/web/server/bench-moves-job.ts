/**
 * The bench-moves job: looks at the bench of the owner once an hour and writes down which legs
 * stand elsewhere than the log said (`@ktrader/core/bench/moves`). It reads what the bench reads
 * and writes to the table `bench_moves` alone: no bot, stake, setting or order changes by it.
 */
import {
  type BenchMove,
  benchMovesSince,
  newestMoves,
} from "@ktrader/core/bench/moves"
import type { BenchSource } from "@ktrader/core/bench/states"
import {
  addBenchMoves,
  type Db,
  newestBenchMoves,
  NO_BENCH_LOG,
  tryBenchLog,
  type Viewer,
} from "@ktrader/db"
import {
  type JobReport,
  type JobTools,
  reportOf,
} from "@ktrader/live/jobs/report"

import type { BotTools } from "../app/api/bot/service"
import type { BotSide } from "../app/bot/side"
import { benchLegsOf } from "./capabilities/bench-legs"

/** The name of the job, and who looked as the log has it. */
const BENCH_MOVES = "bench-moves"

export interface BenchMovesTools extends JobTools {
  openDb: () => Promise<Db | null>
  /** The tools of the two bots from before the list, both of the owner. An agent's would hide from the log what the owner may know. */
  bots: () => Promise<Record<BotSide, BotTools>>
}

/**
 * How many rows were written is not said here or in the log of the run: it could tell an agent how
 * a candidate on sealed markets stands (`@ktrader/live/bench-moves-sealed`).
 */
export interface BenchMovesDid {
  /** `no_log`: the database is from before the table. `not_written`: it takes no rows now. */
  state: "looked" | "no_file_storage" | "no_database" | "no_log" | "not_written"
}

/**
 * What of the bench could not be read, for the report. It names a source and never what in it: a
 * rule of the judge that cannot be read may be one on sealed markets.
 */
const SOURCE_WORDS: Readonly<Record<BenchSource, string>> = {
  real_bots: "the bots with real money",
  paper_bots: "the bots on paper",
  judge: "the candidates and their tests",
  versions: "the versions of the strategies",
  trades: "the trades of the bots",
}

const SOME_UNREAD =
  "Not all of the bench could be read, so a leg that this could move has no new row. The next run looks again."

/** Nothing of the error: what a query was about tells which legs moved. */
const NOT_WRITTEN =
  "The database did not take the log of moves of the bench. The next run writes what this one could not."

/**
 * Writes the rows, and tells nobody when one is refused. The run has shown before that the log
 * takes rows (`tryBenchLog`), so what is left is the fault of a row. Only a run with moves has
 * rows: one that failed by them, or a line in the log of the server, would tell an agent that
 * something moved (`@ktrader/live/bench-moves-sealed`). The next run tries them again, and until
 * then the owner's page says of that leg that the log has no row for its state.
 */
async function writeDown(
  db: Db,
  viewer: Viewer,
  moves: readonly BenchMove[]
): Promise<void> {
  const add = (some: readonly BenchMove[]): Promise<boolean> =>
    addBenchMoves(db, viewer, some).then(
      () => true,
      () => false
    )
  // One by one then: legs on open markets that lack their row would tell of the one that is refused.
  if (!(await add(moves))) for (const move of moves) await add([move])
}

export async function runBenchMoves(
  tools: BenchMovesTools
): Promise<JobReport<BenchMovesDid>> {
  const { store, clock } = tools
  const startedTs = clock.now()
  const ends = (
    state: BenchMovesDid["state"],
    unread?: readonly BenchSource[],
    {
      missing = [],
      failed = null,
    }: { missing?: "database"[]; failed?: string | null } = {}
  ): JobReport<BenchMovesDid> =>
    reportOf(BENCH_MOVES, tools, startedTs, {
      did: { state },
      left: unread?.length ? SOME_UNREAD : null,
      unread: unread?.map((source) => SOURCE_WORDS[source]),
      ...{ missing, failed },
    })

  // An empty store answers every question with "nothing there", and every leg would be gone.
  if (store.kind === "memory") return ends("no_file_storage")
  const db = await tools.openDb()
  if (!db) return ends("no_database", undefined, { missing: ["database"] })
  const bots = await tools.bots()
  const { viewer } = bots.paper
  // Before the bench: of two runs at once, the one that read an older bench then finds its place taken.
  const logged = await newestBenchMoves(db, viewer)
  if (logged === NO_BENCH_LOG) return ends("no_log")
  const { legs, unread } = await benchLegsOf(bots)
  // After it: nothing that a row tells of is younger than the row (`benchMovesKept` counts on it).
  const look: Pick<BenchMove, "at" | "by"> = {
    at: clock.now(),
    by: BENCH_MOVES,
  }
  // With moves and without, so that a run that fails says nothing of either.
  const canWrite = await tryBenchLog(db, viewer).then(
    () => true,
    () => false
  )
  if (!canWrite) return ends("not_written", unread, { failed: NOT_WRITTEN })
  await writeDown(
    db,
    viewer,
    benchMovesSince(newestMoves(logged), { legs, unread }, look)
  )
  return ends("looked", unread)
}
