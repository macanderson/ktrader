import { generateKeyPairSync } from "node:crypto"

import type { DocumentStore } from "@ktrader/db"
import { LIVE_HOSTS } from "@ktrader/kalshi/hosts"
import type { RecordDid } from "@ktrader/live/jobs/record/record"
import { NO_SECOND_COPY } from "@ktrader/live/jobs/record/second"
import type { JobReport } from "@ktrader/live/jobs/report"
import { blobLike } from "@ktrader/live/jobs/testing/market"
import type * as ShiftModule from "recorder/shift"
import type { ShiftOptions, ShiftReport } from "recorder/shift"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/** Every shift the route opened, with what it was given. No real one is ever built here. */
const { opened } = vi.hoisted(() => ({
  opened: [] as { options: ShiftOptions; startedTs: number }[],
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("recorder/shift", async (original) => {
  /** Records nothing: it ends when it was told to and says what a shift says. */
  class FakeShift {
    readonly id = "20270105T120500000Zfake"
    readonly startedTs: number
    readonly done: Promise<ShiftReport>
    constructor(options: ShiftOptions) {
      const startedTs = options.clock.now()
      this.startedTs = startedTs
      opened.push({ options, startedTs })
      this.done = new Promise((resolve) => {
        options.clock.after(options.endTs - startedTs + 700, () => {
          resolve({
            shift: this.id,
            startedTs,
            endedTs: options.endTs,
            streams: Object.fromEntries(
              [...options.families, "INDEX", "SPOT"].map((stream) => [
                stream,
                { parts: 45, lines: 1_000 },
              ])
            ),
            unwritten: 0,
            complete: true,
            problems: [],
          })
        })
      })
    }
    end(): Promise<ShiftReport> {
      return this.done
    }
  }
  return { ...(await original<typeof ShiftModule>()), Shift: FakeShift }
})

const SECRET = "a-long-secret-for-the-scheduler"
const NOW = Date.UTC(2027, 0, 5, 12, 5)
const SECOND = 1_000
const MINUTE = 60 * SECOND
const KEY_ID = "0f1e2d3c-key-id-nobody-may-see"
const PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString()
const SECOND_TOKEN = "vercel_blob_rw_second_notarealtoken"
const offline = vi.fn(() => Promise.reject(new Error("No network.")))

/** Calls the job the way Vercel does, and lets the clock run until it answers. */
async function call(authorization = `Bearer ${SECRET}`): Promise<{
  status: number
  report: JobReport<RecordDid>
  text: string
}> {
  const { GET } = await import("./route")
  const pending = GET(
    new Request("https://ktrader.test/api/cron/record", {
      headers: { authorization },
    })
  )
  let response: Response | null = null
  void pending.then((answer) => (response = answer))
  for (let passed = 0; response === null && passed < 900; passed++)
    await vi.advanceTimersByTimeAsync(SECOND)
  if (response === null) throw new Error("The job did not stop by itself.")
  await vi.runAllTimersAsync()
  const text = await (response as Response).text()
  return {
    status: (response as Response).status,
    report: JSON.parse(text) as JobReport<RecordDid>,
    text,
  }
}

const connect = (store: DocumentStore | undefined): void => {
  ;(globalThis as { ktraderDocuments?: DocumentStore }).ktraderDocuments = store
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  opened.length = 0
  offline.mockClear()
  vi.stubGlobal("fetch", offline)
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        throw new Error("A test tried to open a real connection.")
      }
    }
  )
  vi.stubEnv("CRON_SECRET", SECRET)
  for (const name of [
    "BLOB_STORE_ID",
    "BLOB_READ_WRITE_TOKEN",
    "KALSHI_API_KEY_ID",
    "KALSHI_PRIVATE_KEY",
    "KALSHI_TRADE_API_KEY_ID",
    "KALSHI_TRADE_PRIVATE_KEY",
    "RECORDER_SECOND_BLOB_TOKEN",
    "RECORDER_SHIFT_MINUTES",
    "RECORDER_FAMILIES",
  ])
    vi.stubEnv(name, undefined)
  connect(undefined)
})
afterEach(() => {
  connect(undefined)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

const withKey = (): void => {
  vi.stubEnv("KALSHI_API_KEY_ID", KEY_ID)
  vi.stubEnv("KALSHI_PRIVATE_KEY", PRIVATE_KEY)
}

describe("GET /api/cron/record", () => {
  it("may run for 800 seconds, the longest a function may", async () => {
    expect((await import("./route")).maxDuration).toBe(800)
  })

  it("refuses without the secret, before anything is read or opened", async () => {
    withKey()
    connect(blobLike())
    expect((await call("Bearer something-else")).status).toBe(401)
    vi.stubEnv("CRON_SECRET", undefined)
    expect((await call()).status).toBe(503)
    expect(opened).toEqual([])
    expect(offline).not.toHaveBeenCalled()
  })

  it("records nothing without storage, and says what to connect", async () => {
    withKey()
    const { status, report } = await call()
    expect(status).toBe(200)
    expect(report.job).toBe("record")
    expect(report.missing).toEqual(["file_storage"])
    expect(report.left).toBe(
      "Nothing is recorded: the Blob store is not connected, so a shift has nowhere to keep its parts. Connect a private Blob store to the project on Vercel and deploy again."
    )
    expect(opened).toEqual([])
  })

  it("records nothing without a key, and says which settings to set", async () => {
    connect(blobLike())
    const { status, report } = await call()
    expect(status).toBe(200)
    expect(report.left).toBe(
      "Nothing is recorded: Kalshi's order books need a key. There is no API key. Set KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY to a read-only key and deploy again."
    )
    expect(opened).toEqual([])
  })

  it("never takes the key that may trade", async () => {
    connect(blobLike())
    vi.stubEnv("KALSHI_TRADE_API_KEY_ID", KEY_ID)
    vi.stubEnv("KALSHI_TRADE_PRIVATE_KEY", PRIVATE_KEY)
    const { report } = await call()
    expect(report.did.notStarted).toMatch(/There is no API key/)
    expect(opened).toEqual([])
  })

  it("says so when the key cannot sign", async () => {
    connect(blobLike())
    vi.stubEnv("KALSHI_API_KEY_ID", KEY_ID)
    vi.stubEnv("KALSHI_PRIVATE_KEY", "not a key at all")
    const { report, text } = await call()
    expect(report.left).toBe(
      "Nothing is recorded: Kalshi's order books need a key. The API key cannot be used. Copy its ID and the private key again. Set KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY to a read-only key and deploy again."
    )
    expect(text).not.toContain(KEY_ID)
    expect(opened).toEqual([])
  })

  it("runs one shift of eleven minutes on Kalshi's real address and answers with counts", async () => {
    withKey()
    const store = blobLike()
    connect(store)
    vi.stubEnv("RECORDER_SECOND_BLOB_TOKEN", SECOND_TOKEN)
    const { status, report, text } = await call()
    expect(status).toBe(200)
    expect(opened).toHaveLength(1)
    const [{ options } = { options: null }] = opened
    expect(options).toMatchObject({
      socketUrl: LIVE_HOSTS.socket,
      families: [
        "KXBTC15M",
        "KXBTCD",
        "KXETH15M",
        "KXSOL15M",
        "KXXRP15M",
        "KXCRYPTOLEAD15M",
      ],
      coins: ["BTC", "ETH", "SOL", "XRP"],
      endTs: NOW + 11 * MINUTE,
      // Nothing is written in the last five seconds of the function.
      lastWriteTs: NOW + 795 * SECOND,
    })
    expect(options?.store).toBe(store)
    expect(options?.credentials.keyId).toBe(KEY_ID)
    expect(report).toMatchObject({
      job: "record",
      missing: [],
      did: {
        shift: "20270105T120500000Zfake",
        notStarted: null,
        recordedMs: 11 * MINUTE,
        minutes: 11,
        shiftsAtOnce: 3,
        streams: 8,
        parts: 360,
        lines: 8_000,
        unwritten: 0,
        complete: true,
        secondCopy: true,
        problems: [],
      },
      left: null,
    })
    // It answered well before the function's limit.
    expect(report.tookMs).toBeLessThan(700 * SECOND)
    // Nothing of the key or a token is in the answer.
    for (const secret of [KEY_ID, SECOND_TOKEN, SECRET, "PRIVATE KEY"])
      expect(text).not.toContain(secret)
    // The lists of markets are read without a key.
    expect(offline).not.toHaveBeenCalled()
  })

  it("says plainly when there is one copy only", async () => {
    withKey()
    connect(blobLike())
    const { report } = await call()
    expect(report.did.secondCopy).toBe(false)
    expect(report.did.problems).toEqual([NO_SECOND_COPY])
  })

  it("makes shifts shorter when RECORDER_SHIFT_MINUTES says so, and says what a bad value is", async () => {
    withKey()
    connect(blobLike())
    vi.stubEnv("RECORDER_SECOND_BLOB_TOKEN", SECOND_TOKEN)
    vi.stubEnv("RECORDER_SHIFT_MINUTES", "6")
    const short = await call()
    expect(opened[0]?.options.endTs).toBe(NOW + 6 * MINUTE)
    expect(short.report.did).toMatchObject({ minutes: 6, shiftsAtOnce: 2 })

    vi.resetModules()
    vi.setSystemTime(NOW)
    vi.stubEnv("RECORDER_SHIFT_MINUTES", "30")
    const wrong = await call()
    expect(opened[1]?.options.endTs).toBe(NOW + 11 * MINUTE)
    expect(wrong.report.did.problems).toEqual([
      'RECORDER_SHIFT_MINUTES is "30". Set it to a number from 5 to 12, or leave it out for 11. Shifts last 11 minutes until it is fixed.',
    ])
  })

  it("records nothing while a setting names an exchange it may never use", async () => {
    withKey()
    connect(blobLike())
    vi.stubEnv("RECORDER_FAMILIES", "KXBTC15M,COINBASE")
    const { report } = await call()
    expect(report.left).toBe(
      "Nothing is recorded. RECORDER_FAMILIES names coinbase, which must never be recorded. Remove it."
    )
    expect(opened).toEqual([])
  })
})
