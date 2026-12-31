/**
 * The tests of day-sign.ts. A map, because the file is long. Every series is made up.
 *
 *  1. where a day stands among the days of its kind in the window: two examples by hand
 *  2. the days that only fill the past
 *  3. days that come twice, out of order or not at all
 *  4. a rule: its ranges, and the run length for several signs
 *  5. the program that rehearsed this sign: REHEARSED holds what that program gave, day by day
 *  6. on made-up days that can change places: even places, and why the promise is only counted
 *  7. when the level falls: a break and a slide, with a gap and without
 *  8. when the kinds of day come in runs: more days refused, more breaks missed
 *  9. when days lean on the day before: the broken promise, the factor that keeps it, and the moving level for which that one is not enough
 * 10. a sign that was stored: JSON and back
 */
import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import {
  addSignDay,
  daySignLine,
  daySignRuleProblem,
  daySignRunLength,
  startDaySign,
} from "./day-sign"
import type { DaySign, DaySignRule, DaySignStep, SignDay } from "./day-sign"
import { tieBreak } from "./rank-shift"

/** Counts from the first day, so that a few days show every part. */
const SMALL: DaySignRule = {
  windowDays: 3,
  gapDays: 0,
  leastSame: 2,
  fillDays: 0,
  step: 1,
  side: "down",
  runLength: 1000,
  seed: 1,
}

/** Eight weeks of window and of filling. */
const WEEKS: DaySignRule = {
  windowDays: 56,
  gapDays: 0,
  leastSame: 10,
  fillDays: 56,
  step: 0.001,
  side: "down",
  runLength: 50,
  seed: 1,
}

const day = (place: number, value: number | null, kind = "quiet"): SignDay => ({
  place,
  reading: value === null ? null : { value, kind },
})

/** Feeds the days in order and returns what each one did. */
function feed(
  rule: DaySignRule,
  days: readonly SignDay[],
  from: DaySign = startDaySign()
): DaySignStep[] {
  let sign = from
  return days.map((one) => {
    const step = addSignDay(rule, sign, one)
    sign = step.sign
    return step
  })
}

const after = (steps: readonly DaySignStep[]): DaySign =>
  steps.at(-1)?.sign ?? startDaySign()

const KINDS = ["quiet", "middle", "wild"]

/**
 * Made-up days: a level for each kind, chance around it, and now and then a day
 * without a reading. Days of one kind can change places while `shape` is 1.
 *
 * @param shape What each day's value is multiplied by. Its argument counts the days from 0.
 * @param stay The chance that a day simply keeps the kind of the day before, so that kinds come in runs. 0: every day draws its kind anew.
 */
function madeUp(
  seed: number,
  days: number,
  shape: (at: number) => number = () => 1,
  stay = 0
): SignDay[] {
  const random = createRandom(seed)
  let last = 0
  return Array.from({ length: days }, (_, at) => {
    const kind =
      stay > 0 && at > 0 && random.uniform() < stay
        ? last
        : Math.floor(random.uniform() * 3)
    last = kind
    const value =
      (0.4 + 0.15 * kind) * Math.exp(0.15 * random.normal()) * shape(at)
    return day(at + 1, random.uniform() < 0.03 ? null : value, KINDS[kind])
  })
}

/** In how many of `series` made-up series the sign rang at all. */
function rang(
  rule: DaySignRule,
  series: number,
  days: number,
  shape: (at: number) => number,
  stay = 0
): number {
  let count = 0
  for (let seed = 1; seed <= series; seed++) {
    const steps = feed({ ...rule, seed }, madeUp(seed, days, shape, stay))
    if (after(steps).alarms > 0) count++
  }
  return count
}

describe("where a day stands among the days of its kind in the window", () => {
  it("is the share of them that is higher, with its own place shared by the tie", () => {
    const steps = feed(SMALL, [
      day(1, 10, "a"),
      day(2, 20, "a"),
      day(3, 5, "b"),
      day(4, 15, "a"), // among 10 and 20 of days 1 and 2: one is higher
      day(5, 15, "a"), // day 1 has left the window. Among 20 and 15: one is higher, one is the same
      day(6, null),
      day(7, 30, "a"), // among the two 15 of days 4 and 5: none is higher
      day(8, 1, "a"), // among 15 and 30 of days 5 and 7: both are higher
      day(9, 9, "b"), // the 5 of day 3 has left the window
    ])
    expect(steps.map(({ outcome }) => outcome)).toEqual([
      "too_few_same",
      "too_few_same",
      "too_few_same",
      "counted",
      "counted",
      "no_reading",
      "counted",
      "counted",
      "too_few_same",
    ])
    const tie = (place: number): number => tieBreak(SMALL.seed, place)
    const highs = steps.map(({ high }) => high)
    expect(highs.slice(0, 3)).toEqual([null, null, null])
    expect(highs[3]).toBeCloseTo((1 + tie(4)) / 3, 12)
    expect(highs[4]).toBeCloseTo((1 + 2 * tie(5)) / 3, 12)
    expect(highs[5]).toBeNull()
    expect(highs[6]).toBeCloseTo(tie(7) / 3, 12)
    expect(highs[7]).toBeCloseTo((2 + tie(8)) / 3, 12)
    expect(highs[8]).toBeNull()
    expect(after(steps)).toMatchObject({ counted: 4, refused: 5, alarms: 0 })
  })

  it("leaves out the days of the gap, and keeps them for the days that follow", () => {
    const rule = { ...SMALL, gapDays: 2 }
    const steps = feed(
      rule,
      [10, 20, 30, 40, 50, 5].map((value, at) => day(at + 1, value, "a"))
    )
    // Day 4 is read against day 1 alone, day 5 against days 1 and 2, day 6 against days 1 to 3.
    expect(steps.map(({ outcome }) => outcome).slice(3)).toEqual([
      "too_few_same",
      "counted",
      "counted",
    ])
    expect(steps[4]?.high).toBeCloseTo(tieBreak(rule.seed, 5) / 3, 12)
    expect(steps[5]?.high).toBeCloseTo((3 + tieBreak(rule.seed, 6)) / 4, 12)
    expect(after(steps).past.map(({ place }) => place)).toEqual([
      1, 2, 3, 4, 5, 6,
    ])
  })
})

describe("the days that only fill the past", () => {
  it("are the first days with a reading, the one that completes them included", () => {
    const steps = feed({ ...SMALL, leastSame: 1, fillDays: 3 }, [
      day(1, 10),
      day(2, null), // no reading: it fills nothing and is not refused yet
      day(3, 11),
      day(4, 12), // the third reading completes the past
      day(5, 13),
      day(6, null),
    ])
    expect(steps.map(({ outcome }) => outcome)).toEqual([
      "filling",
      "filling",
      "filling",
      "filling",
      "counted",
      "no_reading",
    ])
    expect(after(steps)).toMatchObject({ readings: 4, counted: 1, refused: 1 })
  })
})

describe("days that come twice, out of order or not at all", () => {
  it("changes nothing for a day that is not after the last one", () => {
    const sign = after(feed(SMALL, [day(1, 10), day(2, 20), day(3, 30)]))
    for (const again of [day(3, 30), day(2, 99), day(3.5, 1)]) {
      const step = addSignDay(SMALL, sign, again)
      expect(step.outcome).toBe("not_after_last")
      expect(step.sign).toBe(sign)
    }
  })

  it("counts a place that was left out as a day without a reading", () => {
    const start = [1, 2, 3, 4, 5].map((place) => day(place, place * 10))
    const leftOut = feed(SMALL, [...start, day(9, 7)])
    const fed = feed(SMALL, [
      ...start,
      day(6, null),
      day(7, null),
      day(8, null),
      day(9, 7),
    ])
    expect(after(leftOut)).toEqual(after(fed))
    expect(after(leftOut).refused - after(feed(SMALL, start)).refused).toBe(4)
  })
})

describe("a run length that was made shorter", () => {
  /** Days that fall, so the level rises and stays far below the long run length. */
  const PLACES = Array.from({ length: 12 }, (_, i) => i + 1)
  const start = after(
    feed(
      SMALL,
      PLACES.map((place) => day(place, -place))
    )
  )
  const level = addSignDay(SMALL, start, day(13, null)).level
  const shorter: DaySignRule = { ...SMALL, runLength: level / 2 }

  it("does not ring on a day without evidence, and does on the next one with it", () => {
    expect(level).toBeGreaterThan(2)
    for (const [kind, isClosed] of [
      ["quiet", () => false],
      // The first day of a kind has nothing of the same kind to stand beside.
      ["new", () => false],
      ["quiet", () => true],
    ] as const) {
      const value = kind === "new" ? -13 : null
      const step = addSignDay(shorter, start, day(13, value, kind), isClosed)
      expect(step).toMatchObject({ alarm: false, level })
      expect(step.sign.detector.levels).toEqual(start.detector.levels)
      expect(step.sign.alarms).toBe(start.alarms)
      const next = addSignDay(shorter, step.sign, day(14, -14))
      expect(next).toMatchObject({ outcome: "counted", alarm: true })
    }
  })
})

describe("days on which the market is closed", () => {
  /** No day leaves its window in this test. */
  const LONG: DaySignRule = { ...SMALL, windowDays: 20 }
  const isClosed = (place: number): boolean => place === 6 || place === 7
  const start = after(
    feed(
      LONG,
      [1, 2, 3, 4, 5].map((place) => day(place, place * 10))
    )
  )

  it("are neither evidence nor refused, whether they were fed or left out", () => {
    let fed = start
    for (const place of [6, 7]) {
      const step = addSignDay(LONG, fed, day(place, null), isClosed)
      expect(step).toMatchObject({
        outcome: "closed",
        high: null,
        alarm: false,
      })
      expect(step.level).toBe(addSignDay(LONG, fed, day(place, null)).level)
      fed = step.sign
    }
    expect(fed).toEqual({ ...start, lastPlace: 7 })
    const next = day(9, 25)
    const [one, other] = [fed, start].map((sign) =>
      addSignDay(LONG, sign, next, isClosed)
    )
    expect(one).toEqual(other)
    expect(one?.outcome).toBe("counted")
    // Day 8 was open and never fed.
    expect(one?.sign.refused).toBe(start.refused + 1)
    expect(one?.sign.detector.refused).toBe(start.detector.refused + 1)
  })

  it("count all the same when something was measured", () => {
    const said = addSignDay(LONG, start, day(6, 25), isClosed)
    expect(said).toEqual(addSignDay(LONG, start, day(6, 25)))
    expect(said.outcome).toBe("counted")
  })
})

describe("a rule", () => {
  it("can be used when every part is in its range, and says which one is not", () => {
    expect(daySignRuleProblem(SMALL)).toBeNull()
    expect(daySignRuleProblem(WEEKS)).toBeNull()
    const wrong: [Partial<DaySignRule>, string][] = [
      [{ windowDays: 0 }, "windowDays"],
      [{ windowDays: 2.5 }, "windowDays"],
      [{ gapDays: -1 }, "gapDays"],
      [{ leastSame: 0 }, "leastSame"],
      [{ leastSame: 4 }, "leastSame"],
      [{ fillDays: -1 }, "fillDays"],
      [{ step: 0 }, "step"],
      [{ step: Number.POSITIVE_INFINITY }, "step"],
      [{ runLength: 1 }, "runLength"],
      [{ runLength: Number.NaN }, "runLength"],
      [{ leanFactor: 0.5 }, "leanFactor"],
      [{ leanFactor: Number.NaN }, "leanFactor"],
      [{ leanFactor: Number.POSITIVE_INFINITY }, "leanFactor"],
      [{ seed: 0.5 }, "seed"],
    ]
    for (const [change, part] of wrong)
      expect(daySignRuleProblem({ ...SMALL, ...change })).toContain(part)
  })

  it("that cannot be used changes nothing", () => {
    const sign = after(feed(SMALL, [day(1, 10)]))
    const step = addSignDay({ ...SMALL, step: 0 }, sign, day(2, 20))
    expect(step.outcome).toBe("bad_rule")
    expect(step.sign).toBe(sign)
  })

  it("gets a run length that grows with the number of signs", () => {
    expect(daySignRunLength(1, 1)).toBe(365.25)
    expect(daySignRunLength(6, 1)).toBe(2191.5)
    expect(daySignRunLength(1, 8)).toBe(2922)
  })
})

/**
 * What the program that picked this form gives for a made-up series, with a fall to
 * 0.55 from day 90: `rehearsal.py` in the private repository macanderson/ktrader-data.
 * `notes/shepherd/day_sign_fixture.py` there prints this block. The program does not
 * change, so when this test fails, the TypeScript is what to correct. No market data.
 * NONE stands for a day without a reading, or without a place.
 */
const NONE = -1
// prettier-ignore
const REHEARSED = {
  seed: 7, windowDays: 56, leastSame: 10, fillDays: 56,
  step: 0.001, runLength: 40,
  value: [
    0.634, 0.667, 0.827, 0.586, 0.457, 0.436, 0.543, 0.423, 0.531, 0.436,
    0.634, 0.906, 0.351, 0.458, 0.514, 0.606, 0.507, 0.516, 0.407, 0.524,
    0.449, 0.444, 0.683, 0.739, 0.51, 0.619, 0.469, 0.377, 0.414, 0.377,
    0.571, 0.938, 0.41, 0.621, 0.635, 0.433, 0.681, 0.641, 0.431, 0.417,
    0.736, 0.782, 0.678, 0.751, 0.948, 0.779, 0.488, 0.602, 0.47, 0.689,
    0.337, -1, 0.375, 0.52, 0.678, 0.674, 0.584, 0.57, 0.712, 0.72,
    0.677, 0.693, 0.775, 0.474, 0.59, 0.669, 0.44, 0.308, -1, 0.566,
    0.35, 0.493, 0.585, 0.569, -1, 0.687, 0.846, 0.783, 0.622, 0.361,
    0.62, 0.768, 0.487, 0.725, 0.87, 0.681, 0.595, 0.725, 0.303, -1,
    0.214, 0.337, 0.276, 0.422, 0.287, 0.452, 0.452, 0.224, 0.238, 0.447,
    0.318, 0.215, 0.22, 0.434, 0.225, 0.277, 0.306, 0.378, 0.478, 0.278,
    0.23, 0.282, 0.386, 0.233, 0.269, 0.279, 0.325, 0.435, 0.402, 0.356,
    0.316, 0.249, 0.295, 0.389, 0.284, 0.274, 0.389, 0.235, 0.404, 0.347,
  ],
  kind: [
    1, 2, 2, 1, 0, 0, 2, 1, 0, 0,
    2, 2, 0, 0, 1, 2, 1, 0, 1, 1,
    0, 0, 1, 2, 1, 1, 0, 0, 1, 1,
    2, 2, 0, 1, 1, 0, 2, 1, 0, 0,
    2, 2, 2, 2, 2, 2, 1, 1, 0, 2,
    0, -1, 0, 1, 1, 1, 1, 1, 2, 2,
    2, 2, 2, 1, 2, 2, 0, 0, -1, 1,
    0, 2, 1, 1, -1, 2, 2, 2, 1, 0,
    2, 2, 0, 2, 2, 2, 0, 2, 0, -1,
    0, 1, 0, 2, 2, 2, 2, 0, 0, 2,
    2, 0, 0, 2, 0, 2, 2, 2, 2, 1,
    0, 1, 2, 0, 0, 1, 1, 1, 2, 2,
    1, 0, 1, 2, 0, 0, 1, 0, 2, 2,
  ],
  high: [
    -1, -1, -1, -1, -1, -1, -1, -1, -1, -1,
    -1, -1, -1, -1, -1, -1, -1, -1, -1, -1,
    -1, -1, -1, -1, -1, -1, -1, 0.861002509, 0.87388297, 0.951148884,
    -1, -1, 0.801093695, 0.214977043, 0.136425041, 0.698377888, -1, 0.109260521, 0.741326899, 0.776269109,
    0.398934234, 0.31369795, 0.550536759, 0.287840435, 0.020917999, 0.340838461, 0.738050813, 0.391312041, 0.158437397, 0.537902029,
    0.979775967, -1, 0.857276785, 0.541198441, 0.100378931, 0.110933005, 0.476500106, 0.477514164, 0.551343166, 0.489747358,
    0.727876373, 0.5764289, 0.256377449, 0.799205123, 0.948823759, 0.783412909, 0.44482069, 0.982301123, -1, 0.516082498,
    0.849355509, 0.965321631, 0.395909325, 0.554703829, -1, 0.60920123, 0.103367193, 0.161793714, 0.260056713, 0.72011702,
    0.823668922, 0.312224792, 0.013697499, 0.445772566, 0.117840819, 0.678062163, 0.016279897, 0.463579574, 0.936415467, -1,
    0.975232022, 0.973345642, 0.891546085, 0.966545445, 0.962452499, 0.903767393, 0.882770606, 0.90087257, 0.822913807, 0.917439599,
    0.930612855, 0.883952422, 0.845453239, 0.842937973, 0.753557428, 0.992466657, 0.909005651, 0.831515965, 0.635094752, 0.938312046,
    0.636121966, 0.853706611, 0.812922126, 0.613111638, 0.508858736, -1, -1, 0.454598395, 0.747301179, 0.816893225,
    0.723792178, 0.52969542, 0.726503313, 0.701392706, 0.329517121, 0.42381395, 0.415067872, 0.587062023, 0.614555155, 0.83742194,
  ],
  level: [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0.628302624, 0.665286047, 0.633858128,
    0.810733954, 0.680062554, 0.553254189, 0.921319081, 1.761937268, 1.571560018, 0.965544351, 3.162264426, 3.162264426, 2.044535127,
    2.137264341, 4.628868612, 2.757667221, 1.839890635, 1.839890635, 1.290747104, 0.669500022, 0.530760248, 0.554216166, 0.801438961,
    0.974821557, 0.568685275, 0.502306644, 0.614773273, 0.521568937, 0.757279903, 0.502746908, 0.622212374, 1.576854429, 1.576854429,
    4.113318161, 10.297235692, 12.518139765, 27.646299746, 57.360549245, 1.286536095, 1.508151484, 1.913068865, 1.861409513, 2.578594932,
    3.891826283, 4.583781028, 4.737097735, 4.860372621, 4.105607776, 21.794550006, 28.80218123, 28.645173227, 20.640961354, 33.049616665,
    23.84107243, 25.253039374, 23.989278387, 16.895241922, 10.862942836, 10.862942836, 10.862942836, 6.717795024, 5.615650475, 5.384705431,
    4.338944817, 2.835594177, 2.294163452, 1.790779603, 1.02764733, 0.622844784, 0.602768241, 0.686740182, 0.705308474, 1.010384676,
  ],
  alarmDays: [94], counted: 68, refused: 5,
}

describe("the program that rehearsed this sign", () => {
  it("gives the same place, level and alarm on every day", () => {
    const rule: DaySignRule = {
      windowDays: REHEARSED.windowDays,
      gapDays: 0,
      leastSame: REHEARSED.leastSame,
      fillDays: REHEARSED.fillDays,
      step: REHEARSED.step,
      side: "down",
      runLength: REHEARSED.runLength,
      seed: REHEARSED.seed,
    }
    const steps = feed(
      rule,
      REHEARSED.value.map((value, at) =>
        day(at + 1, value === NONE ? null : value, String(REHEARSED.kind[at]))
      )
    )
    steps.forEach((step, at) => {
      const where = `day ${at}`
      expect(step.high ?? NONE, where).toBeCloseTo(REHEARSED.high[at] ?? 2, 8)
      expect(step.level, where).toBeCloseTo(REHEARSED.level[at] ?? -2, 8)
    })
    expect(steps.flatMap(({ alarm }, at) => (alarm ? [at] : []))).toEqual(
      REHEARSED.alarmDays
    )
    expect(after(steps)).toMatchObject({
      counted: REHEARSED.counted,
      refused: REHEARSED.refused,
      alarms: REHEARSED.alarmDays.length,
    })
  })
})

describe("on made-up days that can change places", () => {
  it("a day's place is spread evenly between 0 and 1", () => {
    let places = 0
    let sum = 0
    let lowTenth = 0
    for (let seed = 1; seed <= 20; seed++)
      for (const { high } of feed({ ...WEEKS, seed }, madeUp(seed, 800))) {
        if (high === null) continue
        places++
        sum += high
        if (high > 0.9) lowTenth++
      }
    expect(places).toBeGreaterThan(14_000)
    expect(Math.abs(sum / places - 0.5)).toBeLessThan(0.01)
    expect(Math.abs(lowTenth / places - 0.1)).toBeLessThan(0.01)
  })

  it("a place says something about the next one, which is why the promise is only counted", () => {
    // A window of one day: three days in chance order. When the second is above the
    // first, it is the highest of the three in two cases of three.
    const rule = { ...SMALL, windowDays: 1, leastSame: 1, step: 1e-9 }
    const random = createRandom(11)
    const steps = feed(
      rule,
      Array.from({ length: 30_000 }, (_, at) => day(at + 1, random.uniform()))
    )
    let rises = 0
    let fallsAfter = 0
    steps.forEach(({ high }, at) => {
      const before = steps[at - 1]?.high ?? null
      if (high === null || before === null || before > 0.5) return
      rises++
      if (high > 0.5) fallsAfter++
    })
    expect(rises).toBeGreaterThan(14_000)
    expect(Math.abs(fallsAfter / rises - 2 / 3)).toBeLessThan(0.015)
  })

  it.each([0, 28])(
    "rings, and less often than the promise allows, with a gap of %i days",
    (gapDays) => {
      let alarms = 0
      let days = 0
      for (let seed = 1; seed <= 40; seed++) {
        const rule = { ...WEEKS, gapDays, fillDays: 56 + gapDays, seed }
        const sign = after(feed(rule, madeUp(seed, 1000)))
        alarms += sign.alarms
        days += sign.counted + sign.refused
      }
      expect(alarms).toBeGreaterThan(0)
      expect(alarms).toBeLessThan(days / WEEKS.runLength / 4)
    }
  )
})

describe("when the level falls", () => {
  const YEAR = daySignRunLength(1, 1)
  const SIX_YEARS = daySignRunLength(6, 1)
  const halvedFrom = (from: number) => (at: number) => (at >= from ? 0.5 : 1)
  /** From 1 down to a half, spread over 250 days. */
  const slide = (at: number): number =>
    Math.max(0.5, 1 - (0.5 * (at - 200)) / 250)

  it("rings within three weeks after the level is halved, then starts again at zero", () => {
    const rule = { ...WEEKS, runLength: YEAR }
    let soon = 0
    for (let seed = 1; seed <= 30; seed++) {
      const steps = feed({ ...rule, seed }, madeUp(seed, 330, halvedFrom(300)))
      const rung = steps.find(({ alarm }) => alarm)
      if (rung === undefined) continue
      const { sign, level } = rung
      expect(sign.lastAlarmPlace).toBeGreaterThan(300)
      if ((sign.lastAlarmPlace ?? 0) <= 321) soon++
      expect(level).toBeGreaterThanOrEqual(YEAR)
      expect(sign.detector).toEqual({ levels: [0], seen: 0, refused: 0 })
      expect(sign.alarms).toBe(1)
      expect(sign.past.length).toBeGreaterThan(40)
    }
    expect(soon).toBeGreaterThanOrEqual(28)
  })

  it("a long run length misses some breaks without a gap, and none with one", () => {
    const rule = { ...WEEKS, runLength: SIX_YEARS }
    const without = rang(rule, 40, 500, halvedFrom(300))
    const withGap = rang(
      { ...rule, gapDays: 28, fillDays: 84 },
      40,
      500,
      halvedFrom(300)
    )
    expect(without).toBeLessThan(40)
    expect(without).toBeGreaterThanOrEqual(32)
    expect(withGap).toBe(40)
  })

  it("mostly misses a slow slide without a gap, and sees it with one", () => {
    const rule = { ...WEEKS, runLength: SIX_YEARS }
    expect(rang(rule, 40, 500, slide)).toBeLessThan(14)
    expect(
      rang({ ...rule, gapDays: 28, fillDays: 84 }, 40, 500, slide)
    ).toBeGreaterThanOrEqual(38)
  })
})

describe("when the kinds of day come in runs", () => {
  /** A day keeps the kind of the day before nine times in ten. */
  const STAY = 0.9
  const GAP: DaySignRule = { ...WEEKS, gapDays: 28, fillDays: 84 }

  /** Of the days after the filling that had a reading: the share with too few days of their kind. */
  function refusedShare(rule: DaySignRule, stay: number): number {
    let counted = 0
    let tooFew = 0
    for (let seed = 1; seed <= 20; seed++) {
      const days = madeUp(seed, 1000, () => 1, stay)
      for (const { outcome } of feed({ ...rule, seed }, days)) {
        if (outcome === "counted") counted++
        if (outcome === "too_few_same") tooFew++
      }
    }
    return tooFew / (counted + tooFew)
  }

  it("refuses many more days, and about twice as many with a gap", () => {
    expect(refusedShare(WEEKS, 0)).toBeLessThan(0.02)
    expect(refusedShare(GAP, 0)).toBeLessThan(0.02)
    const without = refusedShare(WEEKS, STAY)
    expect(without).toBeGreaterThan(0.1)
    expect(refusedShare(GAP, STAY)).toBeGreaterThan(1.5 * without)
  })

  it("misses about half of the breaks at a long run length without a gap", () => {
    const sixYears = daySignRunLength(6, 1)
    const halved = (at: number): number => (at >= 300 ? 0.5 : 1)
    const without = rang(
      { ...WEEKS, runLength: sixYears },
      40,
      500,
      halved,
      STAY
    )
    expect(without).toBeGreaterThanOrEqual(10)
    expect(without).toBeLessThanOrEqual(28)
    expect(
      rang({ ...GAP, runLength: sixYears }, 40, 500, halved, STAY)
    ).toBeGreaterThanOrEqual(34)
  })
})

/** Made-up days of one kind on which nothing changes. Each is `lean` times the day before plus fresh noise. */
function leaning(seed: number, days: number, lean: number): SignDay[] {
  const random = createRandom(seed)
  let rest = random.normal()
  return Array.from({ length: days }, (_, at) => {
    if (at > 0) rest = lean * rest + Math.sqrt(1 - lean ** 2) * random.normal()
    return day(at + 1, 0.4 * Math.exp(0.15 * rest))
  })
}

describe("when days lean on the day before", () => {
  const SERIES = 12
  const DAYS = 1_500
  /** For the two long counts, as in the package's `test` script, so that a run of this file alone has it too. */
  const TIME = { timeout: 60_000 }
  const rule = { ...WEEKS, runLength: 300 }
  /** Days of evidence for each false alarm, over all made-up series. */
  const daysToFalse = (
    daysOf: (seed: number) => SignDay[],
    {
      series = SERIES,
      ...changes
    }: { series?: number; runLength?: number; leanFactor?: number } = {}
  ): number => {
    let counted = 0
    let alarms = 0
    for (let seed = 1; seed <= series; seed++) {
      const sign = after(feed({ ...rule, ...changes, seed }, daysOf(seed)))
      counted += sign.counted
      alarms += sign.alarms
    }
    return counted / alarms
  }

  it(
    "rings too often at its plain run length, and keeps its promise with a factor",
    TIME,
    () => {
      const leansBy = (lean: number) => (seed: number) =>
        leaning(seed, DAYS, lean)
      expect(daysToFalse(leansBy(0))).toBeGreaterThan(rule.runLength)
      expect(daysToFalse(leansBy(0.8))).toBeLessThan(rule.runLength / 2)
      expect(daysToFalse(leansBy(0.8), { leanFactor: 16 })).toBeGreaterThan(
        rule.runLength
      )
    }
  )

  it(
    "needs more than the factor for the day before where the level moves over weeks by itself",
    TIME,
    () => {
      // In both a day goes with the day before by 0.7. In the second that is mostly a level
      // which leans on its own day before by 0.99, with fresh noise on top. Round numbers
      // that stand for no market. The same factor is enough for the first and not for the second.
      const NEAR = 0.7
      const drifting = (seed: number): SignDay[] => {
        const random = createRandom(seed)
        const share = NEAR / 0.99
        let level = random.normal()
        return Array.from({ length: DAYS }, (_, at) => {
          if (at > 0)
            level = 0.99 * level + Math.sqrt(1 - 0.99 ** 2) * random.normal()
          const rest =
            Math.sqrt(share) * level + Math.sqrt(1 - share) * random.normal()
          return day(at + 1, 0.4 * Math.exp(0.15 * rest))
        })
      }
      const long = { runLength: 1_000, leanFactor: 16, series: 20 }
      expect(
        daysToFalse((seed) => leaning(seed, DAYS, NEAR), long)
      ).toBeGreaterThan(long.runLength)
      expect(daysToFalse(drifting, long)).toBeLessThan(long.runLength)
    }
  )

  it("rings at the run length times the factor, and tells its way to that line", () => {
    const days = madeUp(5, 200, (at) => (at >= 150 ? 0.5 : 1))
    const plain = feed({ ...WEEKS, runLength: 800 }, days)
    const split = feed({ ...WEEKS, runLength: 50, leanFactor: 16 }, days)
    expect(daySignLine({ runLength: 50, leanFactor: 16 })).toBe(800)
    expect(daySignLine({ runLength: 50 })).toBe(50)
    expect(split).toEqual(plain)
    expect(after(plain).alarms).toBeGreaterThan(0)
  })
})

describe("a sign that was stored", () => {
  it("goes on the same after it was written as JSON and read again", () => {
    const days = madeUp(5, 200, (at) => (at >= 150 ? 0.5 : 1))
    const whole = feed(WEEKS, days)
    const first = after(feed(WEEKS, days.slice(0, 120)))
    const stored = JSON.parse(JSON.stringify(first)) as DaySign
    expect(after(feed(WEEKS, days.slice(120), stored))).toEqual(after(whole))
    expect(after(whole).alarms).toBeGreaterThan(0)
  })
})
