import { connection } from "next/server"

import { deploymentLock } from "../../../lib/owner/deployment"
import { lockState, requireOwner } from "../../owner"

import { createSignIn } from "./session"

const signIn = createSignIn({
  lock: deploymentLock,
  now: () => Date.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
})

/**
 * Whether the session still stands. A page asks when its live prices stop, to
 * tell a session that ended from a server that is down.
 */
export async function GET(): Promise<Response> {
  await connection()
  return (
    (await requireOwner()) ??
    Response.json(
      { lock: lockState() },
      { headers: { "Cache-Control": "no-store" } }
    )
  )
}

/** Signs in: the access key for a session cookie. */
export async function POST(request: Request): Promise<Response> {
  return signIn(request)
}
