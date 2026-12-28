/**
 * What every scheduled job has in common: who may start it, how long it may
 * take, and what it answers.
 *
 * Vercel calls these addresses on a schedule and sends the secret along. A job
 * never fails because something is not connected: it does what it can and says
 * in its report what is missing.
 */
import { environmentVault, getDocuments, getViewer } from "@ktrader/db"
import { systemClock } from "@ktrader/live/clock"
import { sentenceOf } from "@ktrader/live/jobs/learn"
import type { JobReport, JobTools } from "@ktrader/live/jobs/report"
import { checkSecret } from "@ktrader/live/jobs/secret"
import { parseKey } from "@ktrader/live/open-hub"
import type { ReadKey } from "@ktrader/live/open-hub"
import { getDeadline } from "@vercel/functions"
import { connection } from "next/server"

const SECOND = 1_000
/** How long before the function's limit the answer goes out, whatever the job is doing. */
const LAST_WORD_MS = 2 * SECOND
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

const answer = (body: unknown, status = 200): Response =>
  new Response(
    JSON.stringify(body, (_key, value: unknown) =>
      typeof value === "string" ? withoutSecrets(value) : value
    ),
    {
      status,
      headers: { ...HEADERS, "Content-Type": "application/json" },
    }
  )

/**
 * The GET handler of a job. `maxDuration` is the route's own, in seconds: the
 * job is told to have answered by then.
 */
export function cronJob<Did>(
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
    const stopped = (why: string, status: number): Response =>
      answer(
        {
          error: `${why} The next run carries on.`,
          tookMs: Date.now() - startedTs,
        },
        status
      )
    // Everything a job writes can be written again, so the next run makes up for one that stopped.
    const tools: JobTools = {
      store: getDocuments(),
      clock: systemClock,
      deadline,
      signal: request.signal,
    }
    const job = Promise.resolve()
      .then(() => run(tools))
      .then(
        (report) => answer(report),
        (error: unknown) =>
          stopped(`The job stopped early. ${sentenceOf(error)}`, 500)
      )
    // A job stops by itself well before this. An answer in words is still better than being cut off.
    let cancel = (): void => undefined
    const cutOff = new Promise<Response>((resolve) => {
      const timer = setTimeout(
        () => resolve(stopped("The job ran out of time.", 504)),
        Math.max(0, deadline - LAST_WORD_MS - startedTs)
      )
      cancel = () => clearTimeout(timer)
    })
    return Promise.race([job, cutOff]).finally(cancel)
  }
}

/** The owner's key for market data. One that may trade is never asked for. */
export async function readKey(): Promise<ReadKey> {
  const vault = environmentVault()
  const handle = await vault.find(await getViewer(), "read")
  return handle ? vault.open(handle, parseKey) : parseKey(null)
}
