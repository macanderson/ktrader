import { gunzipSync } from "node:zlib"

import type { DocumentStore } from "@ktrader/db"
import { blobStore } from "@ktrader/db"
import { createBlobService, TEST_TOKEN } from "@ktrader/db/testing/blob-service"
import type { BlobService } from "@ktrader/db/testing/blob-service"
import { KALSHI_LEASE, takeLease } from "@ktrader/live/jobs/lease"
import type { PackDid } from "@ktrader/live/jobs/record/pack"
import { NO_SECOND_COPY } from "@ktrader/live/jobs/record/second"
import type { JobReport } from "@ktrader/live/jobs/report"
import { blobLike } from "@ktrader/live/jobs/testing/market"
import {
  delta,
  follow,
  gap,
  resume,
  snapshot,
  trade,
} from "recorder/shift/testing/lines"
import { namesIn, putParts } from "recorder/shift/testing/parts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))

const SECRET = "a-long-secret-for-the-scheduler"
const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** The hour from noon to one is over. The packer runs ten minutes past one. */
const T = Date.UTC(2027, 0, 5, 12)
const NOW = T + HOUR + 10 * MINUTE
const FAMILY = "KXBTC15M"
const TICKER = `${FAMILY}-27JAN051215-15`
const PARTS = "recordings/parts/"
const PACKED = `recordings/2027-01-05/2027-01-05T12.${FAMILY}.ndjson.gz`
const MANIFEST = "recordings/2027-01-05/manifest.json"

/** The real timer, kept from before the clock is made up. */
const realTimeout = globalThis.setTimeout

let service: BlobService
/** Requests to Kalshi. Nothing answers: there is no network in a test. */
let kalshi: string[]
let secondDown: boolean

/** Calls the job the way Vercel does, and lets the clock run until it answers. */
async function call(authorization = `Bearer ${SECRET}`): Promise<{
  status: number
  report: JobReport<PackDid>
  text: string
}> {
  const { GET } = await import("./route")
  const pending = GET(
    new Request("https://ktrader.test/api/cron/pack", {
      headers: { authorization },
    })
  )
  let response: Response | null = null
  void pending.then((answer) => (response = answer))
  // The made-up clock moves a little at a time, and real time passes in between:
  // the Blob library and the files of the nightly check wait on the real clock.
  for (let passed = 0; response === null && passed < 20_000; passed++) {
    await vi.advanceTimersByTimeAsync(40)
    await new Promise((resolve) => realTimeout(resolve, 1))
  }
  if (response === null) throw new Error("The job did not stop by itself.")
  await vi.runAllTimersAsync()
  const text = await (response as Response).text()
  return {
    status: (response as Response).status,
    report: JSON.parse(text) as JobReport<PackDid>,
    text,
  }
}

const connect = (store: DocumentStore | undefined): void => {
  ;(globalThis as { ktraderDocuments?: DocumentStore }).ktraderDocuments = store
}

/** Two shifts that overlap recorded one market from noon to one. */
async function recordAnHour(store: DocumentStore, start = T): Promise<void> {
  const shift = (
    id: string,
    startedTs: number,
    qty: string,
    endTs: number
  ): Promise<string[]> =>
    putParts(store, FAMILY, {
      id,
      startedTs,
      lines: [
        gap(startedTs, "restart-first", "restart", null),
        follow(startedTs + 40, TICKER),
        snapshot(startedTs + 50, TICKER, [["0.4800", qty]], [], 1),
        resume(startedTs + 300, "restart-first"),
        delta(startedTs + MINUTE, TICKER, "yes", "0.4800", "1.00", 2),
        trade(startedTs + 2 * MINUTE, TICKER, `t-${id}`),
      ],
      cuts: [startedTs + 3 * MINUTE, endTs],
    })
  await shift(
    "20270105T120100000Zaaaa",
    start + MINUTE,
    "10.00",
    start + 12 * MINUTE
  )
  await shift(
    "20270105T120600000Zbbbb",
    start + 6 * MINUTE,
    "11.00",
    start + 17 * MINUTE
  )
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  service = createBlobService()
  kalshi = []
  secondDown = false
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.includes("kalshi")) {
      kalshi.push(url)
      return Promise.reject(new Error("No network."))
    }
    if (secondDown) return Promise.reject(new Error("No network."))
    return service.fetch(input, init)
  })
  vi.stubEnv("CRON_SECRET", SECRET)
  // A call to the Blob service is given up after ten seconds of real time. The made-up clock
  // of a test does not move that timer, so here the library does not try again at all.
  vi.stubEnv("VERCEL_BLOB_RETRIES", "0")
  for (const name of [
    "BLOB_STORE_ID",
    "BLOB_READ_WRITE_TOKEN",
    "RECORDER_SECOND_BLOB_TOKEN",
    "RECORDER_NOTIFY_URL",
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

describe("GET /api/cron/pack", () => {
  it("may run for 800 seconds", async () => {
    expect((await import("./route")).maxDuration).toBe(800)
  })

  it("refuses without the secret, before anything is read", async () => {
    const store = blobLike()
    await recordAnHour(store)
    connect(store)
    vi.stubEnv("RECORDER_SECOND_BLOB_TOKEN", TEST_TOKEN)
    expect((await call("Bearer something-else")).status).toBe(401)
    vi.stubEnv("CRON_SECRET", undefined)
    expect((await call()).status).toBe(503)
    expect(await namesIn(store, PARTS)).toHaveLength(4)
    expect(await store.read(PACKED)).toBeNull()
    expect(service.requests).toEqual([])
  })

  it("packs nothing without storage, and says what to connect", async () => {
    const { status, report } = await call()
    expect(status).toBe(200)
    expect(report.job).toBe("pack")
    expect(report.missing).toEqual(["file_storage"])
    expect(report.left).toBe(
      "Nothing is packed: the Blob store is not connected, so there are no parts to join. Connect a private Blob store to the project on Vercel and deploy again."
    )
  })

  it("packs the hour into both stores and only then deletes the parts", async () => {
    const store = blobLike()
    await recordAnHour(store)
    connect(store)
    vi.stubEnv("RECORDER_SECOND_BLOB_TOKEN", TEST_TOKEN)
    const { status, report, text } = await call()
    expect(status).toBe(200)
    expect(report).toMatchObject({
      job: "pack",
      missing: [],
      did: {
        packed: [
          {
            stream: FAMILY,
            hour: "2027-01-05T12",
            shifts: 2,
            gaps: 2,
            copies: { primary: true, second: true },
          },
        ],
        withGaps: 1,
        removedParts: 4,
        lateParts: 0,
        badParts: 0,
        overdue: [],
        secondCopy: true,
        problems: [],
      },
      left: null,
    })
    // The second store holds the same bytes, and was read back before anything was deleted.
    const second = blobStore(TEST_TOKEN)
    const [mine, theirs] = await Promise.all([
      store.read(PACKED),
      second.read(PACKED),
    ])
    expect(mine?.body.length).toBeGreaterThan(0)
    expect(theirs?.body).toEqual(mine?.body)
    expect(await second.read(MANIFEST)).not.toBeNull()
    expect(service.requests.indexOf(`PUT ${PACKED}`)).toBeGreaterThan(-1)
    expect(service.requests.indexOf(`PUT ${PACKED}`)).toBeLessThan(
      service.requests.lastIndexOf(`GET ${PACKED}`)
    )
    expect(await namesIn(store, PARTS)).toEqual([])
    // It is the recorder's own kind of file: a header first, an end last.
    const lines = gunzipSync(mine?.body ?? new Uint8Array())
      .toString("utf8")
      .split("\n")
      .filter((line) => line !== "")
    expect(lines[0]).toContain('"t":"header"')
    expect(lines.at(-1)).toContain('"t":"end"')
    // The day's first hour was packed today, so there is no finished day to check yet.
    expect(report.did.nightly).toMatchObject({
      ran: false,
      why: "Nothing was packed on 2027-01-04 or before it, so there is nothing to check.",
    })
    expect(kalshi).toEqual([])
    // The answer names streams, hours and counts. Never a market, a token or the secret.
    for (const hidden of [TICKER, TEST_TOKEN, SECRET, "0.4800"])
      expect(text).not.toContain(hidden)

    // A second run finds nothing to do and changes nothing.
    vi.resetModules()
    const again = await call()
    expect(again.report.did).toMatchObject({ packed: [], removedParts: 0 })
    expect((await store.read(PACKED))?.body).toEqual(mine?.body)
  })

  it("keeps every part while the second store cannot be reached", async () => {
    const store = blobLike()
    await recordAnHour(store)
    connect(store)
    vi.stubEnv("RECORDER_SECOND_BLOB_TOKEN", TEST_TOKEN)
    secondDown = true
    const { report, text } = await call()
    expect(report.did).toMatchObject({
      packed: [{ copies: { primary: true, second: false } }],
      removedParts: 0,
      secondCopy: true,
    })
    expect(report.did.problems.join(" ")).toMatch(
      /The second copy of KXBTC15M 2027-01-05T12 could not be written/
    )
    expect(report.left).toBe(
      "Not every copy read back right. The parts of those hours are kept and the next run checks again."
    )
    expect(text).not.toContain(TEST_TOKEN)
    expect(await namesIn(store, PARTS)).toHaveLength(4)

    // The next run finishes the job.
    secondDown = false
    vi.resetModules()
    const later = await call()
    expect(later.report.did).toMatchObject({
      packed: [{ shifts: 0, copies: { primary: true, second: true } }],
      removedParts: 4,
    })
    expect(later.report.left).toBeNull()
    expect(await namesIn(store, PARTS)).toEqual([])
  })

  it("packs with one copy when no second store is set, and says so plainly", async () => {
    const store = blobLike()
    await recordAnHour(store)
    connect(store)
    const { report } = await call()
    expect(report.did).toMatchObject({
      packed: [{ copies: { primary: true, second: false } }],
      removedParts: 4,
      secondCopy: false,
      problems: [NO_SECOND_COPY],
    })
    expect(report.left).toBeNull()
    expect(service.requests).toEqual([])
  })

  it("runs the recorder's nightly check for the day before, ten past six", async () => {
    const store = blobLike()
    // An hour of the day before was recorded and packed back then.
    await recordAnHour(store, T - DAY)
    connect(store)
    vi.stubEnv("RECORDER_FAMILIES", FAMILY)
    vi.setSystemTime(T - DAY + HOUR + 10 * MINUTE)
    expect((await call()).report.did.packed).toHaveLength(1)

    vi.resetModules()
    vi.setSystemTime(Date.UTC(2027, 0, 5, 6, 10))
    const { report } = await call()
    expect(report.did.nightly).toMatchObject({
      day: "2027-01-04",
      ran: true,
      posted: null,
      why: null,
    })
    // Kalshi could not be asked from here, and most of the day was not recorded: the line says both.
    expect(report.did.nightly?.line).toMatch(
      /^ktrader recorder 2027-01-04: missing\. KXBTC15M: /
    )
    expect(report.did.nightly?.line).toMatch(/one copy each|Kalshi could not/)
    expect(kalshi.length).toBeGreaterThan(0)
    // What it found is kept next to the day's files, and the turn at Kalshi was given back.
    expect(
      await store.read("recordings/2027-01-04/nightly/report.json")
    ).not.toBeNull()
    expect(
      await takeLease(store, KALSHI_LEASE, Date.now(), Date.now() + MINUTE)
    ).not.toBeNull()

    // An hour later the check has run: Kalshi is not asked again.
    vi.resetModules()
    kalshi = []
    vi.setSystemTime(Date.UTC(2027, 0, 5, 7, 10))
    const next = await call()
    expect(next.report.did.nightly).toMatchObject({
      ran: false,
      why: "The check for 2027-01-04 ran before.",
    })
    expect(kalshi).toEqual([])
  })
})
