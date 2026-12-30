/**
 * The conversation as the panel shows it, and the steps it takes. Pure: `panel.tsx` keeps
 * it in the tab's own storage, so it survives a reload and is gone with the tab.
 */
import type { ApprovalCard } from "@ktrader/capabilities/approval"
import type { Chart } from "@ktrader/capabilities/chart"

import {
  LONGEST_SAID,
  MOST_SAID,
  type Said,
  type TurnSent,
} from "./conversation"

export type Item =
  | { kind: "user" | "agent" | "event" | "problem"; text: string }
  | {
      kind: "tool"
      id: string
      title: string
      state: "started" | "done" | "failed"
    }
  | { kind: "chart"; chart: Chart }
  | { kind: "approval"; approval: ApprovalCard }
  | { kind: "cost"; costUsd: number; models: string[] }

export interface Thread {
  /** Ties requests for approval to this conversation. */
  id: string
  items: Item[]
}

const add = (thread: Thread, ...items: Item[]): Thread => ({
  ...thread,
  items: [...thread.items, ...items],
})

/** Puts the newest state of a request where its card is, or adds the card. */
export function withCard(
  thread: Thread,
  approval: ApprovalCard,
  adds: boolean
): Thread {
  const at = thread.items.findIndex(
    (item) => item.kind === "approval" && item.approval.id === approval.id
  )
  if (at === -1)
    return adds ? add(thread, { kind: "approval", approval }) : thread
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
      return withCard(thread, sent.approval, true)
    case "event":
      return add(thread, { kind: "event", text: sent.text })
    case "end": {
      const { ok, text, costUsd, models } = sent
      const kept = finished(thread)
      const last = kept.items.at(-1)
      const isSaid = last?.kind === "agent" && last.text.trim() === text.trim()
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

export const ask = (thread: Thread, text: string): Thread =>
  add(finished(thread), { kind: "user", text })

export const say = (thread: Thread, kind: "event" | "problem", text: string) =>
  add(thread, { kind, text })

/** What was said so far, for the next message. The oldest words go first when it gets long. */
export const historyOf = ({ items }: Thread): Said[] =>
  items
    .flatMap((item): Said[] => {
      switch (item.kind) {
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
    .slice(-MOST_SAID)

/** The cards that wait for an answer and that the owner can see. */
export const waitingIn = ({ items }: Thread, now: number): string[] =>
  items.flatMap((item) =>
    item.kind === "approval" &&
    item.approval.state === "waiting" &&
    item.approval.endsTs > now
      ? [item.approval.id]
      : []
  )

/** What was stored, or null when it is not a conversation of this version. */
export function parseThread(text: string | null): Thread | null {
  if (text === null) return null
  try {
    const { id, items } = JSON.parse(text) as Partial<Thread>
    return typeof id === "string" && id !== "" && Array.isArray(items)
      ? finished({ id, items })
      : null
  } catch {
    return null
  }
}
