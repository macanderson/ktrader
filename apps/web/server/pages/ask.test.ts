import { EVERY_CONTRACT } from "@ktrader/kalshi/contract-choice"
import type { Viewer } from "@ktrader/db"
import type * as Db from "@ktrader/db"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { makeSession, SESSION_COOKIE, SESSION_MS } from "@/lib/owner/session"
import { MADE_UP_KEY } from "@/lib/owner/testing"
import { loggedLines } from "@/server/testing"

import { pageReading } from "./ask"
import { pack } from "./plain"

const { cookies, getViewer, getDocuments, getDb, redirect } = vi.hoisted(
  () => ({
    cookies:
      vi.fn<
        () => Promise<{ get(name: string): { value: string } | undefined }>
      >(),
    getViewer: vi.fn<typeof Db.getViewer>(),
    getDocuments: vi.fn<typeof Db.getDocuments>(),
    getDb: vi.fn<typeof Db.getDb>(),
    redirect: vi.fn<(to: string) => never>(),
  })
)
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/navigation", () => ({ redirect }))
vi.mock("next/headers", () => ({
  cookies,
  headers: () => Promise.resolve(new Headers()),
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
  getDocuments,
  getDb,
}))

const owner: Viewer = { userId: "owner", role: "owner" }
const send = vi.fn<typeof fetch>()
let jar: Record<string, string>

beforeEach(async () => {
  vi.stubEnv("OWNER_ACCESS_KEY", MADE_UP_KEY)
  vi.stubGlobal("fetch", send)
  jar = {
    [SESSION_COOKIE]: await makeSession(MADE_UP_KEY, Date.now() + SESSION_MS),
    "ktrader-sample": "bot-running",
    "something-else": "private",
  }
  cookies.mockReset().mockResolvedValue({
    get: (name) => {
      const value = jar[name]
      return value === undefined ? undefined : { value }
    },
  })
  send.mockReset()
  getDocuments.mockReset()
  getDb.mockReset().mockResolvedValue(null)
  getViewer.mockReset().mockResolvedValue(owner)
  redirect.mockReset().mockImplementation((to) => {
    throw new Error(`went to ${to}`)
  })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("reads by itself in a single deployment", async () => {
  const read = await pageReading("account", null)
  expect(read).toMatchObject({ ok: true })
  expect(getViewer).toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

describe("on a frontend", () => {
  beforeEach(() => {
    vi.stubEnv("BACKEND_URL", "https://backend.test")
  })

  it("asks the backend with the session and nothing else of the visitor's", async () => {
    const told = { sample: null, read: { worst: -Infinity } }
    send.mockResolvedValue(new Response(pack({ told })))
    const asked = { show: "all", before: null, choice: EVERY_CONTRACT } as const
    expect(await pageReading("journal", asked)).toEqual({
      ok: true,
      value: told,
    })
    const [url, init] = send.mock.calls[0] ?? []
    expect(String(url)).toBe(
      `https://backend.test/api/pages/journal?asked=${new URLSearchParams({ a: pack(asked) }).toString().slice(2)}`
    )
    expect(init).toMatchObject({ cache: "no-store", redirect: "error" })
    expect(init?.headers).toEqual({
      Cookie: `${SESSION_COOKIE}=${jar[SESSION_COOKIE]}; ktrader-sample=bot-running`,
    })
    for (const own of [getViewer, getDocuments, getDb])
      expect(own).not.toHaveBeenCalled()
  })

  it("sends a stranger to the sign-in page and asks nobody", async () => {
    jar = {}
    await expect(pageReading("account", null)).rejects.toThrow("/sign-in")
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    [
      "is down",
      () => Promise.reject(new TypeError("fetch failed")),
      "fetch failed",
    ],
    [
      "has another key",
      () => Promise.resolve(new Response("{}", { status: 401 })),
      "OWNER_ACCESS_KEY",
    ],
    [
      "is older",
      () => Promise.resolve(new Response("{}", { status: 404 })),
      "404",
    ],
    [
      "breaks",
      () => Promise.resolve(new Response("oops", { status: 500 })),
      "500",
    ],
    [
      "is something else",
      () => Promise.resolve(new Response("<html>")),
      "JSON",
    ],
  ])(
    "says that there is no answer when the backend %s",
    async (_, answer, why) => {
      const lines = loggedLines()
      send.mockImplementation(answer)
      expect(await pageReading("account", null)).toEqual({ ok: false })
      const said = JSON.stringify(lines())
      expect(said).toContain(why)
      expect(said).not.toContain(jar[SESSION_COOKIE])
    }
  )
})
