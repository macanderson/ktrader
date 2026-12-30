import { type DocumentStore, getDocuments } from "@ktrader/db"
import { jobsHealth } from "@ktrader/live/jobs/health"
import { sentenceOf } from "@ktrader/live/jobs/learn"

import { answer } from "../../cron/cron"

export interface HealthOptions {
  store: () => DocumentStore
  env: Readonly<Record<string, string | undefined>>
  now: () => number
}

/**
 * 200 when all is well and 503 when somebody should look, so that a monitor that
 * only knows status codes can tell. The answer holds names, times and sentences,
 * never a price or the value of a setting.
 */
export function createHealth(options: HealthOptions): () => Promise<Response> {
  return async () => {
    try {
      const health = await jobsHealth({
        store: options.store(),
        now: options.now(),
        hasDatabase: Boolean(options.env.DATABASE_URL),
      })
      return answer(health, health.ok ? 200 : 503)
    } catch (error) {
      return answer(
        {
          ok: false,
          problems: [
            `The jobs' records could not be read. ${sentenceOf(error)}`,
          ],
        },
        503
      )
    }
  }
}

/** The one for this deployment's own storage. */
export const deployedJobsHealth = createHealth({
  store: getDocuments,
  env: process.env,
  now: () => Date.now(),
})
