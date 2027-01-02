/**
 * Signing in and out. Signing in trades the access key for a session cookie.
 * The key is compared and forgotten: it is never stored, logged or sent back.
 *
 * Both are open to strangers, so `openRoute` in `server/http.ts` stands in
 * front of them. It turns other sites and large bodies away.
 */
import { isObject, refuse, tooMany } from "../../../server/http"
import type { Asked } from "../../../server/http"
import { networkAddressOf } from "../../../server/limits"
import type { Limiter } from "../../../server/limits"
import { SIGN_IN_PATH } from "../../../lib/owner/gate"
import { noKey } from "../../../lib/owner/lock"
import type { Lock } from "../../../lib/owner/lock"
import {
  isAccessKey,
  makeSession,
  needsSecureCookie,
  SESSION_MS,
  sessionCookie,
} from "../../../lib/owner/session"
import { accountCookie } from "../../../lib/settings/who"

const HEADERS = { "Cache-Control": "no-store" }

/** Every wrong key waits this long for its answer, so that guessing is slow. */
export const WRONG_KEY_WAIT_MS = 500

/** So many wrong keys from one address within a minute get an answer. The next one has to wait. */
export const WRONG_KEYS_A_MINUTE = 10

const WRONG_KEY = {
  reason: "wrong_key",
  error:
    "That is not the access key. Check it for a missing or extra character, then try again.",
}

const NOT_LOCKED = {
  reason: "not_locked",
  error: "This server has no lock, so there is nothing to sign in to.",
}

export interface SignInParts {
  /** How this deployment is locked, looked up for every request. */
  lock(): Lock
  now(): number
  /** Resolves after so many milliseconds. */
  wait(ms: number): Promise<void>
  /** Counts wrong keys by the address they came from. */
  attempts: Limiter
}

/** What was typed as the key. Nothing for anything that is not `{ "key": "..." }`. */
const typedKey = (body: unknown): string =>
  isObject(body) && typeof body.key === "string" ? body.key : ""

/** What signs in: `{ "key": "..." }` for a session cookie. */
export function createSignIn({
  lock: lockNow,
  now,
  wait,
  attempts,
}: SignInParts): (asked: Asked<unknown>) => Promise<Response> {
  return async ({ request, body }) => {
    const lock = lockNow()
    if (lock.state === "open") return refuse(409, NOT_LOCKED)
    if (lock.state === "no_key") return refuse(401, noKey(lock.onVercel))
    // Counted before the key is looked at, so that keys sent at the same moment all count.
    const address = networkAddressOf(request.headers)
    const taken = await attempts.take(address)
    if (!taken.ok) return tooMany(taken.waitMs)
    // Nothing typed is a wrong key like any other: the answer says nothing about what was sent.
    if (!(await isAccessKey(typedKey(body), lock.key))) {
      await wait(WRONG_KEY_WAIT_MS)
      return refuse(401, WRONG_KEY)
    }
    await attempts.giveBack(address)
    const session = await makeSession(lock.key, now() + SESSION_MS)
    return Response.json(
      { ok: true },
      {
        headers: {
          ...HEADERS,
          "Set-Cookie": sessionCookie(session, needsSecureCookie(request)),
        },
      }
    )
  }
}

/**
 * Signs out: ends the session cookie, and the one that names whose settings
 * this browser keeps. Without that name the sign-in page clears them, see
 * `lib/settings/who.ts`. The form in the header sends this, so the answer is
 * the page to show next.
 */
export const signOut = ({
  request,
}: Pick<Asked<unknown>, "request">): Response => goodbye(request)

/** Ends what this browser holds of a session, and leads to the sign-in page. */
export function goodbye(
  request: Request,
  answer = new Response(null, {
    status: 303,
    headers: { ...HEADERS, Location: SIGN_IN_PATH },
  })
): Response {
  const isSecure = needsSecureCookie(request)
  answer.headers.append("Set-Cookie", sessionCookie("", isSecure))
  answer.headers.append("Set-Cookie", accountCookie("", isSecure))
  return answer
}
