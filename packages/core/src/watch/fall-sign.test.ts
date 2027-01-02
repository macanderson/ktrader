import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import { fallOn, fallStep, fallWindow } from "./fall-sign"
import type { FallDay, FallSignRule } from "./fall-sign"

const RULE: FallSignRule & { firstPlace: number } = {
  oldDays: 56,
  newDays: 3,
  leastSame: 10,
  firstPlace: 60,
  line: 0.5,
}
const KINDS = ["quiet", "middle", "wild"]
const LEVELS = [0.3, 0.4, 0.5]

/** Days whose gaps spread as is usual for their kind, times `of(place)`. */
const daysOf = (n: number, of: (place: number) => number = () => 1) =>
  Array.from({ length: n }, (_, place): FallDay => ({
    place,
    kind: KINDS[place % 3] ?? "",
    spread: (LEVELS[place % 3] ?? 0) * of(place),
  }))
const half = (from: number) => (place: number) => (place < from ? 1 : 0.5)

describe("how far the gap fell", () => {
  it("is the size of the fall, whatever the kinds of the new days are", () => {
    for (const last of [70, 71, 72])
      expect(fallOn(RULE, daysOf(last + 1, half(last - 2)), last)).toBeCloseTo(
        Math.log(2),
        12
      )
    expect(fallOn(RULE, daysOf(80), 79)).toBeCloseTo(0, 12)
    expect(
      fallOn(
        RULE,
        daysOf(80, (p) => (p < 77 ? 1 : 2)),
        79
      )
    ).toBeCloseTo(-Math.log(2), 12)
    // One of the three new days has halved.
    expect(fallOn(RULE, daysOf(80, half(79)), 79)).toBeCloseTo(
      Math.log(2) / 3,
      12
    )
  })

  it("reads no day after the one that it judges, and none from before its window", () => {
    const days = daysOf(80)
    const wild = { kind: "quiet", spread: 1e-6 }
    const others = [
      ...days.slice(0, 70),
      { ...wild, place: 70 },
      ...Array.from({ length: 11 }, (_, at) => ({ ...wild, place: at - 20 })),
    ]
    expect(fallOn(RULE, others, 69)).toBe(fallOn(RULE, days, 69))
  })

  it("is the median of the old days, so a wild one among them moves nothing", () => {
    const days = daysOf(80).map((day) =>
      day.place === 50 ? { ...day, spread: 1e-9 } : day
    )
    expect(fallOn(RULE, days, 79)).toBeCloseTo(0, 12)
  })

  it("is refused without enough old days, without enough of a kind and without enough new ones", () => {
    const all = daysOf(80, half(77))
    const without = (...places: number[]) =>
      fallOn(
        RULE,
        all.filter(({ place }) => !places.includes(place)),
        79
      )
    // Two of the three new days are enough.
    expect(without(79)).toBeCloseTo(Math.log(2), 12)
    expect(without(78, 79)).toBeNull()
    // The old days are 21 to 76, and 42 of them are enough.
    const first = (n: number) => Array.from({ length: n }, (_, at) => 21 + at)
    expect(without(...first(14))).not.toBeNull()
    expect(without(...first(15))).toBeNull()
    // Nine old days of two of the three kinds: both of their new days say nothing.
    const few = all.map((day) =>
      day.place < 77 && day.kind !== "quiet" && day.place % 2 === 0
        ? { ...day, kind: "quiet" }
        : day
    )
    expect(fallOn({ ...RULE, leastSame: 11 }, few, 79)).toBeNull()
  })
})

describe("one day of the sign", () => {
  it("rings at its line, and is blind until its whole window lies after that", () => {
    const days = daysOf(200, half(100))
    const rang: number[] = []
    const seen = new Map<string, number>()
    for (let place = 0; place < 200; place++) {
      const step = fallStep(RULE, days, place, rang.at(-1) ?? null)
      seen.set(step.outcome, (seen.get(step.outcome) ?? 0) + 1)
      expect(step.share).toBe(
        step.outcome === "counted"
          ? Math.min(
              1,
              Math.max(0, (fallOn(RULE, days, place) ?? 0) / RULE.line)
            )
          : 0
      )
      if (step.alarm) rang.push(place)
    }
    // Two of three days at half make 0.46, three make 0.69.
    expect(rang).toEqual([102])
    expect(Object.fromEntries(seen)).toEqual({
      before_first: 60,
      counted: 200 - 60 - (fallWindow(RULE) - 1),
      blind: fallWindow(RULE) - 1,
    })
  })

  it("refuses a day that it cannot judge, and never rings on it", () => {
    expect(fallStep(RULE, [], 60, null)).toEqual({
      outcome: "refused",
      share: 0,
      alarm: false,
    })
  })

  it("keeps to its line when the level moves slowly by itself, where a rank rings all the time", () => {
    // A level that leans on the day before by 0.99 and a rest: what gap-sign-lean.ts calls a level that moves over weeks.
    const random = createRandom(7)
    const normal = () => random.normal()
    let slow = normal()
    const logs = Array.from({ length: 20_000 }, () => {
      slow = 0.99 * slow + Math.sqrt(1 - 0.99 ** 2) * normal()
      return 0.13 * slow + 0.1 * normal()
    })
    const days = daysOf(logs.length, (place) => Math.exp(logs[place] ?? 0))
    let last: number | null = null
    let alarms = 0
    for (let place = 60; place < days.length; place++) {
      const near = days.slice(Math.max(0, place - 70), place + 1)
      if (!fallStep({ ...RULE, line: 0.6 }, near, place, last).alarm) continue
      last = place
      alarms++
    }
    expect(alarms).toBeLessThanOrEqual(20_000 / 2_922)
  })
})
