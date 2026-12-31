import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { TrendBars, type TrendWeek, TrendWord } from "@ktrader/ui/kit/trend"
import { TrendChart } from "@ktrader/ui/kit/trend-chart"

const CENT = 100
const day = (n: number) => `2026-12-${String(n).padStart(2, "0")}`
const week = (n: number, cents: number, trades = 20): TrendWeek => ({
  ...{ last: day(n), trades, net: cents * CENT },
})
/** Four weeks: a loss, none, and two that won. */
const WEEKS = [week(9, -2), week(16, 0, 0), week(23, 3), week(30, 5)]

it("says the trend with a word, not only with a colour", () => {
  expect(renderToStaticMarkup(<TrendWord kind="improving" />)).toContain(
    "Improving"
  )
  expect(renderToStaticMarkup(<TrendWord kind="fading" />)).toContain(
    "Getting worse"
  )
})

describe("the small bars of a row", () => {
  const bars = (weeks: TrendWeek[]) =>
    [
      ...renderToStaticMarkup(<TrendBars weeks={weeks} newest={2} />).matchAll(
        /<rect[^>]*y="([\d.]+)"[^>]*height="([\d.]+)"[^>]*class="([^"]*)"/g
      ),
    ].map(([, y, height, look = ""]) => ({
      top: Number(y),
      bottom: Number(y) + Number(height),
      isUp: look.includes("fill-up-mark"),
      isPale: look.includes("opacity"),
    }))

  it("stand on one line, up for a week that won and down for one that lost", () => {
    const [lost, won, best] = bars(WEEKS)
    // The week without a trade has no bar.
    expect(bars(WEEKS)).toHaveLength(3)
    expect(lost).toMatchObject({ isUp: false, isPale: true })
    expect(won).toMatchObject({ isUp: true, isPale: false })
    expect(lost?.top).toBeCloseTo(won?.bottom ?? 0)
    expect(best?.top).toBeLessThan(won?.top ?? 0)
  })

  it("stay inside when every week lost, or none had a trade", () => {
    for (const { top, bottom } of bars([week(23, -3), week(30, -9)])) {
      expect(top).toBeGreaterThanOrEqual(0)
      expect(bottom).toBeLessThanOrEqual(32)
    }
    expect(bars([week(30, 0, 0)])).toEqual([])
  })
})

describe("the chart of the weeks", () => {
  const draw = (more: Partial<Parameters<typeof TrendChart>[0]> = {}) =>
    renderToStaticMarkup(
      <TrendChart
        weeks={WEEKS}
        trend={{
          recent: { trades: 40, net: 4 * CENT },
          before: { trades: 20, net: -2 * CENT },
        }}
        newest={2}
        bots={[]}
        label="Mine on Bitcoin"
        {...more}
      />
    )

  it("reads out the newest week, and has every week in its table", () => {
    const markup = draw()
    expect(markup).toContain(
      'aria-valuetext="Week to Dec 30: Test +5.0¢ a contract"'
    )
    for (const text of ["Dec 9", "−2.0¢", "Dec 23", "+3.0¢"])
      expect(markup).toContain(text)
    expect(markup).toContain("Average of the last 2 weeks, and of the 2 before")
  })

  it("draws what each bot made as dots in the same weeks", () => {
    const paper = [
      week(9, 0, 0),
      week(16, 0, 0),
      week(23, 0, 0),
      week(30, -4, 3),
    ]
    const markup = draw({
      bots: [{ side: "paper", label: "Paper", weeks: paper }],
    })
    expect(markup).toContain("Paper −4.0¢ a contract")
    expect(markup.split("rounded-full ring-2")).toHaveLength(2)
  })

  it("shows the trades of a bot without a test, and nothing without a trade", () => {
    const paper = [week(30, -4, 3)]
    const alone = draw({
      ...{ weeks: null, trend: null, newest: 1 },
      bots: [{ side: "paper", label: "Paper", weeks: paper }],
    })
    expect(alone).toContain("Week to Dec 30: Paper −4.0¢ a contract")
    expect(alone).not.toContain("Test")
    expect(draw({ weeks: [week(30, 0, 0)], trend: null })).toBe("")
  })
})
