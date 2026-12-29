/**
 * What every scheduled job has in common: who may start it, how long it may
 * take, what it answers, and what is left behind of a run: one line in the log and
 * the time of the last good one.
 *
 * Vercel calls these addresses on a schedule and sends the secret along. A job
 * never fails because something is not connected: it does what it can and says
 * in its report what is missing. One that could not do its main task answers 500.
 */
import { environmentVault, getDocuments, getViewer } from "@ktrader/db"
import { systemClock } from "@ktrader/live/clock"
import { sentenceOf } from "@ktrader/live/jobs/learn"
import { finishedBy } from "@ktrader/live/jobs/report"
import type { JobReport, JobTools } from "@ktrader/live/jobs/report"
import { saveRun } from "@ktrader/live/jobs/runs"
import type { JobName } from "@ktrader/live/jobs/runs"
import { checkSecret } from "@ktrader/live/jobs/secret"
import { parseKey } from "@ktrader/live/open-hub"
import type { ReadKey } from "@ktrader/live/open-hub"
import { getDeadline } from "@vercel/functions"
import { connection } from "next/server"

const SECOND = 1_000
/** How long before the function's limit the answer goes out, whatever the job is doing. */
const LAST_WORD_MS = 2 * SECOND
/** How long the answer waits for the run to be written down. Less than the last word has left. */
const SAVE_MS = 1_500
const HEADERS = { "Cache-Control": "no-store" }

/** Settings whose values nobody may see, by the start of their names. */
const SECRET_NAMES =
  /^(CRON_SECRET|OWNER_ACCESS_KEY$|DATABASE_URL|POSTGRES_|PG|BLOB_|KALSHI_|RECORDER_SECOND_BLOB_TOKEN$|RECORDER_NOTIFY_URL$)/
/** Shorter values are not secrets, and would be found in ordinary words. */
const SHORTEST_SECRET = 8

/**
 * Takes every secret of this deployment out of a text. No job puts one into its
 * report, but an error from a library is not ours to word.
 */
export function withoutSecrets(
  text: string,
  env: Record<string, string | undefined> = process.env
): string {
  let clean = text
  for (const [name, value] of Object.entries(env)) {
    if (!value || !SECRET_NAMES.test(name)) continue
    // A key that spans lines can turn up one line at a time.
    for (const part of [value, ...value.split(/\r?\n/)])
      if (part.trim().length >= SHORTEST_SECRET)
        clean = clean.split(part).join("[hidden]")
  }
  return clean
}

/** JSON without a secret in any of its texts. */
const toJson = (body: unknown): string =>
  JSON.stringify(body, (_key, value: unknown) =>
    typeof value === "string" ? withoutSecrets(value) : value
  )

export const answer = (body: unknown, status = 200): Response =>
  new Response(toJson(body), {
    status,
    headers: { ...HEADERS, "Content-Type": "application/json" },
  })

/**
 * The GET handler of a job. `name` is the last part of its address, and
 * `maxDuration` the route's own, in seconds: the job is told to have answered by
 * then.
 */
export function cronJob<Did>(
  name: JobName,
  maxDuration: number,
  run: (tools: JobTools) => Promise<JobReport<Did>>
): (request: Request) => Promise<Response> {
  return async (request) => {
    await connection()
    const allowed = checkSecret(
      request.headers.get("authorization"),
      process.env.CRON_SECRET
    )
    if (allowed === "not_set")
      return answer(
        {
          error:
            "CRON_SECRET is not set, so no scheduled job can run. Add it to the project's settings on Vercel and deploy again.",
        },
        503
      )
    if (allowed === "wrong")
      return answer(
        {
          error:
            "The secret is missing or wrong. Send CRON_SECRET in the Authorization header, after the word Bearer.",
        },
        401
      )

    const startedTs = Date.now()
    const deadline =
      getDeadline()?.getTime() ?? startedTs + maxDuration * SECOND
    const store = getDocuments()
    let cancel = (): void => undefined
    /** The end of a run, once: whatever comes after it is too late to count. */
    const close = async (
      status: number,
      failed: string | null,
      body: object
    ): Promise<Response> => {
      cancel()
      // Vercel keeps the lines of a function. Without one, nobody can say afterwards why a run failed.
      const line = toJson({
        event: "job_run",
        name,
        status,
        requestId: request.headers.get("x-vercel-id"),
        ...body,
      })
      if (failed === null) console.log(line)
      else console.error(line)
      // For `/api/jobs/health`. A run that did its work is a good one, also when this cannot be saved.
      const ts = Date.now()
      await finishedBy(
        systemClock,
        ts + SAVE_MS,
        saveRun(store, name, {
          ts,
          failed: failed === null ? null : withoutSecrets(failed),
        })
      )
      return answer(body, status)
    }
    const stopped = (why: string, status: number): Promise<Response> =>
      close(status, why, {
        error: `${why} The next run carries on.`,
        tookMs: Date.now() - startedTs,
      })
    // Everything a job writes can be written again, so the next run makes up for one that stopped.
    const tools: JobTools = {
      store,
      clock: systemClock,
      deadline,
      signal: request.signal,
    }
    // A job stops by itself well before this. An answer in words is still better than being cut off.
    const cutOff = new Promise<"cut_off">((resolve) => {
      const timer = setTimeout(
        () => resolve("cut_off"),
        Math.max(0, deadline - LAST_WORD_MS - startedTs)
      )
      cancel = () => clearTimeout(timer)
    })
    try {
      const report = await Promise.race([
        Promise.resolve().then(() => run(tools)),
        cutOff,
      ])
      if (report === "cut_off")
        return await stopped("The job ran out of time.", 504)
      const failed = report.failed ?? null
      return await close(failed === null ? 200 : 500, failed, report)
    } catch (error) {
      return stopped(`The job stopped early. ${sentenceOf(error)}`, 500)
    }
  }
}

/** The owner's key for market data. One that may trade is never asked for. */
export async function readKey(): Promise<ReadKey> {
  const vault = environmentVault()
  const handle = await vault.find(await getViewer(), "read")
  return handle ? vault.open(handle, parseKey) : parseKey(null)
}
