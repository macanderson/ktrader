/** What both recorder jobs and the health answer read from the deployment's settings. */
import type { ReadKey } from "../../open-hub"

/**
 * The pace at which the shifts read Kalshi's lists of markets. A shift reads
 * the list of every family when it starts and again twenty seconds later, so a
 * start takes about 1,200 tokens. All shifts of one process share this
 * allowance. With the jobs' own two it stays below 40 tokens a second: the bulk
 * reading gives way, because the past can wait and a shift cannot.
 */
export const SHIFT_PACE = { capacity: 1_200, perSecond: 8 }

/** Why Kalshi's socket cannot be used, in one sentence without a part of the key. Null when it can. */
export function keyProblemOf(key: ReadKey): string | null {
  if (key.credentials) return null
  return (key.whyPolling ?? "").startsWith("There is no API key")
    ? "There is no API key."
    : "The API key cannot be used. Copy its ID and the private key again."
}

/** The values of these settings never leave the deployment. */
export function recorderSecrets(
  env: Readonly<Record<string, string | undefined>>
): string[] {
  return [
    env.KALSHI_API_KEY_ID,
    env.KALSHI_PRIVATE_KEY,
    env.BLOB_READ_WRITE_TOKEN,
    env.RECORDER_SECOND_BLOB_TOKEN,
    env.RECORDER_NOTIFY_URL,
    env.CRON_SECRET,
  ].flatMap((secret) => secret?.trim() || [])
}
