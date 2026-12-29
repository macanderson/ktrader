import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server"
import { describe, expect, it } from "vitest"

import nextConfig from "./next.config"
import { REPORT_PATH } from "./server/headers"

const ask = (path: string): Promise<Response> =>
  unstable_getResponseFromNextConfig({
    url: `https://ktrader.test${path}`,
    nextConfig,
  })

describe("the headers of every answer", () => {
  it.each([
    "/",
    "/levels",
    "/flow",
    "/news",
    "/bot",
    "/settings/position-size",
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
    // It only reports for now.
    expect(headers.get("content-security-policy")).toBeNull()
  })

  it("lets a page talk to this site and the two exchanges, and to nobody else", async () => {
    const policy = (await ask("/")).headers.get(
      "content-security-policy-report-only"
    )
    expect(policy?.match(/connect-src ([^;]*)/)?.[1]).toBe(
      "'self' wss://ws.kraken.com wss://ws.bitstamp.net"
    )
  })

  it("still has the browser ask for the newest service worker every time", async () => {
    expect((await ask("/sw.js")).headers.get("cache-control")).toBe(
      "no-cache, no-store, must-revalidate"
    )
    expect((await ask("/")).headers.get("cache-control")).toBeNull()
  })
})
