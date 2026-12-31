import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { VERCEL_SIGNS } from "../../../lib/owner/lock"
import { SESSION_COOKIE } from "../../../lib/owner/session"
import { MADE_UP_KEY, OTHER_MADE_UP_KEY } from "../../../lib/owner/testing"

import { WRONG_KEY_WAIT_MS } from "./session"

const { cookies } = vi.hoisted(() => ({
  cookies:
    vi.fn<
      () => Promise<{ get(name: string): { value: string } | undefined }>
    >(),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({
  cookies,
  headers: () => Promise.resolve(new Headers()),
}))

const SITE = "https://ktrader.test"

const post = (body: unknown): Request =>
  new Request(`${SITE}/api/session`, {
    method: "POST",
    headers: { "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  })

/** The request at hand carries this session cookie. */
const carry = (session: string | null) =>
  cookies.mockResolvedValue({
    get: (name) =>
      name === SESSION_COOKIE && session !== null
        ? { value: session }
        : undefined,
  })

/** The value of the session cookie that an answer sets. */
const sessionOf = (response: Response): string | null =>
  response.headers
    .get("set-cookie")
    ?.slice(SESSION_COOKIE.length + 1)
    .split(";")[0] ?? null

beforeEach(() => {
  // Each test loads the routes as a server does that was started with its settings.
  vi.resetModules()
  for (const name of VERCEL_SIGNS) vi.stubEnv(name, "")
  vi.stubEnv("OWNER_LOCK", "")
  vi.stubEnv("NODE_ENV", "test")
  vi.stubEnv("OWNER_ACCESS_KEY", MADE_UP_KEY)
  // Wrong keys are counted in the store. A shell can name the live one, and no test may reach it.
  vi.stubEnv("BLOB_STORE_ID", undefined)
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", undefined)
  cookies.mockReset()
  carry(null)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("/api/session", () => {
  it("signs in with this deployment's key, and the session then stands", async () => {
    const { GET, POST } = await import("./route")
    expect((await GET()).status).toBe(401)
    const response = await POST(post({ key: MADE_UP_KEY }))
    expect(response.status).toBe(200)
    expect(response.headers.get("set-cookie")).toContain("HttpOnly")
    carry(sessionOf(response))
    const stands = await GET()
    expect(stands.status).toBe(200)
    expect(stands.headers.get("cache-control")).toBe("no-store")
    expect(await stands.json()).toEqual({ lock: "locked" })
  })

  it("refuses a wrong key with 401, after a real wait", async () => {
    const { POST } = await import("./route")
    const before = Date.now()
    const response = await POST(post({ key: OTHER_MADE_UP_KEY }))
    expect(response.status).toBe(401)
    expect(response.headers.get("set-cookie")).toBeNull()
    expect(await response.json()).toMatchObject({ reason: "wrong_key" })
    expect(Date.now() - before).toBeGreaterThanOrEqual(WRONG_KEY_WAIT_MS - 10)
  })

  it("does not take a session of the old key once the key was changed", async () => {
    const { GET, POST } = await import("./route")
    carry(sessionOf(await POST(post({ key: MADE_UP_KEY }))))
    expect((await GET()).status).toBe(200)
    vi.stubEnv("OWNER_ACCESS_KEY", OTHER_MADE_UP_KEY)
    expect((await GET()).status).toBe(401)
  })

  it("says that there is no lock where there is none", async () => {
    vi.stubEnv("OWNER_ACCESS_KEY", "")
    const { GET, POST } = await import("./route")
    expect(await (await GET()).json()).toEqual({ lock: "open" })
    expect((await POST(post({ key: MADE_UP_KEY }))).status).toBe(409)
  })

  it("lets nobody sign in on Vercel without a key", async () => {
    vi.stubEnv("OWNER_ACCESS_KEY", "")
    vi.stubEnv("VERCEL", "1")
    const { GET, POST } = await import("./route")
    expect((await GET()).status).toBe(401)
    const response = await POST(post({ key: MADE_UP_KEY }))
    expect(response.status).toBe(401)
    expect(response.headers.get("set-cookie")).toBeNull()
    const answer = (await response.json()) as { reason: string; error: string }
    expect(answer.reason).toBe("locked")
    expect(answer.error).toContain("on Vercel, then deploy again")
  })

  it("is shut on a production build with no key, no sign of Vercel and no OWNER_LOCK", async () => {
    vi.stubEnv("OWNER_ACCESS_KEY", "")
    vi.stubEnv("NODE_ENV", "production")
    const { GET, POST } = await import("./route")
    const stands = await GET()
    expect(stands.status).toBe(401)
    expect(await stands.json()).toEqual({
      reason: "locked",
      error:
        "ktrader is locked and nobody can sign in, because it has no access key. Set OWNER_ACCESS_KEY to a secret of at least 32 characters in the server's environment, then restart the server.",
    })
    const response = await POST(post({ key: MADE_UP_KEY }))
    expect(response.status).toBe(401)
    expect(response.headers.get("set-cookie")).toBeNull()
    expect(await response.json()).toMatchObject({ reason: "locked" })
  })

  it("is open on a production build that was started with OWNER_LOCK=off, and not on Vercel", async () => {
    vi.stubEnv("OWNER_ACCESS_KEY", "")
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("OWNER_LOCK", "off")
    const open = await import("./route")
    expect(await (await open.GET()).json()).toEqual({ lock: "open" })
    vi.resetModules()
    vi.stubEnv("VERCEL_ENV", "production")
    const onVercel = await import("./route")
    expect((await onVercel.GET()).status).toBe(401)
  })

  it("is locked by a key on a production build, whatever OWNER_LOCK says", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("OWNER_LOCK", "off")
    const { GET, POST } = await import("./route")
    expect(await (await GET()).json()).toMatchObject({ reason: "signed_out" })
    expect((await POST(post({ key: MADE_UP_KEY }))).status).toBe(200)
  })
})

describe("/api/session/sign-out", () => {
  it("ends the session and shows the sign-in page", async () => {
    const { POST } = await import("./sign-out/route")
    const response = await POST(
      new Request(`${SITE}/api/session/sign-out`, {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin" },
      })
    )
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe("/sign-in")
    expect(sessionOf(response)).toBe("")
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0")
  })
})
