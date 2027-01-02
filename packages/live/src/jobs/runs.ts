/**
 * When each scheduled job last ran, and when it last did what it is there for.
 * `/api/jobs/health` reads it. One small document per job, so that two jobs that
 * end together do not get in each other's way.
 */
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import type { JsonDocument } from "@ktrader/db"
import {
  isMoment,
  isText,
  listOf,
  orMissing,
  orNull,
  shape,
} from "@ktrader/db/check"

import type { KalshiAnswers } from "./kalshi"
import { knowJobs } from "./known-jobs"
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

/** What a job could not read, in the words of `JobReport.unread`, and since which run on. */
export interface JobUnread {
  what: string
  sinceTs: number
}

export interface JobRun {
  /** When the last run ended, however it went. */
  lastTs: number
  /** When a run last ended well. Null when none has. */
  goodTs: number | null
  /** Why the last run failed, in plain words. Null when it went well. */
  failed: string | null
  /** By the hour in which a run ended, for a day. Not there before a run has asked Kalshi. */
  kalshi?: HourCounts<KalshiCounts>[]
  /** What no run has read since then. Not there when the last one that looked read everything. */
  unread?: JobUnread[]
}

const isRun = shape<JobRun>({
  lastTs: isMoment,
  goodTs: orNull(isMoment),
  failed: orNull(isText),
  kalshi: orMissing(hoursOf(NO_REQUESTS)),
  unread: orMissing(
    listOf(shape<JobUnread>({ what: isText, sinceTs: isMoment }))
  ),
})

/** "jobs/runs/minute.json" */
const documentOf = (job: JobName): JsonDocument<JobRun> =>
  jsonDocument(`jobs/runs/${job}.json`, (saved) =>
    isRun(saved) ? saved : null
  )

/**
 * Writes down how a run ended. The last good time stays when it failed.
 *
 * @param end `unread`: `JobReport.unread`. Without it the run did not look, and what was unread stays so.
 */
export const saveRun = async (
  store: DocumentStore,
  job: JobName,
  {
    ts,
    failed,
    answers,
    unread,
  }: {
    ts: number
    failed: string | null
    answers?: KalshiAnswers
    unread?: readonly string[]
  }
): Promise<void> => {
  const counts = { ...NO_REQUESTS }
  for (const { asked, refused } of Object.values(answers ?? {})) {
    counts.asked += asked
    counts.refused += refused
  }
  // A write can arrive and its answer get lost. This then runs again on its own result, and
  // would add the counts a second time.
  let written: string | null = null
  await updateDocument(store, documentOf(job), (saved) => {
    if (saved !== null && JSON.stringify(saved) === written) return null
    const kalshi = addToDay(saved?.kalshi ?? [], ts, counts)
    const before = saved?.unread ?? []
    const still =
      unread?.map(
        (what) =>
          before.find((one) => one.what === what) ?? { what, sinceTs: ts }
      ) ?? before
    const next: JobRun = {
      lastTs: ts,
      goodTs: failed === null ? ts : (saved?.goodTs ?? null),
      failed,
      ...(kalshi.length > 0 && { kalshi }),
      ...(still.length > 0 && { unread: still }),
    }
    written = JSON.stringify(next)
    return next
  })
  await knowJobs(store, JOBS, ts)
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
