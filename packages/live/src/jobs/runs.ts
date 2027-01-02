/**
 * When each scheduled job last ran, and when it last did what it is there for.
 * `/api/jobs/health` reads it. One small document per job, so that two jobs that
 * end together do not get in each other's way.
 */
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import type { JsonDocument } from "@ktrader/db"
import { isMoment, isText, orMissing, orNull, shape } from "@ktrader/db/check"

import type { KalshiAnswers } from "./kalshi"
import { addToDay, hoursOf } from "./last-day"
import type { HourCounts } from "./last-day"

/** Every address under /api/cron. */
export const JOBS = [
  "archive",
  "bench-moves",
  "books",
  "bot-records",
  "candidates",
  "factory",
  "history",
  "minute",
  "news",
  "nights",
  "pack",
  "record",
  "repair",
  "scores",
  "search",
  "shepherd",
  "statements",
  "track",
  "underlying-values",
  "watch",
] as const
export type JobName = (typeof JOBS)[number]

/** Requests to Kalshi, and those of them that it refused with "too many requests". */
export type KalshiCounts = { asked: number; refused: number }
export const NO_REQUESTS: KalshiCounts = { asked: 0, refused: 0 }

export interface JobRun {
  /** When the last run ended, however it went. */
  lastTs: number
  /** When a run last ended well. Null when none has. */
  goodTs: number | null
  /** Why the last run failed, in plain words. Null when it went well. */
  failed: string | null
  /** By the hour in which a run ended, for a day. Not there before a run has asked Kalshi. */
  kalshi?: HourCounts<KalshiCounts>[]
}

const isRun = shape<JobRun>({
  lastTs: isMoment,
  goodTs: orNull(isMoment),
  failed: orNull(isText),
  kalshi: orMissing(hoursOf(NO_REQUESTS)),
})

/** "jobs/runs/minute.json" */
const documentOf = (job: JobName): JsonDocument<JobRun> =>
  jsonDocument(`jobs/runs/${job}.json`, (saved) =>
    isRun(saved) ? saved : null
  )

/** Writes down how a run ended. The last good time stays when it failed. */
export const saveRun = (
  store: DocumentStore,
  job: JobName,
  {
    ts,
    failed,
    answers,
  }: { ts: number; failed: string | null; answers?: KalshiAnswers }
): Promise<void> => {
  const counts = { ...NO_REQUESTS }
  for (const { asked, refused } of Object.values(answers ?? {})) {
    counts.asked += asked
    counts.refused += refused
  }
  // A write can arrive and its answer get lost. This then runs again on its own result, and
  // would add the counts a second time.
  let written: string | null = null
  return updateDocument(store, documentOf(job), (saved) => {
    if (saved !== null && JSON.stringify(saved) === written) return null
    const kalshi = addToDay(saved?.kalshi ?? [], ts, counts)
    const next: JobRun = {
      lastTs: ts,
      goodTs: failed === null ? ts : (saved?.goodTs ?? null),
      failed,
      ...(kalshi.length > 0 && { kalshi }),
    }
    written = JSON.stringify(next)
    return next
  })
}

/** How every job last did. Null for one that has not ended a run yet. */
export async function readRuns(
  store: DocumentStore
): Promise<Record<JobName, JobRun | null>> {
  const found = await Promise.all(
    JOBS.map(
      async (job) => [job, (await documentOf(job).load(store)).value] as const
    )
  )
  return Object.fromEntries(found) as Record<JobName, JobRun | null>
}
