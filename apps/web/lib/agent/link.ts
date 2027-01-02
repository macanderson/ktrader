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
import { type MessageTaken, type QueueStep, stepped } from "./queue"
import {
  arrive,
  historyOf,
  isAnswering,
  type Pending,
  START,
  type Thread,
  withoutSent,
  withQueue,
} from "./thread"

/** The server says something every 15 seconds. After this long without a word it is gone. */
const SILENT_MS = 40_000
/** A connection that was quiet for this long when the page comes back is not trusted. */
const DOUBTFUL_MS = 20_000
const LONGEST_PAUSE_MS = 10_000
/** How long a message is sent again by itself while the network is gone. */
const RESEND_MS = 60_000
const STOP_TRIES = 4
const UPDATING =
  "ktrader's server is being updated. Try again in a few minutes."
const NOT_SURE =
  "The connection broke off before the server confirmed this message."
const AFTER_ANOTHER = "This one waits for the message before it."

/** A page that was loaded again in the middle of sending cannot know whether it arrived. */
const inDoubt = (one: Pending): Pending =>
  one.problem === undefined ? { ...one, problem: NOT_SURE } : one

export interface Seen {
  thread: Thread
  /** The page cannot reach the server at the moment. The answer goes on all the same. */
  isCutOff: boolean
  /** Why Stop did not work. */
  stopProblem: string | null
  /** Why a change of the messages that wait did not work. */
  queueProblem: string | null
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

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

/** A browser sends at most 64 KB for a page that is closed. */
const MOST_KEPT_ALIVE = 60_000
/** It arrives also when the page is closed right after the button was pressed. */
const outliving = (request: RequestInit & { body: string }): RequestInit => ({
  ...request,
  keepalive: new TextEncoder().encode(request.body).length < MOST_KEPT_ALIVE,
})

/**
 * The same request can succeed in a moment: there was no answer, the server had trouble, or it does
 * not know the address. The last one is a machine of the backend with an older version than the
 * other one, which the next request may reach.
 */
const mayPass = (error: unknown): boolean =>
  error instanceof AgentProblem &&
  error.reason === null &&
  (error.status === null || error.status === 404 || error.status >= 500)

export type Link = ReturnType<typeof openLink>

export function openLink({
  ask,
  thread: stored,
  keep,
  newId,
  pauseMs = 500,
}: LinkParts) {
  let seen: Seen = {
    thread: {
      ...stored,
      ...(stored.pending && { pending: inDoubt(stored.pending) }),
      ...(stored.outbox && { outbox: stored.outbox.map(inDoubt) }),
    },
    isCutOff: false,
    stopProblem: null,
    queueProblem: null,
  }
  const hearers = new Set<() => void>()
  let life = new AbortController()
  let connection = new AbortController()
  let heardMs = 0
  let isNudged = false
  let go = (): void => undefined
  let sending: Promise<void> = Promise.resolve()
  let arranging: Promise<unknown> = Promise.resolve()
  /** The answer for which Stop was pressed here. */
  let stopped: string | null = null
  /** Counts Stop, "Send now" and "Resume": a later one ends the tries of an earlier one. */
  let orders = 0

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
  async function read(signal: AbortSignal): Promise<"ended" | "no chat"> {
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
    let isMissing = false
    for await (const { id: at, data } of readEvents(answer.body)) {
      if (signal.aborted) break
      heardMs = Date.now()
      const sent = JSON.parse(data) as ChatSent
      if (sent.type === "none") {
        if (seen.isCutOff) show({ isCutOff: false })
        // Read to the end: leaving now cancels the answer, which the browser logs as a failed request.
        isMissing = true
        continue
      }
      const thread = arrive(seen.thread, sent, parsePlace(at))
      if (thread !== seen.thread || seen.isCutOff)
        show({ thread, isCutOff: false })
    }
    return isMissing ? "no chat" : "ended"
  }

  async function follow(over: AbortSignal): Promise<void> {
    let failed = 0
    while (!over.aborted) {
      const { isFresh, place, pending } = seen.thread
      // The server has nothing yet of a conversation that was just begun. One message that may or
      // may not have arrived is worth a look.
      if (!isFresh && !place && pending?.problem === undefined) {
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
        isMissing = (await read(signal)) === "no chat"
      } catch {
        // It connects again below.
      } finally {
        clearInterval(watch)
      }
      if (over.aborted) return
      if (isNudged) continue
      if (isMissing) {
        // It was here and is gone: the owner deleted it on another page.
        if (!isFresh && place && !seen.thread.pending && !seen.thread.outbox)
          show({ thread: { id: newId(), items: [] }, queueProblem: null })
        // Nobody has written yet, or the message has not arrived.
        await pause(null, over)
        continue
      }
      failed = heardMs > startedMs ? 0 : failed + 1
      if (failed >= 2 && !seen.isCutOff) show({ isCutOff: true })
      await pause(Math.min(pauseMs * 2 ** failed, LONGEST_PAUSE_MS), over)
    }
  }

  /** A message on its way. */
  const sentOf = (id: string): Pending | undefined =>
    [seen.thread.pending, ...(seen.thread.outbox ?? [])].find(
      (one) => one?.id === id
    )
  function setSent(next: Pending): void {
    const { pending, outbox } = seen.thread
    change({
      ...(pending?.id === next.id && { pending: next }),
      ...(outbox && {
        outbox: outbox.map((one) => (one.id === next.id ? next : one)),
      }),
    })
  }

  /** What the server said to message `id`: it waits, or its answer comes with what this page follows. */
  function take(id: string, taken: Partial<MessageTaken> | null): void {
    const isNew = !seen.thread.place
    // What this page shows of the conversation stays, and the server adds to it.
    let thread = withQueue(
      { ...seen.thread, place: seen.thread.place ?? START },
      taken?.queue ?? null
    )
    const waits = taken?.state === "queued" || taken?.state === "removed"
    const begun = thread.outbox?.find((one) => one.id === id)
    if (waits || (begun && thread.pending))
      thread = withoutSent(thread, (one) => one === id)
    else if (begun)
      thread = {
        ...withoutSent(thread, (one) => one === id),
        pending: { id, text: begun.text },
      }
    show({ thread })
    if (isNew || !waits) connectAgain()
  }

  /** Brings a message to the server. Sent again with the same id, it is still one message. */
  async function deliver(id: string): Promise<void> {
    const { id: conversation, pending, outbox = [] } = seen.thread
    const first = sentOf(id)
    if (!first) return
    const waiting = outbox.findIndex((one) => one.id === id)
    if (
      waiting >= 0 &&
      [pending, ...outbox.slice(0, waiting)].some((one) => one?.problem)
    )
      return setSent({ ...first, problem: AFTER_ANOTHER })
    const { problem: _, ...one } = first
    setSent(one)
    const { isFresh, ...chosen } = seen.thread
    show({ thread: chosen, stopProblem: null })
    // It may be fetching the newest conversation, which must not take the place of this one now.
    if (isFresh) connectAgain()
    const isStill = (): boolean =>
      seen.thread.id === conversation && sentOf(id) !== undefined
    const startedMs = Date.now()
    for (let tries = 0; isStill() && !life.signal.aborted; tries++)
      try {
        const { picked, place } = seen.thread
        const when = sentOf(id)?.when
        const answer = await ask(
          "/api/agent/message",
          outliving(
            post({
              ...{ id, conversation, message: one.text },
              history: place ? [] : historyOf(seen.thread),
              ...(when && { when }),
              ...picked,
            } satisfies MessageAsked)
          )
        )
        const taken = (await answer
          .json()
          .catch(() => null)) as Partial<MessageTaken> | null
        if (seen.thread.id === conversation) take(id, taken)
        return
      } catch (error) {
        if (!isStill()) return
        const status = error instanceof AgentProblem ? error.status : null
        if (!mayPass(error) || Date.now() - startedMs > RESEND_MS) {
          setSent({
            ...one,
            ...(sentOf(id)?.when === "queued" && { when: "queued" }),
            problem: status === 404 ? UPDATING : wordsOf(error),
          })
          go()
          return
        }
        await sleep(Math.min(pauseMs * 2 ** tries, LONGEST_PAUSE_MS))
      }
  }
  const deliverNext = (id: string): Promise<void> =>
    (sending = sending.then(() => deliver(id)))

  /** Shows a step at once and brings it to the server. False when it was not made. */
  async function arrange(
    step: QueueStep,
    conversation: string
  ): Promise<boolean> {
    const queue = seen.thread.id === conversation ? seen.thread.queue : null
    if (step.kind === "now" || step.kind === "resume") orders++
    const own = orders
    // Whether the editor may open is for the server to say: the message can be on its way out.
    if (queue && step.kind !== "edit")
      show({
        thread: {
          ...seen.thread,
          queue: { ...queue, ...stepped(queue, step) },
        },
        queueProblem: null,
      })
    for (let tries = 1; ; tries++)
      try {
        const answer = await ask(
          "/api/agent/queue",
          outliving(post({ conversation, ...step }))
        )
        const taken = (await answer.json()) as Partial<MessageTaken>
        if (seen.thread.id === conversation)
          show({
            thread: withQueue(seen.thread, taken.queue ?? null),
            queueProblem: null,
          })
        return true
      } catch (error) {
        if (mayPass(error) && tries < STOP_TRIES && own === orders) {
          await sleep(pauseMs * 2 ** tries)
          continue
        }
        if (seen.thread.id !== conversation) return false
        const now = seen.thread.queue
        // Whatever the server has takes the place of what was shown.
        if (now) change({ queue: { ...now, rev: -1 } })
        show({
          queueProblem:
            error instanceof AgentProblem &&
            error.status === 404 &&
            error.reason === null
              ? UPDATING
              : wordsOf(error),
        })
        connectAgain()
        return false
      }
  }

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

    /** Begins at once, or waits while an answer runs. `isNow` interrupts that answer. */
    async send(text: string, isNow = false): Promise<void> {
      const message = text.trim()
      if (message === "") return
      const one: Pending = { id: newId(), text: message }
      const { thread } = seen
      if (!isAnswering(thread)) change({ pending: one })
      else {
        // After Stop it is not one of those that wait.
        const isStopping = thread.running === stopped
        const when = isNow ? "now" : isStopping ? undefined : "queued"
        change({
          outbox: [...(thread.outbox ?? []), { ...one, ...(when && { when }) }],
        })
      }
      await deliverNext(one.id)
    },
    /** The same message once more, which the server may have. */
    async sendAgain(id = seen.thread.pending?.id): Promise<void> {
      if (id !== undefined && sentOf(id)?.problem !== undefined)
        await deliverNext(id)
    },
    /** Gives up a message that did not arrive. The server may have it all the same. */
    async drop(id: string): Promise<void> {
      show({ thread: withoutSent(seen.thread, (one) => one === id) })
      if (seen.thread.place)
        await arrange({ kind: "remove", id }, seen.thread.id)
    },
    /** Changes the messages that wait, one step after the other. */
    arrange(step: QueueStep, conversation = seen.thread.id): Promise<boolean> {
      const next = arranging.then(() => arrange(step, conversation))
      arranging = next
      return next
    },
    /** Ends the answer, and nothing that waits goes out until the owner wants it. */
    async stop(): Promise<void> {
      const own = ++orders
      // A message on its way has to arrive first, or there is nothing to stop.
      if (seen.thread.running === undefined) await sending
      const { id: conversation, running, pending, outbox } = seen.thread
      const turn = running ?? pending?.id
      if (turn === undefined || pending?.problem !== undefined) return
      stopped = turn
      // One that was to interrupt and has not arrived waits as well.
      if (outbox)
        change({
          outbox: outbox.map((one) => ({ ...one, when: "queued" as const })),
        })
      for (let tries = 1; ; tries++)
        try {
          await ask(
            "/api/agent/stop",
            post({ conversation, turn } satisfies StopAsked)
          )
          return show({ stopProblem: null })
        } catch (error) {
          if (own !== orders) return
          if (!mayPass(error) || tries === STOP_TRIES)
            return show({
              stopProblem: `K Agent was not stopped. ${wordsOf(error)}`,
            })
          await sleep(pauseMs * 2 ** tries)
        }
    },
    startNew(): void {
      show({
        thread: { id: newId(), items: [] },
        ...{ stopProblem: null, queueProblem: null },
      })
      connectAgain()
    },
    /** Shows another conversation, or more of this one. The one before goes on by itself. */
    enter(thread: Thread): void {
      const { id, picked, pending, queue, outbox } = seen.thread
      const own = id === thread.id && {
        ...(picked && { picked }),
        ...(pending && { pending }),
        ...(queue && { queue }),
        ...(outbox && { outbox }),
      }
      show({
        thread: { ...thread, ...own },
        ...{ stopProblem: null, queueProblem: null },
      })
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
