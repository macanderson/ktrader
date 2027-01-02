/**
 * The messages of a conversation that wait for the answer before them. Pure: `chats.ts` saves the
 * conversation with its queue in one document by compare-and-swap. So a message leaves the queue
 * and begins in the same write, and two tabs or two servers cannot both begin it.
 */
import type { Effort } from "@ktrader/agent/provider"

import type { MessageAsked } from "../../lib/agent/conversation"
import {
  type Held,
  isDue,
  type QueuedShown,
  type QueueShown,
} from "../../lib/agent/queue"

import type { Answer, Chat, ChatTurn } from "./chats"
import { endingOf } from "./session-status"

/** Nobody expects that a change they asked for earlier than this is made now. */
export const RESUME_WITHIN_MS = 10 * 60_000
export const MOST_QUEUED = 50
/** How many that were removed are known, for one of them that is sent again late. */
const MOST_REMOVED = 50

export interface Queued extends QueuedShown {
  /** When the owner wrote it, or last touched it. */
  askedTs: number
  /** The answer that it stops (`isNow`). No other one, also when the same click or message arrives late. */
  interrupts?: string
  model?: string
  effort?: Effort
}

export interface Queue {
  rev: number
  held: Held | null
  items: Queued[]
  removed: string[]
}

const NONE: Queue = { rev: 0, held: null, items: [], removed: [] }
export const queueOf = ({ queue }: Chat): Queue => queue ?? NONE

export const queueShown = (chat: Chat): QueueShown | null =>
  chat.queue
    ? {
        rev: chat.queue.rev,
        held: chat.queue.held,
        items: chat.queue.items.map(({ id, text, isNow, isOpen }) => ({
          ...{ id, text, isNow, isOpen },
        })),
      }
    : null

export function withQueue(chat: Chat, next: Partial<Omit<Queue, "rev">>): Chat {
  const queue = { ...queueOf(chat), ...next }
  return {
    ...chat,
    queue: {
      ...queue,
      rev: queue.rev + 1,
      removed: queue.removed.slice(-MOST_REMOVED),
    },
  }
}

const turnOf = (
  { id, text, model, effort }: Queued,
  askedTs: number
): ChatTurn => ({
  ...{ id, askedTs, message: text },
  ...(model !== undefined && { model }),
  ...(effort !== undefined && { effort }),
})

/** As it is once it interrupts the answer that runs, if one does. */
export const interrupting = (item: Queued, running?: string): Queued => {
  const { interrupts: _, ...rest } = item
  return { ...rest, ...(running !== undefined && { interrupts: running }) }
}

/** With the first one begun, when it may go out. Only for a conversation in which no answer runs. */
export function withFirstBegun(chat: Chat, now: number): Chat {
  const queue = queueOf(chat)
  const [first, ...items] = queue.items
  if (!first || !isDue(queue)) return chat
  return {
    ...withQueue(chat, { items, held: heldBehind(queue.held, items) }),
    turns: [...chat.turns, turnOf(first, now)],
  }
}

/**
 * What still holds `items` once a message in front of them begins. With none left the next queue is
 * a new one, and whatever began is the reply to what was asked.
 */
const heldBehind = (held: Held | null, items: Queued[]): Held | null =>
  held === "asked" || items.length === 0 ? null : held

/** Held, when the answer before did not end as the owner could expect. */
export function heldAfter(chat: Chat, last: Answer, now: number): Chat {
  const { held, items } = queueOf(chat)
  const first = items[0]
  if (!first || held !== null) return chat
  if (last.state === "failed" && !first.isNow)
    return withQueue(chat, { held: "failed" })
  if (endingOf(last).status === "waiting" && !first.isNow)
    return withQueue(chat, { held: "asked" })
  const isLate =
    !first.isOpen &&
    Math.max(last.aliveTs, first.askedTs) < now - RESUME_WITHIN_MS
  return isLate ? heldWith(chat, "late") : chat
}

/** Nothing goes out by itself any more, also nothing that was to interrupt. */
export const heldWith = (chat: Chat, held: Held): Chat =>
  withQueue(chat, {
    held,
    items: queueOf(chat).items.map((item) => ({ ...item, isNow: false })),
  })

/** With a new message, begun or in the queue. */
export function withMessage(
  chat: Chat,
  { id, message, when, model, effort }: MessageAsked,
  isBusy: boolean,
  now: number
): Chat {
  const queue = queueOf(chat)
  const item: Queued = {
    ...{ id, text: message, askedTs: now, isNow: false, isOpen: false },
    ...(model !== undefined && { model }),
    ...(effort !== undefined && { effort }),
  }
  const atTheEnd = (): Chat =>
    withQueue(chat, { items: [...queue.items, item] })
  // Written while an answer ran. When Stop came in between, it waits like the others.
  if (when === "queued") return atTheEnd()
  // After Stop it is not one of those that wait. And when the next one is about to go out by itself,
  // this one comes after it.
  if (when === undefined && (isBusy ? queue.held === null : isDue(queue)))
    return atTheEnd()
  const isBehind = isDue(queue) && queue.items[0]?.isNow
  if (!isBusy && !isBehind) {
    const next = { ...chat, turns: [...chat.turns, turnOf(item, now)] }
    const held = heldBehind(queue.held, queue.items)
    return held === queue.held ? next : withQueue(next, { held })
  }
  return withQueue(chat, {
    items: [
      ...queue.items.filter(({ isNow }) => isNow),
      interrupting(
        { ...item, isNow: true },
        isBusy ? chat.turns.at(-1)?.id : undefined
      ),
      ...queue.items.filter(({ isNow }) => !isNow),
    ],
  })
}
