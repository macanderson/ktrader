import { describe, expect, it } from "vitest"

import {
  countSpeed,
  latenessOf,
  readSpeed,
  readSpeedReport,
  slowestStep,
  speedReport,
} from "./speed"
import type { SpeedCounts, Times } from "./speed"

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 30, 12, 30)

const counted = (
  times: readonly Times[],
  now = NOW,
  before: SpeedCounts | null = null
): SpeedCounts => {
  let counts = before
  for (const one of times) counts = countSpeed(counts, now, one)
  if (counts === null) throw new Error("Nothing was counted.")
  return counts
}

describe("how fast the bot is", () => {
  it("tells the middle and the slowest tenth, to a tenth of a second", () => {
    const times = [90, 110, 210, 290, 320, 410, 480, 640, 1_130, 4_260]
    const { day } = speedReport(counted(times.map((index) => ({ index }))), NOW)
    expect(day).toEqual({ index: { count: 10, middleMs: 300, slowMs: 4_300 } })
  })

  it("tells of a single time", () => {
    const { day } = speedReport(counted([{ saved: 249 }]), NOW)
    expect(day.saved).toEqual({ count: 1, middleMs: 200, slowMs: 200 })
  })

  it("leaves out what nobody could measure", () => {
    expect(countSpeed(null, NOW, { index: null, minute: NaN })).toBeNull()
    const counts = counted([{ index: 500, minute: null }])
    expect(countSpeed(counts, NOW, {})).toBe(counts)
    expect(Object.keys(speedReport(counts, NOW).day)).toEqual(["index"])
  })

  it("counts long times by the second, and none as longer than ten minutes", () => {
    const { day } = speedReport(
      counted([{ minute: 59_400 }, { minute: 3 * HOUR }]),
      NOW
    )
    expect(day.minute).toEqual({ count: 2, middleMs: 59_000, slowMs: 600_000 })
  })

  it("forgets what is older than a day", () => {
    const first = counted([{ index: 5_000 }], NOW - 23 * HOUR)
    const both = counted([{ index: 1_000 }], NOW, first)
    expect(speedReport(both, NOW).day.index?.count).toBe(2)
    expect(speedReport(both, NOW + HOUR).day.index).toEqual({
      count: 1,
      middleMs: 1_000,
      slowMs: 1_000,
    })
    expect(counted([{ index: 0 }], NOW + HOUR, both).hours).toHaveLength(2)
  })

  it("counts an index that was ahead of the price as no delay", () => {
    const { day } = speedReport(counted([{ index: -300 }]), NOW)
    expect(day.index).toEqual({ count: 1, middleMs: 0, slowMs: 0 })
  })

  it("takes how late the numbers were from the view of a market", () => {
    expect(latenessOf({ indexDelayMs: 1_200, minuteAgeMs: 59_000 })).toEqual({
      index: 1_200,
      minute: 59_000,
    })
    expect(latenessOf({})).toEqual({ index: null, minute: null })
  })

  it("names the slowest step by its middle, and never the age of the minute", () => {
    const report = speedReport(
      counted([{ index: 400, minute: 59_000, saved: 700, sent: 0 }]),
      NOW
    )
    expect(slowestStep(report)).toBe("saved")
  })

  it("names none while there is nothing to compare", () => {
    expect(slowestStep({ day: {} })).toBeNull()
    const report = speedReport(counted([{ index: 400, minute: 0 }]), NOW)
    expect(slowestStep(report)).toBeNull()
  })

  it("reads back what was saved, and leaves out what is damaged", () => {
    const counts = counted([{ index: 400, saved: 700 }])
    expect(readSpeed(JSON.parse(JSON.stringify(counts)))).toEqual(counts)
    expect(readSpeed(undefined)).toBeNull()
    expect(
      readSpeed({
        sinceTs: NOW,
        hours: [
          null,
          { ts: "x" },
          {
            ts: NOW,
            steps: { index: { 400: 1, soon: 2, 500: "3" }, other: 1 },
          },
        ],
      })
    ).toEqual({
      sinceTs: NOW,
      hours: [{ ts: NOW, steps: { index: { 400: 1 } } }],
    })
    const report = speedReport(counts, NOW)
    expect(readSpeedReport(JSON.parse(JSON.stringify(report)))).toEqual(report)
    expect(
      readSpeedReport({ sinceTs: NOW, day: { index: { count: 1 }, saved: 3 } })
    ).toEqual({ sinceTs: NOW, day: {} })
    expect(readSpeedReport(null)).toBeNull()
  })
})
