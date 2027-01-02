/**
 * Next.js calls this for every error on the server that no code of ours caught:
 * in a page, a route, an action or the proxy. The caught ones are logged where
 * they become an answer. Both leave the same kind of line, see `server/log.ts`.
 */
import type { Instrumentation } from "next"

import { backendAddress } from "./lib/backend/address"
import { VERCEL_SIGNS } from "./lib/owner/lock"
import { logError, pathOf, requestIdOf } from "./server/log"

/**
 * Next.js calls this when the server starts. A wrong `BACKEND_URL` stops it there, with what to do.
 * A server that holds the data also looks for answers of the agent that broke off.
 */
export async function register(): Promise<void> {
  const isFrontend = backendAddress() !== null
  // The build for another runtime leaves out what is behind this condition.
  // eslint-disable-next-line turbo/no-undeclared-env-vars -- Next.js fills it in, nobody sets it.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const isOnVercel = VERCEL_SIGNS.some((name) =>
      Boolean(process.env[name]?.trim())
    )
    if (isFrontend || isOnVercel) return
    const { startSweeping } = await import("./server/agent/deployed")
    const { getViewer } = await import("@ktrader/db")
    // A job of the super user, in the owner's tenant alone. A member's answer goes on, in their
    // own tenant, as soon as they follow it: `revive` of `server/agent/follow.ts`.
    startSweeping(getViewer)
  }
}

/** A page's reader sees this number in place of the error. */
const digestOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "digest" in error
    ? String(error.digest)
    : undefined

export const onRequestError: Instrumentation.onRequestError = (
  error,
  { path, method, headers },
  { routePath, routeType }
) => {
  const get = (name: string): string | null => {
    const value = headers[name]
    return (Array.isArray(value) ? value[0] : value) ?? null
  }
  logError(
    "answering, and nothing caught it",
    error,
    { route: pathOf(path), method, requestId: requestIdOf({ get }) },
    { file: routePath, kind: routeType, digest: digestOf(error) }
  )
}
