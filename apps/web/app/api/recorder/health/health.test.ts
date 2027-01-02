import { generateKeyPairSync } from "node:crypto"

import type { DocumentStore, Viewer } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import type { RecorderHealth } from "@ktrader/live/jobs/record/health"
import { NO_SECOND_COPY } from "@ktrader/live/jobs/record/second"
import { blobLike } from "@ktrader/live/jobs/testing/market"
import { parseKey } from "@ktrader/live/open-hub"
import { readHealth } from "recorder/shift"
import { follow, gap, resume, snapshot } from "recorder/shift/testing/lines"
import { putParts } from "recorder/shift/testing/parts"
import { describe, expect, it, vi } from "vitest"

import { createHealth } from "./health"
import type { HealthOptions } from "./health"

vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))

const MINUTE = 60_000
const NOW = Date.UTC(2027, 0, 5, 12, 12)
const FAMILY = "KXBTC15M"
const TICKER = `${FAMILY}-27JAN051215-15`
const KEY_ID = "0f1e2d3c-key-id-nobody-may-see"
const PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString()
const SECOND_TOKEN = "vercel_blob_rw_second_notarealtoken"
const SECRET = "a-long-secret-for-the-scheduler"
const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = {
  userId: "someone",
  role: "member",
  accountId: "someones",
}

const ALL_SET = {
  CRON_SECRET: SECRET,
  KALSHI_API_KEY_ID: KEY_ID,
  KALSHI_PRIVATE_KEY: PRIVATE_KEY,
  BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_first_notarealtoken",
  RECORDER_SECOND_BLOB_TOKEN: SECOND_TOKEN,
  RECORDER_FAMILIES: FAMILY,
}

function health(
  change: Partial<HealthOptions> = {},
  env: Record<string, string | undefined> = ALL_SET
): () => Promise<Response> {
  return createHealth({
    viewer: () => Promise.resolve(owner),
    key: () =>
      Promise.resolve(
        parseKey(
          env.KALSHI_API_KEY_ID || env.KALSHI_PRIVATE_KEY
            ? {
                keyId: env.KALSHI_API_KEY_ID ?? "",
                privateKey: env.KALSHI_PRIVATE_KEY ?? "",
              }
            : null
        )
      ),
    store: () => blobLike(),
    read: readHealth,
    env,
    now: () => NOW,
    ...change,
  })
}

/** A store in which one shift is at work and wrote a part four seconds ago. */
async function busyStore(): Promise<DocumentStore> {
  const store = blobLike()
  const shift = "20270105T120500000Zabcd"
  const startedTs = NOW - 7 * MINUTE
  await putParts(store, FAMILY, {
    id: shift,
    startedTs,
    lines: [
      gap(startedTs, "restart-first", "restart", null),
      follow(startedTs + 40, TICKER),
      snapshot(startedTs + 50, TICKER, [["0.4800", "10.00"]], [], 1),
      resume(startedTs + 300, "restart-first"),
    ],
    cuts: [NOW - MINUTE, NOW - 4_000],
    ended: false,
  })
  await store.write(
    `recordings/shifts/${shift}.json`,
    JSON.stringify({
      shift,
      startedTs,
      endTs: startedTs + 11 * MINUTE,
      beatTs: NOW - 4_000,
      ended: false,
      connected: true,
      markets: 1,
      streams: {
        [FAMILY]: { parts: 2, lines: 4, partTs: NOW - 4_000 },
        INDEX: { parts: 2, lines: 400, partTs: NOW - 4_000 },
        SPOT: { parts: 2, lines: 900, partTs: NOW - 4_000 },
      },
      failedWrites: 0,
      problems: ["Kalshi refused the connection: too many connections."],
    })
  )
  return store
}

describe("GET /api/recorder/health", () => {
  it("is for the owner only", async () => {
    const read = vi.fn(readHealth)
    const response = await health({
      viewer: () => Promise.resolve(member),
      read,
    })()
    expect(response.status).toBe(403)
    expect(await response.text()).toBe("")
    expect(read).not.toHaveBeenCalled()
  })

  it("says how every stream is doing, and is never kept by a cache", async () => {
    const store = await busyStore()
    const response = await health({ store: () => store })()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const text = await response.text()
    const answer = JSON.parse(text) as RecorderHealth
    expect(answer).toMatchObject({
      checkedTs: NOW,
      recording: true,
      missing: [],
      shiftMinutes: 11,
      shiftsAtOnce: 3,
      kalshiConnections: 6,
      secondCopy: true,
      shiftsAlive: 1,
      nightly: null,
    })
    expect(answer.streams.map(({ stream }) => stream)).toEqual([
      FAMILY,
      "INDEX",
      "SPOT",
    ])
    expect(answer.streams[0]).toMatchObject({
      shiftsAlive: 1,
      newestPartAgeMs: 4_000,
      partsWaiting: 2,
      hoursWaiting: ["2027-01-05T12"],
      hoursPacked: 0,
      hoursWithGaps: 0,
    })
    // What a shift reported shows here: Kalshi refused a connection.
    expect(answer.problems).toContain(
      "Kalshi refused the connection: too many connections."
    )
    expect(answer.shifts[0]).toMatchObject({ alive: true, connected: true })
    // Counts, hours and sentences. Not a market, a price or the value of a setting.
    for (const hidden of [
      TICKER,
      "0.4800",
      KEY_ID,
      SECOND_TOKEN,
      SECRET,
      "PRIVATE KEY",
      "notarealtoken",
    ])
      expect(text).not.toContain(hidden)
  })

  it("says what is missing when nothing is set up, and reads nothing", async () => {
    const read = vi.fn(readHealth)
    const response = await health({ store: () => memoryStore(), read }, {})()
    const answer = (await response.json()) as RecorderHealth
    expect(read).not.toHaveBeenCalled()
    expect(answer.recording).toBe(false)
    expect(answer.missing).toEqual([
      "The Blob store is not connected, so nothing can be recorded. Connect a private Blob store to the project on Vercel and deploy again.",
      "There is no API key. Set KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY to a read-only key and deploy again. Nothing is recorded without it.",
      "CRON_SECRET is not set, so no shift is started and nothing is packed. Add it to the project's settings on Vercel and deploy again.",
      NO_SECOND_COPY,
    ])
  })

  it("says so when there is one copy only, and when no shift is at work", async () => {
    const response = await health(
      {},
      { ...ALL_SET, RECORDER_SECOND_BLOB_TOKEN: undefined }
    )()
    const answer = (await response.json()) as RecorderHealth
    expect(answer.secondCopy).toBe(false)
    expect(answer.missing).toEqual([NO_SECOND_COPY])
    expect(answer.recording).toBe(false)
    expect(answer.problems).toEqual([
      "No shift is recording right now. Vercel starts one every five minutes: look at the record job's last answers.",
    ])
  })

  it("answers in words when the store cannot be read, without a secret in them", async () => {
    const response = await health({
      read: () =>
        Promise.reject(
          new Error(`The store refused the token ${SECOND_TOKEN}`)
        ),
    })()
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain(SECOND_TOKEN)
    expect((JSON.parse(text) as RecorderHealth).problems).toEqual([
      "The store could not be read. The store refused the token [hidden]",
    ])
  })

  it("passes on a setting that cannot be used", async () => {
    const response = await health(
      {},
      { ...ALL_SET, RECORDER_SHIFT_MINUTES: "40" }
    )()
    const answer = (await response.json()) as RecorderHealth
    expect(answer.shiftMinutes).toBe(11)
    expect(answer.problems[0]).toBe(
      'RECORDER_SHIFT_MINUTES is "40". Set it to a number from 5 to 12, or leave it out for 11. Shifts last 11 minutes until it is fixed.'
    )
  })
})

describe("the route itself", () => {
  it("answers for the owner of this deployment", async () => {
    const { GET, maxDuration } = await import("./route")
    expect(maxDuration).toBeLessThanOrEqual(60)
    const response = await GET()
    expect(response.status).toBe(200)
    const answer = (await response.json()) as RecorderHealth
    expect(answer.missing.length).toBeGreaterThan(0)
  })
})
