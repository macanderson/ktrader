/**
 * The owner lock, in front of every address. Somebody without a session gets
 * the sign-in page in place of a page, and a 401 in place of data. What is
 * decided, and the short list of what needs no session, is in
 * `lib/owner/gate.ts`. The second line of defence is `app/owner.ts`.
 *
 * In Next.js 16 this file is what `middleware.ts` used to be. It runs on Node.
 */
import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"

import { decide } from "./lib/owner/gate"
import { deploymentLock } from "./lib/owner/deployment"
import {
  carriesJobSecret,
  SESSION_COOKIE,
  verifySession,
} from "./lib/owner/session"

const HEADERS = { "Cache-Control": "no-store" }

export async function proxy(request: NextRequest): Promise<NextResponse> {
  // Read when the request arrives, not when the app was built.
  const lock = deploymentLock()
  const { pathname, search } = request.nextUrl
  const decision = decide({
    pathname,
    search,
    method: request.method,
    lock: lock.state,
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
  })
  if (decision.do === "pass") return NextResponse.next()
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
  // Everything but Next's own built files, which hold code and no data.
  matcher: ["/((?!_next/static/).*)"],
}
