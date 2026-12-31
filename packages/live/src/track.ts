/**
 * Where the track of the strategies is kept: a document for each month (New York), with a
 * line for every bot, strategy, series and day that had a trade. `jobs/track.ts` writes it,
 * and `@ktrader/core/strategy/track` says what a line is and adds them up.
 */
import type { BotSide } from "@ktrader/core"
import type { DayTally } from "@ktrader/core/sim/stats"
import type { KnownTest, TrackLine } from "@ktrader/core/strategy/track"
import { jsonDocument } from "@ktrader/db"
import type { DocumentStore, JsonDocument, Viewer } from "@ktrader/db"
import {
  isAmount,
  isCount,
  isId,
  isInteger,
  isNumber,
  isText,
  listOf,
  oneOf,
  orNull,
  shape,
} from "@ktrader/db/check"

export interface TrackMonth {
  lines: TrackLine[]
}

/** What `tallyDays` makes of a day. Three documents hold such days. */
export const isDayTally = shape<DayTally>({
  day: isText,
  trades: isCount,
  markets: isCount,
  wins: isCount,
  losses: isCount,
  qty: isCount,
  squares: isAmount,
  worstLoss: isAmount,
  paid: isAmount,
  fees: isAmount,
  pnl: isInteger,
})

const isMonth = shape<TrackMonth>({
  lines: listOf(
    shape<TrackLine>({
      side: oneOf<BotSide>({ paper: true, real: true }),
      strategy: isId,
      series: isId,
      runs: listOf(isId),
      live: isDayTally,
      test: orNull(
        shape<KnownTest>({
          trades: isCount,
          days: isCount,
          net: isNumber,
          margin: isAmount,
        })
      ),
      profit: orNull(isAmount),
    })
  ),
})

const folderOf = ({ userId }: Viewer): string => `strategies/${userId}/track/`

/** @param month "2026-12" */
export const trackDocument = (
  viewer: Viewer,
  month: string
): JsonDocument<TrackMonth> =>
  jsonDocument(`${folderOf(viewer)}${month}.json`, (saved) =>
    isMonth(saved) ? saved : null
  )

/** The month of a day: "2026-12" of "2026-12-29". */
export const monthOf = (day: string): string => day.slice(0, 7)

/** The months that have a document, the first one first. */
export async function trackMonths(
  store: DocumentStore,
  viewer: Viewer
): Promise<string[]> {
  const folder = folderOf(viewer)
  const months: string[] = []
  let next: string | null = null
  do {
    const page = await store.list(folder, next)
    for (const { name } of page.documents) {
      const month = /^(\d{4}-\d{2})\.json$/.exec(name.slice(folder.length))?.[1]
      if (month !== undefined) months.push(month)
    }
    next = page.next
  } while (next !== null)
  return months.sort()
}

/**
 * Every line that was written down, whole months at a time.
 *
 * @param deleted Runs that were deleted since. Lines with one of them are left out until the job has worked them out again.
 */
export async function readTrack(
  store: DocumentStore,
  viewer: Viewer,
  deleted: readonly string[]
): Promise<TrackLine[]> {
  const months = await trackMonths(store, viewer)
  const found = await Promise.all(
    months.map((month) => trackDocument(viewer, month).load(store))
  )
  return found
    .flatMap(({ value }) => value?.lines ?? [])
    .filter(({ runs }) => !runs.some((run) => deleted.includes(run)))
}
