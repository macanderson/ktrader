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
 * own server asks the one that `KTRADER_ADDRESS` names, and itself without it. One that runs
 * the jobs always asks itself: it may have taken them over from the server that is named.
 */
export function ownAddress(
  env: Readonly<Record<string, string | undefined>>
): string | null {
  if (env.VERCEL)
    return env.VERCEL_ENV === "production" && env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`
      : null
  const named =
    env.KTRADER_JOBS?.trim() === "on" ? "" : env.KTRADER_ADDRESS?.trim()
  return named
    ? new URL(named).origin
    : `http://localhost:${env.PORT ?? "3000"}`
}

/** Why the server that was asked does not run the job. Null for every other answer. */
async function refusalOf(response: Response): Promise<string | null> {
  if (response.status !== 503) {
    await response.body?.cancel()
    return null
  }
  const said = (await response.json().catch(() => null)) as {
    reason?: unknown
    error?: unknown
  } | null
  return said?.reason === "not_here" && typeof said.error === "string"
    ? said.error
    : null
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
  const isAnothers =
    env.KTRADER_JOBS?.trim() !== "on" && Boolean(env.KTRADER_ADDRESS?.trim())
  const notHere = isAnothers ? null : whyNotHere(job, env)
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
    const refused = await refusalOf(response)
    if (refused !== null) return no(409, "not_here", refused)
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
