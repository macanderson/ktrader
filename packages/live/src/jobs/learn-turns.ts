/**
 * Whose turn it is when learning reads from Kalshi. A run has time for a few steps, so
 * the series that was read longest ago comes first, and the ones that a run did not get
 * to are the first ones of the next run. Of those that never had a turn the first one in
 * `PAST_SERIES` comes first.
 *
 * The windows of the last minutes can wait: the trust in our own odds only changes at
 * midnight. So while a series has days to catch up with, the ones that have none are read
 * once an hour, and not after every window.
 *
 * "jobs/learning.json" remembers the turns.
 */
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import { isBoolean, isMoment, recordOf, shape } from "@ktrader/db/check"

import type { PastSeries } from "../bars"
import { PAST_SERIES } from "../bars"

const PAUSE_MS = 3_600_000

interface Turn {
  /** When it began. */
  ts: number
  /** Whether there was more to read after it. True from its beginning, because a run can be cut off. */
  isBehind: boolean
}

/** By series. */
type SavedTurns = Record<PastSeries, Turn>

const isTurns = recordOf(shape<Turn>({ ts: isMoment, isBehind: isBoolean }))
const document = jsonDocument<SavedTurns>("jobs/learning.json", (saved) =>
  isTurns(saved) ? saved : null
)

export interface LearnTurns {
  /** The same ones, with the one first that was read longest ago. */
  inOrder<T extends { series: PastSeries }>(all: readonly T[]): T[]
  /** Whether a series has nothing to catch up with, was read in the last hour, and holds up others that are behind. */
  canWait(series: PastSeries, now: number): boolean
  begin(series: PastSeries, now: number): Promise<void>
  end(series: PastSeries, isBehind: boolean): Promise<void>
}

export async function readTurns(store: DocumentStore): Promise<LearnTurns> {
  // A store that is away fails for every series right after this, and then says so.
  const saved = await document.load(store).catch(() => null)
  const turns = new Map(Object.entries(saved?.value ?? {}))
  const remember = async (series: PastSeries, turn: Turn): Promise<void> => {
    turns.set(series, turn)
    await updateDocument(store, document, (saved) => ({
      ...saved,
      [series]: turn,
    }))
  }
  return {
    inOrder: (all) =>
      all.toSorted(
        (a, b) =>
          (turns.get(a.series)?.ts ?? 0) - (turns.get(b.series)?.ts ?? 0)
      ),
    canWait(series, now) {
      const own = turns.get(series)
      return (
        own !== undefined &&
        !own.isBehind &&
        now - own.ts < PAUSE_MS &&
        PAST_SERIES.some((one) => turns.get(one)?.isBehind !== false)
      )
    },
    begin: (series, now) => remember(series, { ts: now, isBehind: true }),
    async end(series, isBehind) {
      const turn = turns.get(series)
      if (turn && turn.isBehind !== isBehind)
        await remember(series, { ...turn, isBehind })
    },
  }
}
