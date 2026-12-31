"use client"

import * as React from "react"

import { askServer } from "@/app/bot/client"
import { ownerFetch } from "@/lib/owner/leave"
import { createPoll, pageSeen } from "@/lib/poll"

/** A trade gets its result every quarter of an hour at most. */
const EVERY_MS = 60_000

/**
 * What the page came with, asked for again every minute while somebody looks. `path` and
 * `first` count once: give the component a `key` when they can change.
 */
export function useFresh<T>(
  path: string,
  first: T
): { value: T; problem: string | null } {
  const [poll] = React.useState(() =>
    createPoll<T>({
      first,
      ask: () => askServer<T>(ownerFetch, path, {}),
      everyMs: EVERY_MS,
      ...pageSeen,
    })
  )
  const { value, problem } = React.useSyncExternalStore(
    poll.subscribe,
    poll.get,
    poll.get
  )
  React.useEffect(() => poll.start(), [poll])
  return { value: value ?? first, problem }
}
