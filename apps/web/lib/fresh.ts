"use client"

import * as React from "react"

import { askServer } from "@/app/bot/client"
import type { Reply } from "@/app/bot/store"
import { ownerFetch } from "@/lib/owner/leave"
import { createPoll, pageSeen, type PollState } from "@/lib/poll"

/** A trade gets its result every quarter of an hour at most. */
const EVERY_MS = 60_000

export interface Later<T> extends PollState<T> {
  /** Asks now, for whoever knows that the answer is another one. */
  again: () => void
}

function usePoll<T>(
  path: string,
  first: T | null,
  came: Promise<Reply<T>> | null
): Later<T> {
  const [poll] = React.useState(() => {
    let waits = came
    return createPoll<T>({
      first,
      async ask() {
        const coming = waits
        waits = null
        if (coming !== null)
          try {
            // Awaited, because `then` of a promise that React sent returns nothing.
            return await coming
          } catch {
            // The server could not finish the page. Ask it for this alone.
          }
        return askServer<T>(ownerFetch, path, {})
      },
      everyMs: EVERY_MS,
      ...pageSeen,
    })
  })
  React.useEffect(() => poll.start(), [poll])
  const state = React.useSyncExternalStore(poll.subscribe, poll.get, poll.get)
  return { ...state, again: poll.again }
}

/**
 * What the page came with, asked for again every minute while somebody looks. `path` and
 * `first` count once: give the component a `key` when they can change.
 */
export function useFresh<T>(
  path: string,
  first: T
): Omit<Later<T>, "value"> & { value: T } {
  const { value, ...rest } = usePoll(path, first, null)
  return { value: value ?? first, ...rest }
}

/**
 * The same for what takes longer to read than the rest of the page: the page comes with a
 * promise of the server's answer, or with nothing, and then this asks at once. Null until it
 * is there.
 */
export const useLater = <T>(
  path: string,
  came: Promise<Reply<T>> | null = null
): Later<T> => usePoll<T>(path, null, came)
