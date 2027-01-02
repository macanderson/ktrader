/**
 * Asks Kalshi about one key, with the one question that changes nothing and answers both "does it
 * work" and "what may it do": the list of the account's keys. Nothing of another key in that list
 * is handed on. Server only.
 *
 * https://docs.kalshi.com/getting_started/api_keys has the scopes and what each refusal means.
 */
import { LIVE_HOSTS } from "./hosts"
import { authHeaders } from "./sign"
import type { KalshiCredentials } from "./sign"

export type KeyCheck =
  | { outcome: "works"; scopes: string[]; subaccount: number | null }
  /** Kalshi knows that this key is no good here. `why` is a sentence for the person. */
  | { outcome: "refused"; why: string }
  /** Nobody knows: the key may be fine. */
  | { outcome: "unsure"; why: string }

const WAIT_MS = 10_000

// Nobody knows yet whether the key is good, so none of these says that it is.
const NO_ANSWER =
  "Kalshi could not be reached just now, so the key was not checked. That does not mean that your key is wrong. Try again in a few minutes."
const NO_SENSE =
  "Kalshi answered, but its answer does not say whether this key works. That does not mean that your key is wrong. Try again in a few minutes."
const CLOCK =
  "The clock of ktrader's server is off, so Kalshi did not look at the key. That does not mean that your key is wrong. Try again later."
const NO_READ =
  "Kalshi knows this key, but it may not read your account, and ktrader needs that. Make a new key at Kalshi that can read."

/** What `details` of Kalshi's refusal says. */
const REFUSALS: Readonly<Record<string, string>> = {
  INVALID_PARAMETER:
    "Kalshi says that this is no API key ID. Copy the ID again from the API keys page.",
  NOT_FOUND:
    "Kalshi does not know this API key ID. The key may have been deleted there, or it is from Kalshi's demo site. Keys of the demo site do not work here.",
  INCORRECT_API_KEY_SIGNATURE:
    "This private key does not belong to this API key ID. Each ID has a file of its own: use the two that Kalshi gave you together.",
  PERMISSION_DENIED:
    "Kalshi does not let ktrader's server use this key. If the key only works from certain internet addresses, make one without that rule.",
}
const REFUSED =
  "Kalshi refused this key. Make a new one at Kalshi and try that."

const part = (from: unknown, name: string): unknown =>
  typeof from === "object" && from !== null
    ? (from as Record<string, unknown>)[name]
    : undefined

export async function checkKey(
  credentials: KalshiCredentials,
  ask: typeof fetch = fetch
): Promise<KeyCheck> {
  const url = new URL(`${LIVE_HOSTS.read}/api_keys`)
  let status: number
  let body: unknown
  try {
    const answer = await ask(url, {
      headers: {
        accept: "application/json",
        ...authHeaders(credentials, "GET", url.pathname),
      },
      signal: AbortSignal.timeout(WAIT_MS),
      cache: "no-store",
      // A signed request goes to Kalshi and nowhere else.
      redirect: "error",
    })
    status = answer.status
    body = await answer.json()
  } catch {
    return { outcome: "unsure", why: NO_ANSWER }
  }
  const error = part(body, "error")
  const code = part(error, "code")
  if (status === 401) {
    if (code === "header_timestamp_expired")
      return { outcome: "unsure", why: CLOCK }
    const details = part(error, "details")
    return {
      outcome: "refused",
      why: (typeof details === "string" && REFUSALS[details]) || REFUSED,
    }
  }
  if (
    status === 403 &&
    typeof code === "string" &&
    code.startsWith("insufficient_scope")
  )
    return { outcome: "refused", why: NO_READ }
  // A limit, or a fault of Kalshi's.
  if (status !== 200) return { outcome: "unsure", why: NO_ANSWER }
  const keys = part(body, "api_keys")
  const mine = (Array.isArray(keys) ? (keys as unknown[]) : []).find(
    (key) => part(key, "api_key_id") === credentials.keyId
  )
  const scopes = part(mine, "scopes")
  if (!Array.isArray(scopes)) return { outcome: "unsure", why: NO_SENSE }
  const subaccount = part(mine, "subaccount")
  return {
    outcome: "works",
    scopes: scopes.filter((scope) => typeof scope === "string"),
    subaccount: typeof subaccount === "number" ? subaccount : null,
  }
}

/** Whether a key with these scopes may place orders. */
export const canTrade = (scopes: readonly string[]): boolean =>
  scopes.includes("write") || scopes.includes("write::trade")
