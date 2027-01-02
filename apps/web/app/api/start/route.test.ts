import type { Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { makeSession, SESSION_COOKIE } from "../../../lib/owner/session"
import { MADE_UP_KEY } from "../../../lib/owner/testing"

import { GET } from "./route"
import type { StartAnswer } from "./start"

const { getViewer, cookies } = vi.hoisted(() => ({
  getViewer: vi.fn<typeof Db.getViewer>(),
  cookies:
    vi.fn<
      () => Promise<{ get(name: string): { value: string } | undefined }>
    >(),
}))
vi.mock("next/headers", () => ({
  cookies,
  headers: () => Promise.resolve(new Headers()),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
}))

const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = {
  userId: "someone",
  role: "member",
  accountId: "someones",
}
const offline = vi.fn(() => Promise.reject(new Error("No network.")))

beforeEach(() => {
  offline.mockClear()
  vi.stubGlobal("fetch", offline)
  vi.stubEnv("BLOB_STORE_ID", undefined)
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", undefined)
  getViewer.mockReset().mockResolvedValue(owner)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("GET /api/start", () => {
  it("answers when nothing can be reached, and says what is missing", async () => {
    const response = await GET()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const answer = (await response.json()) as StartAnswer
    expect(answer.closes).toBeUndefined()
    const missing = answer.sources.filter(({ error }) => error !== null)
    expect(missing.map(({ id }) => id)).toEqual(
      expect.arrayContaining([
        "bitstamp-history",
        "kraken-history",
        "index-history",
        "learned",
      ])
    )
    // The calendar has dates of its own, and nothing was learned yet.
    expect(answer.events?.length).toBeGreaterThan(0)
    expect(answer.learned).toEqual({})
  })

  it("answers a browser with the owner's session, and nobody without", async () => {
    vi.stubEnv("OWNER_ACCESS_KEY", MADE_UP_KEY)
    cookies.mockResolvedValue({ get: () => undefined })
    expect((await GET()).status).toBe(401)
    expect(offline).not.toHaveBeenCalled()
    const value = await makeSession(MADE_UP_KEY, Date.now() + 60_000)
    cookies.mockResolvedValue({
      get: (name) => (name === SESSION_COOKIE ? { value } : undefined),
    })
    expect((await GET()).status).toBe(200)
  })

  it("turns away whoever may not see live prices", async () => {
    getViewer.mockResolvedValue(member)
    expect((await GET()).status).toBe(403)
    expect(offline).not.toHaveBeenCalled()
  })
})
