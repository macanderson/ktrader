import { afterEach, beforeEach, expect, it, vi } from "vitest"

vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({
  cookies: () => Promise.reject(new Error("No cookie is read here.")),
  headers: () => Promise.reject(new Error("No header is read here.")),
}))

import { POST } from "./route"

const report = (body: unknown): Request =>
  new Request("https://ktrader.test/api/session/csp", {
    method: "POST",
    headers: {
      "content-type": "application/csp-report",
      "sec-fetch-site": "same-origin",
    },
    body: JSON.stringify(body),
  })

const warn = vi.spyOn(console, "warn")

beforeEach(() => {
  vi.stubEnv("OWNER_ACCESS_KEY", "")
  warn.mockReset().mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

it("turns a report into one line, without what follows an address", async () => {
  const response = await POST(
    report({
      "csp-report": {
        "effective-directive": "connect-src",
        "blocked-uri": "https://elsewhere.test/a?name=somebody",
        "document-uri": "https://ktrader.test/bot?run=7#top\nsecond line",
      },
    })
  )
  expect(response.status).toBe(204)
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    "content policy: connect-src does not list https://elsewhere.test/a on https://ktrader.test/bot"
  )
})

it("writes nothing for what is no report, and refuses what is no object", async () => {
  expect((await POST(report({}))).status).toBe(204)
  expect((await POST(report("x"))).status).toBe(400)
  expect(warn).not.toHaveBeenCalled()
})
