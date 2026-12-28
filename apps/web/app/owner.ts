/**
 * The owner check, close to the data. The proxy turns strangers away first.
 * This is the second line: every route handler that serves the owner and every
 * reader behind a page asks here before it reads or writes, so a mistake in
 * the proxy's list does not open the data.
 *
 * `getViewer()` in `@ktrader/db` still says who the owner is, for the jobs and
 * the bot. This says whether the request at hand comes from them.
 */
import { cookies, headers } from "next/headers"
import { redirect } from "next/navigation"

import { SIGN_IN_PATH } from "../lib/owner/gate"
import { deploymentLock } from "../lib/owner/deployment"
import { refusalFor } from "../lib/owner/lock"
import type { LockState, OwnerRefusal } from "../lib/owner/lock"
import {
  carriesJobSecret,
  SESSION_COOKIE,
  verifySession,
} from "../lib/owner/session"

const HEADERS = { "Cache-Control": "no-store" }

/**
 * Why the request at hand is not the owner's. Null when it is: the app is not
 * locked, or the request carries a session that this deployment's key signed.
 * The cookie is only read when there is a lock.
 */
export async function ownerRefusal(): Promise<OwnerRefusal | null> {
  const lock = deploymentLock()
  if (lock.state !== "locked") return refusalFor(lock.state, false)
  const cookie = (await cookies()).get(SESSION_COOKIE)?.value
  return refusalFor(
    lock.state,
    await verifySession(lock.key, cookie, Date.now())
  )
}

/** How this deployment is locked. For what the page shows, never for a decision about data. */
export const lockState = (): LockState => deploymentLock().state

const refuse = (refusal: OwnerRefusal): Response =>
  Response.json(refusal, { status: 401, headers: HEADERS })

/**
 * For a route handler: null when the owner is asking, and otherwise the
 * answer to send in place of the data.
 *
 *   return (await requireOwner()) ?? answer(...)
 */
export async function requireOwner(): Promise<Response | null> {
  const refusal = await ownerRefusal()
  return refusal && refuse(refusal)
}

/**
 * The same for an address that a monitor may also ask with the secret of the
 * scheduled jobs, sent the way Vercel sends it. The header is only read when
 * the owner's session is not there.
 */
export async function requireOwnerOrJob(): Promise<Response | null> {
  const refusal = await ownerRefusal()
  if (refusal === null) return null
  const authorization = (await headers()).get("authorization")
  return (await carriesJobSecret(authorization, process.env))
    ? null
    : refuse(refusal)
}

/**
 * For a page and the readers behind it: comes back for the owner and sends
 * anybody else to the sign-in page. Call it after `connection()`.
 */
export async function requireOwnerPage(): Promise<void> {
  if ((await ownerRefusal()) !== null) redirect(SIGN_IN_PATH)
}
