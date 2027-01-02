import { randomUUID } from "node:crypto"

import type { Viewer } from "@ktrader/db"

import { isKalshiKeyAsked } from "../../../../lib/kalshi-key"
import { senderOf } from "../../../../lib/owner/sender"
import { comesInTheOpen } from "../../../../lib/owner/session"
import { no, yes } from "../../../../server/capabilities/handler"
import { route } from "../../../../server/http"
import {
  type KalshiKeyTools,
  readKalshiKey,
  removeKalshiKey,
  saveKalshiKey,
  testKalshiKey,
} from "../../../../server/kalshi-key"
import { sharedLimiter } from "../../../../server/limits"
import { storageOf, systemDocuments } from "../../../../server/storage"

export const maxDuration = 60

const often = sharedLimiter({
  name: "kalshi-key",
  most: 10,
  withinMs: 60_000,
  now: () => Date.now(),
  store: systemDocuments,
})

const toolsFor = (viewer: Viewer): KalshiKeyTools => ({
  viewer,
  openDb: () => storageOf(viewer).openDb(),
  env: process.env,
  now: () => Date.now(),
  newId: randomUUID,
  ask: fetch,
})

/** What is saved of the person's own Kalshi key. Never the key. */
export const GET = route({ feature: "signed_in" }, async ({ viewer }) =>
  yes(await readKalshiKey(toolsFor(viewer)))
)

/**
 * Checks, saves or removes it. Only ktrader's own page may ask, and no agent: a key must not pass
 * through a conversation or through the log of changes that every capability writes.
 */
export const POST = route(
  {
    feature: "signed_in",
    changes: true,
    body: isKalshiKeyAsked,
    limit: { by: often },
  },
  ({ request, viewer, body }) => {
    if (senderOf(request.headers) !== "this_site")
      return no(403, "not_a_page", "A key is entered on ktrader's own page.")
    if (comesInTheOpen(request))
      return no(
        403,
        "not_encrypted",
        "This connection is not encrypted. Open ktrader with an address that begins with https, and make a new key at Kalshi: this one was sent in the open."
      )
    const tools = toolsFor(viewer)
    switch (body.kind) {
      case "check":
        return testKalshiKey(tools, body)
      case "save":
        return saveKalshiKey(tools, body)
      case "remove":
        return removeKalshiKey(tools)
    }
  }
)
