/**
 * The sessions of the agent's drawer, kept by a browser test in place of the server. What a page
 * gets is put together by the same code as on the server.
 */
import type { CodingEntry } from "@ktrader/agent/sessions"
import type { Page } from "@playwright/test"

import type { Transcript } from "../lib/agent/conversation"
import type {
  CodingShown,
  SessionChange,
  SessionRow,
  SessionsShown,
} from "../lib/agent/sessions"
import { groupsOf } from "../server/agent/session-groups"
import { sessionsAsked } from "../server/agent/session-requests"

export interface FakeSessions {
  rows: SessionRow[]
  chats: Record<string, Omit<Transcript, "id">>
  entries: CodingEntry[]
  /** What the page asked to change, in order. */
  changes: SessionChange[]
  /** The queries of the list. */
  asked: string[]
  /** The list does not come, and why. */
  problem: string | null
  isOffline: boolean
}

/** Ten entries a page, so that a short session has earlier ones. */
const ENTRIES = 10

export async function fakeSessions(
  page: Page,
  given: Partial<FakeSessions> = {}
): Promise<FakeSessions> {
  const fake: FakeSessions = {
    ...{ rows: [], chats: {}, entries: [], changes: [], asked: [] },
    ...{ problem: null, isOffline: false },
    ...given,
  }
  const list = (query: URLSearchParams): SessionsShown => {
    const coding = fake.rows.flatMap((row) => row.coding ?? [])
    return {
      ...groupsOf(fake.rows, sessionsAsked(query), Date.now()),
      coding: {
        count: coding.length,
        costUsd: coding.reduce((sum, { costUsd }) => sum + costUsd, 0),
        isCostReported: coding.every((one) => one.isCostReported),
      },
      problem: fake.problem,
    }
  }
  const change = (asked: SessionChange): string => {
    fake.changes.push(asked)
    const row = fake.rows.find(({ id }) => id === asked.id)
    switch (asked.do) {
      case "archive":
        if (row) row.isArchived = asked.archived
        return asked.archived ? "Archived." : "Back in the list."
      case "topic":
        if (row) row.topic = asked.topic
        return "Moved."
      case "delete":
        fake.rows = fake.rows.filter((one) => one !== row)
        return "Deleted."
      case "branch": {
        const from = { id: asked.id, title: row?.title ?? "", isThere: true }
        const chat = fake.chats[asked.id]
        const { after } = asked
        const end = chat?.turns.findIndex(
          ({ id }) => "turn" in after && id === after.turn
        )
        fake.chats[asked.to] = {
          ...{ before: chat?.before ?? [], earlier: 0, from, isWorking: false },
          turns: chat?.turns.slice(0, (end ?? 0) + 1) ?? [],
        }
        return "Branched."
      }
      case "send":
        fake.entries.push({ ts: Date.now(), kind: "asked", text: asked.text })
        if (row) {
          row.status = "working"
          row.note = null
        }
        return "Sent."
      case "stop":
        if (row) row.status = "stopped"
        return "Stopped."
      case "keep":
        return "Kept."
    }
  }
  await page.route("**/api/agent/sessions**", async (route) => {
    const { pathname, searchParams } = new URL(route.request().url())
    const id = pathname.split("/agent/sessions/")[1]
    if (id === undefined) {
      if (route.request().method() === "POST")
        return route.fulfill({
          json: change(route.request().postDataJSON() as SessionChange),
        })
      fake.asked.push(decodeURIComponent(searchParams.toString()))
      return route.fulfill({ json: list(searchParams) })
    }
    const row = fake.rows.find((one) => one.id === id)
    if (searchParams.get("kind") !== "coding")
      return route.fulfill({ json: { id, ...fake.chats[id], row } })
    const before = Number(searchParams.get("before") ?? fake.entries.length)
    const after = searchParams.get("after")
    const from = after === null ? Math.max(before - ENTRIES, 0) : Number(after)
    return route.fulfill({
      json: {
        row: row as SessionRow,
        branch: "stella/a-branch-with-a-rather-long-name-4f9214b7",
        entries: fake.entries.slice(from, after === null ? before : undefined),
        next: fake.entries.length,
        from,
      } satisfies CodingShown,
    })
  })
  return fake
}
