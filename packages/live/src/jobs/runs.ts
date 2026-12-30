/**
 * When each scheduled job last ran, and when it last did what it is there for.
 * `/api/jobs/health` reads it, and a bot that learned in place of two of them
 * (`apps/bot/src/self-learning.ts`). One small document per job, so that two jobs that
 * end together do not get in each other's way.
 */
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import type { JsonDocument } from "@ktrader/db"
import { isMoment, isText, orNull, shape } from "@ktrader/db/check"

/** Every address under /api/cron. */
export const JOBS = [
  "archive",
  "candidates",
  "history",
  "minute",
  "news",
  "nights",
  "pack",
  "record",
  "repair",
  "scores",
  "watch",
] as const
export type JobName = (typeof JOBS)[number]

export interface JobRun {
  /** When the last run ended, however it went. */
  lastTs: number
  /** When a run last ended well. Null when none has. */
  goodTs: number | null
  /** Why the last run failed, in plain words. Null when it went well. */
  failed: string | null
}

const isRun = shape<JobRun>({
  lastTs: isMoment,
  goodTs: orNull(isMoment),
  failed: orNull(isText),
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
  { ts, failed }: { ts: number; failed: string | null }
): Promise<void> =>
  updateDocument(store, documentOf(job), (saved) => ({
    lastTs: ts,
    goodTs: failed === null ? ts : (saved?.goodTs ?? null),
    failed,
  }))

/** How one job last did. Null when it has not ended a run yet. */
export const readRun = async (
  store: DocumentStore,
  job: JobName
): Promise<JobRun | null> => (await documentOf(job).load(store)).value

/** The jobs that learn what a bot trades by, so those that its server stands in for. */
export type LearningJob = "minute" | "nights"

/**
 * When one of them last did its part of the learning, as far as its note says. The minute
 * job learns also in a run that fails at something else (`runMinute`). Null when nobody can
 * tell.
 */
export const learnedTs = (
  job: LearningJob,
  run: JobRun | null
): number | null => (job === "minute" ? run?.lastTs : run?.goodTs) ?? null

/** How every job last did. Null for one that has not ended a run yet. */
export async function readRuns(
  store: DocumentStore
): Promise<Record<JobName, JobRun | null>> {
  const found = await Promise.all(
    JOBS.map(async (job) => [job, await readRun(store, job)] as const)
  )
  return Object.fromEntries(found) as Record<JobName, JobRun | null>
}
