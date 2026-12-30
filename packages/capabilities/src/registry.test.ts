import { expect, it } from "vitest"

import { chartSummary } from "./chart"
import { CAPABILITIES, listAll, NAMES } from "./registry"

/**
 * What may happen without the owner's yes. A name comes onto this list only when it can
 * reach no bot, no money, no setting and nothing that is already saved.
 */
const WITHOUT_ASKING = ["backtest_run"]

it("asks the owner for every change", () => {
  expect(NAMES.filter((name) => CAPABILITIES[name].effect === "run")).toEqual(
    WITHOUT_ASKING
  )
  // A name that sounds like a change has to be one that asks.
  const CHANGES =
    /^(start|stop|set|save|assign|clear|move|commit|delete|run|look)$/
  for (const name of NAMES)
    if (name.split("_").some((word) => CHANGES.test(word)))
      expect(CAPABILITIES[name].effect, name).toBe(
        WITHOUT_ASKING.includes(name) ? "run" : "approve"
      )
})

it("lists each as a tool that every model and MCP client can read", () => {
  for (const { name, description, input } of listAll()) {
    expect(name).toMatch(/^[a-z][a-z_]{2,40}$/)
    expect(description.length).toBeGreaterThan(20)
    expect(input).toMatchObject({ type: "object", additionalProperties: false })
  }
  expect(listAll()).toHaveLength(NAMES.length)
})

it("tells a model that it cannot approve anything", () => {
  for (const name of NAMES)
    if (CAPABILITIES[name].effect === "approve")
      expect(CAPABILITIES[name].description, name).toMatch(/owner/i)
})

it("sums a chart up without its points", () => {
  const summary = chartSummary({
    title: "Bitcoin",
    note: null,
    sources: ["Bitcoin, minute by minute"],
    ts: 0,
    panes: [
      {
        unit: "dollars",
        levels: [],
        series: [
          {
            label: "Bitcoin",
            hue: "main",
            style: "line",
            points: [
              { ts: 1_000, value: 5 },
              { ts: 2_000, value: null },
              { ts: 3_000, value: 9 },
              { ts: 4_000, value: 7 },
            ],
          },
          { label: "Empty", hue: "line-1", style: "line", points: [] },
        ],
      },
    ],
  })
  expect(summary).toMatchObject({
    panes: [
      {
        series: [
          {
            points: 4,
            first: { value: 5 },
            last: { value: 7 },
            lowest: { value: 5 },
            highest: { value: 9 },
          },
          { label: "Empty", points: 0 },
        ],
      },
    ],
  })
})
