/**
 * Who is asking, close to the data. The proxy turns strangers away first. This is the
 * second line: every route handler and every reader behind a page asks here before it reads
 * or writes, so a mistake in the proxy's list does not open the data.
 *
 * Whoever asks is a `Viewer`, and that decides the tenant (`packages/db/src/tenant.ts`). It
 * comes from the signed session alone. A member's row is read each time, so an account that
 * was closed ends its sessions at once. The jobs, the programs and the widgets show a token
 * that stands for the super user.
 *
 * Being signed in is not enough: a page or a route also names the feature that
 * the account has to include. A route does so through `route` in
 * `server/http.ts`, a page through `requireViewerPage`. What is the super user's alone asks
 * for the feature `system`. `requireUserPage` alone is for the readers that
 * `api/owner-check.test.ts` lists with the place that asks for the feature.
 */
import { getViewer } from "@ktrader/db"
import type { Viewer } from "@ktrader/db"
import { cookies, headers } from "next/headers"
import { redirect } from "next/navigation"

import { backendAddress } from "../lib/backend/address"
import { SESSION_PATH, SIGN_IN_AGAIN, SIGN_IN_PATH } from "../lib/owner/gate"
import { deploymentLock } from "../lib/owner/deployment"
import { NOT_THE_OWNER, noKey, SIGNED_OUT } from "../lib/owner/lock"
import type { LockState, OwnerRefusal } from "../lib/owner/lock"
import {
  carriesAgentToken,
  carriesJobSecret,
  carriesWidgetToken,
  readSession,
  SESSION_COOKIE,
} from "../lib/owner/session"
import type { ProgramDoor, Session } from "../lib/owner/session"
import { type Access, mayUse } from "../server/capabilities/access"
import { logError } from "../server/log"
import { ownerSessionStands } from "../server/owner-sessions"
import { memberNow } from "../server/storage"

export type { Access }

const HEADERS = { "Cache-Control": "no-store" }

/** What the session of the request at hand says, or why there is none. It looks nobody up. */
async function sessionHere(): Promise<Session | OwnerRefusal> {
  const lock = deploymentLock()
  if (lock.state === "open") return { who: "owner" }
  if (lock.state === "no_key") return noKey(lock.onVercel)
  // The cookie is only read when there is a lock.
  const cookie = (await cookies()).get(SESSION_COOKIE)?.value
  return (await readSession(lock.key, cookie, Date.now())) ?? SIGNED_OUT
}

/**
 * Who a session stands for now. Null when it is over: signed out everywhere, or a member who has no
 * account any more. Rejects for a member when the database does not answer, and never for the owner.
 */
export async function viewerOf(session: Session): Promise<Viewer | null> {
  if (session.who === "member") return memberNow(session)
  return (await ownerSessionStands(session.sinceTs, getViewer))
    ? getViewer()
    : null
}

/**
 * Why the request at hand is not the owner's. Null when it is: the app is not
 * locked, or the request carries a session of theirs that this deployment's key signed.
 */
export async function ownerRefusal(): Promise<OwnerRefusal | null> {
  const session = await sessionHere()
  if ("reason" in session) return session
  if (session.who === "member") return NOT_THE_OWNER
  return (await viewerOf(session)) === null ? SIGNED_OUT : null
}

/** How this deployment is locked. For what the page shows, never for a decision about data. */
export const lockState = (): LockState => deploymentLock().state

const refuse = (refusal: OwnerRefusal): Response =>
  Response.json(refusal, {
    status: refusal.reason === NOT_THE_OWNER.reason ? 403 : 401,
    headers: HEADERS,
  })

const NO_ANSWER = {
  reason: "unreachable",
  error: "The storage did not answer. Try again in a moment.",
}

/** Which tokens stand for the super user at an address, beside the session. */
export interface Doors {
  /** The owner's own programs, with a token for this door (`carriesAgentToken`): the CLI, and other agents over MCP. */
  programs?: ProgramDoor
  /** The widgets on the owner's phone and Mac, with `KTRADER_WIDGET_TOKEN`. */
  widgets?: boolean
  /** A monitor, with the secret of the scheduled jobs, sent the way Vercel sends it. */
  monitors?: boolean
}

/**
 * For a route handler: the session, or the answer to send in place of the data. A session
 * counts first, and a header is only read without one. `viewerOf` says who that is.
 */
export async function requireSession({
  programs,
  widgets,
  monitors,
}: Doors = {}): Promise<Session | Response> {
  const session = await sessionHere()
  if (!("reason" in session)) return session
  if (!programs && !widgets && !monitors) return refuse(session)
  const authorization = (await headers()).get("authorization")
  const isKnown =
    (programs !== undefined &&
      (await carriesAgentToken(authorization, process.env, programs))) ||
    (widgets === true &&
      (await carriesWidgetToken(authorization, process.env))) ||
    (monitors === true && (await carriesJobSecret(authorization, process.env)))
  return isKnown ? { who: "owner" } : refuse(session)
}

/** The answer to a session whose member has no account any more. */
export const signedOut = (): Response => refuse(SIGNED_OUT)

/**
 * Who is asking, or the answer to send in place of the data. It names no feature, so no route
 * is made with it or with the two below: `route` of `server/http.ts` is the one front door.
 */
export async function requireUser(): Promise<Viewer | Response> {
  const session = await requireSession()
  if (session instanceof Response) return session
  try {
    return (await viewerOf(session)) ?? signedOut()
  } catch (error) {
    // Only a member is looked up, and what the database said is for the log.
    logError("looking up who is signed in", error)
    return Response.json(NO_ANSWER, { status: 503, headers: HEADERS })
  }
}

/** Null when the super user is asking, and otherwise the answer to send in place of the data. */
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
  const stranger = await requireOwner()
  if (stranger === null) return null
  const authorization = (await headers()).get("authorization")
  return (await carriesJobSecret(authorization, process.env)) ? null : stranger
}

/**
 * For a page that reads nothing itself: sends whoever has no session to the sign-in page. Call
 * it after `connection()`.
 */
export async function requireSessionPage(): Promise<Session> {
  const session = await sessionHere()
  if ("reason" in session) redirect(SIGN_IN_PATH)
  return session
}

/** For the readers behind a page: the same, and comes back with whoever is signed in. */
export async function requireUserPage(): Promise<Viewer> {
  const viewer = await viewerOf(await requireSessionPage())
  if (viewer === null) redirect(SIGN_IN_AGAIN)
  return viewer
}

/**
 * The same with a feature: comes back with whoever is asking, or with null
 * when they are signed in and their account does not include it. The page then
 * says so.
 */
export async function requireViewerPage(
  feature: Access
): Promise<Viewer | null> {
  const viewer = await requireUserPage()
  return mayUse(viewer, feature) ? viewer : null
}

/**
 * Whether the backend takes the session of this request. A frontend has no database to look it up in. Null when it
 * does not say: it is down, or its database is.
 */
async function backendAccepts(backend: string): Promise<boolean | null> {
  const cookie = (await cookies()).get(SESSION_COOKIE)?.value ?? ""
  try {
    const { status } = await fetch(new URL(SESSION_PATH, backend), {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(BACKEND_MS),
      headers: { Cookie: `${SESSION_COOKIE}=${cookie}` },
    })
    return status === 401 ? false : status < 500 || null
  } catch (error) {
    logError("asking the backend whether a session still stands", error)
    return null
  }
}
const BACKEND_MS = 10_000

/**
 * Whether somebody is signed in already. For the sign-in page, which then leads on. While nobody can say so, an
 * owner's session counts and a member's does not: in a browser where a member was signed in, the owner still finds
 * the field for the access key, which needs no database.
 */
export async function isSignedIn(): Promise<boolean> {
  const session = await sessionHere()
  if ("reason" in session) return false
  const backend = backendAddress()
  const stands =
    backend === null
      ? await viewerOf(session).then(
          (viewer) => viewer !== null,
          (error: unknown) => {
            logError("looking up who is signed in", error)
            return null
          }
        )
      : await backendAccepts(backend)
  return stands ?? session.who === "owner"
}
