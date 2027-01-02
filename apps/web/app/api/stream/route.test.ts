import { generateKeyPairSync } from "node:crypto"

import type { Viewer } from "@ktrader/db/viewer"
import type * as ViewerModule from "@ktrader/db/viewer"
import type { Hub } from "@ktrader/live/hub"
import type * as OpenHubModule from "@ktrader/live/open-hub"
import { readStream } from "@ktrader/live/testing/read-stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { GET } from "./route"

const { openHub, getViewer } = vi.hoisted(() => ({
  openHub: vi.fn<typeof OpenHubModule.openHub>(),
  getViewer: vi.fn<typeof ViewerModule.getViewer>(),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("@ktrader/live/open-hub", async (original) => ({
  ...(await original<typeof OpenHubModule>()),
  openHub,
}))
vi.mock("@ktrader/db/viewer", async (original) => ({
  ...(await original<typeof ViewerModule>()),
  getViewer,
}))

const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = {
  userId: "someone",
  role: "member",
  accountId: "someones",
}
const pem = generateKeyPairSync("ed25519")
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString()

/** Knows nothing but how to say hello. */
const quietHub: Hub = {
  start: () => undefined,
  stop: () => undefined,
  on: () => () => undefined,
  snapshot: () => [{ type: "hello", now: 0, mode: "poll", lifetimeMs: 0 }],
}

beforeEach(() => {
  vi.useFakeTimers()
  openHub.mockReset().mockReturnValue(quietHub)
  getViewer.mockReset().mockResolvedValue(owner)
  for (const purpose of ["", "TRADE_", "DEMO_"]) {
    vi.stubEnv(`KALSHI_${purpose}API_KEY_ID`, undefined)
    vi.stubEnv(`KALSHI_${purpose}PRIVATE_KEY`, undefined)
  }
})
afterEach(() => {
  delete (globalThis as { ktraderHub?: unknown }).ktraderHub
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

const open = (query = "") =>
  GET(new Request(`https://ktrader.test/api/stream${query}`))

describe("GET /api/stream", () => {
  it("sends events until its time is up", async () => {
    const response = await open("?seconds=2")
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    if (!response.body) throw new Error("There is no stream.")
    const { events } = readStream(response.body)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(events).toEqual([
      expect.objectContaining({ type: "hello", lifetimeMs: 2_000 }),
    ])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(events.map(({ type }) => type)).toEqual(["hello", "bye"])
  })

  it("opens one hub for everyone, with the key for market data", async () => {
    vi.stubEnv("KALSHI_API_KEY_ID", "for-reading")
    vi.stubEnv("KALSHI_PRIVATE_KEY", pem)
    vi.stubEnv("KALSHI_TRADE_API_KEY_ID", "for-trading")
    vi.stubEnv("KALSHI_TRADE_PRIVATE_KEY", pem)
    await Promise.all([open("?seconds=1"), open("?seconds=1")])
    expect(openHub).toHaveBeenCalledTimes(1)
    expect(openHub.mock.lastCall?.[0].credentials?.keyId).toBe("for-reading")
  })

  it("does without a key before it uses one that may trade", async () => {
    vi.stubEnv("KALSHI_TRADE_API_KEY_ID", "for-trading")
    vi.stubEnv("KALSHI_TRADE_PRIVATE_KEY", pem)
    vi.stubEnv("KALSHI_DEMO_API_KEY_ID", "for-practice")
    vi.stubEnv("KALSHI_DEMO_PRIVATE_KEY", pem)
    await open("?seconds=1")
    expect(openHub.mock.lastCall?.[0]).toMatchObject({
      credentials: null,
      whyPolling: "There is no API key, so prices are read every few seconds.",
    })
  })

  it("turns away whoever may not see live prices", async () => {
    getViewer.mockResolvedValue(member)
    expect((await open()).status).toBe(403)
    expect(openHub).not.toHaveBeenCalled()
  })
})
