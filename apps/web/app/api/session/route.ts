import { deploymentLock } from "../../../lib/owner/deployment"
import { openRoute, route } from "../../../server/http"
import { sharedLimiter } from "../../../server/limits"
import { systemDocuments } from "../../../server/storage"
import { lockState } from "../../owner"

import { createSignIn, WRONG_KEYS_A_MINUTE } from "./session"

const now = () => Date.now()

const signIn = createSignIn({
  lock: deploymentLock,
  now,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts: sharedLimiter({
    name: "sign-in",
    most: WRONG_KEYS_A_MINUTE,
    withinMs: 60_000,
    now,
    store: systemDocuments,
  }),
})

/**
 * Whether the session still stands. A page asks when its live prices stop, to
 * tell a session that ended from a server that is down.
 */
export const GET = route({ feature: "signed_in" }, () => ({
  ok: true,
  value: { lock: lockState() },
}))

/** Signs in: the access key for a session cookie. */
export const POST = openRoute(signIn)
