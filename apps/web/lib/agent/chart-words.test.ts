import type { Chart, ChartSeries } from "@ktrader/capabilities/chart"
import { expect, it } from "vitest"

import { inUnit, readAt, secondOf, tableOf, underPointer } from "./chart-words"

const NOON = Date.UTC(2026, 11, 28, 17)
const MINUTE = 60_000
const line: ChartSeries = {
  label: "Average",
  hue: "line-1",
  style: "line",
  points: [
    { ts: NOON, value: 90_000 },
    { ts: NOON + MINUTE, value: null },
    { ts: NOON + 2 * MINUTE, value: 90_100.5 },
  ],
}

it("writes each unit as people read it", () => {
  expect(inUnit(-12.5, "dollars")).toBe("−$12.50")
  expect(inUnit(63, "cents")).toBe("63.0¢")
  expect(inUnit(41.25, "percent")).toBe("41.3%")
  expect(inUnit(1_200, "contracts")).toBe("1,200")
})

it("reads the moment under the pointer, and the last one without it", () => {
  expect(readAt(line, "dollars", NOON + 30_000)).toBe("$90,000.00")
  expect(readAt(line, "dollars", NOON + MINUTE)).toBe("–")
  expect(readAt(line, "dollars", null)).toBe("$90,100.50")
  expect(readAt(line, "dollars", NOON - 1)).toBe("–")
})

it("reads the point under the pointer when it lies between two seconds", () => {
  const points = [1, 2, 3].map((value) => ({
    ts: NOON + value * MINUTE + 214,
    value,
  }))
  expect(
    points.map(({ ts }) =>
      readAt({ ...line, points }, "dollars", underPointer(secondOf(ts)))
    )
  ).toEqual(["$1.00", "$2.00", "$3.00"])
})

it("puts every series into one table, newest first", () => {
  const chart: Chart = {
    title: "Bitcoin",
    note: null,
    sources: [],
    ts: NOON,
    panes: [
      { unit: "dollars", levels: [], series: [line] },
      {
        unit: "index",
        levels: [],
        series: [{ ...line, label: "RSI", points: [{ ts: NOON, value: 55 }] }],
      },
    ],
  }
  expect(tableOf(chart)).toEqual({
    head: ["Time", "Average", "RSI"],
    rows: [
      ["Dec 28, 12:02 PM", "$90,100.50", "55.0"],
      ["Dec 28, 12:01 PM", "–", "55.0"],
      ["Dec 28, 12:00 PM", "$90,000.00", "55.0"],
    ],
  })
})
