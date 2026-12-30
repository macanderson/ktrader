import type { EdgePoint, Fading } from "@ktrader/core/sim/robust"
import { summarize } from "@ktrader/core/sim/stats"
import { fullDate } from "@ktrader/ui/lib/format"
import { describe, expect, it } from "vitest"

import { edgeStory } from "./edge"

const point = (day: string, net: number): EdgePoint => ({
  ...{ day, net, margin: 300, trades: 1_200, days: 30, pnl: 0 },
})
/** The best is the highest, as the engine has it. The data ends with the last point unless told otherwise. */
const story = (
  points: readonly EdgePoint[],
  {
    hasNow = true,
    window = 30,
    answer = "holding",
  }: { hasNow?: boolean; window?: number; answer?: Fading["answer"] } = {}
) =>
  edgeStory({
    edge: {
      points: [...points],
      now: (hasNow && points.at(-1)) || null,
      best: points.reduce<EdgePoint | null>(
        (best, one) => (best && best.net > one.net ? best : one),
        null
      ),
    },
    window,
    fading: {
      ...{ answer, drop: 0, margin: 0 },
      ...{ recent: summarize([]), before: summarize([]) },
    },
  })
const says = (...points: EdgePoint[]) => story(points)?.sentence
const [august, september, october] = [
  "2026-08-14",
  "2026-09-20",
  "2026-10-31",
] as const

describe("the edge in words", () => {
  it("sets what a contract makes now against its best", () => {
    expect(says(point(august, 990), point(october, 330))).toBe(
      "Over the newest 30 days a contract made $0.033. At its best it made $0.099, over the 30 days up to Aug 14."
    )
    expect(says(point(august, 990), point(october, -110))).toBe(
      "Over the newest 30 days a contract lost $0.011. At its best it made $0.099, over the 30 days up to Aug 14."
    )
    expect(says(point(august, -110), point(october, -440))).toBe(
      "Over the newest 30 days a contract lost $0.044. At its best it lost $0.011, over the 30 days up to Aug 14."
    )
  })

  it("says so when it never was better than now", () => {
    expect(says(point(august, 330), point(october, 990))).toBe(
      "Over the newest 30 days a contract made $0.099, its best over any 30 days of this test."
    )
    expect(says(point(august, -440), point(october, -110))).toBe(
      "Over the newest 30 days a contract lost $0.011, its best over any 30 days of this test."
    )
    // The two differ by less than the page shows.
    expect(says(point(august, 992), point(october, 990))).toMatch(
      /made \$0\.099, its best over any 30 days/
    )
  })

  it("calls an amount that reads as nothing even", () => {
    expect(says(point(august, 990), point(october, 3))).toBe(
      "Over the newest 30 days a contract broke even. At its best it made $0.099, over the 30 days up to Aug 14."
    )
    expect(says(point(august, -3), point(october, -110))).toBe(
      "Over the newest 30 days a contract lost $0.011. At its best it broke even, over the 30 days up to Aug 14."
    )
  })

  it("does not call an old window the newest", () => {
    const points = [point(august, 990), point(september, 330)]
    expect(story(points, { hasNow: false })?.sentence).toBe(
      "In the newest 30 days the rule traded on fewer than 5 days, too few to say what a contract makes now. At its best it made $0.099, over the 30 days up to Aug 14."
    )
  })

  it("names the days it was given, and the year where the data is that long", () => {
    const points = [point("2025-08-14", 990), point(october, 330)]
    expect(story(points, { window: 10 })?.sentence).toBe(
      "Over the newest 10 days a contract made $0.033. At its best it made $0.099, over the 10 days up to Aug 14, 2025."
    )
  })
})

describe("a fall from the best", () => {
  const fell = [point(august, 990), point(october, 330)]
  const rose = [point(august, 330), point(october, 990)]

  it("is a fading edge only when the check of the newest days says so", () => {
    expect(story(fell, { answer: "holding" })?.fall).toBe(
      "That fall can be chance: the newest 30 days are not lower than the days before them by more than chance allows."
    )
    expect(story(fell, { answer: "fading" })?.fall).toBe(
      "The edge is fading: the newest 30 days are lower than the days before them by more than chance allows."
    )
  })

  it("is not judged with too few days", () => {
    expect(story(fell, { answer: "too_few" })?.fall).toBeNull()
    expect(story(fell, { hasNow: false })?.fall).toBeNull()
  })

  it("is not spoken of when there was none", () => {
    expect(story(rose, { answer: "holding" })?.fall).toBeNull()
  })
})

describe("the line of the edge", () => {
  it("has the engine's points on their own days in New York, also when the clocks change", () => {
    const days = ["2026-10-31", "2026-11-01", "2026-11-02"]
    const points = story(days.map((day, i) => point(day, 100 * i)))?.points
    expect(points?.map(({ ts, net }) => [fullDate(ts), net])).toEqual([
      ["Oct 31, 2026", 0],
      ["Nov 1, 2026", 100],
      ["Nov 2, 2026", 200],
    ])
    // The chart joins two points that are a day apart.
    const [a, b, c] = points?.map(({ ts }) => ts) ?? []
    expect([b, c]).toEqual([(a ?? 0) + 86_400_000, (b ?? 0) + 86_400_000])
  })

  it("is not there with fewer than two points", () => {
    expect(story([])).toBeNull()
    expect(story([point(october, 330)])).toBeNull()
  })
})
