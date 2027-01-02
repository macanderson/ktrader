import { describe, expect, it } from "vitest"

import { recorderHealth } from "./health"
import type {
  HealthFacts,
  HealthInput,
  ServerFacts,
  ShiftFacts,
  StreamFacts,
} from "./health"
import { NO_SECOND_COPY } from "./second"

const NOW = Date.UTC(2027, 0, 6, 6, 12)
const MINUTE = 60_000

const shift = (change: Partial<ShiftFacts> = {}): ShiftFacts => ({
  shift: "20270106T060500000Zabcd",
  startedTs: NOW - 7 * MINUTE,
  endTs: NOW + 4 * MINUTE,
  beatTs: NOW - 3_000,
  alive: true,
  ended: false,
  connected: true,
  markets: 60,
  failedWrites: 0,
  problems: [],
  ...change,
})

const stream = (
  name: string,
  change: Partial<StreamFacts> = {}
): StreamFacts => ({
  stream: name,
  shiftsAlive: 2,
  newestPartAgeMs: 4_000,
  partsWaiting: 80,
  hoursWaiting: ["2027-01-06T06"],
  hoursPacked: 24,
  hoursMissing: [],
  hoursWithGaps: 0,
  hoursWithOneCopy: 0,
  ...change,
})

const FACTS: HealthFacts = {
  checkedTs: NOW,
  shifts: [shift(), shift({ shift: "20270106T061000000Zefgh" })],
  streams: [stream("KXBTC15M"), stream("INDEX"), stream("SPOT")],
  nightly: {
    day: "2027-01-05",
    line: "ktrader recorder 2027-01-05: complete. 192 files for 8 streams, two copies each.",
    checkedTs: NOW - 2 * MINUTE,
    complete: true,
    posted: true,
  },
  server: null,
}

const SERVER: ServerFacts = {
  ts: NOW - 40_000,
  startedTs: NOW - 9 * 60 * MINUTE,
  ok: true,
  recording: true,
  problems: [],
  notes: [],
  kalshi: { connected: true, markets: 60, lastTs: NOW - 41_000, delayMs: 12 },
  index: { BTC: NOW - 41_000 },
  spot: { "kraken:BTC": NOW - 41_000 },
  disk: { freeMb: 25_000 },
  copies: { waiting: { primary: 0, second: 0 }, unpacked: 0, problems: [] },
  nightly: {
    day: "2027-01-05",
    line: "ktrader recorder 2027-01-05: complete. 192 files for 8 streams, two copies each.",
  },
  secondCopy: true,
}

const input = (change: Partial<HealthInput> = {}): HealthInput => ({
  now: NOW,
  facts: FACTS,
  keyProblem: null,
  hasCronSecret: true,
  oneCopyWhy: null,
  forbidden: null,
  settingsProblems: [],
  minutes: 11,
  ...change,
})

describe("the recorder's health", () => {
  it("says that all is well when shifts record and nothing is missing", () => {
    expect(recorderHealth(input())).toEqual({
      checkedTs: NOW,
      recording: true,
      missing: [],
      problems: [],
      shiftMinutes: 11,
      shiftsAtOnce: 3,
      // Two connections a shift: the contracts and the official index.
      kalshiConnections: 6,
      secondCopy: true,
      shiftsAlive: 2,
      shifts: FACTS.shifts,
      streams: FACTS.streams,
      nightly: FACTS.nightly,
      server: null,
      clock: null,
    })
  })

  it("is about the server once a recorder there writes into the store, whatever the shifts are missing", () => {
    const facts = { ...FACTS, shifts: [], server: SERVER }
    const health = recorderHealth(
      input({
        facts,
        keyProblem: "There is no API key.",
        hasCronSecret: false,
        oneCopyWhy: NO_SECOND_COPY,
      })
    )
    expect(health).toMatchObject({
      recording: true,
      missing: [],
      problems: [],
      kalshiConnections: 2,
      secondCopy: true,
      nightly: SERVER.nightly,
      server: SERVER,
    })
  })

  it("shows the hours that the server stored, not those of the shifts from before it", () => {
    const stored = {
      stored: 24,
      missing: [],
      withGaps: 3,
      withOneCopy: 24,
    }
    const facts = {
      ...FACTS,
      shifts: [],
      // What the shifts left behind: nothing of the last day, and parts that wait.
      streams: [
        stream("KXBTC15M", {
          shiftsAlive: 0,
          newestPartAgeMs: null,
          partsWaiting: 525,
          hoursWaiting: ["2026-12-31T22"],
          hoursPacked: 0,
          hoursMissing: ["2027-01-05T13"],
        }),
      ],
      server: {
        ...SERVER,
        hours: [
          { stream: "KXBTC15M", ...stored },
          { stream: "KXDOGE15M", ...stored },
        ],
      },
    }
    const health = recorderHealth(input({ facts }))
    expect(health.problems).toEqual([])
    expect(health.streams).toMatchObject([
      {
        stream: "KXBTC15M",
        hoursPacked: 24,
        hoursMissing: [],
        hoursWithGaps: 3,
        partsWaiting: 525,
        hoursWaiting: ["2026-12-31T22"],
      },
      { stream: "KXDOGE15M", hoursPacked: 24, partsWaiting: 0 },
    ])
  })

  it("makes a problem of an hour that the server did not store, and of what it warns about", () => {
    const lost = (stream: string, missing: string[]) => ({
      stream,
      stored: 24 - missing.length,
      missing,
      withGaps: 0,
      withOneCopy: 0,
    })
    const server = {
      ...SERVER,
      warnings: ["The disk will be full in about 3 days."],
      hours: [
        lost("KXBTC15M", ["2027-01-05T13", "2027-01-05T14"]),
        lost("KXETH15M", ["2027-01-05T13", "2027-01-05T14"]),
        lost("SPOT", ["2027-01-05T20"]),
        lost("INDEX", []),
      ],
    }
    expect(
      recorderHealth(input({ facts: { ...FACTS, shifts: [], server } }))
        .problems
    ).toEqual([
      "The disk will be full in about 3 days.",
      "These hours (UTC) are not stored for KXBTC15M, KXETH15M: 2027-01-05T13, 2027-01-05T14. Look at the recorder's log on the server.",
      "This hour (UTC) is not stored for SPOT: 2027-01-05T20. Look at the recorder's log on the server.",
    ])
  })

  it("does not believe a server that has gone silent", () => {
    const server = { ...SERVER, ts: NOW - 12 * MINUTE }
    const health = recorderHealth(
      input({ facts: { ...FACTS, shifts: [], server } })
    )
    expect(health.recording).toBe(false)
    expect(health.problems).toEqual([
      "The recorder on the server has said nothing for 12 minutes. It is down, or it cannot reach the store. What follows is its last report.",
    ])
  })

  it("says so when the server and the shifts record at the same time, and takes one copy on the server as a choice", () => {
    const server = { ...SERVER, secondCopy: false }
    const health = recorderHealth(input({ facts: { ...FACTS, server } }))
    expect(health.problems).toEqual([
      expect.stringContaining(
        "Shifts on Vercel are recording as well as the server"
      ),
    ])
    expect(health.secondCopy).toBe(false)
    expect(health.missing).toEqual([])
  })

  it("lists what is not set up: the store, the key, the secret and the second copy", () => {
    const health = recorderHealth(
      input({
        facts: null,
        keyProblem: "There is no API key.",
        hasCronSecret: false,
        oneCopyWhy: NO_SECOND_COPY,
      })
    )
    expect(health.recording).toBe(false)
    expect(health.secondCopy).toBe(false)
    expect(health.missing).toEqual([
      "The Blob store is not connected, so nothing can be recorded. Connect a private Blob store to the project on Vercel and deploy again.",
      "There is no API key. Set KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY to a read-only key and deploy again. Nothing is recorded without it.",
      "CRON_SECRET is not set, so no shift is started and nothing is packed. Add it to the project's settings on Vercel and deploy again.",
      NO_SECOND_COPY,
    ])
    expect(health).toMatchObject({ shifts: [], streams: [], nightly: null })
  })

  it("says so when a setting names an exchange that must never be recorded", () => {
    const health = recorderHealth(
      input({
        forbidden:
          "RECORDER_FAMILIES names gemini, which must never be recorded. Remove it.",
      })
    )
    expect(health.recording).toBe(false)
    expect(health.missing).toEqual([
      "Nothing is recorded. RECORDER_FAMILIES names gemini, which must never be recorded. Remove it.",
    ])
  })

  it("shows what a shift reported, such as Kalshi refusing a connection, once", () => {
    const refused = "Kalshi refused the connection: too many connections."
    const health = recorderHealth(
      input({
        settingsProblems: ['RECORDER_VERIFY_SECONDS is "often".'],
        facts: {
          ...FACTS,
          shifts: [
            shift({ problems: [refused], connected: false }),
            shift({ problems: [refused] }),
          ],
        },
      })
    )
    expect(health.problems).toEqual([
      'RECORDER_VERIFY_SECONDS is "often".',
      refused,
    ])
  })

  it("says when no shift is recording", () => {
    const health = recorderHealth(
      input({
        facts: {
          ...FACTS,
          shifts: [shift({ alive: false, ended: true })],
          streams: [stream("KXBTC15M", { shiftsAlive: 0 })],
        },
      })
    )
    expect(health.recording).toBe(false)
    expect(health.shiftsAlive).toBe(0)
    expect(health.problems).toEqual([
      "No shift is recording right now. Vercel starts one every five minutes: look at the record job's last answers.",
    ])
  })

  it("names the streams no part was written for, and hours that wait too long", () => {
    const health = recorderHealth(
      input({
        facts: {
          ...FACTS,
          streams: [
            stream("KXBTC15M"),
            stream("INDEX", { newestPartAgeMs: 5 * MINUTE }),
            stream("SPOT", { shiftsAlive: 0, newestPartAgeMs: null }),
            stream("KXBTCD", {
              hoursWaiting: [
                "2027-01-06T03",
                "2027-01-06T04",
                "2027-01-06T05",
                "2027-01-06T06",
              ],
            }),
          ],
        },
      })
    )
    expect(health.problems).toEqual([
      "No part was written in the last minute for INDEX, SPOT.",
      "2 hours wait to be packed for longer than usual. Look at the pack job's last answer.",
    ])
  })

  it("says when the store could not be read, without calling it missing", () => {
    const health = recorderHealth(
      input({ facts: null, readProblem: "The store did not answer." })
    )
    expect(health.missing).toEqual([])
    expect(health.problems).toEqual([
      "The store could not be read. The store did not answer.",
    ])
  })

  it("counts the connections a shorter shift needs", () => {
    expect(recorderHealth(input({ minutes: 6 }))).toMatchObject({
      shiftMinutes: 6,
      shiftsAtOnce: 2,
      kalshiConnections: 4,
    })
    expect(recorderHealth(input({ minutes: 5 })).kalshiConnections).toBe(2)
  })

  it("says how far the clock of the server was off and how long ago that was measured", () => {
    const clock = {
      measuredTs: NOW - 50_000,
      offsetUs: -1.311,
      errorUs: 91.788,
      source: "169.254.169.123",
      stratum: 2,
      synchronised: true,
      unknown: null,
      lastStep: null,
    }
    const of = (server: ServerFacts) =>
      recorderHealth(input({ facts: { ...FACTS, shifts: [], server } })).clock
    expect(of({ ...SERVER, clock })).toEqual({ ...clock, ageMs: 50_000 })
    // Never measured is not the same as measured just now.
    const never = { ...clock, measuredTs: null, offsetUs: null, errorUs: null }
    expect(of({ ...SERVER, clock: never })?.ageMs).toBeNull()
    // A recorder from before this does not say.
    expect(of(SERVER)).toBeNull()
  })
})
