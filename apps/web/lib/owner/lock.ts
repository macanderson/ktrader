/**
 * Whether the app is locked, and with which key.
 *
 * The app has one key, and whoever knows it is the owner, the super user. The key also signs
 * the sessions of members (`session.ts`), who never see it: each works in a tenant of their own.
 * Without a key a production build is shut for everybody, wherever it runs:
 * the lock does not depend on recognising the host.
 */

/** The setting that holds the key. Read on the server only. */
export const ACCESS_KEY_NAME = "OWNER_ACCESS_KEY"

/** A shorter key is not used at all: it could be guessed. */
export const SHORTEST_KEY = 32

/** The setting that takes the lock off a production build on somebody's own machine. Only this value does. */
export const LOCK_OFF_NAME = "OWNER_LOCK"
const LOCK_OFF = "off"

/** Vercel sets these, or some of them. Any one of them says that the app runs there. */
export const VERCEL_SIGNS = [
  "VERCEL",
  "VERCEL_ENV",
  "VERCEL_URL",
  "VERCEL_REGION",
  "VERCEL_DEPLOYMENT_ID",
] as const

export type Lock =
  /** No key, under `next dev` or with the lock taken off: whoever can open the app is the owner. */
  | { state: "open" }
  /** Whoever signs in with this key is the owner. Nobody else gets anything. */
  | { state: "locked"; key: string }
  /**
   * Locked, and nobody can sign in, because there is no key that could be
   * typed. `onVercel` only chooses the words that say where to set one.
   */
  | { state: "no_key"; onVercel: boolean }

export type LockState = Lock["state"]

/** A lock without its key: all that a decision needs to know. */
export type LockFacts =
  | { state: "open" }
  | { state: "locked" }
  | { state: "no_key"; onVercel: boolean }

type Settings = Readonly<Record<string, string | undefined>>

const isSet = (value: string | undefined): boolean =>
  value !== undefined && value.trim() !== ""

/**
 * How the settings lock the app. It is shut unless something says otherwise,
 * and it never has to recognise where it runs to stay shut:
 *
 * - A key of 32 characters or more always locks it, and signs the owner in.
 * - Without one, a production build is shut for everybody. So is anything that
 *   shows a sign of Vercel, and anything with a key that is too short to use.
 * - It is open only without a key and without a sign of Vercel, and then only
 *   when it is not a production build (`next dev`, the unit tests) or when
 *   `OWNER_LOCK=off` says that this build runs on somebody's own machine.
 *
 * @param isProductionBuild Whether the code was built for production (`next build`).
 */
export function lockOf(settings: Settings, isProductionBuild: boolean): Lock {
  const key = settings[ACCESS_KEY_NAME]?.trim() ?? ""
  if (key.length >= SHORTEST_KEY) return { state: "locked", key }
  const onVercel = VERCEL_SIGNS.some((name) => isSet(settings[name]))
  // A key that is too short still says that the owner wants a lock.
  if (key !== "" || onVercel) return { state: "no_key", onVercel }
  const isLockOff = settings[LOCK_OFF_NAME] === LOCK_OFF
  if (isProductionBuild && !isLockOff) return { state: "no_key", onVercel }
  return { state: "open" }
}

/** What an address under /api answers in place of its data. */
export interface OwnerRefusal {
  reason:
    | "signed_out"
    /** Nobody can sign in. */
    | "locked"
    /** Signed in, and this is the super user's alone. */
    | "not_allowed"
  error: string
}

export const SIGNED_OUT: OwnerRefusal = {
  reason: "signed_out",
  error: "You are signed out. Sign in again, then repeat what you were doing.",
}

export const NOT_THE_OWNER: OwnerRefusal = {
  reason: "not_allowed",
  error: "This account does not include this part of ktrader.",
}

const A_SECRET = `Set ${ACCESS_KEY_NAME} to a secret of at least ${SHORTEST_KEY} characters`

/** What to do about an app that nobody can sign in to. Also shown on the sign-in page. */
export const howToUnlock = (onVercel: boolean): string =>
  onVercel
    ? `${A_SECRET} in the project's environment variables on Vercel, then deploy again. A setting only takes effect in a new deployment.`
    : `${A_SECRET} in the server's environment, then restart the server.`

/** The answer of an app that nobody can sign in to. */
export const noKey = (onVercel: boolean): OwnerRefusal => ({
  reason: "locked",
  error: `ktrader is locked and nobody can sign in, because it has no access key. ${howToUnlock(onVercel)}`,
})

/** The answer for somebody who is not the owner. Null for the owner. */
export const refusalFor = (
  lock: LockFacts,
  hasSession: boolean
): OwnerRefusal | null =>
  lock.state === "open"
    ? null
    : lock.state === "no_key"
      ? noKey(lock.onVercel)
      : hasSession
        ? null
        : SIGNED_OUT
