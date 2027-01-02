/** "Sign out everywhere" ends the owner's sessions, and a database that is down ends none of them. */
import type { Viewer } from "@ktrader/db"
import { beforeEach, expect, it, vi } from "vitest"

import type * as Sessions from "./owner-sessions"

const { sessionsFrom } = vi.hoisted(() => ({
  sessionsFrom: vi.fn<() => Promise<number>>(),
}))
vi.mock("./storage", () => ({
  withOwnRows: (_viewer: Viewer, work: () => Promise<number>) => work(),
}))
vi.mock("@ktrader/db/sign-in-links", () => ({ sessionsFrom }))

const NOW = Date.UTC(2027, 0, 2, 12)
const owner = (): Promise<Viewer> =>
  Promise.resolve({ userId: "owner", role: "owner" })

/** What is heard is kept by the process, so each test starts one anew. */
let sessions: typeof Sessions
beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers({ now: NOW })
  sessionsFrom.mockReset()
  sessions = await import("./owner-sessions")
  return () => vi.useRealTimers()
})
const stands = (sinceTs: number | undefined) =>
  sessions.ownerSessionStands(sinceTs, owner)

it("ends what began before the sign-out, and nothing that began with it or later", async () => {
  sessionsFrom.mockResolvedValue(NOW)
  expect(await stands(NOW - 1)).toBe(false)
  expect(await stands(NOW)).toBe(true)
  // Without a lock there is no cookie, and nothing to look up.
  expect(await stands(undefined)).toBe(true)
  expect(sessionsFrom).toHaveBeenCalledTimes(1)
})

it("never locks the owner out because the database fails or is silent", async () => {
  sessionsFrom.mockRejectedValue(new Error("no such table"))
  expect(await stands(1)).toBe(true)
  sessions.lookAgain()
  sessionsFrom.mockReturnValue(new Promise(() => undefined))
  const answer = stands(1)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(await answer).toBe(true)
})

it("remembers a sign-out while the database is away, and hears of a new one within seconds", async () => {
  sessionsFrom.mockResolvedValue(NOW - 60_000)
  expect(await stands(NOW - 90_000)).toBe(false)
  sessionsFrom.mockRejectedValue(new Error("gone"))
  vi.setSystemTime(NOW + 10_000)
  expect(await stands(NOW - 90_000)).toBe(false)
  expect(await stands(NOW - 30_000)).toBe(true)
  sessionsFrom.mockResolvedValue(NOW)
  vi.setSystemTime(NOW + 20_000)
  expect(await stands(NOW - 30_000)).toBe(false)
})
