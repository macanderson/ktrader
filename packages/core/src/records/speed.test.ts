import { describe, expect, it } from "vitest"

import {
  countSpeed,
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
    const { day } = speedReport(counted([{ write: 249 }]), NOW)
    expect(day.write).toEqual({ count: 1, middleMs: 200, slowMs: 200 })
  })

  it("leaves out what nobody could measure", () => {
    expect(countSpeed(null, NOW, { index: null, price: NaN })).toBeNull()
    const counts = counted([{ index: 500, price: null }])
    expect(countSpeed(counts, NOW, {})).toBe(counts)
    expect(Object.keys(speedReport(counts, NOW).day)).toEqual(["index"])
  })

  it("counts long times by the second, and none as longer than a minute", () => {
    const { day } = speedReport(
      counted([{ price: 12_400 }, { price: 3 * HOUR }]),
      NOW
    )
    expect(day.price).toEqual({ count: 2, middleMs: 12_000, slowMs: 60_000 })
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

  it("names the slowest step by its middle, and never the age of the price", () => {
    const report = speedReport(
      counted([{ index: 400, price: 30_000, write: 700, send: 0 }]),
      NOW
    )
    expect(slowestStep(report)).toBe("write")
    expect(slowestStep({ day: {} })).toBeNull()
  })

  it("reads back what was saved, and leaves out what is damaged", () => {
    const counts = counted([{ index: 400, write: 700 }])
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
      readSpeedReport({ sinceTs: NOW, day: { index: { count: 1 }, write: 3 } })
    ).toEqual({ sinceTs: NOW, day: {} })
    expect(readSpeedReport(null)).toBeNull()
  })
})
