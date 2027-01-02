/** Asks the server for the same thing again every few seconds, while somebody looks at the page. */

/** An answer, or why there is none: `offline` when the server did not answer at all. */
export type Heard<T> =
  { ok: true; value: T } | { ok: false; refusal: { error: string } | "offline" }

export interface PollState<T> {
  /** Null until it has been read for the first time. */
  value: T | null
  /** Why it could not be read again. What is shown may be out of date then. */
  problem: string | null
}

export interface Poll<T> {
  get(): PollState<T>
  subscribe(listener: () => void): () => void
  /** Begins to ask. Returns what ends it. */
  start(): () => void
  /** Asks now, for whoever knows that the answer is another one. */
  again(): void
}

export function createPoll<T>({
  first = null,
  ask,
  everyMs,
  isSeen,
  onSeen,
}: {
  /** What the page came with. The first question then waits its turn. */
  first?: T | null
  /** Never rejects. */
  ask: () => Promise<Heard<T>>
  everyMs: number
  /** Whether somebody is looking at the page. */
  isSeen: () => boolean
  /** Calls back whenever the page is shown again. Returns what ends it. */
  onSeen: (listener: () => void) => () => void
}): Poll<T> {
  let state: PollState<T> = { value: first, problem: null }
  let isFirst = first !== null
  let isAsking = false
  /** An answer that is on its way can be from before the change. */
  let isDue = false
  let isStopped = true
  const listeners = new Set<() => void>()

  async function read(): Promise<void> {
    if (isAsking || isStopped || !isSeen()) return
    isAsking = true
    const reply = await ask()
    isAsking = false
    // It may have been stopped while the answer was on its way.
    if (listeners.size === 0) return
    if (isDue) {
      isDue = false
      return read()
    }
    state = reply.ok
      ? { value: reply.value, problem: null }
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
    again() {
      if (isAsking) isDue = true
      else void read()
    },
    start() {
      isStopped = false
      const ask = (): void => void read()
      if (!isFirst) ask()
      isFirst = false
      const timer = setInterval(ask, everyMs)
      const forget = onSeen(ask)
      return () => {
        isStopped = true
        clearInterval(timer)
        forget()
      }
    },
  }
}

/** What `createPoll` has to know about the page, from the browser. */
export const pageSeen = {
  isSeen: (): boolean => document.visibilityState === "visible",
  onSeen(listener: () => void): () => void {
    document.addEventListener("visibilitychange", listener)
    return () => document.removeEventListener("visibilitychange", listener)
  },
}
