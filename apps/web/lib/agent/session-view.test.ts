import { expect, it } from "vitest"

import {
  FIRST_VIEW,
  parseView,
  refreshed,
  rowsShown,
  sessionsQuery,
  withMore,
} from "./session-view"
import type { SessionGroup, SessionRow, SessionsShown } from "./sessions"

const row = (n: number): SessionRow => ({
  ...{ kind: "chat", id: `c${n}`, title: "", topic: "other", status: "done" },
  ...{ note: null, updatedTs: 1_000 - n, isArchived: false, from: null },
  coding: null,
})
const rows = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, n) => row(from + n))
const group = (id: string, held: SessionRow[], next: string | null = null) =>
  ({
    ...{ id, title: id, count: 99, rows: held, next },
    states: { working: 0, waiting: 0, failed: 0 },
  }) satisfies SessionGroup
const shown = (...groups: SessionGroup[]): SessionsShown => ({
  ...{ groups, archived: 0, coding: null, problem: null },
})

it("remembers the choices, and begins anew when they cannot be read", () => {
  const view = { by: "topic", kind: "coding", open: { week: false } } as const
  expect(parseView(JSON.stringify(view))).toEqual(view)
  for (const text of [null, "{", '"x"', '{"by":"size","open":{"a":1}}'])
    expect(parseView(text)).toEqual(FIRST_VIEW)
})

it("asks for what is open, and leaves the rest to the server at first", () => {
  const view = { ...FIRST_VIEW, open: { today: false, week: true } }
  expect(sessionsQuery(FIRST_VIEW, false, null).toString()).toBe("by=time")
  expect(sessionsQuery(view, true, null).get("rows")).toBe("today:0,week:10")
  expect(sessionsQuery(view, true, { today: 90 }).get("rows")).toBe("today:50")
  const more = { group: "week", cursor: "abc" }
  expect(sessionsQuery(view, false, null, more).toString()).toBe(
    "by=time&group=week&cursor=abc"
  )
})

it("keeps every group as it is once one was touched", () => {
  const all = shown(
    group("today", rows(0, 4)),
    group("yesterday", rows(4, 16)),
    group("week", []),
    group("month", rows(20, 25))
  )
  expect(rowsShown(all, { ...FIRST_VIEW, open: { month: false } })).toEqual({
    ...{ today: 10, yesterday: 20, week: 0, month: 0 },
  })
  expect(rowsShown(all, { ...FIRST_VIEW, open: { week: true } })).toMatchObject(
    { week: 10 }
  )
})

it("adds ten more rows, each once", () => {
  const before = shown(group("a", rows(0, 10), "x"), group("b", []))
  const after = withMore(before, shown(group("a", rows(9, 19), "y")))
  expect(after.groups[0]?.rows).toEqual(rows(0, 19))
  expect(after.groups[0]?.next).toBe("y")
  expect(after.groups[1]).toBe(before.groups[1])
})

it("keeps the rows beyond those that one answer brings", () => {
  const before = shown(group("a", rows(0, 70), "x"))
  const now = shown(group("a", rows(1, 51), "fresh"))
  const { groups } = refreshed(before, now)
  expect(groups[0]?.rows).toEqual(rows(1, 70))
  expect(groups[0]?.next).toBe("x")
  const few = shown(group("a", rows(0, 3)))
  expect(refreshed(before, few)).toEqual(few)
})
