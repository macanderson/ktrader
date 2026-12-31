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
