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

export interface BenchMovesDid {
  /** `no_log`: the database is from before the table. */
  state: "looked" | "no_file_storage" | "no_database" | "no_log"
  /**
   * What of the bench could not be read. A leg that it could move has no new row.
   *
   * How many rows were written is not said here or in the log of the run: it could tell an agent
   * how a candidate on sealed markets stands (`@ktrader/live/bench-moves-sealed`).
   */
  unread: BenchSource[]
}

const SOME_UNREAD =
  "Not all of the bench could be read, so a leg that this could move has no new row. The next run looks again."

export async function runBenchMoves(
  tools: BenchMovesTools
): Promise<JobReport<BenchMovesDid>> {
  const { store, clock } = tools
  const startedTs = clock.now()
  const ends = (
    state: BenchMovesDid["state"],
    unread: BenchSource[] = [],
    missing: "database"[] = []
  ): JobReport<BenchMovesDid> =>
    reportOf(BENCH_MOVES, tools, startedTs, {
      did: { state, unread },
      left: unread.length > 0 ? SOME_UNREAD : null,
      missing,
    })

  // An empty store answers every question with "nothing there", and every leg would be gone.
  if (store.kind === "memory") return ends("no_file_storage")
  const db = await tools.openDb()
  if (!db) return ends("no_database", [], ["database"])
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
  await addBenchMoves(
    db,
    viewer,
    benchMovesSince(newestMoves(logged), { legs, unread }, look)
  )
  return ends("looked", unread)
}
