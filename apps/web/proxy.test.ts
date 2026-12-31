import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { VERCEL_SIGNS } from "./lib/owner/lock"
import { makeSession, SESSION_COOKIE, SESSION_MS } from "./lib/owner/session"
import { MADE_UP_KEY } from "./lib/owner/testing"
import { config, proxy } from "./proxy"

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

describe("a frontend", () => {
  const BACKEND = "https://backend.test"
  const get = (path: string, headers: Record<string, string> = {}) =>
    proxy(new NextRequest(SITE + path, { headers }))
  const program = { authorization: "Bearer only-the-backend-knows-it" }
  const passes = (response: Response): boolean =>
    response.headers.get("x-middleware-next") === "1"

  beforeEach(() => {
    vi.stubEnv("BACKEND_URL", BACKEND)
  })

  it("has no scheduled jobs, whoever asks", async () => {
    vi.stubEnv("CRON_SECRET", "a-secret-that-was-copied-by-mistake")
    const asked: Record<string, string>[] = [
      {},
      { authorization: "Bearer a-secret-that-was-copied-by-mistake" },
    ]
    for (const headers of asked) {
      const response = await get("/api/cron/minute", headers)
      expect(response.status).toBe(404)
      expect(response.headers.get("cache-control")).toBe("no-store")
      expect(await response.json()).toMatchObject({ reason: "no_jobs" })
    }
  })

  it("lets the backend look at the token of a program or a monitor", async () => {
    for (const path of ["/api/capabilities", "/api/mcp", "/api/jobs/health"]) {
      expect(passes(await get(path, program)), path).toBe(true)
      expect((await get(path)).status, path).toBe(401)
    }
    // Nowhere else does a token get anybody past the lock.
    expect((await get("/api/bot", program)).status).toBe(401)
    expect((await get("/bot", program)).status).toBe(307)
  })

  it("is shut without a key, for programs too", async () => {
    // Too short to be used, which is the same as none.
    vi.stubEnv("OWNER_ACCESS_KEY", "too-short-to-be-a-key")
    for (const path of ["/api/capabilities", "/api/jobs/health", "/api/bot"])
      expect((await get(path, program)).status, path).toBe(401)
  })

  it("opens for the owner's session as a single deployment does", async () => {
    expect(passes(await ask("/bot", await signedIn()))).toBe(true)
    expect(passes(await ask("/api/bot", await signedIn()))).toBe(true)
  })

  it("says so when its backend is itself", async () => {
    vi.stubEnv("BACKEND_URL", SITE)
    const response = await get("/api/bot", { host: "ktrader.test" })
    expect(response.status).toBe(500)
    expect(await response.text()).toContain("BACKEND_URL")
  })
})

it("without a backend still asks for the token itself", async () => {
  const response = await proxy(
    new NextRequest(`${SITE}/api/capabilities`, {
      headers: { authorization: "Bearer nobody-knows-it" },
    })
  )
  expect(response.status).toBe(401)
})

describe("the account that a page names", () => {
  it("comes with a page for whoever is signed in", async () => {
    const response = await ask("/levels", await signedIn())
    expect(response.status).toBe(200)
    expect(response.headers.get("set-cookie")).toBe(
      "ktrader-account=owner; Path=/; Max-Age=2592000; SameSite=Lax; Secure"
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

describe("the host name for MCP", () => {
  /** Made up. It opens nothing. */
  const TOKEN = "a-made-up-token-for-programs-0123456789"
  const HOST = "mcp.ktrader.test"
  const post = (
    host: string,
    path: string,
    headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }
  ) =>
    proxy(
      new NextRequest(`https://${host}${path}`, {
        method: "POST",
        headers: { host, ...headers },
      })
    )
  const REWRITE = "x-middleware-rewrite"

  beforeEach(() => {
    vi.stubEnv("AGENT_ACCESS_TOKEN", TOKEN)
    vi.stubEnv("KTRADER_MCP_HOST", HOST)
  })

  it("reaches MCP at its first page, at /mcp and at /api/mcp", async () => {
    for (const path of ["/", "/mcp", "/api/mcp"]) {
      const response = await post(HOST, path)
      expect(response.status, path).toBe(200)
      expect(response.headers.get(REWRITE), path).toBe(
        `https://${HOST}/api/mcp`
      )
    }
  })

  it("asks for the token there like anywhere else", async () => {
    for (const path of ["/", "/mcp", "/api/mcp"]) {
      const response = await post(HOST, path, {})
      expect(response.status, path).toBe(401)
      expect(response.headers.get(REWRITE), path).toBeNull()
    }
  })

  it("has nothing else, not even the sign-in page or a public file", async () => {
    for (const path of ["/sign-in", "/api/session", "/api/bot", "/icon.svg"])
      expect((await post(HOST, path)).status, path).toBe(404)
  })

  it("is the only one with MCP, and changes nothing else on other hosts", async () => {
    expect((await post("ktrader.test", "/api/mcp")).status).toBe(404)
    expect((await post("ktrader.test", "/api/capabilities")).status).toBe(200)
    expect((await ask("/levels", await signedIn())).status).toBe(200)
  })

  it("is any host while none is set", async () => {
    vi.stubEnv("KTRADER_MCP_HOST", undefined)
    const response = await post("ktrader.test", "/api/mcp")
    expect(response.status).toBe(200)
    expect(response.headers.get(REWRITE)).toBeNull()
  })

  it("lets the proxy see Next's own files on hosts for MCP only", () => {
    const seen = (url: string) =>
      unstable_doesMiddlewareMatch({ config, nextConfig: {}, url })
    expect(seen(`https://${HOST}/_next/static/chunk.js`)).toBe(true)
    expect(seen("https://ktrader.test/_next/static/chunk.js")).toBe(false)
    expect(seen("https://ktrader.test/api/bot")).toBe(true)
  })
})
