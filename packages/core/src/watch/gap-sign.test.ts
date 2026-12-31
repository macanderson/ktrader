/**
 * The tests of gap-sign.ts. Every day and every market is made up.
 *
 *  1. a rule: what is wrong with one, and that a wrong one changes nothing
 *  2. a series that has not begun
 *  3. the days before the first day that scores: which ones are kept
 *  4. the first day that scores: the cut points, and which days the day sign gets
 *  5. a rule that was changed while the past filled, and a stored sign that lost its past
 *  6. a day is taken once
 *  7. after the past is filled: days without a reading, days that were never fed, and closed days
 *  8. the same days give the same sign, also when it was stored in between
 *  9. with the form of the first gap sign: it rings when the gap closes, and not while it holds
 * 10. from finished markets, as a job feeds it
 */
import { describe, expect, it } from "vitest"

import type { MarketBars } from "../backtest"
import { barsFrom } from "../sim/testing"
import type { Row } from "../sim/testing"
import { createRandom } from "../testing/random"
import { addSignDay, daySignRunLength, startDaySign } from "./day-sign"
import type { DaySignRule } from "./day-sign"
import { gapDayCuts, gapDayReading, gapDaysOf } from "./gap-day"
import type { GapDay } from "./gap-day"
import { addGapDay, gapSignRuleProblem, startGapSign } from "./gap-sign"
import type { GapSign, GapSignRule, GapSignStep } from "./gap-sign"

const MINUTE = 60_000
const DAY = 86_400_000
/** A made-up place: the first day that scores. */
const FIRST = 20_000
const LEAST_GAPS = 20

/** A sign small enough to follow by hand: three days fill the past. */
const SMALL: DaySignRule = {
  windowDays: 8,
  gapDays: 0,
  leastSame: 1,
  fillDays: 3,
  step: 0.001,
  side: "down",
  runLength: 100,
  seed: 1,
}

/** The form of the first gap sign (docs/shepherd.md), at six years for the sign. */
const FORM: DaySignRule = {
  windowDays: 56,
  gapDays: 0,
  leastSame: 10,
  fillDays: 56,
  step: 0.001,
  side: "down",
  runLength: daySignRunLength(6, 1),
  seed: 2,
}

const ruleOf = (
  sign: DaySignRule,
  firstPlace: number | null = FIRST
): GapSignRule => ({ sign, leastGaps: LEAST_GAPS, firstPlace })

/** A day whose gaps spread this far, with enough of them to be read. */
const measured = (spread: number, move = 0.0015): GapDay => ({
  markets: 96,
  gaps: 1200,
  spread,
  move,
})
/** A day with too few gaps to be read, as a day with an outage is. */
const THIN: GapDay = { markets: 1, gaps: 5, spread: 0.2, move: 0.0015 }
/** A day on which no market opened. */
const EMPTY: GapDay = { markets: 0, gaps: 0, spread: null, move: null }

interface Fed {
  place: number
  day: GapDay
}

/** Feeds the days in their order. */
function feed(
  rule: GapSignRule,
  days: readonly Fed[],
  from: GapSign = startGapSign()
): { state: GapSign; steps: GapSignStep[] } {
  let state = from
  const steps: GapSignStep[] = []
  for (const { place, day } of days) {
    const step = addGapDay(rule, state, place, day)
    state = step.state
    steps.push(step)
  }
  return { state, steps }
}

const outcomesOf = (steps: readonly GapSignStep[]): string[] =>
  steps.map(({ outcome }) => outcome)

describe("a rule", () => {
  it("can be used as the first gap sign is set", () => {
    expect(gapSignRuleProblem(ruleOf(FORM))).toBeNull()
    expect(gapSignRuleProblem(ruleOf(FORM, null))).toBeNull()
  })

  it("says what is wrong, the day sign's part first", () => {
    expect(gapSignRuleProblem(ruleOf({ ...FORM, windowDays: 0 }))).toMatch(
      /windowDays/
    )
    expect(gapSignRuleProblem({ ...ruleOf(FORM), leastGaps: 1 })).toMatch(
      /leastGaps/
    )
    // Two days have no thirds.
    expect(gapSignRuleProblem(ruleOf({ ...SMALL, fillDays: 2 }))).toMatch(
      /fillDays has to be 3 or more/
    )
    expect(gapSignRuleProblem(ruleOf(FORM, 20_000.5))).toMatch(/firstPlace/)
  })

  it("takes no time for a day: a first day in milliseconds would never come", () => {
    expect(gapSignRuleProblem(ruleOf(FORM, Date.UTC(2031, 0, 6)))).toMatch(
      /not a time/
    )
  })

  it("changes nothing when it cannot be used", () => {
    const state = startGapSign()
    const step = addGapDay(
      ruleOf({ ...SMALL, fillDays: 2 }),
      state,
      FIRST,
      measured(0.3)
    )
    expect(step.outcome).toBe("bad_rule")
    expect(step.state).toBe(state)
  })
})

describe("a series that has not begun", () => {
  it("takes no day, whatever the day holds", () => {
    const rule = ruleOf(FORM, null)
    const days = Array.from({ length: 80 }, (_, at) => ({
      place: FIRST - 60 + at,
      day: measured(0.3),
    }))
    const { state, steps } = feed(rule, days)
    expect(new Set(outcomesOf(steps))).toEqual(new Set(["not_begun"]))
    expect(state).toEqual(startGapSign())
    expect(steps.every((step) => step.level === 0 && !step.alarm)).toBe(true)
  })
})

describe("the days before the first day that scores", () => {
  const rule = ruleOf(SMALL)
  const days: Fed[] = [
    { place: FIRST - 6, day: measured(0.31, 0.001) },
    { place: FIRST - 5, day: measured(0.32, 0.002) },
    { place: FIRST - 4, day: measured(0.33, 0.001) },
    { place: FIRST - 3, day: THIN },
    { place: FIRST - 2, day: measured(0.34, 0.002) },
    { place: FIRST - 1, day: measured(0.35, 0.003) },
  ]

  it("keeps the newest days with a reading, as many as fill the past", () => {
    const { state, steps } = feed(rule, days)
    expect(new Set(outcomesOf(steps))).toEqual(new Set(["before_first"]))
    expect(state.fill.map(({ place }) => place)).toEqual([
      FIRST - 4,
      FIRST - 2,
      FIRST - 1,
    ])
    expect(state.lastPlace).toBe(FIRST - 1)
  })

  it("fixes no cut points and feeds the day sign nothing yet", () => {
    const { state, steps } = feed(rule, days)
    expect(state.cuts).toBeNull()
    expect(state.sign).toEqual(startDaySign())
    expect(
      steps.every((step) => step.kind === null && step.high === null)
    ).toBe(true)
  })

  it("lets a day without a reading push nothing out", () => {
    const before = feed(rule, days.slice(0, 3)).state
    const after = feed(
      rule,
      [days[3] as Fed, { place: FIRST - 2, day: EMPTY }],
      before
    ).state
    expect(after.fill).toEqual(before.fill)
    expect(after.lastPlace).toBe(FIRST - 2)
  })
})

describe("the first day that scores", () => {
  const rule = ruleOf(SMALL)
  const before: Fed[] = [
    { place: FIRST - 6, day: measured(0.5, 0.009) },
    { place: FIRST - 5, day: measured(0.5, 0.009) },
    { place: FIRST - 4, day: measured(0.3, 0.001) },
    { place: FIRST - 2, day: measured(0.4, 0.002) },
    { place: FIRST - 1, day: measured(0.5, 0.003) },
  ]

  it("fixes the cut points from the days that were kept, and from no other", () => {
    const { state } = feed(rule, [
      ...before,
      { place: FIRST, day: measured(0.35, 0.0025) },
    ])
    // The thirds of 0.001, 0.002 and 0.003. The two days of 0.009 were pushed out.
    expect(state.cuts).toEqual([0.002, 0.003])
    expect(state.cuts).toEqual(
      gapDayCuts(
        before.slice(2).map(({ day }) => day),
        LEAST_GAPS
      )
    )
    expect(state.fill).toEqual([])
  })

  it("feeds the day sign the kept days in their order, then the day itself", () => {
    const { state, steps } = feed(rule, [
      ...before,
      { place: FIRST, day: measured(0.35, 0.0025) },
    ])
    expect(state.sign.past).toEqual([
      { place: FIRST - 4, value: 0.3, kind: "quiet" },
      { place: FIRST - 2, value: 0.4, kind: "middle" },
      { place: FIRST - 1, value: 0.5, kind: "wild" },
      { place: FIRST, value: 0.35, kind: "middle" },
    ])
    expect(state.sign.readings).toBe(4)
    // One day of its kind in the window, and it lies below it.
    const last = steps.at(-1)
    expect(last).toMatchObject({ outcome: "counted", kind: "middle" })
    expect(last?.high).toBeGreaterThan(0.5)
    expect(state.sign.counted).toBe(1)
  })

  it("is the first day after the fill when too few days came before", () => {
    const { state, steps } = feed(rule, [
      { place: FIRST - 1, day: measured(0.3, 0.001) },
      { place: FIRST, day: measured(0.4, 0.002) },
      { place: FIRST + 1, day: THIN },
      { place: FIRST + 2, day: measured(0.5, 0.003) },
      { place: FIRST + 3, day: measured(0.45, 0.003) },
    ])
    expect(outcomesOf(steps)).toEqual([
      "before_first",
      "filling",
      "filling",
      "filling",
      "counted",
    ])
    expect(state.cuts).toEqual([0.002, 0.003])
    expect(state.sign.past.map(({ place }) => place)).toEqual([
      FIRST - 1,
      FIRST,
      FIRST + 2,
      FIRST + 3,
    ])
  })

  it("keeps the cut points whatever the later days hold", () => {
    const start = feed(rule, [
      ...before,
      { place: FIRST, day: measured(0.35, 0.0025) },
    ]).state
    const later = Array.from({ length: 40 }, (_, at) => ({
      place: FIRST + 1 + at,
      // Days that would move every third if they were asked.
      day: measured(0.9, 0.02 + at / 1000),
    }))
    const { state, steps } = feed(rule, later, start)
    expect(state.cuts).toEqual([0.002, 0.003])
    expect(new Set(steps.map(({ kind }) => kind))).toEqual(new Set(["wild"]))
  })
})

describe("a rule that was changed while the past filled", () => {
  const kept: Fed[] = [
    { place: FIRST - 5, day: measured(0.3, 0.001) },
    { place: FIRST - 4, day: { ...measured(0.4, 0.002), gaps: 30 } },
    { place: FIRST - 3, day: measured(0.5, 0.003) },
    { place: FIRST - 2, day: { ...measured(0.6, 0.004), gaps: 30 } },
    { place: FIRST - 1, day: measured(0.7, 0.005) },
  ]
  const five = ruleOf({ ...SMALL, fillDays: 5 })

  it("fixes no cut points from days that the new rule cannot read", () => {
    const before = feed(five, kept).state
    expect(before.fill).toHaveLength(5)
    // Two of the five have fewer than 50 gaps.
    const stricter: GapSignRule = { ...five, leastGaps: 50 }
    const { state, steps } = feed(
      stricter,
      [
        { place: FIRST, day: measured(0.45, 0.0025) },
        { place: FIRST + 1, day: measured(0.46, 0.0035) },
        { place: FIRST + 2, day: measured(0.47, 0.0045) },
      ],
      before
    )
    expect(outcomesOf(steps)).toEqual(["filling", "filling", "counted"])
    expect(state.sign.past.map(({ place }) => place)).toEqual([
      FIRST - 5,
      FIRST - 3,
      FIRST - 1,
      FIRST,
      FIRST + 1,
      FIRST + 2,
    ])
    // The thirds of 0.001, 0.0025, 0.003, 0.0035 and 0.005.
    expect(state.cuts).toEqual([0.0025, 0.0035])
  })

  it("has no day before the first one scored when fewer days fill the past", () => {
    const before = feed(five, kept).state
    const { state, steps } = feed(
      ruleOf(SMALL),
      [{ place: FIRST, day: measured(0.45, 0.004) }],
      before
    )
    expect(outcomesOf(steps)).toEqual(["counted"])
    // The newest three of the five, and the day itself.
    expect(state.sign.past.map(({ place }) => place)).toEqual([
      FIRST - 3,
      FIRST - 2,
      FIRST - 1,
      FIRST,
    ])
    expect(state.cuts).toEqual([0.004, 0.005])
    expect(state.sign.counted + state.sign.refused).toBe(1)
  })

  it("fills the day sign with later days when a stored sign has cut points and no past", () => {
    const lost: GapSign = { ...startGapSign(), cuts: [0.002, 0.003] }
    const { state, steps } = feed(
      ruleOf(SMALL),
      [
        { place: FIRST, day: measured(0.3, 0.001) },
        { place: FIRST + 1, day: measured(0.4, 0.002) },
        { place: FIRST + 2, day: measured(0.5, 0.003) },
        { place: FIRST + 3, day: measured(0.45, 0.003) },
      ],
      lost
    )
    expect(outcomesOf(steps)).toEqual([
      "filling",
      "filling",
      "filling",
      "counted",
    ])
    expect(state.cuts).toEqual([0.002, 0.003])
  })
})

describe("a day is taken once", () => {
  const rule = ruleOf(SMALL)

  it("changes nothing for a day at or before the last one, in every part of its life", () => {
    const days: Fed[] = [
      { place: FIRST - 2, day: measured(0.3, 0.001) },
      { place: FIRST - 1, day: measured(0.4, 0.002) },
      { place: FIRST, day: measured(0.5, 0.003) },
      { place: FIRST + 1, day: measured(0.45, 0.003) },
      { place: FIRST + 2, day: measured(0.44, 0.003) },
    ]
    for (let taken = 1; taken <= days.length; taken++) {
      const { state } = feed(rule, days.slice(0, taken))
      const last = days[taken - 1] as Fed
      // The same day with other numbers, as when the store gained a market later.
      const again = addGapDay(rule, state, last.place, measured(0.01, 0.05))
      expect(again.outcome).toBe("not_after_last")
      expect(again.state).toBe(state)
      const older = addGapDay(rule, state, last.place - 1, measured(0.01))
      expect(older.outcome).toBe("not_after_last")
      expect(older.state).toBe(state)
    }
  })

  it("takes no time for a day", () => {
    const state = feed(rule, [{ place: FIRST - 1, day: measured(0.3) }]).state
    for (const place of [Date.UTC(2031, 0, 6), FIRST + 0.5, Number.NaN]) {
      const step = addGapDay(rule, state, place, measured(0.3))
      expect(step.outcome).toBe("bad_place")
      expect(step.state).toBe(state)
    }
  })
})

describe("after the past is filled", () => {
  const rule = ruleOf(SMALL)
  const filled = feed(rule, [
    { place: FIRST - 3, day: measured(0.3, 0.001) },
    { place: FIRST - 2, day: measured(0.4, 0.002) },
    { place: FIRST - 1, day: measured(0.5, 0.003) },
    { place: FIRST, day: measured(0.45, 0.003) },
  ]).state

  it("counts a day without a reading as refused", () => {
    const step = addGapDay(rule, filled, FIRST + 1, THIN)
    expect(step).toMatchObject({ outcome: "no_reading", kind: null })
    expect(step.state.sign.refused).toBe(filled.sign.refused + 1)
    const empty = addGapDay(rule, filled, FIRST + 1, EMPTY)
    expect(empty.outcome).toBe("no_reading")
  })

  it("counts the days that were never fed as refused too", () => {
    const step = addGapDay(rule, filled, FIRST + 3, measured(0.44, 0.003))
    expect(step.outcome).toBe("counted")
    expect(step.state.sign.refused).toBe(filled.sign.refused + 2)
  })

  it("counts a day between the fill and the first day that scores as refused", () => {
    const { state, steps } = feed(rule, [
      { place: FIRST - 4, day: measured(0.3, 0.001) },
      { place: FIRST - 3, day: measured(0.4, 0.002) },
      { place: FIRST - 2, day: measured(0.5, 0.003) },
      { place: FIRST - 1, day: THIN },
      { place: FIRST, day: measured(0.45, 0.003) },
    ])
    expect(steps.at(-1)?.outcome).toBe("counted")
    expect(state.sign.refused).toBe(1)
  })

  it("refuses no closed day: not while the past fills, not before the first day that scores, and not after it", () => {
    const isClosed = (place: number): boolean =>
      [FIRST - 4, FIRST - 1, FIRST + 1, FIRST + 2].includes(place)
    let state = startGapSign()
    const outcomes: string[] = []
    const days: Fed[] = [
      { place: FIRST - 5, day: measured(0.3, 0.001) },
      { place: FIRST - 4, day: EMPTY },
      { place: FIRST - 3, day: measured(0.4, 0.002) },
      { place: FIRST - 2, day: measured(0.5, 0.003) },
      { place: FIRST - 1, day: EMPTY },
      { place: FIRST, day: measured(0.45, 0.003) },
      { place: FIRST + 1, day: EMPTY },
      // Closed too, and never fed: FIRST + 2.
      { place: FIRST + 3, day: measured(0.44, 0.003) },
      { place: FIRST + 4, day: EMPTY },
    ]
    for (const { place, day } of days) {
      const step = addGapDay(rule, state, place, day, isClosed)
      state = step.state
      outcomes.push(step.outcome)
    }
    expect(outcomes).toEqual([
      "before_first",
      "closed",
      "before_first",
      "before_first",
      "closed",
      "counted",
      "closed",
      "counted",
      "no_reading",
    ])
    expect(state.sign).toMatchObject({ counted: 2, refused: 1 })
  })

  it("reads a day with a number that no day can measure as a day without a reading", () => {
    for (const day of [
      measured(Number.NaN, 0.003),
      measured(-0.4, 0.003),
      measured(0.4, Number.NaN),
      measured(0.4, -0.003),
    ]) {
      const step = addGapDay(rule, filled, FIRST + 1, day)
      expect(step).toMatchObject({ outcome: "no_reading", kind: null })
      expect(step.state.sign.refused).toBe(filled.sign.refused + 1)
      expect(step.state.cuts).toEqual(filled.cuts)
    }
  })

  it("refuses a day with too few days of its kind in the window", () => {
    const strict = ruleOf({ ...SMALL, leastSame: 2 })
    const { steps } = feed(strict, [
      { place: FIRST - 3, day: measured(0.3, 0.001) },
      { place: FIRST - 2, day: measured(0.4, 0.002) },
      { place: FIRST - 1, day: measured(0.5, 0.003) },
      { place: FIRST, day: measured(0.45, 0.003) },
    ])
    expect(steps.at(-1)).toMatchObject({
      outcome: "too_few_same",
      kind: "wild",
      high: null,
    })
  })
})

/** Places of the made-up series below: `LEAD` days come before the first day that scores. */
const START = FIRST - 70
const LEAD = FIRST - START

/**
 * A made-up series. A wild day has wider gaps than a quiet one, about one day in
 * twelve is too thin to read, and from the day `turn` on the gaps are `left` times as wide.
 */
function seriesOf(
  seed: number,
  days: number,
  turn: number,
  left: number
): Fed[] {
  const random = createRandom(seed)
  return Array.from({ length: days }, (_, at) => {
    const place = START + at
    if (random.uniform() < 1 / 12) return { place, day: THIN }
    const move = 0.001 + 0.002 * random.uniform()
    const usual = 0.2 + 100 * move
    const spread =
      usual * (at >= turn ? left : 1) * Math.exp(0.1 * random.normal())
    return { place, day: measured(spread, move) }
  })
}

describe("the same days", () => {
  const rule = ruleOf(FORM)
  const days = seriesOf(7, LEAD + 120, LEAD + 40, 0.5)
  const once = feed(rule, days)

  it("give the same sign and the same levels twice", () => {
    const twice = feed(rule, days)
    expect(twice.state).toEqual(once.state)
    expect(twice.steps.map(({ level }) => level)).toEqual(
      once.steps.map(({ level }) => level)
    )
  })

  it("give the same when the sign was stored in between, wherever it stood", () => {
    // While days are kept, on the first day that scores, and long after it.
    for (const cut of [20, LEAD, LEAD + 1, LEAD + 60]) {
      const before = feed(rule, days.slice(0, cut))
      const stored = JSON.parse(JSON.stringify(before.state)) as GapSign
      const after = feed(rule, days.slice(cut), stored)
      expect(after.state).toEqual(once.state)
      expect(
        [...before.steps, ...after.steps].map(({ level }) => level)
      ).toEqual(once.steps.map(({ level }) => level))
    }
  })

  it("give what the day sign gives when it is fed by hand in the same order", () => {
    const readable = days.filter(
      ({ place, day }) => place < FIRST && day.gaps >= LEAST_GAPS
    )
    const fill = readable.slice(-FORM.fillDays)
    const cuts = gapDayCuts(
      fill.map(({ day }) => day),
      LEAST_GAPS
    )
    if (cuts === null) throw new Error("The made-up fill days gave no cuts.")
    expect(once.state.cuts).toEqual(cuts)
    let sign = startDaySign()
    const levels: number[] = []
    for (const { place, day } of [
      ...fill,
      ...days.filter(({ place }) => place >= FIRST),
    ]) {
      const step = addSignDay(FORM, sign, {
        place,
        reading: gapDayReading(day, { leastGaps: LEAST_GAPS, cuts }),
      })
      sign = step.sign
      if (place >= FIRST) levels.push(step.level)
    }
    expect(once.state.sign).toEqual(sign)
    expect(once.steps.slice(LEAD).map(({ level }) => level)).toEqual(levels)
  })
})

describe("with the form of the first gap sign", () => {
  const rule = ruleOf(FORM)
  const SEEDS = Array.from({ length: 20 }, (_, i) => 300 + i)
  const DAYS = LEAD + 200
  const TURN = LEAD + 60

  /** The days, counted from the first day that scores, on which the alarm went. */
  const alarmsOf = (days: readonly Fed[]): number[] =>
    feed(rule, days).steps.flatMap(({ alarm }, at) =>
      alarm ? [at - LEAD] : []
    )

  it("scores from the first day on, since enough days came before it", () => {
    const { state, steps } = feed(rule, seriesOf(300, DAYS, DAYS, 1))
    expect(new Set(outcomesOf(steps.slice(0, LEAD)))).toEqual(
      new Set(["before_first"])
    )
    expect(outcomesOf(steps.slice(LEAD))).not.toContain("filling")
    expect(state.cuts).not.toBeNull()
    expect(state.sign.readings).toBeGreaterThan(FORM.fillDays)
  })

  it("does not ring while the gaps stay as wide as they were", () => {
    const rings = SEEDS.map(
      (seed) => alarmsOf(seriesOf(seed, DAYS, DAYS, 1)).length
    )
    expect(rings).toEqual(SEEDS.map(() => 0))
  })

  it("rings within weeks of the day the gaps fall to half", () => {
    const first = SEEDS.map(
      (seed) => alarmsOf(seriesOf(seed, DAYS, TURN, 0.5))[0]
    )
    const rang = first.flatMap((day) => (day === undefined ? [] : [day]))
    // A count on made-up days, as in day-sign.test.ts: no proof, and no promise for
    // real days. Not every series rings: without a gap before the window the days
    // after the turn enter it at once, so a sign that has not rung after some weeks no
    // longer will (the header of day-sign.ts). What this test holds is that the alarm
    // of the day sign comes through, and never before the turn.
    expect(rang.every((day) => day >= TURN - LEAD)).toBe(true)
    expect(rang.length).toBeGreaterThan(SEEDS.length / 2)
    const inOrder = [...rang].sort((a, b) => a - b)
    expect(inOrder[Math.floor(inOrder.length / 2)]).toBeLessThan(
      TURN - LEAD + 28
    )
  })

  it("starts again at zero after an alarm and keeps its cut points", () => {
    const days = seriesOf(300, DAYS, TURN, 0.5)
    const { steps } = feed(rule, days)
    const at = steps.findIndex(({ alarm }) => alarm)
    expect(at).toBeGreaterThan(LEAD)
    const rang = steps[at] as GapSignStep
    expect(rang.level).toBeGreaterThanOrEqual(FORM.runLength)
    expect(rang.state.sign.detector.levels).toEqual([0])
    expect(rang.state.sign.lastAlarmPlace).toBe(START + at)
    expect(rang.state.cuts).toEqual((steps[at - 1] as GapSignStep).state.cuts)
  })
})

describe("from finished markets, as a job feeds it", () => {
  /** Midnight UTC of the first day that scores. */
  const MIDNIGHT = FIRST * DAY

  /** A 15-minute window in which Kalshi says 50% and we say `ours` percent in every minute. */
  const still = (openTs: number, ours: number, move: number): MarketBars =>
    barsFrom(
      Array.from({ length: 15 }, (): Row => [49.5, 50.5]),
      {
        ticker: `MADE-UP-${openTs}`,
        openTs,
        odds: new Uint16Array(15).fill(Math.round(ours * 100)),
        expectedMove: move,
      }
    )

  /** Two markets a day: one where we agree with the price, one where we say `ours`. */
  const dayOf = (at: number, ours: number, move: number): MarketBars[] => [
    still(MIDNIGHT + at * DAY, 50, move),
    still(MIDNIGHT + at * DAY + 15 * MINUTE, ours, move),
  ]

  it("reads each day from its markets and scores the first one after the fill", () => {
    const markets = [
      ...dayOf(-3, 70, 0.001),
      ...dayOf(-2, 75, 0.002),
      ...dayOf(-1, 80, 0.003),
      // No market opened on the first day. The day after it opens with a narrower gap.
      ...dayOf(1, 60, 0.003),
    ]
    const rule = ruleOf(SMALL)
    // The fixed numbers' odds, as the first gap sign reads them.
    const days = gapDaysOf(markets, undefined, FIRST - 3, FIRST + 1)
    const { state, steps } = feed(rule, days)
    expect(outcomesOf(steps)).toEqual([
      "before_first",
      "before_first",
      "before_first",
      "no_reading",
      "counted",
    ])
    expect(state.cuts).toEqual([0.002, 0.003])
    expect(steps.at(-1)).toMatchObject({ kind: "wild" })
    // Narrower than the one wild day before it.
    expect(steps.at(-1)?.high).toBeGreaterThan(0.5)
    expect(days.map(({ day }) => [day.markets, day.gaps])).toEqual([
      [2, 26],
      [2, 26],
      [2, 26],
      [0, 0],
      [2, 26],
    ])
  })
})
