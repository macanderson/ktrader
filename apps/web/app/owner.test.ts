import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { NO_KEY, SIGNED_OUT } from "../lib/owner/lock"
import { makeSession, SESSION_COOKIE, SESSION_MS } from "../lib/owner/session"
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
  vi.stubEnv("OWNER_ACCESS_KEY", "")
  vi.stubEnv("VERCEL", "")
  vi.stubEnv("CRON_SECRET", "")
  cookies.mockReset().mockRejectedValue(new Error("No cookie is read here."))
  headers.mockReset().mockRejectedValue(new Error("No header is read here."))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("no lock, on a developer's machine", () => {
  it("takes everybody for the owner, without reading a cookie or a header", async () => {
    const owner = await startedWith({})
    expect(owner.lockState()).toBe("open")
    expect(await owner.ownerRefusal()).toBeNull()
    expect(await owner.requireOwner()).toBeNull()
    expect(await owner.requireOwnerOrJob()).toBeNull()
    await expect(owner.requireOwnerPage()).resolves.toBeUndefined()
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
    await expect(owner.requireOwnerPage()).resolves.toBeUndefined()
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
    await expect(owner.requireOwnerPage()).rejects.toThrow(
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

  it("opens what a monitor may ask, and nothing else", async () => {
    const owner = await startedWith(settings)
    carry(null, `Bearer ${MADE_UP_JOB_SECRET}`)
    expect(await owner.requireOwnerOrJob()).toBeNull()
    expect((await owner.requireOwner())?.status).toBe(401)
    await expect(owner.requireOwnerPage()).rejects.toThrow("redirect")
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
      expect((await owner.requireOwnerOrJob())?.status).toBe(401)
    }
    vi.stubEnv("CRON_SECRET", "")
    carry(null, "Bearer ")
    expect((await owner.requireOwnerOrJob())?.status).toBe(401)
    carry(null, "Bearer undefined")
    expect((await owner.requireOwnerOrJob())?.status).toBe(401)
  })
})

describe.each<[string, Record<string, string>]>([
  ["on Vercel without a key", { VERCEL: "1" }],
  ["on Vercel with an empty key", { VERCEL: "1", OWNER_ACCESS_KEY: "  " }],
  ["with a key that is too short", { OWNER_ACCESS_KEY: "k".repeat(31) }],
  [
    "on Vercel with a key that is too short",
    { VERCEL: "1", OWNER_ACCESS_KEY: "short" },
  ],
])("locked for everybody: %s", (_, settings) => {
  it("refuses whoever asks, with the setting to add", async () => {
    const owner = await startedWith(settings)
    expect(owner.lockState()).toBe("no_key")
    expect(await owner.ownerRefusal()).toEqual(NO_KEY)
    const response = await owner.requireOwner()
    expect(response?.status).toBe(401)
    const answer = (await response?.json()) as { reason: string; error: string }
    expect(answer.reason).toBe("locked")
    expect(answer.error).toContain("OWNER_ACCESS_KEY")
    expect(answer.error).toContain("deploy again")
    await expect(owner.requireOwnerPage()).rejects.toThrow(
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
      expect(await owner.ownerRefusal()).toEqual(NO_KEY)
    }
  })
})

describe("where the app runs", () => {
  it("is settled when the server starts, and a key still locks it later", async () => {
    const owner = await startedWith({})
    vi.stubEnv("VERCEL", "1")
    expect(owner.lockState()).toBe("open")
    vi.stubEnv("OWNER_ACCESS_KEY", MADE_UP_KEY)
    expect(owner.lockState()).toBe("locked")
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
})
