/**
 * What of the log of moves of the bench (`@ktrader/core/bench/moves`) an agent may not hear while
 * a candidate on sealed markets is on the list of the judge. The log is written by a job that
 * knows all, so a row can say what `candidate-sealed.ts` keeps: that such a rule earned its place,
 * or that another one earned its own at a bar that had fallen for it.
 *
 * It goes by time and by the list alone, never by what a row says, and that is the whole proof:
 * which rows are kept is the same whatever the sealed candidate did.
 *  - Of a rule on sealed markets, the rows since it was written down, as its test is kept whole.
 *  - Of every other rule on the list, the rows since markets began to count for a sealed one
 *    (`sealedOpens`). A row tells of nothing that is younger than it is, so the ones from before
 *    tell of no bar that a sealed candidate moved.
 *  - Of a rule that is not on the list, none: no judge decides where it stands.
 *
 * All rows of a leg are kept and not only those of the judge: where a bot took over from, or
 * that a row is missing, says it too.
 */
import type { BenchMovesKept } from "@ktrader/core/bench/moves"
import type { CandidateEntry } from "@ktrader/core/watch/candidate-list"

import { isSealedEntry } from "./candidate-sealed"
import { type Caller, isSealedFor } from "./jobs/seal"

/** What of the list of the judge decides it. */
export interface BenchListed {
  /** Every entry, with the name of its rule on the bench (`BenchLegName.hash`). */
  entries: readonly {
    hash: string
    entry: Pick<CandidateEntry, "ts" | "series">
  }[]
  /** From `readCandidatesStanding`, asked by the same `caller`. */
  sealedOpens: number
}

/** Said beside the moves once any can be left out, whether or not one is. */
export const MOVES_TELL_OF_SEALED =
  "Where a rule on the list of the judge stands could tell how one on sealed markets stands. So these moves are left out: those of a rule on sealed markets since it was written down, and those of every other rule on the list since markets began to count for one on sealed markets."

/** Said in place of since when a leg stands where it does. */
export const SINCE_TELLS_OF_SEALED =
  "Left out, because it could tell how a rule on sealed markets stands."

/** Said in place of the moves when nobody can say which of them to leave out. */
export const MOVES_WAIT_FOR_LIST =
  "The moves are not told while the list of the judge cannot be read whole: some of them could tell how a rule on sealed markets stands."

/**
 * @param listed Null when the list or its tests could not be read whole.
 * @returns What to leave out. Null when that is not known, and then nothing may be told.
 */
export function benchMovesKept(
  caller: Caller,
  listed: BenchListed | null
): BenchMovesKept[] | null {
  if (!isSealedFor(caller)) return []
  if (listed === null) return null
  const { entries, sealedOpens } = listed
  // No sealed candidate is on the list.
  if (sealedOpens === Infinity) return []
  return entries.flatMap(({ hash, entry }) => {
    const from = isSealedEntry(entry, caller)
      ? entry.ts
      : Math.max(entry.ts, sealedOpens)
    return entry.series.map((series) => ({ hash, series, from }))
  })
}
