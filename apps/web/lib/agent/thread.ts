/**
 * The conversation as the panel shows it, and the steps it takes. Pure. `panel.tsx` keeps the
 * open one in the tab's own storage, and `threadOf` makes one out of what the server kept.
 */
import type { ApprovalCard } from "@ktrader/capabilities/approval"
import type { Chart } from "@ktrader/capabilities/chart"

import {
  LONGEST_SAID,
  MOST_SAID,
  type Said,
  type Transcript,
  type TurnSent,
} from "./conversation"
import type { Picked } from "./provider"
import type { BranchPoint } from "./sessions"

export type Item =
  /** `turn` is the id of the message. One from before the server kept conversations has none. */
  | { kind: "user"; text: string; turn?: string }
  | { kind: "agent" | "event" | "problem" | "question"; text: string }
  | {
      kind: "tool"
      id: string
      title: string
      state: "started" | "done" | "failed"
    }
  | { kind: "chart"; chart: Chart }
  | { kind: "approval"; approval: ApprovalCard }
  | { kind: "cost"; costUsd: number | null; models: string[] }

export interface Thread {
  /** Ties the changes of the agent to this conversation. */
  id: string
  items: Item[]
  /** The model and the effort that were picked for it. Without them the settings count. */
  picked?: Picked
  /** The conversation that it was branched from. */
  from?: NonNullable<Transcript["from"]>
  /** How many older messages the server has that are not here. */
  earlier?: number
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
export function receive(thread: Thread, sent: TurnSent): Thread {
  switch (sent.type) {
    case "answer": {
      const last = thread.items.at(-1)
      // The words of an attempt that broke off give way to the next one's.
      if (last?.kind === "agent" && (sent.again || last.text === ""))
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
              kind: "agent",
              text: last.text + sent.text,
            }),
          }
        : add(thread, { kind: "agent", text: sent.text })
    }
    case "tool": {
      const { id, title, state } = sent
      const at = thread.items.findIndex(
        (item) => item.kind === "tool" && item.id === id
      )
      const item: Item = { kind: "tool", id, title, state }
      return at === -1
        ? add(thread, item)
        : { ...thread, items: thread.items.with(at, item) }
    }
    case "chart":
      return add(thread, { kind: "chart", chart: sent.chart })
    case "approval":
      return withCard(thread, sent.approval)
    case "question":
      return add(thread, { kind: "question", text: sent.text })
    case "end": {
      const { ok, text, costUsd, models, isStopped } = sent
      const kept = finished(thread)
      if (isStopped) return kept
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
          : [{ kind: "problem" as const, text }]),
        ...(models.length > 0
          ? [{ kind: "cost" as const, costUsd, models }]
          : [])
      )
    }
  }
}

/** Without what a turn that is over left behind: empty answers and tools that never ended. */
export const finished = (thread: Thread): Thread => ({
  ...thread,
  items: thread.items.flatMap((item): Item[] => {
    if (item.kind === "agent" && item.text.trim() === "") return []
    return item.kind === "tool" && item.state === "started"
      ? [{ ...item, state: "failed" }]
      : [item]
  }),
})

export const ask = (thread: Thread, text: string, turn?: string): Thread =>
  add(finished(thread), { kind: "user", text, ...(turn && { turn }) })

export const say = (thread: Thread, kind: "problem", text: string) =>
  add(thread, { kind, text })

/** What was said so far, for the next message. The oldest words go first when it gets long. */
export const historyOf = ({ items }: Thread, most = MOST_SAID): Said[] =>
  items
    .flatMap((item): Said[] => {
      switch (item.kind) {
        case "question":
          return [{ role: "agent", text: item.text }]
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
        case "approval":
        case "tool":
        case "problem":
        case "cost":
          return []
      }
    })
    .slice(-most)

/** A conversation as the server kept it. What a model or a tool said is shown again, and nothing runs again. */
export function threadOf({
  id,
  before,
  turns,
  from,
  earlier,
  isWorking,
}: Transcript): Thread {
  let thread: Thread = {
    id,
    items: before.map(({ role, text }) => ({ kind: role, text })),
    ...(from && { from }),
    ...(earlier > 0 && { earlier }),
  }
  for (const turn of turns) {
    thread = ask(thread, turn.message, turn.id)
    for (const sent of turn.events) thread = receive(thread, sent)
  }
  return isWorking ? thread : finished(thread)
}

/** An answer that is over: what can be copied, and where a branch from it ends. */
export interface WholeAnswer {
  text: string
  after: BranchPoint
}

/** The whole answers, each by the place of its last words in `items`. */
export function answersOf({ items }: Thread): Map<number, WholeAnswer> {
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
    if (historyOf({ id: "", items: [item] }).length === 0) return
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
    const { id, items, picked, from, earlier } = JSON.parse(
      text
    ) as Partial<Thread>
    return typeof id === "string" && id !== "" && Array.isArray(items)
      ? finished({
          id,
          items,
          ...(picked && { picked }),
          ...(from && { from }),
          ...(earlier && { earlier }),
        })
      : null
  } catch {
    return null
  }
}
