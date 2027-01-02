import {
  getRewrittenUrl,
  unstable_getResponseFromNextConfig,
} from "next/experimental/testing/server"
import { afterEach, describe, expect, it, vi } from "vitest"

import nextConfig from "./next.config"
import { REPORT_PATH } from "./server/headers"

const ask = (path: string): Promise<Response> =>
  unstable_getResponseFromNextConfig({
    url: `https://ktrader.test${path}`,
    nextConfig,
  })

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe("the headers of every answer", () => {
  it.each([
    "/",
    "/levels",
    "/flow",
    "/news",
    "/bot",
    "/settings/alerts",
    "/sign-in",
    "/a-page-nobody-wrote",
    "/api/bot",
    "/api/bot/commands",
    "/_next/static/chunks/worker.js",
    "/sw.js",
  ])("%s sends all four", async (path) => {
    const { headers } = await ask(path)
    expect(headers.get("x-content-type-options")).toBe("nosniff")
    expect(headers.get("referrer-policy")).toBe("same-origin")
    expect(headers.get("strict-transport-security")).toBe("max-age=63072000")
    const policy = headers.get("content-security-policy-report-only")
    expect(policy).toContain("default-src 'self'")
    expect(policy).toContain("frame-ancestors 'none'")
    expect(policy).toContain("object-src 'none'")
    expect(policy).toContain(`report-uri ${REPORT_PATH}`)
    // Unless it was built with `CONTENT_POLICY=block`, it only reports, all but the frames.
    expect(headers.get("content-security-policy")).toBe(
      path.startsWith("/api/") ? null : "frame-src 'self'"
    )
  })

  it("lets a page talk to this site and the two exchanges, and to nobody else", async () => {
    const policy = (await ask("/")).headers.get(
      "content-security-policy-report-only"
    )
    expect(policy?.match(/connect-src ([^;]*)/)?.[1]).toBe(
      "'self' wss://ws.kraken.com wss://ws.bitstamp.net"
    )
  })

  it("lets no production build make code out of text, and `next dev` does", async () => {
    const scripts = async (): Promise<string | undefined> => {
      vi.resetModules()
      const { SECURITY_HEADERS } = await import("./server/headers")
      return SECURITY_HEADERS[0]?.value.match(/script-src ([^;]*)/)?.[1]
    }
    vi.stubEnv("NODE_ENV", "production")
    expect(await scripts()).toBe("'self' 'unsafe-inline'")
    vi.stubEnv("NODE_ENV", "development")
    expect(await scripts()).toBe("'self' 'unsafe-inline' 'unsafe-eval'")
  })

  it("blocks with the same policy, and still reports, once CONTENT_POLICY says so", async () => {
    const headersWith = async (said: string) => {
      vi.stubEnv("CONTENT_POLICY", said)
      vi.resetModules()
      const { SECURITY_HEADERS } = await import("./server/headers")
      return new Headers(
        SECURITY_HEADERS.map(({ key, value }): [string, string] => [key, value])
      )
    }
    const reports = await headersWith("report")
    const blocks = await headersWith("block")
    expect(reports.get("content-security-policy")).toBeNull()
    expect(blocks.get("content-security-policy-report-only")).toBeNull()
    const policy = blocks.get("content-security-policy")
    expect(policy).toContain(`report-uri ${REPORT_PATH}`)
    expect(policy).toBe(reports.get("content-security-policy-report-only"))
    // `default-src` of the whole policy holds the frames then.
    const { FRAME_HEADERS } = await import("./server/headers")
    expect(FRAME_HEADERS).toEqual([])
    await expect(headersWith("on")).rejects.toThrow(/"report" nor "block"/)
  })

  it("still has the browser ask for the newest service worker every time", async () => {
    expect((await ask("/sw.js")).headers.get("cache-control")).toBe(
      "no-cache, no-store, must-revalidate"
    )
    expect((await ask("/")).headers.get("cache-control")).toBeNull()
  })
})

describe("the addresses that research had before the Lab", () => {
  it.each([
    ["/research", "/lab/experiments"],
    [
      "/research?subject=sample-rule&state=done",
      "/lab/experiments?subject=sample-rule&state=done",
    ],
    ["/research/changes?before=MTIzOmE", "/lab/changes?before=MTIzOmE"],
    [
      "/research/experiments/sample-exit?practice=",
      "/lab/experiments/sample-exit?practice=",
    ],
  ])("%s leads to %s for good, with its query", async (old, now) => {
    const answer = await ask(old)
    expect(answer.status).toBe(308)
    expect(
      new URL(answer.headers.get("location") ?? "", "https://ktrader.test").href
    ).toBe(`https://ktrader.test${now}`)
  })
})

describe("what a frontend passes on", () => {
  const configOf = async (backend: string) => {
    vi.stubEnv("BACKEND_URL", backend)
    vi.resetModules()
    return (await import("./next.config")).default
  }
  const answer = async (backend: string, path: string) =>
    unstable_getResponseFromNextConfig({
      url: `https://ktrader.test${path}`,
      nextConfig: await configOf(backend),
    })

  it("is everything under /api, before its own routes, and no page", async () => {
    const { rewrites } = await configOf("https://backend.test")
    expect(await rewrites?.()).toEqual({
      beforeFiles: [
        {
          source: "/api/:path*",
          destination: "https://backend.test/api/:path*",
        },
      ],
    })
    const api = await answer("https://backend.test", "/api/bot?side=paper")
    expect(getRewrittenUrl(api)).toBe("https://backend.test/api/bot?side=paper")
    // Vercel keeps what it passes on, unless this says no.
    expect(api.headers.get("x-vercel-enable-rewrite-caching")).toBe("0")
    const page = await answer("https://backend.test", "/bot")
    expect(getRewrittenUrl(page)).toBeNull()
  })

  it("is nothing in a single deployment", async () => {
    expect(await (await configOf("")).rewrites?.()).toEqual({ beforeFiles: [] })
    const api = await answer("", "/api/bot")
    expect(getRewrittenUrl(api)).toBeNull()
    expect(api.headers.get("x-vercel-enable-rewrite-caching")).toBeNull()
  })

  it("is not built with a wrong address", async () => {
    await expect(configOf("http://backend.test")).rejects.toThrow(/https:\/\//)
  })
})
