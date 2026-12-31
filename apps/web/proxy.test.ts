import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { VERCEL_SIGNS } from "./lib/owner/lock"
import { makeSession, SESSION_COOKIE, SESSION_MS } from "./lib/owner/session"
import { MADE_UP_KEY } from "./lib/owner/testing"
import { proxy } from "./proxy"

const SITE = "https://ktrader.test"

const ask = (path: string, cookies: Record<string, string> = {}) =>
  proxy(
    new NextRequest(SITE + path, {
      headers: {
        cookie: Object.entries(cookies)
          .map((pair) => pair.join("="))
          .join("; "),
      },
    })
  )

const signedIn = async (): Promise<Record<string, string>> => ({
  [SESSION_COOKIE]: await makeSession(MADE_UP_KEY, Date.now() + SESSION_MS),
})

beforeEach(() => {
  for (const name of VERCEL_SIGNS) vi.stubEnv(name, "")
  vi.stubEnv("OWNER_ACCESS_KEY", MADE_UP_KEY)
  vi.stubEnv("CRON_SECRET", "")
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("the account that a page names", () => {
  it("comes with a page for whoever is signed in", async () => {
    const response = await ask("/levels", await signedIn())
    expect(response.status).toBe(200)
    expect(response.headers.get("set-cookie")).toBe(
      "ktrader-account=owner; Path=/; Max-Age=34560000; SameSite=Lax; Secure"
    )
  })

  it("comes once, and again when it names somebody else", async () => {
    const session = await signedIn()
    const same = await ask("/levels", {
      ...session,
      "ktrader-account": "owner",
    })
    expect(same.headers.get("set-cookie")).toBeNull()
    const other = await ask("/levels", {
      ...session,
      "ktrader-account": "somebody-else",
    })
    expect(other.headers.get("set-cookie")).toContain("ktrader-account=owner;")
  })

  it("is not told to a stranger, on the sign-in page or with data", async () => {
    for (const path of ["/levels", "/sign-in", "/api/bot", "/icon.svg"])
      expect((await ask(path)).headers.get("set-cookie"), path).toBeNull()
    const data = await ask("/api/bot", await signedIn())
    expect(data.headers.get("set-cookie")).toBeNull()
  })
})
