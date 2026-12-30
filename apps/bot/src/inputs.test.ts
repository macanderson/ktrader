import type { EngineInputs } from "@ktrader/core/live/engine"
import { describe, expect, it } from "vitest"

import { inputNews, learnedNews, seriesTraded } from "./inputs"

type Learned = EngineInputs["learned"][string]

const learned = (day: number): Learned => ({
  first: 1,
  day,
  before: [],
  today: [],
})

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 30, 12)
/** What was read about these series, each behind by so many hours. */
const read = (behind: Record<string, number>) => ({
  learned: Object.fromEntries(
    Object.keys(behind).map((series) => [series, learned(5)])
  ),
  through: Object.fromEntries(
    Object.entries(behind).map(([series, hours]) => [
      series,
      NOW - hours * HOUR,
    ])
  ),
})

describe("what was learned", () => {
  it("is missed when its document is gone, until it is back", () => {
    const problemOf = learnedNews()
    const both = read({ A: 1, B: 1 })
    expect(problemOf(both, [], NOW)).toBe(null)
    expect(problemOf(read({ A: 1 }), [], NOW)).toContain(
      "about B is gone or damaged. The odds there fall back to Kalshi's price"
    )
    expect(problemOf(read({}), [], NOW)).toContain(
      "about A and B is gone or damaged"
    )
    expect(problemOf(both, [], NOW)).toBe(null)
  })

  it("is called old after a day and a half, until something new is learned", () => {
    const problemOf = learnedNews()
    expect(problemOf(read({ A: 1, B: 1 }), ["A"], NOW)).toBe(null)
    expect(problemOf(read({ A: 36, B: 1 }), ["A"], NOW)).toBe(null)
    const old = problemOf(read({ A: 37, B: 1 }), ["A"], NOW)
    expect(old).toContain("learned about A since 2026-12-28 23:00 UTC")
    expect(old).toContain("Look at the web app's scheduled jobs")
    // The same words as long as it lasts.
    const later = { ...read({ A: 37, B: 1 }) }
    expect(problemOf(later, ["A"], NOW + HOUR)).toBe(old)
    expect(problemOf(read({ A: 0, B: 1 }), ["A"], NOW)).toBe(null)
  })

  it("may be old where the bot does not trade", () => {
    expect(learnedNews()(read({ A: 1, B: 900 }), ["A"], NOW)).toBe(null)
  })

  it("is missed at the first read where the bot trades", () => {
    expect(learnedNews()(read({ B: 1 }), ["A"], NOW)).toContain(
      "about A is gone or damaged"
    )
  })

  it("is missed when there is none at all", () => {
    expect(learnedNews()(read({}), ["A"], NOW)).toContain(
      "Nothing that was learned"
    )
  })
})

it("knows which series a rule trades", () => {
  expect(seriesTraded("updown")).toEqual(["KXBTC15M"])
  expect(seriesTraded("above")).toEqual(["KXBTCD"])
  expect(seriesTraded("range")).toEqual([])
})

describe("the news about an input", () => {
  it("is told once an hour while it fails, and once when it works again", () => {
    const lines: string[] = []
    const tell = inputNews((level, message) => {
      lines.push(`${level} ${message}`)
    }, "The news calendar")
    tell(null, 0)
    tell("No answer.", 60_000)
    tell("No answer.", 120_000)
    tell("No answer.", 3_660_000)
    tell(null, 3_720_000)
    tell(null, 3_780_000)
    expect(lines).toEqual([
      "warn The news calendar: No answer.",
      "warn The news calendar: No answer.",
      "info The news calendar can be read again.",
    ])
  })
})
