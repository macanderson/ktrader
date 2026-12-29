import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Lock } from "../../../lib/owner/lock"
import {
  SESSION_COOKIE,
  SESSION_MS,
  verifySession,
} from "../../../lib/owner/session"
import { MADE_UP_KEY, OTHER_MADE_UP_KEY } from "../../../lib/owner/testing"
import { MOST_BYTES, openRoute } from "../../../server/http"
import { memoryLimiter } from "../../../server/limits"

import {
  createSignIn,
  signOut as signOutWith,
  WRONG_KEY_WAIT_MS,
  WRONG_KEYS_A_MINUTE,
} from "./session"

vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({
  cookies: () => Promise.reject(new Error("No cookie is read here.")),
  headers: () => Promise.reject(new Error("No header is read here.")),
}))

const NOW = Date.UTC(2026, 11, 28, 12)
const SITE = "https://ktrader.test"
const LOCKED: Lock = { state: "locked", key: MADE_UP_KEY }

const wait = vi.fn<(ms: number) => Promise<void>>()

const attempts = () =>
  memoryLimiter({
    most: WRONG_KEYS_A_MINUTE,
    withinMs: 60_000,
    now: () => clock,
  })

/** The address as the route file makes it, with a count of its own. */
const signInWith = (lock: Lock) =>
  openRoute(
    createSignIn({
      lock: () => lock,
      now: () => NOW,
      wait,
      attempts: attempts(),
    })
  )

const signOut = openRoute(signOutWith)

/** The clock of the count. */
let clock = NOW

const post = (
  body: unknown,
  headers: Record<string, string> = {},
  site = SITE
): Request =>
  new Request(`${site}/api/session`, {
    method: "POST",
    headers: { "sec-fetch-site": "same-origin", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })

/** The value of the session cookie that an answer sets. Null when it sets none. */
const sessionOf = (response: Response): string | null => {
  const cookie = response.headers.get("set-cookie")
  if (cookie === null) return null
  expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true)
  return cookie.slice(SESSION_COOKIE.length + 1).split(";")[0] ?? null
}

beforeEach(() => {
  clock = NOW
  vi.stubEnv("VERCEL", "1")
  wait.mockReset().mockResolvedValue()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("signing in", () => {
  it("trades the right key for a session of thirty days", async () => {
    const response = await signInWith(LOCKED)(post({ key: MADE_UP_KEY }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("set-cookie")).toMatch(
      /^ktrader-owner=v1\.\d+\.[0-9a-f]{64}; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure$/
    )
    const session = sessionOf(response)
    expect(session).toBe(
      `v1.${NOW + SESSION_MS}.${session?.split(".")[2] ?? ""}`
    )
    expect(await verifySession(MADE_UP_KEY, session, NOW)).toBe(true)
    expect(
      await verifySession(MADE_UP_KEY, session, NOW + SESSION_MS - 1)
    ).toBe(true)
    expect(await verifySession(MADE_UP_KEY, session, NOW + SESSION_MS)).toBe(
      false
    )
    expect(await verifySession(OTHER_MADE_UP_KEY, session, NOW)).toBe(false)
    expect(wait).not.toHaveBeenCalled()
  })

  it("takes the key with the space or line end that came with pasting it", async () => {
    const response = await signInWith(LOCKED)(
      post({ key: ` ${MADE_UP_KEY}\n` })
    )
    expect(response.status).toBe(200)
  })

  it("never sends the key back, in the answer or in the cookie", async () => {
    const response = await signInWith(LOCKED)(post({ key: MADE_UP_KEY }))
    expect(response.headers.get("set-cookie")).not.toContain(MADE_UP_KEY)
    expect(await response.text()).not.toContain(MADE_UP_KEY)
  })

  it("leaves Secure off the cookie only on a developer's own machine over plain http", async () => {
    const local = await signInWith(LOCKED)(
      post({ key: MADE_UP_KEY }, {}, "http://localhost:3476")
    )
    expect(local.headers.get("set-cookie")).toMatch(/SameSite=Lax$/)
    const proxied = await signInWith(LOCKED)(
      post(
        { key: MADE_UP_KEY },
        { "x-forwarded-proto": "https", "x-forwarded-host": "ktrader.test" },
        "http://localhost:3000"
      )
    )
    expect(proxied.headers.get("set-cookie")).toMatch(/; Secure$/)
  })

  const WRONG: [string, unknown][] = [
    ["another key", { key: OTHER_MADE_UP_KEY }],
    ["a key that is one character short", { key: MADE_UP_KEY.slice(0, -1) }],
    ["a key that is one character long", { key: `${MADE_UP_KEY}0` }],
    ["the key in other letters", { key: MADE_UP_KEY.toUpperCase() }],
    ["an empty key", { key: "" }],
    ["a very long key", { key: "k".repeat(10_000) }],
    ["no key", {}],
    ["a key that is no text", { key: 12345 }],
    ["a key in a list", { key: [MADE_UP_KEY] }],
    ["a list", [MADE_UP_KEY]],
    ["nothing", null],
    ["what is no JSON", "key=" + MADE_UP_KEY],
    ["an empty body", ""],
  ]

  it.each(WRONG)(
    "refuses %s after the same wait and with the same words",
    async (_, body) => {
      const response = await signInWith(LOCKED)(post(body))
      expect(response.status).toBe(401)
      expect(response.headers.get("set-cookie")).toBeNull()
      expect(response.headers.get("cache-control")).toBe("no-store")
      // One answer for every wrong key: nothing about its length or how close it was.
      expect(await response.json()).toEqual({
        reason: "wrong_key",
        error:
          "That is not the access key. Check it for a missing or extra character, then try again.",
      })
      expect(wait).toHaveBeenCalledExactlyOnceWith(WRONG_KEY_WAIT_MS)
    }
  )

  it("does not answer a wrong key before the wait is over", async () => {
    let finish: () => void = () => undefined
    wait.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve
      })
    )
    let answered = false
    const answer = signInWith(LOCKED)(post({ key: "wrong" })).then(
      (response) => {
        answered = true
        return response
      }
    )
    // Checking the key takes as long as the machine needs. Then the answer gets time to come too early.
    await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce(), 10_000)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(answered).toBe(false)
    finish()
    expect((await answer).status).toBe(401)
    expect(WRONG_KEY_WAIT_MS).toBeGreaterThanOrEqual(250)
  })

  it.each([
    [{ "sec-fetch-site": "cross-site" }],
    [{ "sec-fetch-site": "same-site" }],
    [
      {
        "sec-fetch-site": "",
        origin: "https://elsewhere.test",
        host: "ktrader.test",
      },
    ],
  ])("refuses the right key from another site: %j", async (headers) => {
    const response = await signInWith(LOCKED)(
      post({ key: MADE_UP_KEY }, headers)
    )
    expect(response.status).toBe(403)
    expect(response.headers.get("set-cookie")).toBeNull()
    expect(await response.json()).toMatchObject({ reason: "other_site" })
  })

  it("answers the eleventh wrong key within a minute from one address with 429", async () => {
    const signIn = signInWith(LOCKED)
    const from = (address: string, key: string) =>
      signIn(post({ key }, { "x-real-ip": address }))
    for (let tries = 1; tries <= 10; tries++)
      expect((await from("192.0.2.7", "wrong")).status, `${tries}`).toBe(401)
    const eleventh = await from("192.0.2.7", "wrong")
    expect(eleventh.status).toBe(429)
    expect(eleventh.headers.get("retry-after")).toBe("60")
    expect(await eleventh.json()).toMatchObject({ reason: "too_many" })
    // It is not even compared, so the right key has to wait too.
    expect((await from("192.0.2.7", MADE_UP_KEY)).status).toBe(429)
    // Nobody else is held up.
    expect((await from("192.0.2.8", MADE_UP_KEY)).status).toBe(200)
    clock += 60_000
    expect((await from("192.0.2.7", MADE_UP_KEY)).status).toBe(200)
  })

  it("counts wrong keys that arrive at the same moment", async () => {
    const signIn = signInWith(LOCKED)
    const answers = await Promise.all(
      Array.from({ length: 30 }, () => signIn(post({ key: "wrong" })))
    )
    expect(answers.filter(({ status }) => status === 401)).toHaveLength(10)
    expect(answers.filter(({ status }) => status === 429)).toHaveLength(20)
  })

  it("does not count the right key", async () => {
    const signIn = signInWith(LOCKED)
    for (let tries = 0; tries < 15; tries++)
      expect((await signIn(post({ key: MADE_UP_KEY }))).status).toBe(200)
  })

  it("refuses more than the server takes, without comparing it", async () => {
    const response = await signInWith(LOCKED)(
      post({ key: "k".repeat(MOST_BYTES) })
    )
    expect(response.status).toBe(413)
    expect(wait).not.toHaveBeenCalled()
  })

  it("signs in from a terminal too, which has the key or has nothing", async () => {
    const request = new Request(`${SITE}/api/session`, {
      method: "POST",
      body: JSON.stringify({ key: MADE_UP_KEY }),
    })
    expect((await signInWith(LOCKED)(request)).status).toBe(200)
  })

  it("has nothing to sign in to where there is no lock", async () => {
    const response = await signInWith({ state: "open" })(
      post({ key: MADE_UP_KEY })
    )
    expect(response.status).toBe(409)
    expect(response.headers.get("set-cookie")).toBeNull()
    expect(await response.json()).toMatchObject({ reason: "not_locked" })
  })

  it("lets nobody in where no key is set, whatever is typed", async () => {
    for (const key of [MADE_UP_KEY, "", "undefined", "null"]) {
      const response = await signInWith({ state: "no_key", onVercel: true })(
        post({ key })
      )
      expect(response.status).toBe(401)
      expect(response.headers.get("set-cookie")).toBeNull()
      const answer = (await response.json()) as {
        reason: string
        error: string
      }
      expect(answer.reason).toBe("locked")
      expect(answer.error).toContain("OWNER_ACCESS_KEY")
    }
  })
})

describe("signing out", () => {
  const request = (headers: Record<string, string> = {}, site = SITE) =>
    new Request(`${site}/api/session/sign-out`, { method: "POST", headers })

  it("ends both cookies and shows the sign-in page", async () => {
    const response = await signOut(request({ "sec-fetch-site": "same-origin" }))
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe("/sign-in")
    expect(response.headers.get("cache-control")).toBe("no-store")
    // Without the second one the sign-in page clears the settings of whoever was here.
    expect(response.headers.getSetCookie()).toEqual([
      "ktrader-owner=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure",
      "ktrader-account=; Path=/; Max-Age=0; SameSite=Lax; Secure",
    ])
  })

  it("ends the cookies the way they were set on a developer's own machine", async () => {
    const response = await signOut(request({}, "http://localhost:3476"))
    expect(response.headers.getSetCookie()).toEqual([
      "ktrader-owner=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
      "ktrader-account=; Path=/; Max-Age=0; SameSite=Lax",
    ])
  })

  it("does not let another site sign the owner out", async () => {
    const response = await signOut(request({ "sec-fetch-site": "cross-site" }))
    expect(response.status).toBe(403)
    expect(response.headers.get("set-cookie")).toBeNull()
  })
})
