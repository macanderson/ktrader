import { type DocumentStore, getDocuments, type Viewer } from "@ktrader/db"
import { jobsHealth } from "@ktrader/live/jobs/health"
import { sentenceOf } from "@ktrader/live/jobs/learn"

import { jobsElsewhere } from "../../../../server/job-switch"
import { answer } from "../../cron/cron"

export interface HealthOptions {
  store: () => DocumentStore
  /** Whose scores are looked at. The route hands it in, because it asks who is there. */
  viewer: () => Promise<Viewer>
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
        viewer: await options.viewer(),
        hasDatabase: Boolean(options.env.DATABASE_URL),
        elsewhere: jobsElsewhere(options.env),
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

/** The check of this deployment's own storage, for whoever asks. */
export const deployedJobsHealth = (
  viewer: HealthOptions["viewer"]
): Promise<Response> =>
  createHealth({
    store: getDocuments,
    viewer,
    env: process.env,
    now: () => Date.now(),
  })()
