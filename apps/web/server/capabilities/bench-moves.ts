/** The log of moves of the bench as `bench.ts` answers with it. `../bench-moves-job.ts` writes it. */
import {
  benchLegKey,
  type BenchLegName,
  type BenchMove,
  type BenchMoveNumbers,
  type BenchMovesKept,
  benchSince,
  newestMoves,
} from "@ktrader/core/bench/moves"
import type { BenchState } from "@ktrader/core/bench/states"
import { listBenchMoves, NO_BENCH_LOG, newestBenchMoves } from "@ktrader/db"
import {
  type BenchListed,
  benchMovesKept,
  MOVES_TELL_OF_SEALED,
  MOVES_WAIT_FOR_LIST,
  SINCE_TELLS_OF_SEALED,
} from "@ktrader/live/bench-moves-sealed"

import type { BotTools } from "../../app/api/bot/service"
import { marketName } from "../../app/strategies/markets"
import { logError } from "../log"
import type { FoundLeg } from "./bench-legs"

/** How many of the newest moves are told. */
const MOST = 10

const isoOf = (ts: number): string => new Date(ts).toISOString()

export interface BenchMoveTold {
  at: string
  /** The name that `strategy_read` takes. Null for a rule that it does not know. */
  ref: string | null
  version: string | null
  name: string
  series: string
  /** What a person calls them: "Ethereum". */
  contracts: string
  /** Null: the log saw the leg there first, and nobody knows since when it stood there. */
  from: BenchState | null
  to: BenchState
  condition: BenchMove["condition"]
  /** What the bench said at that moment. */
  why: string
  numbers: BenchMoveNumbers
  /** Its place on the list of the judge. */
  candidate: number | null
  experiment: string | null
  /** Ids. */
  bots: string[]
  by: string
}

export interface BenchSinceTold {
  /** Since when the log has the leg in this state. Null: `whyNoSince`. */
  since: {
    at: string
    /** The log has no row from before, so it may have stood there for longer. */
    isFirstSeen: boolean
  } | null
  /** Null for a version without a leg too. */
  whyNoSince: string | null
}

export interface BenchLog {
  /** The newest first. Null when they are not told: `movesNote`. */
  moves: BenchMoveTold[] | null
  /** Why there are none, or which may be left out. */
  movesNote: string | null
  sinceOf: (
    leg: { hash: string; series: string | null },
    state: BenchState
  ) => BenchSinceTold
}

const NOT_READ =
  "The log of moves could not be read. Load the page again in a minute."
const NO_LOG = "This database keeps no log of moves yet."
/** The job looks once an hour, and a leg can have moved since. */
const NOT_LOGGED =
  "The log has no row for this state yet. It is written once an hour."

const nothing = (why: string): BenchLog => ({
  ...{ moves: null, movesNote: why },
  sinceOf: ({ series }) => ({
    since: null,
    whyNoSince: series === null ? null : why,
  }),
})

const isOf = (
  one: Pick<BenchLegName, "hash" | "series">,
  leg: { hash: string; series: string | null }
): boolean => one.hash === leg.hash && one.series === leg.series

/**
 * @param bot Whose log, and who asks: an agent is not told what `@ktrader/live/bench-moves-sealed` keeps.
 * @param listed What `benchLegsOf` read of the list of the judge for the same `caller`.
 * @param legs All that are on the bench now.
 */
export async function readBenchLog(
  {
    openDb,
    viewer,
    caller,
    now,
  }: Pick<BotTools, "openDb" | "viewer" | "caller" | "now">,
  listed: BenchListed | null,
  legs: readonly Pick<FoundLeg, "hash" | "ref" | "rule">[],
  asked: { state: BenchState | null; series: string | null }
): Promise<BenchLog> {
  const kept = benchMovesKept(caller, listed)
  if (kept === null) return nothing(MOVES_WAIT_FOR_LIST)
  // Those of a later moment leave nothing out yet.
  const keptNow: readonly BenchMovesKept[] = kept.filter(
    ({ from }) => from <= now()
  )
  let rows: BenchMove[]
  let newest: Map<string, BenchMove>
  try {
    const db = await openDb()
    if (!db) return nothing(NO_LOG)
    const [listedRows, newestRows] = await Promise.all([
      listBenchMoves(db, viewer, { ...asked, kept: keptNow, most: MOST }),
      newestBenchMoves(db, viewer),
    ])
    if (listedRows === NO_BENCH_LOG || newestRows === NO_BENCH_LOG)
      return nothing(NO_LOG)
    rows = listedRows
    newest = newestMoves(newestRows)
  } catch (error) {
    logError("reading the log of moves of the bench", error)
    return nothing(NOT_READ)
  }
  return {
    moves: rows.map((move) => {
      const { hash, series, version, name, from, to } = move
      const { condition, why, numbers, candidate, experiment } = move
      const leg = legs.find((one) => one.hash === hash)
      return {
        ...{ at: isoOf(move.at), ref: leg?.ref ?? null, version, name },
        ...{ series, contracts: marketName(series, leg?.rule) },
        ...{ from, to, condition, why, numbers, candidate, experiment },
        ...{ bots: move.bots, by: move.by },
      }
    }),
    movesNote: keptNow.length > 0 ? MOVES_TELL_OF_SEALED : null,
    sinceOf: (leg, state) => {
      const { hash, series } = leg
      if (series === null) return { since: null, whyNoSince: null }
      // Before the log is asked: that it has a row, or has none, could tell as well.
      if (keptNow.some((one) => isOf(one, leg)))
        return { since: null, whyNoSince: SINCE_TELLS_OF_SEALED }
      const since = benchSince(newest.get(benchLegKey({ hash, series })), state)
      return since
        ? {
            since: { at: isoOf(since.at), isFirstSeen: since.isFirstSeen },
            whyNoSince: null,
          }
        : { since: null, whyNoSince: NOT_LOGGED }
    },
  }
}
