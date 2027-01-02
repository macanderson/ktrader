import { expect, it } from "vitest"

import {
  isDue,
  isQueueAsked,
  type QueuedShown,
  type QueueStep,
  stepped,
} from "./queue"
import { arrive, isAnswering, receive, type Thread, withQueue } from "./thread"

const item = (id: string, over: Partial<QueuedShown> = {}): QueuedShown => ({
  ...{ id, text: id, isNow: false, isOpen: false },
  ...over,
})
const line = (...items: QueuedShown[]) => ({ held: null, items })
const names = (items: QueuedShown[]): string =>
  items.map(({ id }) => id).join("")
const ABC = line(item("a"), item("b"), item("c"))

it("moves one in front of another or to the end, and the same step twice is one", () => {
  const moved = (step: QueueStep, from = ABC): string => {
    const once = stepped(from, step)
    expect(stepped(once, step)).toEqual(once)
    return names(once.items)
  }
  expect(moved({ kind: "move", id: "c", before: "a" })).toBe("cab")
  expect(moved({ kind: "move", id: "a", before: "c" })).toBe("bac")
  expect(moved({ kind: "move", id: "a", before: null })).toBe("bca")
  // The one behind it went out meanwhile.
  expect(moved({ kind: "move", id: "c", before: "gone" })).toBe("cab")
  expect(moved({ kind: "move", id: "gone", before: "a" })).toBe("abc")
  // One that interrupts stays the first.
  const now = line(item("a", { isNow: true }), item("b"), item("c"))
  expect(moved({ kind: "move", id: "c", before: "a" }, now)).toBe("acb")
  expect(moved({ kind: "now", id: "c" }, now)).toBe("acb")
  expect(moved({ kind: "remove", id: "b" })).toBe("ac")
})

it("lets the first one go out unless it is edited or all are held", () => {
  expect(isDue(line())).toBe(false)
  expect(isDue(ABC)).toBe(true)
  expect(isDue({ ...ABC, held: "stop" })).toBe(false)
  expect(isDue({ held: "stop", items: [item("a", { isNow: true })] })).toBe(
    true
  )
  const open = stepped(ABC, { kind: "edit", id: "a" })
  expect(isDue(open)).toBe(false)
  expect(isDue(stepped(open, { kind: "keep", id: "a" }))).toBe(true)
  expect(isDue(stepped({ ...open, held: "stop" }, { kind: "resume" }))).toBe(
    true
  )
})

it("reads only steps that it knows", () => {
  const conversation = "talk"
  for (const good of [
    { kind: "resume" },
    { kind: "now", id: "a" },
    { kind: "save", id: "a", message: "Hi" },
    { kind: "move", id: "a", before: null },
  ])
    expect(isQueueAsked({ conversation, ...good })).toBe(true)
  for (const bad of [
    null,
    { kind: "resume", conversation: "../other" },
    { kind: "now" },
    { kind: "save", id: "a", message: " " },
    { kind: "move", id: "a" },
    { kind: "send", id: "a" },
  ])
    expect(isQueueAsked(bad && { conversation, ...bad })).toBe(false)
})

it("shows a message in one place, whatever comes first", () => {
  const before: Thread = {
    ...{ id: "talk", items: [], place: { turn: 0, parts: 3 } },
    outbox: [{ id: "a", text: "A", when: "queued" }],
  }
  const queue = { rev: 2, held: null, items: [item("a"), item("b")] }
  const queued = withQueue(before, queue)
  expect(queued.outbox).toBeUndefined()
  const asked = arrive(
    queued,
    { type: "asked", id: "a", text: "A" },
    { turn: 1, parts: 1 }
  )
  expect(names(asked.queue?.items ?? [])).toBe("b")
  expect(isAnswering(asked)).toBe(true)
  // The reply to the message itself is older than what the page follows.
  expect(withQueue(asked, queue)).toBe(asked)
  expect(receive(asked, { type: "queue", ...queue, rev: 1 })).toBe(asked)
  const newer = receive(asked, { type: "queue", ...queue, rev: 3, items: [] })
  expect(newer.queue?.items).toEqual([])
})
