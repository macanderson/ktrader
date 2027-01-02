import { environmentVault, getViewer } from "@ktrader/db/viewer"
import { openHub, parseKey } from "@ktrader/live/open-hub"
import type { ReadKey } from "@ktrader/live/open-hub"
import { shareHub } from "@ktrader/live/shared"
import type { SharedHub } from "@ktrader/live/shared"
import { STREAM_HEADERS } from "@ktrader/live/sse"
import { openStream } from "@ktrader/live/stream"

import { route } from "../../../server/http"
import { getDeadline, whileRead } from "../../../server/running"

import { lifetimeOf } from "./lifetime"

/** The longest the Pro plan allows, https://vercel.com/docs/functions/configuring-functions/duration */
export const maxDuration = 800

/** Live prices, trades and the official index as server-sent events. The key they were read with stays here. */
export const GET = route({ feature: "live" }, async ({ request, query }) => {
  const hub = sharedHub(await findKey())
  const stream = openStream({
    join: (listener) => hub.join(listener),
    lifetimeMs: lifetimeOf({
      now: Date.now(),
      maxDuration,
      deadline: getDeadline(),
      seconds: query.get("seconds"),
    }),
    signal: whileRead(request),
  })
  return new Response(stream, { headers: STREAM_HEADERS })
})

/**
 * The key for market data, which is the system's own: there is one hub, and it carries public
 * markets and nothing of anybody's account. One that may trade is never asked for.
 */
async function findKey(): Promise<ReadKey> {
  const vault = environmentVault()
  const handle = await vault.find(await getViewer(), "read")
  return handle ? vault.open(handle, parseKey) : parseKey(null)
}

/**
 * One hub for the whole process, however many browsers are watching. It hangs on
 * `globalThis` because modules can be loaded more than once, and every hub reads
 * from Kalshi.
 */
function sharedHub(key: ReadKey): SharedHub {
  const shared = globalThis as { ktraderHub?: SharedHub }
  return (shared.ktraderHub ??= shareHub(() => openHub(key)))
}
