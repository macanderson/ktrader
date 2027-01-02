import type { Chart, ChartSeries } from "@ktrader/capabilities/chart"
import { expect, it } from "vitest"

import { chartHtml } from "./html"
import { SAMPLES } from "./samples"
import { csvOf, MOST_ROWS, readable, tablesOf } from "./table"
import { axisTitle, inUnit, onAxis } from "./words"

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

it("writes each unit as people read it", () => {
  expect(inUnit(-12.5, "dollars")).toBe("−$12.50")
  expect(inUnit(12.5, "profit")).toBe("+$12.50")
  expect(inUnit(63, "cents")).toBe("63.0¢")
  expect(inUnit(-0.5, "edge")).toBe("−0.50¢")
  expect(inUnit(41.25, "percent")).toBe("41.3%")
  expect(inUnit(1_200, "contracts")).toBe("1,200")
  expect(inUnit(15, "hour")).toBe("3 PM")
  expect(onAxis(0.5, "percent", 0.5)).toBe("0.5%")
  expect(onAxis(20, "profit", 10)).toBe("+$20")
  expect(axisTitle("profit", "Profit after fees")).toBe(
    "Profit after fees, in dollars"
  )
  expect(axisTitle("trades", "How many trades")).toBe("How many trades")
})

it("puts every series into one table, newest first", () => {
  const [table] = tablesOf(chart)
  expect(table && readable(table)).toEqual({
    head: ["Time", "Average, in dollars", "RSI"],
    rows: [
      ["Dec 28, 12:02 PM", "$90,100.50", "55.0"],
      ["Dec 28, 12:01 PM", "–", "55.0"],
      ["Dec 28, 12:00 PM", "$90,000.00", "55.0"],
    ],
    left: 0,
  })
})

it("thins what a person reads, and never the file", () => {
  const points = Array.from({ length: 1_000 }, (_, at) => ({
    ts: NOON + at * MINUTE,
    value: at,
  }))
  const long: Chart = {
    ...chart,
    panes: [{ unit: "index", levels: [], series: [{ ...line, points }] }],
  }
  const [table] = tablesOf(long)
  const shown = table && readable(table)
  expect(shown?.rows.length).toBeLessThanOrEqual(MOST_ROWS)
  expect((shown?.rows.length ?? 0) + (shown?.left ?? 0)).toBe(1_000)
  expect(csvOf(long).trim().split("\r\n")).toHaveLength(1_001)
})

it("writes a file that a spreadsheet reads, in New York time", () => {
  expect(csvOf(chart)).toBe(
    [
      '"Time, New York","Average, in dollars",RSI',
      "2026-12-28 12:02:00,90100.5,55",
      "2026-12-28 12:01:00,,55",
      "2026-12-28 12:00:00,90000,55",
      "",
    ].join("\r\n")
  )
})

it("never lets a name run as a formula in a spreadsheet", () => {
  const evil: Chart = {
    ...chart,
    panes: [
      {
        unit: "profit",
        across: { kind: "names", title: "Strategy", names: ['=1+1,"x"'] },
        levels: [],
        series: [{ label: "Profit", hue: "sign", style: "bars", values: [-2] }],
      },
    ],
  }
  expect(csvOf(evil)).toContain(`"'=1+1,""x""",-2`)
})

it("has a table with a number in it for every kind of chart", () => {
  for (const [name, one] of Object.entries(SAMPLES)) {
    if (name === "empty") continue
    for (const table of tablesOf(one)) {
      const { head, rows } = readable(table)
      expect(rows.length, name).toBeGreaterThan(0)
      for (const row of rows) expect(row, name).toHaveLength(head.length)
    }
  }
})

it("writes names as words and never as HTML", () => {
  const evil: Chart = {
    ...chart,
    title: "</script><img src=x onerror=alert(1)>",
    note: "<b>",
    sources: ["<i>"],
    panes: [
      {
        unit: "dollars",
        levels: [{ value: 90_000, label: "<u>" }],
        series: [{ ...line, label: "<s>" }, line],
      },
    ],
  }
  const html = chartHtml(evil)
  expect(html).not.toMatch(/<img|<b>|<i>|<u>|<s>/)
  // Only the one that ends the numbers.
  expect(html.match(/<\/script>/g)).toHaveLength(1)
})

it("asks the network for nothing", () => {
  for (const one of Object.values(SAMPLES))
    expect(
      chartHtml(one).replaceAll("http://www.w3.org/2000/svg", "")
    ).not.toMatch(/https?:|url\(|src=|href=|@import/)
})

it("says whose money it is, and when the agent made up its numbers itself", () => {
  const html = (name: string) => chartHtml(SAMPLES[name] ?? chart)
  expect(html("profit-by-strategy")).toContain("Real money")
  expect(html("profit-by-day")).toContain("Paper money")
  expect(html("given")).toContain("not from ktrader’s records")
  expect(html("empty")).toContain("There is nothing to draw yet.")
})
