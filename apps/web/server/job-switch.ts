/**
 * Which scheduled jobs this server runs. Two servers that do the same job write over each
 * other, so while the backend moves from Vercel to our own server only one of them may.
 *
 * `KTRADER_JOBS` says it:
 * - Not set: every job, as on Vercel.
 * - `on`: every job but the recorder's two. Our own server after the move.
 * - Anything else, such as `off`: none. The image is built with `off`.
 */
import type { JobName } from "@ktrader/live/jobs/runs"

/** On AWS the recorder has a process of its own, `apps/recorder`, and it alone records and packs. */
export const RECORDERS_JOBS: readonly JobName[] = ["record", "pack"]

type Settings = Readonly<Record<string, string | undefined>>

/**
 * The jobs that nobody writes down as runs any more, for `/api/jobs/health`. The same on the
 * server that runs the jobs and on the one that names it in `KTRADER_ADDRESS`: the load
 * balancer asks either.
 */
export const jobsElsewhere = (
  env: Settings = process.env
): readonly JobName[] =>
  env.KTRADER_JOBS?.trim() === "on" || env.KTRADER_ADDRESS?.trim()
    ? RECORDERS_JOBS
    : []

/** Why this server does not run the job. Null when it does. */
export function whyNotHere(
  job: string,
  env: Settings = process.env
): string | null {
  const setting = env.KTRADER_JOBS
  if (setting === undefined) return null
  if (setting.trim() !== "on")
    return env.KTRADER_ADDRESS?.trim()
      ? "Another server runs the scheduled jobs. KTRADER_ADDRESS on this one names it."
      : "The scheduled jobs are switched off on this server. Set KTRADER_JOBS to on once no other server runs them, then start this one again."
  return RECORDERS_JOBS.some((name) => name === job)
    ? "Only the recorder does this job, in its own process on AWS."
    : null
}
