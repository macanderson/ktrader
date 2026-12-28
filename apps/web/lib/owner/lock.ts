/**
 * Whether this deployment is locked, and with which key.
 *
 * The app is for one person. Kalshi's data may be shown to nobody but the
 * account holder, and the Bot page gives commands to the owner's bot. So a
 * deployment that others can reach has one key, and whoever knows it is the
 * owner. There are no accounts.
 */

/** The setting that holds the key. Read on the server only. */
export const ACCESS_KEY_NAME = "OWNER_ACCESS_KEY"

/** A shorter key is not used at all: it could be guessed. */
export const SHORTEST_KEY = 32

export type Lock =
  /** No key, on a developer's own machine: whoever can open the app is the owner. */
  | { state: "open" }
  /** Whoever signs in with this key is the owner. Nobody else gets anything. */
  | { state: "locked"; key: string }
  /** Locked, and nobody can sign in, because there is no key that could be typed. */
  | { state: "no_key" }

export type LockState = Lock["state"]

type Settings = Readonly<Record<string, string | undefined>>

/**
 * How the settings lock a deployment. Without a usable key it is open on a
 * developer's machine only. On Vercel, and wherever a key was set that is too
 * short to use, it stays shut for everybody until a usable key is there.
 *
 * @param onVercel Whether the app runs on Vercel, where others can reach it.
 */
export function lockOf(settings: Settings, onVercel: boolean): Lock {
  const key = settings[ACCESS_KEY_NAME]?.trim() ?? ""
  if (key.length >= SHORTEST_KEY) return { state: "locked", key }
  // A key that is too short still says that the owner wants a lock.
  if (key !== "" || onVercel) return { state: "no_key" }
  return { state: "open" }
}

/** What an address under /api answers in place of its data. */
export interface OwnerRefusal {
  reason:
    | "signed_out"
    /** Nobody can sign in. */
    | "locked"
  error: string
}

export const SIGNED_OUT: OwnerRefusal = {
  reason: "signed_out",
  error: "You are signed out. Sign in again, then repeat what you were doing.",
}

/** What to do about a deployment that nobody can sign in to. Also shown on the sign-in page. */
export const HOW_TO_UNLOCK = `Set ${ACCESS_KEY_NAME} to a secret of at least ${SHORTEST_KEY} characters in the project's environment variables on Vercel, then deploy again. A setting only takes effect in a new deployment.`

export const NO_KEY: OwnerRefusal = {
  reason: "locked",
  error: `ktrader is locked and nobody can sign in, because it has no access key. ${HOW_TO_UNLOCK}`,
}

/** The answer for somebody who is not the owner. Null for the owner. */
export const refusalFor = (
  state: LockState,
  hasSession: boolean
): OwnerRefusal | null =>
  state === "open"
    ? null
    : state === "no_key"
      ? NO_KEY
      : hasSession
        ? null
        : SIGNED_OUT
