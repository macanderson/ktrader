import { DEFAULT_LIMITS, SIGNAL_GENESIS } from "@ktrader/core"
import { getViewer, openDocuments, writeBotStatus } from "@ktrader/db"
import { createBlobService, TEST_TOKEN } from "@ktrader/db/testing/blob-service"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { signOfLife } from "./heartbeat.mjs"

const NOW = Date.UTC(2026, 11, 28, 15)
const SECOND = 1_000

beforeEach(() => {
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", TEST_TOKEN)
  vi.stubGlobal("fetch", createBlobService().fetch)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const theStore = () => openDocuments({ BLOB_READ_WRITE_TOKEN: TEST_TOKEN })

/** @param {number} heartbeatTs */
async function botSeenAt(heartbeatTs) {
  const store = theStore()
  await writeBotStatus(store, await getViewer(), {
    runId: null,
    heartbeatTs,
    revision: 0,
    mode: "paper",
    state: "off",
    stopReason: null,
    note: "",
    liveAllowed: false,
    limits: DEFAULT_LIMITS,
    cash: 0,
    atRisk: 0,
    pnlToday: 0,
    pnlTotal: 0,
    feesTotal: 0,
    drawdown: 0,
    armedUntil: 0,
    rule: null,
    shift: { holder: "a", startedTs: 0, endsTs: null, leaseUntil: 0 },
    signals: { seq: 0, hash: SIGNAL_GENESIS },
    problem: null,
    openOrders: [],
    positions: [],
  })
  return store
}

it("is a sign of life while the bot writes its status", async () => {
  const store = await botSeenAt(NOW - 40 * SECOND)
  expect(await signOfLife(store, NOW)).toEqual({
    isAlive: true,
    says: "The bot's last sign of life is 40 seconds old.",
  })
})

it("is none once the status is old, even if the process still runs", async () => {
  const store = await botSeenAt(NOW - 90 * SECOND)
  expect((await signOfLife(store, NOW)).isAlive).toBe(false)
})

it("is none when the bot has never run", async () => {
  expect((await signOfLife(theStore(), NOW)).isAlive).toBe(false)
})

it("is none without the key to the store", async () => {
  const store = openDocuments({ NODE_ENV: "production" })
  expect((await signOfLife(store, NOW)).isAlive).toBe(false)
})
