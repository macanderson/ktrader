"use client"

import * as React from "react"

import type { Trading } from "@/app/trading/model"
import { ownerFetch } from "@/lib/owner/leave"
import { createPoll, pageSeen } from "@/lib/poll"

import { askServer } from "./client"

const PATH = "/api/trading"
/** A trade gets its result every quarter of an hour at most. */
const EVERY_MS = 60_000

/**
 * What the bots trade against their tests. It takes longer to read than the bot's status,
 * so the page comes with a promise and shows the rest at once. Null until it is there.
 * `first` counts once.
 */
export function useTrading(first: Promise<Trading>): {
  trading: Trading | null
  problem: string | null
} {
  const [poll] = React.useState(() => {
    let isFirst = true
    return createPoll<Trading>({
      async ask() {
        if (isFirst) {
          isFirst = false
          try {
            // Awaited, because `then` of a promise that React sent returns nothing.
            return { ok: true, value: await first }
          } catch {
            // The server could not finish the page. Ask it for this alone.
          }
        }
        return askServer<Trading>(ownerFetch, PATH, {})
      },
      everyMs: EVERY_MS,
      ...pageSeen,
    })
  })
  const { value, problem } = React.useSyncExternalStore(
    poll.subscribe,
    poll.get,
    poll.get
  )
  React.useEffect(() => poll.start(), [poll])
  return { trading: value, problem }
}
