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
      expect(await pageReading("account", null)).toEqual({
        ok: false,
        why: "silent",
      })
      expect(send).toHaveBeenCalledTimes(1)
      const said = JSON.stringify(lines())
      expect(said).toContain(why)
      expect(said).not.toContain(jar[SESSION_COOKIE])
    }
  )

  it("sends somebody to sign in again when the backend takes their session no more", async () => {
    const lines = loggedLines()
    send.mockResolvedValue(new Response("{}", { status: 401 }))
    // The mark lets them through to the form. Without it the proxy, which sees a good cookie, sends them back.
    await expect(pageReading("account", null)).rejects.toThrow(
      "went to /sign-in?ended=1"
    )
    expect(send).toHaveBeenCalledTimes(1)
    const said = JSON.stringify(lines())
    expect(said).toContain("OWNER_ACCESS_KEY")
    expect(said).not.toContain(jar[SESSION_COOKIE])
  })

  /** What the machine of the backend that is still on an older version says: `app/api/pages/[name]/route.ts`. */
  const older = () =>
    new Response(JSON.stringify({ reason: "bad_request" }), { status: 404 })

  it("asks again when the machine that answers is on an older version than the other", async () => {
    const lines = loggedLines()
    const told = { ok: true, value: "the results" }
    // The load balancer takes turns, and another request can come in between.
    send
      .mockResolvedValueOnce(older())
      .mockResolvedValueOnce(older())
      .mockResolvedValueOnce(new Response(pack({ told })))
    expect(await pageReading("labResults", { isUnusedWhole: false })).toEqual({
      ok: true,
      value: told,
    })
    expect(new Set(send.mock.calls.map(([url]) => String(url))).size).toBe(1)
    // Without a signal Next.js would hand out the first 404 again.
    for (const [, init] of send.mock.calls)
      expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(lines()).toHaveLength(1)
    expect(JSON.stringify(lines())).toContain("runs an older version")
  })

  it("says that the backend is older when no machine has the page yet", async () => {
    const lines = loggedLines()
    send.mockImplementation(() => Promise.resolve(older()))
    expect(await pageReading("labResults", { isUnusedWhole: false })).toEqual({
      ok: false,
      why: "older",
    })
    expect(send).toHaveBeenCalledTimes(4)
    expect(JSON.stringify(lines())).toContain("404")
  })
})
