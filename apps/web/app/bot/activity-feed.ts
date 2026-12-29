/** The page's side of the bot's live log: asks for it again every few seconds while somebody looks. */
import type { ActivityLine } from "@ktrader/core"

import type { BotActivity } from "./api"
import type { Reply } from "./store"

export interface FeedState {
  /** Null until it has been read for the first time. */
  activity: BotActivity | null
  /** Why the newest lines could not be read. What is shown may be out of date then. */
  problem: string | null
}

export interface Feed {
  get(): FeedState
  subscribe(listener: () => void): () => void
  /** Begins to ask. Returns what ends it. */
  start(): () => void
}

/** The bot saves new lines about every 15 seconds. */
export const FEED_EVERY_MS = 10_000

export function createFeed({
  ask,
  isSeen,
  onSeen,
}: {
  /** Never rejects. */
  ask: () => Promise<Reply<BotActivity>>
  /** Whether somebody is looking at the page. */
  isSeen: () => boolean
  /** Calls back whenever the page is shown again. Returns what ends it. */
  onSeen: (listener: () => void) => () => void
}): Feed {
  let state: FeedState = { activity: null, problem: null }
  let isAsking = false
  let isStopped = true
  const listeners = new Set<() => void>()

  async function read(): Promise<void> {
    if (isAsking || isStopped || !isSeen()) return
    isAsking = true
    const reply = await ask()
    isAsking = false
    // It may have been stopped while the answer was on its way.
    if (listeners.size === 0) return
    state = reply.ok
      ? { activity: reply.value, problem: null }
      : {
          ...state,
          problem:
            reply.refusal === "offline"
              ? "The server did not answer. Check your connection."
              : reply.refusal.error,
        }
    for (const listener of listeners) listener()
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    start() {
      isStopped = false
      const again = (): void => void read()
      again()
      const timer = setInterval(again, FEED_EVERY_MS)
      const forget = onSeen(again)
      return () => {
        isStopped = true
        clearInterval(timer)
        forget()
      }
    },
  }
}

export type Shown = "all" | "minute" | "order" | "trouble"

/** The lines that a filter lets through. */
export const linesFor = (
  lines: readonly ActivityLine[],
  shown: Shown
): ActivityLine[] =>
  lines.filter(({ kind, level }) => {
    if (shown === "all") return true
    return shown === "trouble" ? level !== "info" : kind === shown
  })
