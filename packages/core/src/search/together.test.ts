import { describe, expect, it } from "vitest"

import { createRandom } from "../math/random"
import { bitsFor, setBit } from "./bits"
import {
  addsTo,
  chosen,
  FEWEST_SHARED_DAYS,
  groupsOf,
  independentEdges,
  pairOf,
} from "./together"
import type { Track } from "./together"

const DAYS = 200
const random = createRandom(4)
const noise = (): number[] =>
  Array.from({ length: DAYS }, () => random.normal())

/** A rule that makes `mean` a day, with trades at `rows`. */
function track(
  daily: readonly number[],
  mean: number,
  rows: readonly number[] = [],
  isTrading: (day: number) => boolean = () => true
): Track {
  const bought = bitsFor(1_000)
  for (const row of rows) setBit(bought, row)
  const traded = Uint8Array.from({ length: DAYS }, (_, day) =>
    isTrading(day) ? 1 : 0
  )
  return {
    bought,
    traded,
    growth: Float64Array.from(daily, (one, day) =>
      traded[day] ? one + mean : 0
    ),
    atRisk: new Map(),
  }
}

describe("how two rules move together", () => {
  const days = noise()
  const a = track(days, 0.2)

  it("is one for a copy, with a range", () => {
    const { daily } = pairOf(a, track(days, 0.2))
    expect(daily?.value).toBeCloseTo(1, 6)
    expect(daily?.low).toBeGreaterThan(0.9)
  })

  it("is unknown with few shared days, and never independent", () => {
    const seldom = track(
      noise(),
      0.2,
      [],
      (day) => day < FEWEST_SHARED_DAYS - 1
    )
    const figures = pairOf(a, seldom)
    expect(figures.sharedDays).toBe(FEWEST_SHARED_DAYS - 1)
    expect(figures.daily).toBeNull()
    expect(figures.worstDays).toBeNull()
  })

  it("adds up what both lose when one window goes wrong", () => {
    const yes: Track = { ...a, atRisk: new Map([[3, [-10, 90]]]) }
    const no: Track = { ...a, atRisk: new Map([[3, [20, -80]]]) }
    expect(pairOf(yes, yes).worstWindow).toBe(180)
    // One of the two always wins where they bought both sides.
    expect(pairOf(yes, no).worstWindow).toBe(10)
  })

  it("puts rules with the same trades into one group", () => {
    const one = track(days, 0.2, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const near = track(days, 0.2, [1, 2, 3, 4, 5, 6, 7, 8, 40])
    const other = track(days, 0.2, [1, 2, 50, 51, 52, 53])
    expect(groupsOf([one, near, other]).map((group) => group.length)).toEqual([
      2, 1,
    ])
  })
})

describe("who gets a place", () => {
  const days = noise()
  const there = track(days, 0.3)
  const copy = track(
    days.map((one) => one + 0.05 * random.normal()),
    0.31
  )
  const stranger = track(noise(), 0.25)

  it("is the rule that adds most, and not the best one by itself", () => {
    expect(addsTo(copy, [])).toBeGreaterThan(addsTo(stranger, []))
    expect(addsTo(stranger, [there])).toBeGreaterThan(addsTo(copy, [there]))
    const [first] = chosen([{ track: copy }, { track: stranger }], [there], 1)
    expect(first?.one.track).toBe(stranger)
  })

  it("gives five near-copies one place before a stranger gets the second", () => {
    const copies = Array.from({ length: 5 }, () => ({
      name: "copy",
      track: track(
        days.map((one) => one + 0.05 * random.normal()),
        0.3
      ),
    }))
    const places = chosen(
      [...copies, { name: "stranger", track: stranger }],
      [],
      2
    )
    expect(places.map(({ one }) => one.name)).toEqual(["copy", "stranger"])
  })

  it("does not take unknown for independent", () => {
    const seldom = track(noise(), 0.2, [], (day) => day % 20 === 0)
    const often = track(noise(), 0.2, [], () => true)
    const own = (one: Track): number => addsTo(one, [])
    expect(addsTo(seldom, [there]) / own(seldom)).toBeLessThan(
      addsTo(often, [there]) / own(often)
    )
  })
})

describe("how many independent edges some rules are", () => {
  it("is one for copies and their number for strangers", () => {
    const days = noise()
    const copies = Array.from({ length: 4 }, () => track(days, 0.2))
    const strangers = Array.from({ length: 4 }, () => track(noise(), 0.2))
    expect(independentEdges(copies, 1)?.value).toBeCloseTo(1, 6)
    const four = independentEdges(strangers, 1)
    expect(four?.value).toBeGreaterThan(3.7)
    expect(four?.low).toBeLessThan(four?.high ?? 0)
    expect(independentEdges([], 1)).toBeNull()
  })
})
