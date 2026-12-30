import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { EdgeChart } from "@ktrader/ui/kit/edge-chart"

const DAY = 86_400_000
/** 1 September 2026, 8 AM in New York. */
const FIRST = Date.UTC(2026, 8, 1, 12)

const text = (markup: string): string =>
  markup
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
/** One point a day, or on the days after the first that are given. Amounts in price units. */
const chart = (nets: readonly number[], on?: readonly number[]): string =>
  renderToStaticMarkup(
    <EdgeChart
      days={30}
      points={nets.map((net, i) => ({
        ts: FIRST + (on?.[i] ?? i) * DAY,
        net,
        margin: 150,
      }))}
    />
  )
/** What stands beside the plot, top to bottom. */
const amounts = (markup: string): string[] =>
  [
    ...markup.matchAll(
      /<span class="absolute left-2[^>]*style="top:([\d.-]+)%">([^<]*)</g
    ),
  ]
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map((found) => found[2] ?? "")
/** Where each line of the plot starts. */
const starts = (markup: string): number => {
  const line = /<path d="([^"]*)"[^>]*stroke-width/.exec(markup)?.[1] ?? ""
  return line.split("M").length - 1
}

describe("EdgeChart", () => {
  it("says what a contract made up to the newest day, with a sign", () => {
    expect(text(chart([990, 660, 330]))).toMatch(
      /^\+\$0\.033 a contract 30 days up to Sep 3 /
    )
    const lost = chart([990, 100, -110])
    expect(text(lost)).toMatch(/^−\$0\.011 a contract 30 days up to Sep 3 /)
    expect(lost).toContain("text-down")
  })

  it("gives an amount that reads as nothing no colour of a win", () => {
    const markup = chart([990, 3])
    expect(text(markup)).toMatch(/^\$0\.000 a contract/)
    expect(/<figcaption.*?<\/figcaption>/.exec(markup)?.[0]).not.toMatch(
      /text-(up|down)/
    )
  })

  it("can be read point by point with the keyboard", () => {
    const markup = chart([990, 330])
    expect(markup).toContain('role="slider"')
    expect(markup).toContain('tabindex="0"')
    expect(markup).toContain(
      'aria-label="What a contract made over the 30 days up to each day, one point at a time"'
    )
    expect(markup).toContain(
      'aria-valuetext="30 days up to Sep 2: +$0.033 a contract"'
    )
  })

  it("has its numbers, and how sure each one is, in a table that the keyboard can reach", () => {
    const markup = chart([990, -110])
    expect(text(/<table.*<\/table>/.exec(markup)?.[0] ?? "")).toBe(
      "What a contract made over the 30 days up to each day 30 days up to Profit a contract Most likely Sep 1, 2026 +$0.099 $0.084 to $0.114 Sep 2, 2026 −$0.011 −$0.026 to $0.004"
    )
    expect(markup).toMatch(
      /role="group" aria-label="What a contract made over the 30 days up to each day" tabindex="0"/
    )
  })

  it("marks zero, and gives no two lines the same label", () => {
    expect(amounts(chart([990, -110]))).toEqual(["+$0.10", "+$0.05", "$0"])
    expect(amounts(chart([60, -80]))).toEqual(["+$0.005", "$0", "−$0.005"])
    expect(amounts(chart([8, 3]))).toEqual(["+$0.0005", "$0"])
    for (const nets of [[1_900], [-900, 40], [8, 3], [0, 0], [-4_000]]) {
      const labels = amounts(chart(nets))
      expect(labels).toContain("$0")
      expect(new Set(labels).size).toBe(labels.length)
    }
  })

  it("draws no line over days that have no point", () => {
    expect(starts(chart([990, 660, 330]))).toBe(1)
    const broken = chart([990, 660, 330, 220], [0, 1, 40, 41])
    expect(starts(broken)).toBe(2)
    expect(broken).not.toContain("ring-background")
    // A day on its own has no line, so it gets a dot.
    const lone = chart([990, 660, 330], [0, 1, 40])
    expect(lone.split("ring-background").length - 1).toBe(1)
  })

  it("names the year once a day could be meant twice", () => {
    expect(text(chart([990, 330], [0, 60]))).toContain("up to Oct 31 ")
    expect(text(chart([990, 330], [0, 365]))).toContain("up to Sep 1, 2027 ")
  })

  it("shows nothing without a point", () => {
    expect(chart([])).toBe("")
  })
})
