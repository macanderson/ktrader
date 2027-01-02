import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { DirectionMark } from "@ktrader/ui/kit/direction"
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

describe("EquityChart of whole days", () => {
  /** Noon in New York on 28 and 29 December 2026. */
  const days = [28, 29].map((day, at) => ({
    ts: Date.UTC(2026, 11, day, 17),
    pnl: at * 1_000_000,
  }))
  const text = (isDaily: boolean) =>
    renderToStaticMarkup(<EquityChart points={days} isDaily={isDaily} />)
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")

  it("names the day alone, because the time of day says nothing about it", () => {
    expect(text(true)).toContain("Dec 29, 2026 +$1.00")
    expect(text(true)).not.toContain("12:00")
    // A point in time keeps its time.
    expect(text(false)).toContain("Dec 29, 2026, 12:00 PM +$1.00")
  })
})

describe("EquityChart at zero", () => {
  const caption = (pnl: number, start?: number) =>
    /<figcaption.*?<\/figcaption>/.exec(
      renderToStaticMarkup(
        <EquityChart points={[{ ts: OPEN, pnl }]} start={start} />
      )
    )?.[0] ?? ""

  it("gives an amount that reads as nothing no colour of a win or a loss", () => {
    for (const pnl of [0, 4_000, -4_000]) {
      expect(caption(pnl)).toContain(">$0.00<")
      expect(caption(pnl)).not.toMatch(/text-(up|down)/)
    }
    expect(caption(6_000)).toMatch(/text-up[^>]*>\+\$0\.01</)
    expect(caption(-6_000)).toMatch(/text-down[^>]*>−\$0\.01</)
  })
})

describe("EquityChart of an account", () => {
  it("says what the account was worth, without a sign", () => {
    const markup = renderToStaticMarkup(
      <EquityChart
        points={points}
        start={100_000_000}
        label="What the account was worth"
      />
    )
    // Thirty cents up on a hundred dollars, and five cents down on the way.
    expect(markup).toContain("$100.30")
    expect(markup).toContain("$99.95")
    expect(markup).toContain("Worth")
    expect(markup).not.toContain("+$")
  })

  it("marks a gain and a loss with more than their colour", () => {
    const caption = (dollars: number, start?: number) =>
      /<figcaption.*?<\/figcaption>/.exec(
        renderToStaticMarkup(
          <EquityChart
            points={[{ ts: OPEN, pnl: dollars * 1_000_000 }]}
            start={start}
          />
        )
      )?.[0] ?? ""
    const mark = (direction: "up" | "down") =>
      /<path.*<\/svg>/.exec(
        renderToStaticMarkup(<DirectionMark direction={direction} />)
      )?.[0]
    expect(caption(-5, 100_000_000)).toContain(`${mark("down")}$95.00`)
    expect(caption(5, 100_000_000)).toContain(`${mark("up")}$105.00`)
    expect(caption(0, 100_000_000)).not.toContain("<svg")
    // A profit has its sign, which is enough.
    expect(caption(-5)).not.toContain("<svg")
  })

  it("gives every line of the grid an exact amount of its own", () => {
    const labels = (start: number, high: number, low: number) =>
      [
        ...renderToStaticMarkup(
          <EquityChart
            points={[high, low].map((dollars, i) => ({
              ts: OPEN + i * MINUTE,
              pnl: dollars * 1_000_000,
            }))}
            start={start * 1_000_000}
            table={false}
          />
        ).matchAll(/-translate-y-1\/2 whitespace-nowrap[^>]*>([^<]*)</g),
      ].map(([, label]) => label)
    expect(labels(1_000, 12, -3)).toEqual(["$1,000", "$1,005", "$1,010"])
    expect(labels(10_000, 12, -10)).toEqual(["$9,990", "$10,000", "$10,010"])
    expect(labels(10_000, 90, -60)).toEqual([
      "$9,950",
      "$10,000",
      "$10,050",
      "$10,100",
    ])
    // The short form stays where it says the same.
    expect(labels(10_000, 900, -600)).toEqual([
      "$9.5K",
      "$10K",
      "$10.5K",
      "$11K",
    ])
  })
})
