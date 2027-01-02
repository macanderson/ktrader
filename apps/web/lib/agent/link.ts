/**
 * The page's end of a conversation. The server works the answer out and keeps it, so this only
 * follows: it connects, hands on what is new, and connects again from the place up to which it has
 * read whenever the connection is gone. Leaving the page ends nothing but the connection.
 */
import { readEvents } from "@ktrader/agent/sse"

import {
  type ChatSent,
  type MessageAsked,
  parsePlace,
  placeText,
  type StopAsked,
} from "./conversation"
import { AgentProblem, post, wordsOf } from "./client"
import type { Picked } from "./provider"
import { arrive, historyOf, START, type Thread } from "./thread"

/** The server says something every 15 seconds. After this long without a word it is gone. */
const SILENT_MS = 40_000
/** A connection that was quiet for this long when the page comes back is not trusted. */
const DOUBTFUL_MS = 20_000
const LONGEST_PAUSE_MS = 10_000
/** How long a message is sent again by itself while the network is gone. */
const RESEND_MS = 60_000
const UPDATING =
  "ktrader's server is being updated. Try again in a few minutes."
const NOT_SURE =
  "The connection broke off before the server confirmed this message."

export interface Seen {
  thread: Thread
  /** The page cannot reach the server at the moment. The answer goes on all the same. */
  isCutOff: boolean
  /** Why Stop did not work. */
  stopProblem: string | null
}

export interface LinkParts {
  /** `ask` of `client.ts`. */
  ask(path: string, init: RequestInit): Promise<Response>
  thread: Thread
  /** Keeps the copy of this tab. */
  keep(thread: Thread): void
  newId(): string
  /** The first pause before it connects again. Shorter in a test. */
  pauseMs?: number
}

export type Link = ReturnType<typeof openLink>

export function openLink({
  ask,
  thread: stored,
  keep,
  newId,
  pauseMs = 500,
}: LinkParts) {
  // A page that was loaded again in the middle of sending cannot know whether it arrived.
  let seen: Seen = {
    thread:
      stored.pending && stored.pending.problem === undefined
        ? { ...stored, pending: { ...stored.pending, problem: NOT_SURE } }
        : stored,
    isCutOff: false,
    stopProblem: null,
  }
  const hearers = new Set<() => void>()
  let life = new AbortController()
  let connection = new AbortController()
  let heardMs = 0
  let isNudged = false
  let go = (): void => undefined
  let sending: Promise<void> = Promise.resolve()

  const show = (next: Partial<Seen>): void => {
    seen = { ...seen, ...next }
    if (next.thread) keep(next.thread)
    for (const hear of hearers) hear()
  }
  const change = (next: Partial<Thread>): void =>
    show({ thread: { ...seen.thread, ...next } })

  /** Waits for `ms`, or for a nudge when that is null. */
  const pause = async (ms: number | null, over: AbortSignal): Promise<void> => {
    if (!isNudged && !over.aborted)
      await new Promise<void>((resolve) => {
        const timer = ms === null ? undefined : setTimeout(resolve, ms)
        go = () => {
          clearTimeout(timer)
          resolve()
        }
      })
    // One that is over says nothing to the one that follows now.
    if (!over.aborted) isNudged = false
  }
  /** Connects now, in place of the connection that there is. */
  const connectAgain = (): void => {
    isNudged = true
    connection.abort()
    go()
  }

  /** One connection, until it ends. */
  async function read(signal: AbortSignal): Promise<"gone" | "ended"> {
    const { id, place, isFresh } = seen.thread
    const query = new URLSearchParams({
      ...(!isFresh && { conversation: id }),
      ...(!isFresh && place && { after: placeText(place) }),
    })
    const answer = await ask(`/api/agent/chat?${query}`, {
      cache: "no-store",
      signal,
    })
    if (!answer.body) return "ended"
    for await (const { id: at, data } of readEvents(answer.body)) {
      if (signal.aborted) return "gone"
      heardMs = Date.now()
      const thread = arrive(
        seen.thread,
        JSON.parse(data) as ChatSent,
        parsePlace(at)
      )
      if (thread !== seen.thread || seen.isCutOff)
        show({ thread, isCutOff: false })
    }
    return "ended"
  }

  async function follow(over: AbortSignal): Promise<void> {
    let failed = 0
    while (!over.aborted) {
      const { isFresh, place, pending } = seen.thread
      // The server has nothing yet of a conversation that was just begun.
      if (!isFresh && !place && !pending) {
        await pause(null, over)
        continue
      }
      isNudged = false
      const own = (connection = new AbortController())
      const { signal } = own
      const startedMs = (heardMs = Date.now())
      const watch = setInterval(() => {
        if (Date.now() - heardMs > SILENT_MS) own.abort()
      }, 5_000)
      let isMissing = false
      try {
        await read(signal)
      } catch (error) {
        isMissing = error instanceof AgentProblem && error.reason === "no_chat"
      } finally {
        clearInterval(watch)
      }
      if (over.aborted) return
      if (isNudged) continue
      if (isMissing) {
        // Nobody has written yet, or the message has not arrived.
        await pause(null, over)
        continue
      }
      failed = heardMs > startedMs ? 0 : failed + 1
      if (failed >= 2 && !seen.isCutOff) show({ isCutOff: true })
      await pause(Math.min(pauseMs * 2 ** failed, LONGEST_PAUSE_MS), over)
    }
  }

  /** Brings `pending` to the server. Sent again with the same id, it is still one message. */
  async function deliver(): Promise<void> {
    const { id: conversation, pending, picked, place } = seen.thread
    if (!pending) return
    const { id, text } = pending
    const { isFresh, ...chosen } = seen.thread
    show({
      thread: { ...chosen, pending: { id, text } },
      stopProblem: null,
    })
    // It may be fetching the newest conversation, which must not take the place of this one now.
    if (isFresh) connectAgain()
    const isStill = (): boolean =>
      seen.thread.id === conversation && seen.thread.pending?.id === id
    const startedMs = Date.now()
    for (let tries = 0; isStill() && !life.signal.aborted; tries++)
      try {
        await ask(
          "/api/agent/message",
          post({
            id,
            conversation,
            message: text,
            history: place ? [] : historyOf(seen.thread),
            ...picked,
          } satisfies MessageAsked)
        )
        if (seen.thread.id !== conversation) return
        // What this page shows of the conversation stays, and the server adds to it.
        if (!seen.thread.place) change({ place: START })
        connectAgain()
        return
      } catch (error) {
        if (!isStill()) return
        const status = error instanceof AgentProblem ? error.status : null
        const mayPass =
          error instanceof AgentProblem && (status === null || status >= 500)
        if (!mayPass || error.reason || Date.now() - startedMs > RESEND_MS) {
          change({
            pending: {
              id,
              text,
              problem: status === 404 ? UPDATING : wordsOf(error),
            },
          })
          return
        }
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(pauseMs * 2 ** tries, LONGEST_PAUSE_MS))
        )
      }
  }
  const deliverNext = (): Promise<void> => (sending = sending.then(deliver))

  const isBusy = ({ running, pending }: Thread): boolean =>
    running !== undefined ||
    (pending !== undefined && pending.problem === undefined)

  return {
    /** Connects, until `close`. React does this twice when it looks for mistakes. */
    open(): void {
      life.abort()
      life = new AbortController()
      void follow(life.signal)
    },
    get: (): Seen => seen,
    subscribe(hear: () => void): () => void {
      hearers.add(hear)
      return () => void hearers.delete(hear)
    },
    isBusy: (): boolean => isBusy(seen.thread),

    async send(text: string): Promise<void> {
      const message = text.trim()
      if (message === "" || isBusy(seen.thread)) return
      change({ pending: { id: newId(), text: message } })
      await deliverNext()
    },
    /** The same message once more, which the server may have. */
    async sendAgain(): Promise<void> {
      if (seen.thread.pending?.problem !== undefined) await deliverNext()
    },
    /** The only thing on this page that ends an answer. */
    async stop(): Promise<void> {
      // A message on its way has to arrive first, or there is nothing to stop.
      if (seen.thread.running === undefined) await sending
      const { id: conversation, running, pending } = seen.thread
      const turn = running ?? pending?.id
      if (turn === undefined || pending?.problem !== undefined) return
      try {
        await ask(
          "/api/agent/stop",
          post({ conversation, turn } satisfies StopAsked)
        )
        show({ stopProblem: null })
      } catch (error) {
        show({
          stopProblem: `The agent was not stopped. ${wordsOf(error)}`,
        })
      }
    },
    startNew(): void {
      show({ thread: { id: newId(), items: [] }, stopProblem: null })
      connectAgain()
    },
    pick: (picked: Picked): void => change({ picked }),
    /** The page is looked at again, or the network is back. */
    wakeUp(): void {
      if (Date.now() - heardMs > DOUBTFUL_MS) connectAgain()
      else go()
    },
    /** Ends the connection, and nothing else. */
    close(): void {
      life.abort()
      connection.abort()
      go()
    },
  }
}
