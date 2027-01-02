/**
 * Where the track of the strategies is kept: a document for each month (New York), with a
 * line for every bot, strategy, series and day that had a trade. `jobs/track.ts` writes it,
 * and `@ktrader/core/strategy/track` says what a line is and adds them up.
 */
import { type BotSide, newYorkDay } from "@ktrader/core"
import { countsForSide } from "@ktrader/core/bots/list"
import { SCORING } from "@ktrader/core/sim/scoring"
import {
  botOfLine,
  type KnownTest,
  type TrackLine,
} from "@ktrader/core/strategy/track"
import { jsonDocument } from "@ktrader/db"
import type { DocumentStore, JsonDocument, Viewer } from "@ktrader/db"
import { tenantFolder } from "@ktrader/db/tenant-documents"
import {
  isAmount,
  isCount,
  isId,
  isNumber,
  listOf,
  oneOf,
  orMissing,
  orNull,
  shape,
} from "@ktrader/db/check"

import { type Caller, sealedAfter } from "./jobs/seal"
import { isDayTally } from "./strategies"

export interface TrackMonth {
  lines: TrackLine[]
}

const isMonth = shape<TrackMonth>({
  lines: listOf(
    shape<TrackLine>({
      side: oneOf<BotSide>({ paper: true, real: true }),
      bot: orMissing(isId),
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
      scoring: orMissing(isCount),
    })
  ),
})

const folderOf = (viewer: Viewer): string =>
  `${tenantFolder("strategies", viewer)}track/`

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

/** The first day (New York) with a sealed market. Behind every day when none is. */
const sealedDay = (after: number): string =>
  after === Infinity ? "9999" : newYorkDay(after)

/**
 * Every line that was written down, whole months at a time. A K Profit Score of an older way
 * of scoring is left out, as in `readScores`: it does not compare with one of today.
 *
 * @param caller An agent gets what a bot traded, without the numbers of a test that may have read sealed days.
 *   Of the paper bots beside the main one it gets none that it did not name: one of them can be in a blind test.
 * @param deleted Runs that were deleted since. Lines with one of them are left out until the job has worked them out again.
 * @param bots Only the lines of these bots, by their id on the list. Null for every bot.
 */
export async function readTrack(
  store: DocumentStore,
  viewer: Viewer,
  deleted: readonly string[],
  caller: Caller,
  bots: readonly string[] | null = null
): Promise<TrackLine[]> {
  const isAsked = (line: TrackLine): boolean => {
    const id = botOfLine(line)
    return bots === null
      ? caller === "person" || countsForSide({ id, side: line.side })
      : bots.includes(id)
  }
  const months = await trackMonths(store, viewer)
  const found = await Promise.all(
    months.map((month) => trackDocument(viewer, month).load(store))
  )
  return found
    .flatMap(({ value }) => value?.lines ?? [])
    .filter(isAsked)
    .map(({ scoring, ...line }) =>
      scoring === SCORING ? { ...line, scoring } : { ...line, profit: null }
    )
    .filter(({ runs }) => !runs.some((run) => deleted.includes(run)))
    .map((line) =>
      line.live.day >= sealedDay(sealedAfter(line.series, caller))
        ? { ...line, test: null, profit: null }
        : line
    )
}
