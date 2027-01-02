import { describe, expect, it } from "vitest"

import { DOLLAR } from "../units"
import {
  countClosed,
  countOpened,
  countPaid,
  countTry,
  emptyDay,
  type Gap,
  type Try,
} from "./record"
import {
  gapScanReport,
  scanHealth,
  type ScanStatus,
  type ScanSwitch,
} from "./report"

const HOUR = 3_600_000
const NOW = Date.UTC(2027, 0, 4, 12)

const gap = (more: Partial<Gap> = {}): Gap => ({
  id: "g",
  line: "l",
  family: "f",
  version: 1,
  relation: "order",
  certainty: "sure",
  why: null,
  floor: 1,
  legs: [],
  qty: 1_000,
  cost: 9 * DOLLAR,
  fees: 0,
  profit: DOLLAR,
  bestProfit: DOLLAR,
  openedTs: NOW,
  closedTs: NOW + 400,
  ending: { why: "offer_gone", ticker: null },
  payTs: NOW + HOUR,
  isConfirmed: true,
  ...more,
})

const attempt = (more: Partial<Try> = {}): Try => ({
  id: "t",
  gap: "g",
  relation: "order",
  certainty: "sure",
  pace: "bot",
  purse: 100,
  seenTs: NOW,
  doneTs: NOW + 150,
  wanted: 1_000,
  sets: 1_000,
  floor: 1,
  end: "full",
  legs: [],
  setsProfit: DOLLAR,
  loneIfSold: 0,
  loneIfHeld: null,
  setsPaid: null,
  payTs: NOW + HOUR,
  ...more,
})

describe("the report of all days", () => {
  it("never adds a sure relation to one that is not", () => {
    const day = emptyDay("2027-01-04")
    for (const certainty of ["sure", "nearly_sure", "unconfirmed"] as const)
      countOpened(day, gap({ certainty }))
    const { gaps } = gapScanReport([day])
    expect(gaps.map(({ certainty, gaps }) => [certainty, gaps])).toEqual([
      ["sure", 1],
      ["nearly_sure", 1],
      ["unconfirmed", 1],
    ])
  })

  it("says how long the middle gap was open, by the upper end of its span", () => {
    const day = emptyDay("2027-01-04")
    for (const ms of [40, 400, 90_000]) {
      const one = gap({ closedTs: NOW + ms })
      countOpened(day, one)
      countClosed(day, one)
    }
    expect(gapScanReport([day]).gaps[0]).toMatchObject({
      middleMs: 500,
      isLonger: false,
      gaps: 3,
      contracts: 1_000,
      overADollar: 3,
    })
  })

  it("counts the loss of lone legs in the dollars of a day", () => {
    const days = ["2027-01-04", "2027-01-05"].map((name) => ({
      ...emptyDay(name),
      watchedMs: 12 * HOUR,
    }))
    const [first, second] = days
    if (!first || !second) throw new Error("no days")
    countTry(first, attempt())
    countTry(
      second,
      attempt({ end: "lone", setsProfit: 0, loneIfSold: -3 * DOLLAR })
    )
    countPaid(
      second,
      attempt({ end: "lone", setsPaid: 0, loneIfHeld: 2 * DOLLAR })
    )
    expect(gapScanReport(days).tries).toEqual([
      expect.objectContaining({
        pace: "bot",
        purse: 100,
        tries: 2,
        full: 1,
        lone: 1,
        aDay: -2 * DOLLAR,
        settled: 1,
        loneIfHeld: 2 * DOLLAR,
      }),
    ])
  })

  it("gives no number for a day before an hour was watched", () => {
    const day = { ...emptyDay("2027-01-04"), watchedMs: HOUR - 1 }
    countTry(day, attempt())
    expect(gapScanReport([day]).tries[0]?.aDay).toBeNull()
  })
})

describe("the health of the scanner", () => {
  const on: ScanSwitch = { isOn: true, changedTs: NOW - HOUR, changedBy: "x" }
  const status = (more: Partial<ScanStatus> = {}): ScanStatus => ({
    run: "r",
    startedTs: NOW - HOUR,
    ts: NOW - 20_000,
    state: "watching",
    problem: null,
    books: { wanted: 1, known: 1 },
    leftOut: { overLimit: 0, noRelation: 0, sealed: 0, fees: 0 },
    lines: { sure: 1, nearly_sure: 0, unconfirmed: 0 },
    series: 1,
    listedTs: NOW,
    load: { messagesASecond: 1, cpu: 0.1, memoryMb: 100, delayMs: 20 },
    open: [],
    ...more,
  })

  it("is fine while it is switched off, whatever it said last", () => {
    expect(scanHealth(null, null, NOW).state).toBe("off")
    expect(scanHealth({ ...on, isOn: false }, status(), NOW).state).toBe("off")
  })

  it("is late when it is on and silent", () => {
    expect(scanHealth(on, status({ ts: NOW - HOUR / 2 }), NOW).state).toBe(
      "late"
    )
    expect(scanHealth(on, null, NOW).state).toBe("late")
  })

  it("gives it five minutes to begin", () => {
    const justNow = { ...on, changedTs: NOW - 60_000 }
    expect(scanHealth(justNow, null, NOW).state).toBe("running")
  })

  it("passes on what it says is wrong", () => {
    expect(
      scanHealth(on, status({ state: "trouble", problem: "No list." }), NOW)
    ).toEqual({ state: "trouble", why: "No list." })
    expect(scanHealth(on, status(), NOW).state).toBe("running")
  })
})
