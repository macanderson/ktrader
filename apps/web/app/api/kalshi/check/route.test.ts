import { generateKeyPairSync } from "node:crypto"

import type { Viewer } from "@ktrader/db/viewer"
import type * as Db from "@ktrader/db/viewer"
import type { ConnectionReport } from "@ktrader/kalshi/check"
import type * as Check from "@ktrader/kalshi/check"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { loggedLines } from "../../../../server/testing"

import { GET } from "./route"

const ask = (): Promise<Response> =>
  GET(new Request("https://ktrader.test/api/kalshi/check"))

const { getViewer, checkConnection } = vi.hoisted(() => ({
  getViewer: vi.fn<typeof Db.getViewer>(),
  checkConnection: vi.fn<typeof Check.checkConnection>(),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("@ktrader/db/viewer", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
}))
// The real one needs Kalshi. What it reports is not what is tested here.
vi.mock("@ktrader/kalshi/check", () => ({ checkConnection }))

const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = {
  userId: "someone",
  role: "member",
  accountId: "someones",
}
const report: ConnectionReport = {
  signedRequest: { ok: true, status: 200, ms: 1, tier: null, error: null },
  permissions: null,
  socket: {
    connected: true,
    status: null,
    handshakeMs: 1,
    error: null,
    delayMs: null,
  },
  channels: {},
}
const privateKey = generateKeyPairSync("ed25519")
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString()

beforeEach(() => {
  getViewer.mockReset().mockResolvedValue(owner)
  checkConnection.mockReset().mockResolvedValue(report)
  for (const purpose of ["", "DEMO_", "TRADE_"]) {
    vi.stubEnv(`KALSHI_${purpose}API_KEY_ID`, undefined)
    vi.stubEnv(`KALSHI_${purpose}PRIVATE_KEY`, undefined)
  }
  vi.stubEnv("VERCEL_REGION", "cle1")
  vi.stubEnv("VERCEL_ENV", undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe("GET /api/kalshi/check", () => {
  it("turns away whoever may not see live prices", async () => {
    vi.stubEnv("KALSHI_API_KEY_ID", "key-id")
    vi.stubEnv("KALSHI_PRIVATE_KEY", privateKey)
    getViewer.mockResolvedValue(member)
    expect((await ask()).status).toBe(403)
    expect(checkConnection).not.toHaveBeenCalled()
  })

  it("says where it runs and that no key is saved", async () => {
    const response = await ask()
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      region: "cle1",
      environment: "local",
      key: "missing",
    })
    expect(checkConnection).not.toHaveBeenCalled()
  })

  it("tries the owner's key for reading prices and reports how it went", async () => {
    vi.stubEnv("KALSHI_API_KEY_ID", "key-id")
    vi.stubEnv("KALSHI_PRIVATE_KEY", privateKey)
    // A key that may spend money is there too, and must be left alone.
    vi.stubEnv("KALSHI_TRADE_API_KEY_ID", "trade-key-id")
    vi.stubEnv("KALSHI_TRADE_PRIVATE_KEY", privateKey)
    const response = await ask()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      region: "cle1",
      environment: "local",
      entry: "env:KALSHI_API_KEY_ID",
      key: "ed25519",
      ...report,
    })
    expect(checkConnection).toHaveBeenCalledTimes(1)
    expect(checkConnection.mock.calls[0]?.[0].keyId).toBe("key-id")
  })

  it("leaves the cause of a failed check in the log, without the key", async () => {
    const lines = loggedLines()
    vi.stubEnv("KALSHI_API_KEY_ID", "made-up-key-id")
    vi.stubEnv("KALSHI_PRIVATE_KEY", privateKey)
    checkConnection.mockRejectedValue(new Error("hung up on made-up-key-id"))
    const response = await ask()
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({
      problem: "The check could not be completed. Try again in a minute.",
    })
    expect(lines()).toMatchObject([
      {
        route: "/api/kalshi/check",
        doing: "checking the Kalshi key",
        causes: [{ message: "hung up on [hidden]" }],
      },
    ])
  })
})
