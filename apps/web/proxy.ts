/**
 * The owner lock, in front of every address. Somebody without a session gets
 * the sign-in page in place of a page, and a 401 in place of data. What is
 * decided, and the short list of what needs no session, is in
 * `lib/owner/gate.ts`. The second line of defence is `app/owner.ts`.
 *
 * In Next.js 16 this file is what `middleware.ts` used to be. It runs on Node.
 */
import { getViewer } from "@ktrader/db/viewer"
import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"

import { MCP_PATH, mcpDoor } from "./lib/mcp-host"
import { decide, routeClassOf } from "./lib/owner/gate"
import { deploymentLock } from "./lib/owner/deployment"
import {
  carriesAgentToken,
  carriesJobSecret,
  needsSecureCookie,
  SESSION_COOKIE,
  verifySession,
} from "./lib/owner/session"
import { ACCOUNT_COOKIE, accountCookie } from "./lib/settings/who"

const HEADERS = { "Cache-Control": "no-store" }

const NOTHING_HERE = {
  reason: "not_found",
  error: "There is nothing at this address.",
}

/**
 * Lets a request through. With a page the browser also learns whose settings
 * to show, see `lib/settings/who.ts`. Only somebody who may see a page gets here
 * with one.
 */
async function pass(request: NextRequest): Promise<NextResponse> {
  const response = NextResponse.next()
  if (routeClassOf(request.nextUrl.pathname) !== "page") return response
  const { userId } = await getViewer()
  if (request.cookies.get(ACCOUNT_COOKIE)?.value !== userId)
    response.headers.append(
      "Set-Cookie",
      accountCookie(userId, needsSecureCookie(request))
    )
  return response
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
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
  const decision = decide({
    pathname,
    search,
    method: request.method,
    lock,
    hasSession:
      lock.state === "locked" &&
      (await verifySession(
        lock.key,
        request.cookies.get(SESSION_COOKIE)?.value,
        Date.now()
      )),
    hasJobSecret:
      lock.state !== "open" &&
      (await carriesJobSecret(
        request.headers.get("authorization"),
        process.env
      )),
    hasAgentToken:
      lock.state !== "open" &&
      (await carriesAgentToken(
        request.headers.get("authorization"),
        process.env
      )),
  })
  if (decision.do === "pass" && door === "mcp")
    return NextResponse.rewrite(new URL(MCP_PATH, request.url))
  if (decision.do === "pass") return pass(request)
  if (decision.do === "go")
    return NextResponse.redirect(new URL(decision.to, request.url), {
      headers: HEADERS,
    })
  return NextResponse.json(decision.refusal, {
    status: decision.status,
    headers: HEADERS,
  })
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
