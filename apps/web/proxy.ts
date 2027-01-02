/**
 * The owner lock, in front of every address. Somebody without a session gets
 * the sign-in page in place of a page, and a 401 in place of data. What is
 * decided, and the short list of what needs no session, is in
 * `lib/owner/gate.ts`. The second line of defence is `app/owner.ts`.
 *
 * A frontend (`BACKEND_URL`) passes /api on to its backend after this, see
 * `next.config.ts`, and the backend decides everything once more.
 *
 * In Next.js 16 this file is what `middleware.ts` used to be. It runs on Node.
 */
import { getViewer } from "@ktrader/db/viewer"
import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"

import { tellsToLeave } from "./lib/leaving"
import { MCP_PATH, mcpDoor } from "./lib/mcp-host"
import {
  backendAddress,
  isBackendItself,
  POINTS_AT_ITSELF,
} from "./lib/backend/address"
import { decide, routeClassOf, SIGN_IN_PATH } from "./lib/owner/gate"
import { deploymentLock } from "./lib/owner/deployment"
import {
  carriesAgentToken,
  carriesJobSecret,
  carriesWidgetToken,
  needsSecureCookie,
  readSession,
  SESSION_COOKIE,
} from "./lib/owner/session"
import type { Session } from "./lib/owner/session"
import { withForwardedAddress } from "./server/forwarded"
import type { Refusal } from "./server/http"
import { ACCOUNT_COOKIE, accountCookie } from "./lib/settings/who"

const HEADERS = { "Cache-Control": "no-store" }

const NOTHING_HERE = {
  reason: "not_found",
  error: "There is nothing at this address.",
}

const NO_JOBS: Refusal = {
  reason: "no_jobs",
  error:
    "This deployment is a frontend. The scheduled jobs run at its backend.",
}

const LEAVING: Refusal = {
  reason: "leaving",
  error: "This server is about to stop. The other one answers.",
}

const refuse = (status: number, refusal: Refusal): NextResponse =>
  NextResponse.json(refusal, { status, headers: HEADERS })

/**
 * The headers that a frontend passes a request on with. The backend counts who guesses
 * keys by the visitor's address, and sees only this deployment. Vercel alone can be
 * believed about that address: anywhere else the visitor wrote it.
 */
const passedOn = (request: NextRequest): { headers: Headers } => ({
  headers: withForwardedAddress(
    request.headers,
    process.env.VERCEL ? request.headers.get("x-real-ip") : null
  ),
})

/**
 * Lets a request through. With a page the browser also learns whose settings
 * to show, see `lib/settings/who.ts`. Only somebody who may see a page gets here
 * with one.
 */
async function pass(
  request: NextRequest,
  session: Session | null
): Promise<NextResponse> {
  const response = NextResponse.next()
  if (routeClassOf(request.nextUrl.pathname) !== "page") return response
  const { userId } = session?.who === "member" ? session : await getViewer()
  if (request.cookies.get(ACCOUNT_COOKIE)?.value !== userId)
    response.headers.append(
      "Set-Cookie",
      accountCookie(userId, needsSecureCookie(request))
    )
  return response
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  if (tellsToLeave(request.headers.get("user-agent")))
    return refuse(503, LEAVING)
  // Read when the request arrives, not when the app was built.
  const lock = deploymentLock()
  const { search } = request.nextUrl
  // The name that was asked for. Vercel and the load balancer both leave it as it is.
  const door = mcpDoor(
    request.headers.get("host"),
    request.nextUrl.pathname,
    process.env.KTRADER_MCP_HOST
  )
  if (door === "not_found")
    return NextResponse.json(NOTHING_HERE, { status: 404, headers: HEADERS })
  const pathname = door === "mcp" ? MCP_PATH : request.nextUrl.pathname
  const backend = backendAddress()
  if (backend !== null) {
    if (isBackendItself(backend, request.headers))
      return refuse(500, { reason: "own_backend", error: POINTS_AT_ITSELF })
    if (routeClassOf(pathname) === "cron") return refuse(404, NO_JOBS)
  }
  /**
   * A frontend does not know the secret of the jobs or the token of the programs.
   * Whoever shows one is passed on, and the backend looks at it. Only where the
   * lock has a key: without one a frontend is shut for them too.
   */
  const showsToBackend =
    backend !== null &&
    lock.state === "locked" &&
    request.headers.has("authorization")
  const session =
    lock.state === "locked"
      ? await readSession(
          lock.key,
          request.cookies.get(SESSION_COOKIE)?.value,
          Date.now()
        )
      : null
  const decision = decide({
    pathname,
    search,
    method: request.method,
    lock,
    // Only the database knows whether a member still has an account, so the sign-in page looks
    // for itself. Sending them on from here would send a closed account round in circles.
    hasSession:
      session !== null &&
      !(session.who === "member" && pathname === SIGN_IN_PATH),
    hasJobSecret:
      showsToBackend ||
      (backend === null &&
        lock.state !== "open" &&
        (await carriesJobSecret(
          request.headers.get("authorization"),
          process.env
        ))),
    hasAgentToken:
      showsToBackend ||
      (backend === null &&
        lock.state !== "open" &&
        (await carriesAgentToken(
          request.headers.get("authorization"),
          process.env,
          pathname === MCP_PATH ? "mcp" : "http"
        ))),
    hasWidgetToken:
      showsToBackend ||
      (backend === null &&
        lock.state !== "open" &&
        (await carriesWidgetToken(
          request.headers.get("authorization"),
          process.env
        ))),
  })
  if (decision.do === "pass" && door === "mcp")
    return NextResponse.rewrite(
      new URL(MCP_PATH, request.url),
      backend === null ? undefined : { request: passedOn(request) }
    )
  if (
    decision.do === "pass" &&
    backend !== null &&
    pathname.startsWith("/api/")
  )
    return NextResponse.next({ request: passedOn(request) })
  if (decision.do === "pass") return pass(request, session)
  if (decision.do === "go")
    return NextResponse.redirect(new URL(decision.to, request.url), {
      headers: HEADERS,
    })
  return refuse(decision.status, decision.refusal)
}

export const config = {
  matcher: [
    // Everything but Next's own built files, which hold code and no data.
    "/((?!_next/static/).*)",
    // The host for MCP has no pages, so it does not serve those files either.
    {
      source: "/_next/static/:path*",
      has: [{ type: "host", value: "mcp\\..+" }],
    },
  ],
}
