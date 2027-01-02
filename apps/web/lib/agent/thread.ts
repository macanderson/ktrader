/**
 * The conversation as the panel shows it, and the steps it takes. Pure. The server has the
 * conversation (`server/agent/chats.ts`) and builds what the model reads with these same steps.
 * `panel.tsx` keeps a copy in the tab's own storage, with the place up to which it has read.
 */
import type { ApprovalCard } from "@ktrader/capabilities/approval"
import type { ArtifactCard } from "@ktrader/capabilities/artifact"
import type { Chart } from "@ktrader/capabilities/chart"

import {
  type ChatSent,
  LONGEST_SAID,
  MOST_SAID,
  parsePlace,
  type Place,
  type Said,
  type ToolStep,
  type Transcript,
} from "./conversation"
import type { Picked } from "./provider"
import type { QueueShown } from "./queue"
import type { BranchPoint } from "./sessions"

export type Item =
  /** `turn` is the id of the message. One from before the server kept conversations has none. */
  | { kind: "user"; text: string; turn?: string }
  | { kind: "event" | "problem" | "question"; text: string }
  | { kind: "agent"; text: string; thinking?: string }
  | ({ kind: "tool" } & ToolStep)
  | { kind: "chart"; chart: Chart }
  | { kind: "report"; report: ArtifactCard }
  | { kind: "approval"; approval: ApprovalCard }
  | { kind: "cost"; costUsd: number | null; models: string[] }

export interface Thread {
  /** Ties the changes of the agent to this conversation. */
  id: string
  items: Item[]
  /** The model and the effort that were picked for it. Without them the settings count. */
  picked?: Picked
  /** How far this copy goes. The server sends what comes after it. */
  place?: Place
  /** The message that is being answered. */
  running?: string
  /** A message that the server has not confirmed. */
  pending?: Pending
  /** The messages that wait for the end of the answer, as the server has them. */
  queue?: QueueShown
  /** Those on their way into the queue, in order. */
  outbox?: Pending[]
  /** Nobody chose this one: the page shows the newest conversation of the account in its place. */
  isFresh?: boolean
  /** The conversation that it was branched from. */
  from?: NonNullable<Transcript["from"]>
  /** How many older messages the server has that are not here. */
  earlier?: number
}

export interface Pending {
  /** Stays the same when it is sent again, so that it is never answered twice. */
  id: string
  text: string
  /** Why it did not arrive. Missing while it is on its way. */
  problem?: string
  /** What `MessageAsked` says. */
  when?: "queued" | "now"
}

/** A message is on its way. Until it has arrived, this page is the only one that knows of it. */
export const isSending = ({ pending, outbox = [] }: Thread): boolean =>
  [pending, ...outbox].some((one) => one && one.problem === undefined)
/** An answer runs, or the message that begins one is on its way. */
export const isAnswering = ({ running, pending }: Thread): boolean =>
  running !== undefined ||
  (pending !== undefined && pending.problem === undefined)

export const START: Place = { turn: 0, parts: 0 }

/** With what the server says of the queue, unless this page knows of something newer. */
export function withQueue(thread: Thread, queue: QueueShown | null): Thread {
  if (!queue || (thread.queue && thread.queue.rev >= queue.rev)) return thread
  const { rev, held, items } = queue
  const waiting = new Set(items.map(({ id }) => id))
  return withoutSent({ ...thread, queue: { rev, held, items } }, (id) =>
    waiting.has(id)
  )
}

/** Without the messages that are not on their way any more. */
export function withoutSent(
  { outbox, pending, ...rest }: Thread,
  isThere: (id: string) => boolean
): Thread {
  const left = outbox?.filter(({ id }) => !isThere(id)) ?? []
  return {
    ...rest,
    ...(left.length > 0 && { outbox: left }),
    ...(pending && !isThere(pending.id) && { pending }),
  }
}

const add = (thread: Thread, ...items: Item[]): Thread => ({
  ...thread,
  items: [...thread.items, ...items],
})

/** Puts the newest state of a change where its card is, or adds the card. */
function withCard(thread: Thread, approval: ApprovalCard): Thread {
  const at = thread.items.findIndex(
    (item) => item.kind === "approval" && item.approval.id === approval.id
  )
  if (at === -1) return add(thread, { kind: "approval", approval })
  return {
    ...thread,
    items: thread.items.with(at, { kind: "approval", approval }),
  }
}

/** One thing that the server sent. */
export function receive(thread: Thread, sent: ChatSent): Thread {
  switch (sent.type) {
    case "here":
    case "none":
      return thread
    case "chat":
      return {
        id: sent.id,
        items: sent.before.map(({ role, text }) => ({ kind: role, text })),
        place: START,
        ...(sent.from && { from: sent.from }),
        ...(thread.picked && { picked: thread.picked }),
        ...(thread.id === sent.id && {
          ...(thread.pending && { pending: thread.pending }),
          ...(thread.outbox && { outbox: thread.outbox }),
        }),
      }
    case "queue":
      return withQueue(thread, sent)
    case "asked": {
      const { queue, ...rest } = withoutSent(
        ask(thread, sent.text, sent.id),
        (id) => id === sent.id
      )
      return {
        ...rest,
        running: sent.id,
        // It left the queue, also when the newest list is still on its way.
        ...(queue && {
          queue: {
            ...queue,
            items: queue.items.filter(({ id }) => id !== sent.id),
          },
        }),
      }
    }
    case "notice":
      return add(thread, { kind: "problem", text: sent.text })
    case "answer": {
      const last = thread.items.at(-1)
      // The words of an attempt that broke off give way to the next one's.
      if (
        last?.kind === "agent" &&
        (sent.again || (last.text === "" && !last.thinking))
      )
        return {
          ...thread,
          items: thread.items.with(-1, { kind: "agent", text: "" }),
        }
      return add(thread, { kind: "agent", text: "" })
    }
    case "text": {
      const last = thread.items.at(-1)
      return last?.kind === "agent"
        ? {
            ...thread,
            items: thread.items.with(-1, {
              ...last,
              text: last.text + sent.text,
            }),
          }
        : add(thread, { kind: "agent", text: sent.text })
    }
    case "thinking": {
      const last = thread.items.at(-1)
      return last?.kind === "agent"
        ? {
            ...thread,
            items: thread.items.with(-1, {
              ...last,
              thinking: (last.thinking ?? "") + sent.text,
            }),
          }
        : add(thread, { kind: "agent", text: "", thinking: sent.text })
    }
    case "tool": {
      const { type: kind, ...step } = sent
      const at = thread.items.findIndex(
        (item) => item.kind === "tool" && item.id === step.id
      )
      if (at === -1) return add(thread, { kind, ...step })
      // What the end of a call leaves out, such as its input, was said at its start.
      const item = { ...thread.items[at], kind, ...step }
      return { ...thread, items: withRoom(thread.items.with(at, item)) }
    }
    case "chart":
      return add(thread, { kind: "chart", chart: sent.chart })
    case "report":
      return add(thread, { kind: "report", report: sent.report })
    case "approval":
      return withCard(thread, sent.approval)
    case "question":
      return add(thread, { kind: "question", text: sent.text })
    case "end": {
      const { ok, text, costUsd, models, isStopped } = sent
      const { running: _, ...over } = thread
      const kept = finished(over)
      const last = kept.items.at(-1)
      const isSaid =
        (last?.kind === "agent" || last?.kind === "question") &&
        last.text.trim() === text.trim()
      return add(
        kept,
        ...(ok
          ? isSaid || text === ""
            ? []
            : [{ kind: "agent" as const, text }]
          : isStopped
            ? []
            : [{ kind: "problem" as const, text }]),
        ...(models.length > 0
          ? [{ kind: "cost" as const, costUsd, models }]
          : [])
      )
    }
    // A server that is newer than this page sent it. The page goes on without.
    default:
      return thread
  }
}

/** The letters of inputs, outputs and thoughts that a conversation keeps. The tab's storage holds about five million in all. */
const MOST_SHOWN = 300_000

/** Without the inputs, outputs and thoughts of the oldest steps, once there are too many to store. */
function withRoom(items: Item[]): Item[] {
  let left = MOST_SHOWN
  return items
    .toReversed()
    .map((item): Item => {
      if (item.kind === "agent" && item.thinking) {
        left -= item.thinking.length
        return left >= 0 ? item : { kind: "agent", text: item.text }
      }
      if (item.kind !== "tool") return item
      left -= (item.input?.length ?? 0) + (item.output?.length ?? 0)
      if (left >= 0) return item
      const { input: _input, output: _output, ...rest } = item
      return rest
    })
    .toReversed()
}

/** Without what a turn that is over left behind: empty answers and tools that never ended. */
export const finished = (thread: Thread): Thread => ({
  ...thread,
  items: thread.items.flatMap((item): Item[] => {
    if (item.kind === "agent" && item.text.trim() === "" && !item.thinking)
      return []
    return item.kind === "tool" && item.state === "started"
      ? [{ ...item, state: "failed" }]
      : [item]
  }),
})

export const ask = (thread: Thread, text: string, turn?: string): Thread =>
  add(finished(thread), { kind: "user", text, ...(turn && { turn }) })

/**
 * One thing that the server sent for a place. What this copy already has changes nothing, so two
 * connections at once cannot double anything.
 */
export function arrive(
  thread: Thread,
  sent: ChatSent,
  place: Place | null
): Thread {
  if (place === null) return receive(thread, sent)
  const { turn, parts } = thread.place ?? START
  if (place.turn < turn || (place.turn === turn && place.parts <= parts))
    return thread
  return { ...receive(thread, sent), place }
}

/** What was said so far, for the next message. The oldest words go first when it gets long. */
export const historyOf = (
  { items }: Pick<Thread, "items">,
  most = MOST_SAID
): Said[] =>
  items
    .flatMap((item): Said[] => {
      switch (item.kind) {
        case "question":
          return [{ role: "agent", text: item.text.slice(0, LONGEST_SAID) }]
        case "user":
        case "agent":
        case "event":
          return item.text.trim() === ""
            ? []
            : [{ role: item.kind, text: item.text.slice(0, LONGEST_SAID) }]
        case "chart":
          return [
            { role: "event", text: `A chart was drawn: ${item.chart.title}` },
          ]
        case "report":
          return [
            {
              role: "event",
              text: `The report "${item.report.title}" is in the library. Its id is ${item.report.id}, version ${item.report.version}.`,
            },
          ]
        // An answer that broke off did not tell of them in its own words.
        case "approval":
          return item.approval.outcome
            ? [
                {
                  role: "event",
                  text: `${item.approval.title}: ${item.approval.outcome}`.slice(
                    0,
                    LONGEST_SAID
                  ),
                },
              ]
            : []
        case "tool":
          return item.state === "unknown"
            ? [
                {
                  role: "event",
                  text: `${item.title}: it broke off in the middle, so nobody knows whether it happened.`,
                },
              ]
            : []
        case "problem":
        case "cost":
          return []
      }
    })
    .slice(-most)

/**
 * A conversation that was opened from the list. What a model or a tool said is shown again, and
 * nothing runs again.
 */
export function threadOf({
  id,
  before,
  turns,
  from,
  earlier,
  place,
}: Transcript): Thread {
  let thread = receive({ id, items: [] }, { type: "chat", id, before })
  for (const { id: turn, message, events } of turns) {
    thread = receive(thread, { type: "asked", id: turn, text: message })
    for (const event of events) thread = receive(thread, event)
  }
  return {
    ...thread,
    place,
    ...(from && { from }),
    ...(earlier > 0 && { earlier }),
  }
}

/** An answer that is over: what can be copied, and where a branch from it ends. */
export interface WholeAnswer {
  text: string
  after: BranchPoint
}

/** The whole answers, each by the place of its last words in `items`. */
export function answersOf({
  items,
}: Pick<Thread, "items">): Map<number, WholeAnswer> {
  const answers = new Map<number, WholeAnswer>()
  let turn: string | undefined
  let words: string[] = []
  let at = -1
  let said = 0
  /** How much had been said when the last words of the answer were. */
  let saidThen = 0
  const close = (): void => {
    if (at !== -1)
      answers.set(at, {
        text: words.join("\n\n"),
        after: turn === undefined ? { said: saidThen } : { turn },
      })
    words = []
    at = -1
  }
  items.forEach((item, index) => {
    if (item.kind === "user") {
      close()
      turn = item.turn
    }
    // The same count as `historyOf`, which is how the server got what was said before.
    if (historyOf({ items: [item] }).length === 0) return
    said += 1
    if (item.kind !== "agent" && item.kind !== "question") return
    words.push(item.text.trim())
    at = index
    saidThen = said
  })
  close()
  return answers
}

/** What was stored, or null when it is not a conversation of this version. */
export function parseThread(text: string | null): Thread | null {
  if (text === null) return null
  try {
    const thread = JSON.parse(text) as Partial<Thread>
    const { id, items, picked, place, running, pending } = thread
    const { queue, outbox, isFresh, from, earlier } = thread
    if (typeof id !== "string" || id === "" || !Array.isArray(items))
      return null
    const read =
      place && parsePlace(`${String(place.turn)}.${String(place.parts)}`)
    const kept: Thread = {
      id,
      items,
      ...(picked && { picked }),
      ...(read && { place: read }),
      ...(read && typeof running === "string" && { running }),
      ...(pending && { pending }),
      ...(queue && Array.isArray(queue.items) && { queue }),
      ...(Array.isArray(outbox) && { outbox }),
      ...(isFresh && { isFresh }),
      ...(from && { from }),
      ...(earlier && { earlier }),
    }
    // What still runs on the server is not over.
    return kept.running === undefined ? finished(kept) : kept
  } catch {
    return null
  }
}
