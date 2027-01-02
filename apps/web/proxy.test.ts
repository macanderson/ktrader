import { readdirSync } from "node:fs"
import path from "node:path"

import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { routeClassOf } from "./lib/owner/gate"
import { VERCEL_SIGNS } from "./lib/owner/lock"
import {
  makeMemberSession,
  makeSession,
  SESSION_COOKIE,
  SESSION_MS,
} from "./lib/owner/session"
import { MADE_UP_KEY } from "./lib/owner/testing"
import { config, proxy } from "./proxy"
import {
  FORWARD_ADDRESS_HEADER,
  FORWARD_SECRET_HEADER,
} from "./server/forwarded"

const SITE = "https://ktrader.test"

/** Every page and every address under /api that the app has, with a made-up word for each part in brackets. */
const ADDRESSES = readdirSync(path.join(import.meta.dirname, "app"), {
  recursive: true,
  encoding: "utf8",
}).flatMap((file) =>
  /(?:^|\/)(?:page\.tsx|route\.ts)$/.test(file)
    ? [
        `/${path.dirname(file)}`
          .replace(/\/\([^)]+\)/g, "")
          .replace(/\/\.$/, "/")
          .replace(/\[\.{0,3}(\w+)\]/g, "$1") || "/",
      ]
    : []
)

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

  /**
   * The proof that no page and no data opens this way. What does get through goes to the
   * backend, which looks at the token itself: `api/owner-check.test.ts` holds each of
   * these routes to that.
   */
  it("opens nothing else to whoever shows an authorization header, on any address there is", async () => {
    expect(ADDRESSES.length).toBeGreaterThan(50)
    expect(ADDRESSES).toEqual(
      expect.arrayContaining(["/", "/bot", "/api/bot", "/api/pages/name"])
    )
    for (const mcpHost of [undefined, "mcp.ktrader.test"]) {
      vi.stubEnv("KTRADER_MCP_HOST", mcpHost)
      for (const authorization of ["Bearer x", "Basic eDp4", ""])
        for (const method of ["GET", "HEAD", "POST", "DELETE"])
          for (const address of ADDRESSES)
            for (const asked of [address, `${address}/`, `${address}%2f..`]) {
              const response = await proxy(
                new NextRequest(SITE + asked, {
                  method,
                  headers: { host: "ktrader.test", authorization },
                })
              )
              const kind = routeClassOf(new URL(SITE + asked).pathname)
              const mayPass =
                ([
                  "program",
                  "health",
                  "session",
                  "sign_in",
                  "sign_in_link",
                ].includes(kind) ||
                  // The widgets only read.
                  (kind === "widget" && ["GET", "HEAD"].includes(method))) &&
                !(mcpHost !== undefined && asked === "/api/mcp")
              expect(passes(response), `${method} ${asked}`).toBe(mayPass)
              expect(response.headers.get("x-middleware-rewrite")).toBeNull()
              // Nor does it name an account to a stranger.
              expect(response.headers.get("set-cookie")).toBeNull()
            }
    }
  })

  describe("with a host for MCP", () => {
    const HOST = "mcp.ktrader.test"
    const at = (
      host: string,
      path: string,
      headers: Record<string, string> = {}
    ) =>
      proxy(
        new NextRequest(`https://${host}${path}`, {
          method: "POST",
          headers: { host, ...headers },
        })
      )
    const REWRITE = "x-middleware-rewrite"

    beforeEach(() => {
      vi.stubEnv("KTRADER_MCP_HOST", HOST)
    })

    it("sends a token there on to MCP, which `next.config.ts` passes to the backend", async () => {
      for (const path of ["/", "/mcp", "/api/mcp"]) {
        const response = await at(HOST, path, program)
        expect(response.headers.get(REWRITE), path).toBe(
          `https://${HOST}/api/mcp`
        )
        const stranger = await at(HOST, path)
        expect(stranger.status, path).toBe(401)
        expect(stranger.headers.get(REWRITE), path).toBeNull()
      }
    })

    it("serves nothing else there, and no MCP anywhere else", async () => {
      for (const path of [
        "/bot",
        "/api/bot",
        "/api/capabilities",
        "/api/cron/minute",
      ])
        expect((await at(HOST, path, program)).status, path).toBe(404)
      expect((await at("ktrader.test", "/api/mcp", program)).status).toBe(404)
      expect(
        passes(await at("ktrader.test", "/api/capabilities", program))
      ).toBe(true)
    })
  })

  describe("tells the backend whose request it passes on", () => {
    const SECRET = "a-made-up-secret-that-both-sides-know"
    const told = (response: Response, name: string): string | null =>
      response.headers.get(`x-middleware-request-${name}`)
    const visitor = {
      "x-real-ip": "192.0.2.7",
      [FORWARD_ADDRESS_HEADER]: "198.51.100.1",
      [FORWARD_SECRET_HEADER]: "guessed",
    }

    it("as Vercel says it, whatever the visitor claims", async () => {
      vi.stubEnv("VERCEL", "1")
      vi.stubEnv("KTRADER_FORWARD_SECRET", SECRET)
      const response = await get("/api/session", visitor)
      expect(passes(response)).toBe(true)
      expect(told(response, FORWARD_ADDRESS_HEADER)).toBe("192.0.2.7")
      expect(told(response, FORWARD_SECRET_HEADER)).toBe(SECRET)
    })

    it("and nothing where nobody can vouch for the address, or without the secret", async () => {
      vi.stubEnv("KTRADER_FORWARD_SECRET", SECRET)
      const elsewhere = await get("/api/session", visitor)
      vi.stubEnv("VERCEL", "1")
      vi.stubEnv("KTRADER_FORWARD_SECRET", "")
      const withoutSecret = await get("/api/session", visitor)
      for (const response of [elsewhere, withoutSecret]) {
        expect(passes(response)).toBe(true)
        expect(told(response, FORWARD_ADDRESS_HEADER)).toBeNull()
        expect(told(response, FORWARD_SECRET_HEADER)).toBeNull()
      }
    })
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

it("lets the widgets' token through to the summary of the bots, and nowhere else", async () => {
  const token = "a-made-up-token-for-widgets-0123456789"
  vi.stubEnv("KTRADER_WIDGET_TOKEN", token)
  const get = (path: string, shown: string) =>
    proxy(
      new NextRequest(SITE + path, {
        headers: { authorization: `Bearer ${shown}` },
      })
    )
  expect((await get("/api/bots/summary", token)).status).toBe(200)
  expect((await get("/api/bots/summary", `${token}0`)).status).toBe(401)
  for (const path of ["/api/bots", "/api/capabilities", "/api/bot/commands"])
    expect((await get(path, token)).status, path).toBe(401)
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

  it("is opened by the token made for it, which opens nothing else", async () => {
    const own = "a-made-up-token-for-mcp-0123456789012"
    vi.stubEnv("KTRADER_MCP_TOKEN", own)
    const headers = { authorization: `Bearer ${own}` }
    for (const path of ["/", "/mcp", "/api/mcp"])
      expect((await post(HOST, path, headers)).status, path).toBe(200)
    for (const path of ["/api/capabilities", "/api/capabilities/bot_start"])
      expect((await post("ktrader.test", path, headers)).status).toBe(401)
    vi.stubEnv("KTRADER_MCP_TOKEN", "short")
    const short = { authorization: "Bearer short" }
    expect((await post(HOST, "/mcp", short)).status).toBe(401)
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

describe("a member who is signed in", () => {
  const member = async () => ({
    [SESSION_COOKIE]: await makeMemberSession(
      MADE_UP_KEY,
      { accountId: "tenant-a", userId: "user-a" },
      Date.now() + SESSION_MS
    ),
  })

  it("gets pages, and a browser that keeps their settings apart from the owner's", async () => {
    const response = await ask("/", {
      ...(await member()),
      "ktrader-account": "owner",
    })
    expect(response.headers.get("x-middleware-next")).toBe("1")
    expect(response.headers.get("set-cookie")).toContain(
      "ktrader-account=user-a;"
    )
  })

  it("is not sent on from the sign-in page, which looks whether they still have an account", async () => {
    const response = await ask("/sign-in", await member())
    expect(response.headers.get("x-middleware-next")).toBe("1")
  })
})
