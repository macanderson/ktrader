/**
 * The messages that wait while an answer runs, and the steps that change them. Pure, and at home on
 * both sides: the server saves what comes of a step (`server/agent/queue.ts`), and the page shows it
 * at once. Each step can arrive twice and is still one.
 */
import { isChatId, LONGEST_MESSAGE } from "./conversation"

/**
 * Why nothing is sent by itself. `stop`: somebody pressed Stop. `failed`: the answer before broke
 * off. `late`: ktrader was away, and nobody expects a change that was asked for long ago. `asked`:
 * the agent asks something, and what was written before is no reply to that. The reply ends it.
 */
export type Held = "stop" | "failed" | "late" | "asked"

export interface QueuedShown {
  id: string
  text: string
  /** It interrupts, so it goes first and also while the others are held. */
  isNow: boolean
  /** Somebody edits it, so it and those behind it wait. */
  isOpen: boolean
}

export interface QueueShown {
  /** Counts the changes, so that an older one that arrives later is known. */
  rev: number
  held: Held | null
  items: QueuedShown[]
}

export type QueueStep =
  /** `edit` begins, `save` ends it, and `keep` ends it without a change. */
  | { kind: "edit" | "keep" | "remove" | "now"; id: string }
  | { kind: "save"; id: string; message: string }
  /** In front of `before`, or at the end when that is null. */
  | { kind: "move"; id: string; before: string | null }
  | { kind: "resume" }

export type QueueAsked = QueueStep & { conversation: string }

/** What the server says to a message that was sent. */
export interface MessageTaken {
  conversation: string
  turn: string
  /** `removed`: it had waited, and the owner removed it. */
  state: "begun" | "queued" | "removed"
  queue: QueueShown | null
}

type Line<T extends QueuedShown> = { held: Held | null; items: T[] }

/** Those that interrupt are first, and nothing else changes places. */
const inOrder = <T extends QueuedShown>(items: T[]): T[] =>
  items.toSorted((a, b) => Number(b.isNow) - Number(a.isNow))

export function stepped<T extends QueuedShown>(
  { held, items }: Line<T>,
  step: QueueStep
): Line<T> {
  if (step.kind === "resume")
    return {
      held: null,
      items: items.map((item) => ({ ...item, isOpen: false })),
    }
  const item = items.find(({ id }) => id === step.id)
  if (!item) return { held, items }
  const others = items.filter((one) => one !== item)
  const set = (next: Partial<QueuedShown>): Line<T> => ({
    held,
    items: items.with(items.indexOf(item), { ...item, ...next }),
  })
  switch (step.kind) {
    case "edit":
      return set({ isOpen: true })
    case "keep":
      return set({ isOpen: false })
    case "save":
      return set({ isOpen: false, text: step.message.trim() })
    case "remove":
      return { held, items: others }
    case "now":
      // Pressed twice, it keeps its place among those that interrupt.
      return item.isNow
        ? set({ isOpen: false })
        : {
            held,
            items: inOrder([
              ...others,
              { ...item, isNow: true, isOpen: false },
            ]),
          }
    case "move": {
      const at = others.findIndex(({ id }) => id === step.before)
      // The one behind it may have been sent meanwhile. Then this one is the first.
      const place = step.before === null ? others.length : Math.max(0, at)
      return { held, items: inOrder(others.toSpliced(place, 0, item)) }
    }
  }
}

/** The first one may go out once no answer runs. */
export const isDue = ({ held, items }: Line<QueuedShown>): boolean => {
  const first = items[0]
  return first !== undefined && !first.isOpen && (first.isNow || held === null)
}

export const isQueueAsked = (value: unknown): value is QueueAsked => {
  if (typeof value !== "object" || value === null) return false
  const { conversation, kind, id, message, before } = value as Record<
    string,
    unknown
  >
  if (!isChatId(conversation)) return false
  if (kind === "resume") return true
  if (!isChatId(id)) return false
  switch (kind) {
    case "edit":
    case "keep":
    case "remove":
    case "now":
      return true
    case "save":
      return (
        typeof message === "string" &&
        message.trim() !== "" &&
        message.length <= LONGEST_MESSAGE
      )
    case "move":
      return before === null || isChatId(before)
    default:
      return false
  }
}
