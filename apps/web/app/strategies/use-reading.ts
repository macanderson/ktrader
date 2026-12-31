"use client"

import * as React from "react"

import { ownerFetch } from "@/lib/owner/leave"
import { createPoll, pageSeen } from "@/lib/poll"

import type { BotReading } from "../bot/api"
import { createApi } from "../bot/client"
import type { BotSide } from "../bot/side"

const EVERY_MS = 15_000

/**
 * A bot as it is now, and not as it was when the page was opened: an agent or another
 * window can change it at any time.
 *
 * @param readings What the server sent with the page. It sends newer ones after a command.
 */
export function useReading(
  readings: Readonly<Record<BotSide, BotReading | null>>,
  side: BotSide
): BotReading | null {
  const [polls] = React.useState(() => {
    const pollOf = (one: BotSide) =>
      createPoll<BotReading>({
        first: readings[one],
        ask: createApi(ownerFetch, one).reading,
        everyMs: EVERY_MS,
        ...pageSeen,
      })
    return { paper: pollOf("paper"), real: pollOf("real") }
  })
  const poll = polls[side]
  const { value } = React.useSyncExternalStore(
    poll.subscribe,
    poll.get,
    poll.get
  )
  React.useEffect(() => poll.start(), [poll])
  return newestOf(value, readings[side])
}

/** Of two readings of the same bot the one that was made last. */
export const newestOf = (
  a: BotReading | null,
  b: BotReading | null
): BotReading | null => (a !== null && (b === null || a.now >= b.now) ? a : b)
