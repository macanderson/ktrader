import type * as Db from "@ktrader/db"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { noKey, SIGNED_OUT, VERCEL_SIGNS } from "../lib/owner/lock"
import {
  makeMemberSession,
  makeSession,
  SESSION_COOKIE,
  SESSION_MS,
} from "../lib/owner/session"
import {
  MADE_UP_JOB_SECRET,
  MADE_UP_KEY,
  OTHER_MADE_UP_KEY,
} from "../lib/owner/testing"

const { cookies, headers } = vi.hoisted(() => ({
  cookies:
    vi.fn<
      () => Promise<{ get(name: string): { value: string } | undefined }>
    >(),
  headers: vi.fn<() => Promise<Headers>>(),
}))
vi.mock("next/headers", () => ({ cookies, headers }))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect to ${to}`)
  },
}))

const NOW = Date.UTC(2026, 11, 28, 12)

/** The request at hand carries this session cookie, and this Authorization header. */
function carry(session: string | null, authorization: string | null = null) {
  cookies.mockResolvedValue({
    get: (name) =>
      name === SESSION_COOKIE && session !== null
        ? { value: session }
        : undefined,
  })
  headers.mockResolvedValue(
    new Headers(authorization === null ? {} : { authorization })
  )
}

/** The module as a server loads it that was started with these settings. */
async function startedWith(settings: Record<string, string>) {
  vi.resetModules()
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value)
  return import("./owner")
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  // Whatever the shell has set: no key, no sign of Vercel, no switch, and not a production build.
  vi.stubEnv("OWNER_ACCESS_KEY", "")
  for (const name of VERCEL_SIGNS) vi.stubEnv(name, "")
  vi.stubEnv("OWNER_LOCK", "")
  vi.stubEnv("NODE_ENV", "test")
  vi.stubEnv("CRON_SECRET", "")
  cookies.mockReset().mockRejectedValue(new Error("No cookie is read here."))
  headers.mockReset().mockRejectedValue(new Error("No header is read here."))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe.each<[string, Record<string, string>]>([
  ["not built for production, as next dev and these tests", {}],
  [
    "a production build with OWNER_LOCK=off",
    { NODE_ENV: "production", OWNER_LOCK: "off" },
  ],
])("no lock: %s", (_, settings) => {
  it("takes everybody for the owner, without reading a cookie or a header", async () => {
    const owner = await startedWith(settings)
    expect(owner.lockState()).toBe("open")
    expect(await owner.ownerRefusal()).toBeNull()
    expect(await owner.requireOwner()).toBeNull()
    expect(await owner.requireOwnerOrJob()).toBeNull()
    await expect(owner.requireUserPage()).resolves.toMatchObject({
      userId: "owner",
      role: "owner",
    })
    expect(cookies).not.toHaveBeenCalled()
    expect(headers).not.toHaveBeenCalled()
  })
})

describe("locked with a key", () => {
  const settings = { OWNER_ACCESS_KEY: MADE_UP_KEY }

  it("takes the request with a session of this key for the owner's", async () => {
    const owner = await startedWith(settings)
    carry(await makeSession(MADE_UP_KEY, NOW + SESSION_MS))
    expect(owner.lockState()).toBe("locked")
    expect(await owner.ownerRefusal()).toBeNull()
    expect(await owner.requireOwner()).toBeNull()
    expect(await owner.requireOwnerOrJob()).toBeNull()
    await expect(owner.requireUserPage()).resolves.toMatchObject({
      userId: "owner",
      role: "owner",
    })
  })

  it.each([
    ["no session", () => Promise.resolve(null)],
    ["a session that ran out", () => makeSession(MADE_UP_KEY, NOW)],
    [
      "the session of another key",
      () => makeSession(OTHER_MADE_UP_KEY, NOW + SESSION_MS),
    ],
    ["the key itself as the cookie", () => Promise.resolve(MADE_UP_KEY)],
    ["garbage", () => Promise.resolve("v1.garbage.0000")],
  ])("refuses %s with 401 and what to do", async (_, session) => {
    const owner = await startedWith(settings)
    carry(await session())
    expect(await owner.ownerRefusal()).toEqual(SIGNED_OUT)
    const response = await owner.requireOwner()
    expect(response?.status).toBe(401)
    expect(response?.headers.get("cache-control")).toBe("no-store")
    expect(await response?.json()).toEqual({
      reason: "signed_out",
      error:
        "You are signed out. Sign in again, then repeat what you were doing.",
    })
    await expect(owner.requireUserPage()).rejects.toThrow(
      "redirect to /sign-in"
    )
  })

  it("goes by the clock: a session ends the moment its time is up", async () => {
    const owner = await startedWith(settings)
    carry(await makeSession(MADE_UP_KEY, NOW + 1_000))
    expect(await owner.ownerRefusal()).toBeNull()
    vi.setSystemTime(NOW + 1_000)
    expect(await owner.ownerRefusal()).toEqual(SIGNED_OUT)
  })

  it("signs everybody out when the key is changed, without a restart", async () => {
    const owner = await startedWith(settings)
    carry(await makeSession(MADE_UP_KEY, NOW + SESSION_MS))
    expect(await owner.ownerRefusal()).toBeNull()
    vi.stubEnv("OWNER_ACCESS_KEY", OTHER_MADE_UP_KEY)
    expect(await owner.ownerRefusal()).toEqual(SIGNED_OUT)
  })

  it("never puts the key into what it answers", async () => {
    const owner = await startedWith(settings)
    carry(null)
    const response = await owner.requireOwner()
    expect(await response?.text()).not.toContain(MADE_UP_KEY)
  })
})

describe("the secret of the scheduled jobs", () => {
  const settings = {
    OWNER_ACCESS_KEY: MADE_UP_KEY,
    CRON_SECRET: MADE_UP_JOB_SECRET,
  }

  const expectShut = async (owner: Awaited<ReturnType<typeof startedWith>>) => {
    expect((await owner.requireOwnerOrJob())?.status).toBe(401)
    expect(await owner.requireSession({ monitors: true })).toMatchObject({
      status: 401,
    })
  }

  it("opens what a monitor may ask, and nothing else", async () => {
    const owner = await startedWith(settings)
    carry(null, `Bearer ${MADE_UP_JOB_SECRET}`)
    expect(await owner.requireOwnerOrJob()).toBeNull()
    expect(await owner.requireSession({ monitors: true })).toEqual({
      who: "owner",
    })
    for (const doors of [{}, { widgets: true }, { programs: "mcp" }] as const)
      expect(await owner.requireSession(doors)).toMatchObject({ status: 401 })
    expect((await owner.requireOwner())?.status).toBe(401)
    await expect(owner.requireUserPage()).rejects.toThrow("redirect")
  })

  it("is refused when it is wrong, missing or not set", async () => {
    const owner = await startedWith(settings)
    for (const authorization of [
      null,
      "Bearer wrong",
      MADE_UP_JOB_SECRET,
      "Bearer ",
    ]) {
      carry(null, authorization)
      await expectShut(owner)
    }
    vi.stubEnv("CRON_SECRET", "")
    carry(null, "Bearer ")
    await expectShut(owner)
    carry(null, "Bearer undefined")
    await expectShut(owner)
  })
})

const PRODUCTION = { NODE_ENV: "production" }

describe.each<[string, Record<string, string>, boolean]>([
  ["a production build without a key", PRODUCTION, false],
  [
    "a production build with an empty key",
    { ...PRODUCTION, OWNER_ACCESS_KEY: "  " },
    false,
  ],
  [
    "a production build with another value of OWNER_LOCK",
    { ...PRODUCTION, OWNER_LOCK: "on" },
    false,
  ],
  ["with a key that is too short", { OWNER_ACCESS_KEY: "k".repeat(31) }, false],
  [
    "a production build with a key that is too short and OWNER_LOCK=off",
    { ...PRODUCTION, OWNER_ACCESS_KEY: "k".repeat(31), OWNER_LOCK: "off" },
    false,
  ],
  ["on Vercel without a key", { ...PRODUCTION, VERCEL: "1" }, true],
  [
    "on Vercel where only the region shows",
    { ...PRODUCTION, VERCEL_REGION: "iad1" },
    true,
  ],
  [
    "with a sign of Vercel and not built for production",
    { VERCEL_ENV: "preview" },
    true,
  ],
  [
    "on Vercel with OWNER_LOCK=off",
    { ...PRODUCTION, VERCEL: "1", OWNER_LOCK: "off" },
    true,
  ],
  [
    "on Vercel with a key that is too short",
    { ...PRODUCTION, VERCEL: "1", OWNER_ACCESS_KEY: "short" },
    true,
  ],
])("locked for everybody: %s", (_, settings, onVercel) => {
  it("refuses whoever asks, with the setting to add", async () => {
    const owner = await startedWith(settings)
    expect(owner.lockState()).toBe("no_key")
    expect(await owner.ownerRefusal()).toEqual(noKey(onVercel))
    const response = await owner.requireOwner()
    expect(response?.status).toBe(401)
    const answer = (await response?.json()) as { reason: string; error: string }
    expect(answer.reason).toBe("locked")
    expect(answer.error).toContain("OWNER_ACCESS_KEY")
    expect(answer.error).toContain(
      onVercel ? "on Vercel, then deploy again" : "then restart the server"
    )
    expect(answer.error).not.toContain("OWNER_LOCK")
    await expect(owner.requireUserPage()).rejects.toThrow(
      "redirect to /sign-in"
    )
    // No cookie can be right, so none is looked at.
    expect(cookies).not.toHaveBeenCalled()
  })

  it("is not opened by a session, whatever key signed it", async () => {
    const owner = await startedWith(settings)
    for (const key of [
      MADE_UP_KEY,
      settings.OWNER_ACCESS_KEY?.trim() || "undefined",
      "null",
    ]) {
      carry(await makeSession(key, NOW + SESSION_MS))
      expect(await owner.ownerRefusal()).toEqual(noKey(onVercel))
    }
  })

  it("is not opened by the jobs' secret either, but for the recorder's health", async () => {
    const owner = await startedWith({
      ...settings,
      CRON_SECRET: MADE_UP_JOB_SECRET,
    })
    carry(null, `Bearer ${MADE_UP_JOB_SECRET}`)
    expect((await owner.requireOwner())?.status).toBe(401)
    expect(await owner.requireOwnerOrJob()).toBeNull()
    expect(await owner.requireSession({ monitors: true })).toEqual({
      who: "owner",
    })
  })
})

describe("how and where the app runs", () => {
  it("is settled when the server starts, and a key still locks it later", async () => {
    const owner = await startedWith({})
    vi.stubEnv("VERCEL", "1")
    vi.stubEnv("NODE_ENV", "production")
    expect(owner.lockState()).toBe("open")
    vi.stubEnv("OWNER_ACCESS_KEY", MADE_UP_KEY)
    expect(owner.lockState()).toBe("locked")
  })

  it("stays shut on a production build when the key is taken away or the switch is set later", async () => {
    const owner = await startedWith({
      ...PRODUCTION,
      OWNER_ACCESS_KEY: MADE_UP_KEY,
    })
    expect(owner.lockState()).toBe("locked")
    vi.stubEnv("OWNER_ACCESS_KEY", "")
    expect(owner.lockState()).toBe("no_key")
    vi.stubEnv("OWNER_LOCK", "off")
    expect(owner.lockState()).toBe("no_key")
  })

  it("stays shut on Vercel when the key is taken away", async () => {
    const owner = await startedWith({
      VERCEL: "1",
      OWNER_ACCESS_KEY: MADE_UP_KEY,
    })
    expect(owner.lockState()).toBe("locked")
    vi.stubEnv("OWNER_ACCESS_KEY", "")
    expect(owner.lockState()).toBe("no_key")
  })

  it("locks with a key on a production build, whatever OWNER_LOCK says", async () => {
    const owner = await startedWith({
      ...PRODUCTION,
      OWNER_ACCESS_KEY: MADE_UP_KEY,
      OWNER_LOCK: "off",
    })
    expect(owner.lockState()).toBe("locked")
    carry(null)
    expect((await owner.requireOwner())?.status).toBe(401)
  })
})

describe("what an account includes", () => {
  it("is asked with the feature that a page names", async () => {
    const owner = await startedWith({})
    expect(await owner.requireViewerPage("journal")).toMatchObject({
      userId: "owner",
    })
    expect(await owner.requireViewerPage("real_money")).not.toBeNull()
    expect(await owner.requireViewerPage("system")).not.toBeNull()
  })

  it("leaves out what the account does not have, and tells that from a stranger", async () => {
    vi.doMock("@ktrader/db", async (original) => ({
      ...(await original<typeof Db>()),
      getViewer: () =>
        Promise.resolve({
          userId: "someone",
          role: "member",
          accountId: "someones",
        }),
    }))
    const owner = await startedWith({})
    for (const feature of ["live", "journal", "real_money", "system"] as const)
      expect(await owner.requireViewerPage(feature), feature).toBeNull()
    expect(await owner.requireViewerPage("signed_in")).toMatchObject({
      userId: "someone",
    })
    vi.doUnmock("@ktrader/db")
  })

  it("is not looked at for a stranger, who goes to the sign-in page", async () => {
    const owner = await startedWith({ OWNER_ACCESS_KEY: MADE_UP_KEY })
    carry(null)
    await expect(owner.requireViewerPage("live")).rejects.toThrow(
      "redirect to /sign-in"
    )
  })
})

describe("a member who is signed in", () => {
  const WHO = { accountId: "tenant-a", userId: "user-a" }
  const MEMBER = { ...WHO, role: "member" } as const
  const lookUp = vi.fn<() => Promise<typeof MEMBER | null>>()
  const started = async (settings: Record<string, string> = {}) => {
    vi.doMock("../server/storage", () => ({ memberNow: lookUp }))
    const owner = await startedWith({
      OWNER_ACCESS_KEY: MADE_UP_KEY,
      CRON_SECRET: MADE_UP_JOB_SECRET,
      ...settings,
    })
    carry(await makeMemberSession(MADE_UP_KEY, WHO, NOW + SESSION_MS))
    return owner
  }
  beforeEach(() => {
    lookUp.mockReset().mockResolvedValue(MEMBER)
  })
  afterEach(() => {
    vi.doUnmock("../server/storage")
  })

  it("works for the tenant of the session", async () => {
    const owner = await started()
    expect(await owner.requireUser()).toEqual(MEMBER)
    expect(await owner.requireUserPage()).toEqual(MEMBER)
    expect(await owner.isSignedIn()).toBe(true)
    expect(await owner.requireViewerPage("signed_in")).toEqual(MEMBER)
    expect(await owner.requireViewerPage("system")).toBeNull()
  })

  it("is not the owner: 403 wherever only the owner may be", async () => {
    const owner = await started()
    expect((await owner.requireOwner())?.status).toBe(403)
    expect((await owner.requireOwnerOrJob())?.status).toBe(403)
    // Their own session counts first, also beside the secret of the jobs: `route` then asks for `system`.
    carry(
      await makeMemberSession(MADE_UP_KEY, WHO, NOW + SESSION_MS),
      `Bearer ${MADE_UP_JOB_SECRET}`
    )
    expect(await owner.requireSession({ monitors: true })).toEqual({
      ...{ who: "member", ...WHO },
      sinceTs: NOW,
    })
    expect(await owner.ownerRefusal()).toMatchObject({ reason: "not_allowed" })
    expect(lookUp).not.toHaveBeenCalled()
  })

  it("is signed out once they have no account any more", async () => {
    const owner = await started()
    lookUp.mockResolvedValue(null)
    const answer = await owner.requireUser()
    expect(answer).toBeInstanceOf(Response)
    expect((answer as Response).status).toBe(401)
    await expect(owner.requireUserPage()).rejects.toThrow("/sign-in")
    expect(await owner.isSignedIn()).toBe(false)
  })

  it("is let in nowhere while the database cannot say who they are", async () => {
    const quiet = vi.spyOn(console, "error").mockReturnValue()
    const owner = await started()
    lookUp.mockRejectedValue(new Error("no answer"))
    const answer = await owner.requireUser()
    expect((answer as Response).status).toBe(503)
    expect(quiet).toHaveBeenCalled()
    // And the sign-in page shows its form, so the owner gets in with the access key in this browser too.
    expect(await owner.isSignedIn()).toBe(false)
    quiet.mockRestore()
  })

  it("is looked up by the backend, not by a frontend", async () => {
    const owner = await started({ BACKEND_URL: "https://backend.test" })
    expect(await owner.requireSessionPage()).toEqual({
      ...{ who: "member", ...WHO },
      sinceTs: NOW,
    })
    const backend = vi.spyOn(globalThis, "fetch")
    backend.mockResolvedValue(new Response("{}"))
    expect(await owner.isSignedIn()).toBe(true)
    backend.mockResolvedValue(new Response("{}", { status: 401 }))
    expect(await owner.isSignedIn()).toBe(false)
    expect(lookUp).not.toHaveBeenCalled()
    backend.mockRestore()
  })

  it("does not keep the owner from the access key at a frontend whose backend cannot say who they are", async () => {
    const quiet = vi.spyOn(console, "error").mockReturnValue()
    const owner = await started({ BACKEND_URL: "https://backend.test" })
    const backend = vi.spyOn(globalThis, "fetch")
    for (const down of [
      () => Promise.reject(new TypeError("fetch failed")),
      () => Promise.resolve(new Response("{}", { status: 503 })),
    ]) {
      backend.mockImplementation(down)
      carry(await makeMemberSession(MADE_UP_KEY, WHO, NOW + SESSION_MS))
      expect(await owner.isSignedIn()).toBe(false)
      carry(await makeSession(MADE_UP_KEY, NOW + SESSION_MS))
      expect(await owner.isSignedIn()).toBe(true)
    }
    backend.mockRestore()
    quiet.mockRestore()
  })
})
