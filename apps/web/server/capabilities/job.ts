/**
 * Starts a scheduled job at its own address, the way Vercel does. The address comes from
 * the deployment's settings and never from a request: the jobs' secret goes along with it.
 */
import { whyNotHere } from "../job-switch"
import { type Answer } from "../http"
import { no, yes } from "./handler"

/** How long to wait for a job that takes longer. It goes on without anybody waiting. */
const WAIT_MS = 45_000

/**
 * Where this deployment answers. Null on a preview, whose jobs are production's own. Our
 * own server asks itself, unless `KTRADER_ADDRESS` names the one that runs the jobs.
 */
export function ownAddress(
  env: Readonly<Record<string, string | undefined>>
): string | null {
  if (env.VERCEL)
    return env.VERCEL_ENV === "production" && env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`
      : null
  const named = env.KTRADER_ADDRESS?.trim()
  return named
    ? new URL(named).origin
    : `http://localhost:${env.PORT ?? "3000"}`
}

export async function startJob(
  job: string,
  env: Readonly<Record<string, string | undefined>>,
  fetch: typeof globalThis.fetch = globalThis.fetch,
  waitMs = WAIT_MS
): Promise<Answer<string>> {
  const secret = env.CRON_SECRET?.trim()
  const address = ownAddress(env)
  if (!secret)
    return no(
      503,
      "no_jobs",
      "The scheduled jobs are switched off here. Set CRON_SECRET, then deploy again."
    )
  // Another server decides for itself whether it runs the job.
  const notHere = env.KTRADER_ADDRESS?.trim() ? null : whyNotHere(job, env)
  if (notHere !== null) return no(409, "not_here", notHere)
  if (address === null)
    return no(
      409,
      "not_production",
      "Jobs can only be started on the production deployment."
    )
  try {
    const response = await fetch(`${address}/api/cron/${job}`, {
      headers: { Authorization: `Bearer ${secret}` },
      redirect: "error",
      signal: AbortSignal.timeout(waitMs),
    })
    await response.body?.cancel()
    return response.ok
      ? yes(`The job "${job}" ran and finished.`)
      : no(
          502,
          "job_failed",
          `The job "${job}" ran and did not finish well. Ask for the system health to see why.`
        )
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError")
      return yes(
        `The job "${job}" was started and is still running. The system health shows when it is done.`
      )
    throw error
  }
}
