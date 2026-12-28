import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { EquityChart } from "@ktrader/ui/kit/equity-chart"

/** 9 December 2026, 2:15 PM in New York. */
const OPEN = Date.UTC(2026, 11, 9, 19, 15)
const MINUTE = 60_000
const points = [0, 12, -5, 30].map((cents, i) => ({
  ts: OPEN + i * MINUTE,
  pnl: cents * 10_000,
}))

describe("EquityChart beside a table of its own", () => {
  it("offers its numbers as a table unless told that one stands next to it", () => {
    const alone = renderToStaticMarkup(<EquityChart points={points} />)
    const beside = renderToStaticMarkup(
      <EquityChart points={points} table={false} />
    )
    expect(alone).toContain("Show as a table")
    expect(alone).toContain("<table")
    expect(beside).not.toContain("Show as a table")
    expect(beside).not.toContain("<table")
  })

  it("draws the same line and keeps its name either way", () => {
    const line = (markup: string) => /<svg[\s\S]*<\/svg>/.exec(markup)?.[0]
    const alone = renderToStaticMarkup(
      <EquityChart points={points} label="Profit of the test" />
    )
    const beside = renderToStaticMarkup(
      <EquityChart points={points} label="Profit of the test" table={false} />
    )
    expect(line(beside)).toBeDefined()
    expect(line(beside)).toBe(line(alone))
    expect(beside).toContain("Profit of the test")
  })
})
