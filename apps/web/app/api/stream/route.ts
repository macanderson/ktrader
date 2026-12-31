import { can, environmentVault, getViewer } from "@ktrader/db/viewer"
import type { Viewer } from "@ktrader/db/viewer"
import { openHub, parseKey } from "@ktrader/live/open-hub"
import type { ReadKey } from "@ktrader/live/open-hub"
import { shareHub } from "@ktrader/live/shared"
import type { SharedHub } from "@ktrader/live/shared"
import { STREAM_HEADERS } from "@ktrader/live/sse"
import { openStream } from "@ktrader/live/stream"
import { connection } from "next/server"

import { getDeadline, whileRead } from "../../../server/running"
import { requireOwner } from "../../owner"

import { lifetimeOf } from "./lifetime"

/** The longest the Pro plan allows, https://vercel.com/docs/functions/configuring-functions/duration */
export const maxDuration = 800

const HEADERS = { "Cache-Control": "no-store" }

/** Live prices, trades and the official index as server-sent events. The key they were read with stays here. */
export async function GET(request: Request): Promise<Response> {
  await connection()
  const stranger = await requireOwner()
  if (stranger) return stranger
  const viewer = await getViewer()
  if (!can(viewer, "live"))
    return new Response(null, { status: 403, headers: HEADERS })
  const hub = sharedHub(await findKey(viewer))
  const stream = openStream({
    join: (listener) => hub.join(listener),
    lifetimeMs: lifetimeOf({
      now: Date.now(),
      maxDuration,
      deadline: getDeadline(),
      seconds: new URL(request.url).searchParams.get("seconds"),
    }),
    signal: whileRead(request),
  })
  return new Response(stream, { headers: STREAM_HEADERS })
}

/** The key for market data. One that may trade is never asked for. */
async function findKey(viewer: Viewer): Promise<ReadKey> {
  const vault = environmentVault()
  const handle = await vault.find(viewer, "read")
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
