import { expect, it } from "vitest"

import type { SessionRow, SessionsAsked, Topic } from "../../lib/agent/sessions"

import { groupsOf, timeGroupOf } from "./session-groups"

const HOUR = 3_600_000
/** 1 January 2027, 1 in the morning in New York: in UTC it is 6 o'clock. */
const NOW = Date.UTC(2027, 0, 1, 6)

let ids = 0
const row = (
  updatedTs: number,
  more: Partial<SessionRow> = {}
): SessionRow => ({
  kind: "chat",
  id: `c${String((ids += 1)).padStart(3, "0")}`,
  title: "A session",
  topic: "other",
  status: "done",
  note: null,
  updatedTs,
  isArchived: false,
  from: null,
  coding: null,
  ...more,
})
const asked = (more: Partial<SessionsAsked> = {}): SessionsAsked => ({
  kind: "all",
  by: "time",
  archived: false,
  rows: {},
  limit: 10,
  ...more,
})
const named = (groups: ReturnType<typeof groupsOf>["groups"]) =>
  groups.map(({ id, count, rows }) => `${id} ${rows.length}/${count}`)

it("cuts the days at midnight in New York, not in UTC", () => {
  const group = (ts: number, now = NOW) => timeGroupOf(ts, now).title
  // 31 December, 23:59 in New York, is 1 January in UTC.
  expect(group(Date.UTC(2027, 0, 1, 4, 59))).toBe("Yesterday")
  expect(group(Date.UTC(2027, 0, 1, 5))).toBe("Today")
  expect(group(Date.UTC(2026, 11, 31, 5))).toBe("Yesterday")
  expect(group(Date.UTC(2026, 11, 31, 4, 59))).toBe("Previous 7 days")
  expect(group(Date.UTC(2026, 11, 25, 5))).toBe("Previous 7 days")
  expect(group(Date.UTC(2026, 11, 25, 4, 59))).toBe("Previous 30 days")
  expect(group(Date.UTC(2026, 11, 2, 5))).toBe("Previous 30 days")
  expect(timeGroupOf(Date.UTC(2026, 11, 2, 4, 59), NOW)).toEqual({
    id: "m-2026-12",
    title: "December 2026",
  })
  // 30 November in New York, already December in UTC.
  expect(group(Date.UTC(2026, 11, 1, 4))).toBe("November 2026")
  // The clocks went back on 1 November 2026, so that day had 25 hours.
  const after = Date.UTC(2026, 10, 2, 12)
  expect(group(Date.UTC(2026, 10, 1, 4), after)).toBe("Yesterday")
  expect(group(Date.UTC(2026, 10, 1, 3, 59), after)).toBe("Previous 7 days")
  // And forward on 14 March 2027, which had 23.
  const spring = Date.UTC(2027, 2, 15, 12)
  expect(group(Date.UTC(2027, 2, 14, 5), spring)).toBe("Yesterday")
  expect(group(Date.UTC(2027, 2, 14, 4, 59), spring)).toBe("Previous 7 days")
})

it("opens groups until ten rows are full, and leaves the rest closed", () => {
  const rows = [
    ...Array.from({ length: 4 }, () => row(NOW)),
    ...Array.from({ length: 9 }, () => row(NOW - 24 * HOUR)),
    ...Array.from({ length: 30 }, () => row(NOW - 72 * HOUR)),
  ]
  const { groups } = groupsOf(rows, asked(), NOW)
  expect(named(groups)).toEqual(["today 4/4", "yesterday 6/9", "week 0/30"])
  expect(groups[1]?.next).not.toBeNull()
  // What the owner opened or closed counts, and one group never brings all of its rows.
  const chosen = groupsOf(
    rows,
    asked({ rows: { today: 0, yesterday: 0, week: 500 } }),
    NOW
  ).groups
  expect(named(chosen)).toEqual(["today 0/4", "yesterday 0/9", "week 30/30"])
  expect(
    named(
      groupsOf(
        Array.from({ length: 80 }, () => row(NOW)),
        asked({ rows: { today: 500 } }),
        NOW
      ).groups
    )
  ).toEqual(["today 50/80"])
})

it("brings ten more rows of one group, each once, also those of the same moment", () => {
  const rows = Array.from({ length: 23 }, (_, n) => row(NOW - (n > 4 ? 1 : 0)))
  const seen: string[] = []
  let cursor: string | undefined
  const pages: number[] = []
  do {
    const [group] = groupsOf(
      rows,
      asked({ group: "today", cursor }),
      NOW
    ).groups
    pages.push(group?.rows.length ?? 0)
    seen.push(...(group?.rows.map(({ id }) => id) ?? []))
    cursor = group?.next ?? undefined
  } while (cursor)
  expect(pages).toEqual([10, 10, 3])
  expect(new Set(seen).size).toBe(23)
})

it("puts what waits for the owner first, and says what a closed group hides", () => {
  const rows = [
    row(NOW - 72 * HOUR, { status: "waiting" }),
    row(NOW, { status: "failed" }),
    row(NOW, { status: "working" }),
    row(NOW),
  ]
  const { groups } = groupsOf(rows, asked({ rows: { today: 0 } }), NOW)
  expect(named(groups)).toEqual(["waiting 1/1", "today 0/3"])
  expect(groups[1]?.states).toEqual({ working: 1, waiting: 0, failed: 1 })
})

it("groups by topic, in a fixed order", () => {
  const of = (topic: Topic) => row(NOW, { topic })
  const rows = [of("other"), of("app"), of("research"), of("app")]
  const { groups } = groupsOf(rows, asked({ by: "topic" }), NOW)
  expect(groups.map(({ title, count }) => [title, count])).toEqual([
    ["Research", 1],
    ["App and code", 2],
    ["Other", 1],
  ])
})

it("hides archived sessions unless they are asked for, and counts them", () => {
  const rows = [
    row(NOW),
    row(NOW, { isArchived: true }),
    row(NOW, { isArchived: true, kind: "coding" }),
  ]
  expect(groupsOf(rows, asked(), NOW)).toMatchObject({
    archived: 2,
    groups: [{ id: "today", count: 1 }],
  })
  const shown = groupsOf(rows, asked({ archived: true }), NOW)
  expect(named(shown.groups)).toEqual(["today 1/1", "archived 2/2"])
  expect(groupsOf(rows, asked({ kind: "coding" }), NOW)).toMatchObject({
    archived: 1,
    groups: [],
  })
})
