/**
 * Whose turn it is when learning reads from Kalshi. A run has time for a few steps, so
 * the series that was read longest ago comes first, and the ones that a run did not get
 * to are the first ones of the next run. Of those that never had a turn the first one in
 * `PAST_SERIES` comes first.
 *
 * The windows of the last hours can wait, because whoever trades by the trust in our own
 * odds goes by what the days before today (UTC) have taught. So while a series has days to
 * catch up with, the ones that have none are read every three hours and not after every
 * window. That is a quarter of what reading every window costs.
 *
 * What closed by the last midnight cannot wait: the trust of today lacks it until it is in.
 * So from midnight on every series is due that is not that far, and asked for again every ten
 * minutes until it is. Until its turn comes the trust of today lacks up to three hours of
 * evidence. When no series is behind it only lacks the last window, for about a minute.
 *
 * "jobs/learning.json" remembers the turns.
 */
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import { isBoolean, isMoment, recordOf, shape } from "@ktrader/db/check"

import type { PastSeries } from "../bars"
import { PAST_SERIES } from "../bars"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** Well below the six hours after which the health page calls learning late. */
const PAUSE_MS = 180 * MINUTE
/** The same for what the trust of today lacks: Kalshi did not have the results a moment ago. */
const PAUSE_FOR_TODAY_MS = 10 * MINUTE

interface Turn {
  /** When it began. */
  ts: number
  /**
   * Whether there was more to read after it. True from its beginning, because a run can be
   * cut off. False when the series could not be read: the others do not wait for that one.
   */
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
  /**
   * Whether a series has nothing to catch up with, was read a short while ago, and holds up
   * others that are behind. `from` is the first close that it wants.
   */
  canWait(series: PastSeries, from: number, now: number): boolean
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
    canWait(series, from, now) {
      const own = turns.get(series)
      const isForToday = from <= Math.floor(now / DAY) * DAY
      return (
        own !== undefined &&
        !own.isBehind &&
        now - own.ts < (isForToday ? PAUSE_FOR_TODAY_MS : PAUSE_MS) &&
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
