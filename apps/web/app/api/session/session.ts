/**
 * Signing in and out. Signing in trades the access key for a session cookie.
 * The key is compared and forgotten: it is never stored, logged or sent back.
 */
import { SIGN_IN_PATH } from "../../../lib/owner/gate"
import { noKey } from "../../../lib/owner/lock"
import type { Lock, OwnerRefusal } from "../../../lib/owner/lock"
import { senderOf } from "../../../lib/owner/sender"
import {
  isAccessKey,
  makeSession,
  needsSecureCookie,
  SESSION_MS,
  sessionCookie,
} from "../../../lib/owner/session"

const HEADERS = { "Cache-Control": "no-store" }

/** Every wrong key waits this long for its answer, so that guessing is slow. */
export const WRONG_KEY_WAIT_MS = 500

export interface SessionRefusal {
  reason: "wrong_key" | "locked" | "not_locked" | "other_site"
  error: string
}

const WRONG_KEY: SessionRefusal = {
  reason: "wrong_key",
  error:
    "That is not the access key. Check it for a missing or extra character, then try again.",
}

const NOT_LOCKED: SessionRefusal = {
  reason: "not_locked",
  error: "This server has no lock, so there is nothing to sign in to.",
}

const OTHER_SITE: SessionRefusal = {
  reason: "other_site",
  error: "Signing in and out has to happen on ktrader's own pages.",
}

export interface SignInParts {
  /** How this deployment is locked, looked up for every request. */
  lock(): Lock
  now(): number
  /** Resolves after so many milliseconds. */
  wait(ms: number): Promise<void>
}

const refuse = (
  status: number,
  refusal: SessionRefusal | OwnerRefusal
): Response => Response.json(refusal, { status, headers: HEADERS })

/** What was typed as the key. Null for anything that is not `{ "key": "..." }`. */
async function typedKey(request: Request): Promise<string | null> {
  try {
    const body = (await request.json()) as unknown
    const key =
      typeof body === "object" && body !== null && "key" in body
        ? body.key
        : null
    return typeof key === "string" ? key : null
  } catch {
    return null
  }
}

/** The handler that signs in: `{ "key": "..." }` for a session cookie. */
export function createSignIn({
  lock: lockNow,
  now,
  wait,
}: SignInParts): (request: Request) => Promise<Response> {
  return async (request) => {
    if (senderOf(request.headers) === "other_site")
      return refuse(403, OTHER_SITE)
    const lock = lockNow()
    if (lock.state === "open") return refuse(409, NOT_LOCKED)
    if (lock.state === "no_key") return refuse(401, noKey(lock.onVercel))
    const typed = await typedKey(request)
    // Nothing typed is a wrong key like any other: the answer says nothing about what was sent.
    if (!(await isAccessKey(typed ?? "", lock.key))) {
      await wait(WRONG_KEY_WAIT_MS)
      return refuse(401, WRONG_KEY)
    }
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
 * Signs out: ends the session cookie. The form in the header sends this, so
 * the answer is the page to show next.
 */
export function signOut(request: Request): Response {
  if (senderOf(request.headers) === "other_site") return refuse(403, OTHER_SITE)
  return new Response(null, {
    status: 303,
    headers: {
      ...HEADERS,
      Location: SIGN_IN_PATH,
      "Set-Cookie": sessionCookie("", needsSecureCookie(request)),
    },
  })
}
