import { expect, it, vi } from "vitest"

import type { Heard } from "../poll"

import { createSessionStore } from "./session-store"
import type { SessionGroup, SessionsShown } from "./sessions"

const group = (id: string, rows: number, next: string | null = null) =>
  ({
    ...{ id, title: id, count: 30, next },
    states: { working: 0, waiting: 0, failed: 0 },
    rows: Array.from({ length: rows }, (_, n) => ({
      ...{ kind: "chat" as const, id: `${id}${n}${next}`, title: "" },
      ...{ topic: "other" as const, status: "done" as const, note: null },
      ...{ updatedTs: n, isArchived: false, from: null, coding: null },
    })),
  }) satisfies SessionGroup
const list = (...groups: SessionGroup[]): Heard<SessionsShown> => ({
  ok: true,
  value: { groups, archived: 0, coding: null, problem: null },
})
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

function bench(first: Heard<SessionsShown>) {
  const kept = new Map<string, string>()
  const asked: string[] = []
  const read = vi.fn((query: URLSearchParams) => {
    asked.push(decodeURIComponent(query.toString()))
    return Promise.resolve(first)
  })
  const page = { isSeen: true }
  const store = createSessionStore({
    read,
    storage: () => ({
      getItem: (name) => kept.get(name) ?? null,
      setItem: (name, value) => void kept.set(name, value),
    }),
    seen: { isSeen: () => page.isSeen, onSeen: () => () => undefined },
  })
  return { store, read, asked, kept, page }
}

it("reads the list while somebody looks, and not after the drawer closed", async () => {
  const { store, asked, page } = bench(list(group("today", 2)))
  const stop = store.start(60_000)
  await settled()
  expect(store.get().shown?.groups).toHaveLength(1)
  page.isSeen = false
  store.again()
  page.isSeen = true
  stop()
  store.again()
  await settled()
  expect(asked).toEqual(["by=time"])
})

it("adds the next rows, and no answer from before takes them away", async () => {
  const { store, read, asked } = bench(list(group("today", 20, "c2")))
  read.mockResolvedValueOnce(list(group("today", 10, "c1")))
  store.start(60_000)
  await settled()
  // The list is asked for again, and that answer comes late.
  let late = (_: Heard<SessionsShown>): void => undefined
  read.mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
  store.again()
  read.mockResolvedValueOnce(list(group("today", 10, "c2")))
  await store.more("today")
  const held = () => store.get().shown?.groups[0]?.rows.length
  expect(held()).toBe(20)
  const seen: (number | undefined)[] = []
  store.subscribe(() => seen.push(held()))
  late(list(group("today", 10, "c1")))
  await settled()
  expect(asked.at(-1)).toBe("by=time&rows=today:20")
  expect(seen).toEqual([20])
})

it("drops the next rows when something else was chosen meanwhile", async () => {
  const { store, read } = bench(list(group("today", 10, "c1")))
  store.start(60_000)
  await settled()
  let late = (_: Heard<SessionsShown>): void => undefined
  read.mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
  const more = store.more("today")
  store.choose({ kind: "chat" })
  await settled()
  late(list(group("today", 10, "c2")))
  await more
  expect(store.get().shown?.groups[0]?.rows).toHaveLength(10)
  expect(store.get().loading).toBeNull()
})

it("closes a group at once and remembers it, and says why more rows did not come", async () => {
  const { store, read, asked, kept } = bench(
    list(group("today", 10, "c1"), group("week", 0))
  )
  store.start(60_000)
  await settled()
  store.toggle("week")
  await settled()
  expect(asked.at(-1)).toBe("by=time&rows=week:10,today:10")
  store.toggle("today")
  expect(store.get().shown?.groups[0]?.rows).toEqual([])
  expect([...kept.values()].join()).toContain('"today":false')
  await settled()
  read.mockResolvedValueOnce({ ok: false, refusal: "offline" })
  await store.more("today")
  expect(store.get()).toMatchObject({
    loading: null,
    problem: expect.stringContaining("did not answer") as string,
  })
  // Another grouping begins anew.
  store.choose({ by: "topic" })
  expect(store.get().isChanging).toBe(true)
  await settled()
  expect(asked.at(-1)).toBe("by=topic&rows=week:10,today:0")
  expect(store.get().isChanging).toBe(false)
})
