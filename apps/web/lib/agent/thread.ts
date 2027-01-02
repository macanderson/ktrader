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
  type ToolStep,
  type TurnSent,
} from "./conversation"
import type { Picked } from "./provider"

export type Item =
  | { kind: "user" | "event" | "problem"; text: string }
  | { kind: "agent"; text: string; thinking?: string }
  | ({ kind: "tool" } & ToolStep)
  | { kind: "chart"; chart: Chart }
  | { kind: "approval"; approval: ApprovalCard }
  | { kind: "cost"; costUsd: number | null; models: string[] }

export interface Thread {
  /** Ties the changes of the agent to this conversation. */
  id: string
  items: Item[]
  /** The model and the effort that were picked for it. Without them the settings count. */
  picked?: Picked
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
    case "approval":
      return withCard(thread, sent.approval)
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

/** The letters of inputs and outputs that a conversation keeps. The tab's storage holds about five million in all. */
const MOST_SHOWN = 300_000

/** Without the inputs and outputs of the oldest steps, once there are too many to store. */
function withRoom(items: Item[]): Item[] {
  let left = MOST_SHOWN
  return items
    .toReversed()
    .map((item) => {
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

export const ask = (thread: Thread, text: string): Thread =>
  add(finished(thread), { kind: "user", text })

export const say = (thread: Thread, kind: "problem", text: string) =>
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

/** What was stored, or null when it is not a conversation of this version. */
export function parseThread(text: string | null): Thread | null {
  if (text === null) return null
  try {
    const { id, items, picked } = JSON.parse(text) as Partial<Thread>
    return typeof id === "string" && id !== "" && Array.isArray(items)
      ? finished({ id, items, ...(picked && { picked }) })
      : null
  } catch {
    return null
  }
}
