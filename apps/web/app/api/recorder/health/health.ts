import {
  type DocumentStore,
  getDocuments,
  getViewer,
  type Viewer,
} from "@ktrader/db"
import { recorderHealth } from "@ktrader/live/jobs/record/health"
import type { HealthFacts } from "@ktrader/live/jobs/record/health"
import { readShiftMinutes } from "@ktrader/live/jobs/record/plan"
import { readSecondCopy } from "@ktrader/live/jobs/record/second"
import { keyProblemOf } from "@ktrader/live/jobs/record/settings"
import type { ReadKey } from "@ktrader/live/open-hub"
import {
  INDEX_STREAM,
  readHealth,
  readShiftSettings,
  SPOT_STREAM,
} from "recorder/shift"

import { withoutSecrets } from "../../../../server/secrets"
import { readKey } from "../../cron/cron"

const HEADERS = {
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
}

export interface HealthOptions {
  viewer: () => Promise<Viewer>
  key: () => Promise<ReadKey>
  store: () => DocumentStore
  /** Reads what the shifts and the packer left in the store. */
  read: (
    store: DocumentStore,
    streams: readonly string[],
    now: number
  ) => Promise<HealthFacts>
  env: Readonly<Record<string, string | undefined>>
  now: () => number
}

/**
 * How the recording is doing, by shifts or on a server. For the owner only: Kalshi's
 * data is for the account holder. The answer holds counts, hours and
 * sentences, never a price, a market or the value of a setting.
 */
export function createHealth(options: HealthOptions): () => Promise<Response> {
  return async () => {
    const { env } = options
    if ((await options.viewer()).role !== "owner")
      return new Response(null, { status: 403, headers: HEADERS })
    const settings = readShiftSettings(env)
    const length = readShiftMinutes(env)
    const store = options.store()
    const now = options.now()
    let facts: HealthFacts | null = null
    let readProblem: string | null = null
    if (store.kind !== "memory")
      try {
        facts = await options.read(
          store,
          [...settings.families, INDEX_STREAM, SPOT_STREAM],
          now
        )
      } catch (error) {
        const why = error instanceof Error ? error.message.trim() : ""
        readProblem = why === "" ? "Something went wrong." : why
      }
    const health = recorderHealth({
      now,
      facts,
      readProblem,
      keyProblem: keyProblemOf(await options.key()),
      hasCronSecret: Boolean(env.CRON_SECRET),
      oneCopyWhy: readSecondCopy(env).why,
      forbidden: settings.forbidden,
      settingsProblems: [
        ...settings.problems,
        ...(length.problem === null ? [] : [length.problem]),
      ],
      minutes: length.minutes,
    })
    return new Response(
      JSON.stringify(health, (_key, value: unknown) =>
        typeof value === "string" ? withoutSecrets(value, env) : value
      ),
      { headers: HEADERS }
    )
  }
}

/** The one for this deployment's own storage. */
export const deployedRecorderHealth = createHealth({
  viewer: getViewer,
  key: readKey,
  store: getDocuments,
  read: readHealth,
  env: process.env,
  now: () => Date.now(),
})
