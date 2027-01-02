/**
 * The gap sign of one series from day to day: what a job keeps between two days, and
 * the one step that takes the next day.
 *
 * gap-day.ts measures a day and day-sign.ts judges it. Between the two stands a choice
 * that is made once: the two cut points between the kinds of day. They come from the
 * days that fill the sign's past (`gapDayCuts`), so they are not known while those days
 * come in, and they may never follow a day that the sign scores. This file holds that
 * order, so that a job cannot get it wrong:
 *
 *  1. Before `firstPlace` a day can only fill the past. Of those days the newest
 *     `fillDays` that have a reading are kept, as what they measured.
 *  2. From `firstPlace` on a day scores when the past holds `fillDays` days. While it
 *     holds fewer, the day fills it too, and the first day after the last of them
 *     scores.
 *  3. When the first day that scores arrives, the cut points are fixed from the days
 *     that were kept, and those days go to the day sign in their order. No day before
 *     them is ever fed, and the cut points never change again.
 *  4. Every later day goes to the day sign once, with a reading or without one.
 *
 * A day is taken once: a place at or before the last one changes nothing. So a job
 * that runs twice, or a store that gains a market for a day later, cannot feed a day
 * again. A series whose `firstPlace` is null has not begun, and takes no day at all.
 *
 * What the caller owes: every UTC day of one series in the order of its places, each
 * measured once from all its markets (`gapDaysOf`), a day without markets included,
 * and the same rule from the first day to the last. A place that is left out is a day
 * that nobody can feed later. Before the cut points it is no day of the fill. After
 * them the day sign counts it as refused, unless it is a closed one (`IsClosedDay`).
 *
 * `GapSign` is plain numbers and texts, so a job stores it as it is.
 */
import {
  addSignDay,
  daySignLine,
  daySignRuleProblem,
  startDaySign,
} from "./day-sign"
import type {
  DaySign,
  DaySignOutcome,
  DaySignRule,
  IsClosedDay,
} from "./day-sign"
import { alarmShare, eDetectorLevel } from "./e-detector"
import {
  gapDayCuts,
  gapDayKind,
  gapDayReading,
  gapDayRuleProblem,
  hasGapDayReading,
  isGapDayPlace,
} from "./gap-day"
import type { GapDay, GapDayCuts, GapDayKind } from "./gap-day"

/** What the gap sign of one series is set to. Written down before its first real day is read (docs/shepherd.md). */
export interface GapSignRule {
  /** The sign that reads the days. Its `fillDays` is also the number of days that fix the kinds of day: 3 or more. */
  sign: DaySignRule
  /** A day with fewer gaps has no reading (`GapDayRule.leastGaps`). */
  leastGaps: number
  /**
   * The place of the first day that may score (`gapDayPlace`). Days before it only
   * fill the past. Null for a series that has not begun: it takes no day. It is read
   * until the cut points are fixed, and a later one does not hold back a sign that scores.
   */
  firstPlace: number | null
}

/** The gap sign of one series between two days. */
export interface GapSign {
  /**
   * The days that will fill the past, oldest first, each with a reading: at most
   * `fillDays` of them. Empty once the cut points are fixed.
   */
  fill: readonly { place: number; day: GapDay }[]
  /** Where the kinds of day part. Null until the first day that scores. Never changed after that. */
  cuts: GapDayCuts | null
  /** The day sign. It has seen no day while `cuts` is null. */
  sign: DaySign
  /** The last day that was taken, whatever came of it. Null before the first. */
  lastPlace: number | null
}

/**
 * What came of a day: an outcome of the day sign (`DaySignOutcome` in day-sign.ts), or
 * one of the three of this file. `counted`, `no_reading` and `too_few_same` mean what
 * they mean there, and so does `closed`, also while the past fills. The others:
 *
 * - `not_begun`: the series has not begun, `firstPlace` is null. Nothing changed.
 * - `bad_place`: the place is no day that a date can hold. Nothing changed.
 * - `before_first`: a day before `firstPlace`. With a reading it is kept for the past,
 *   and it pushes out the oldest when `fillDays` are kept.
 * - `filling`: a day from `firstPlace` on that could not score, because the past was
 *   not filled. With a reading it fills it.
 * - `bad_rule`: `gapSignRuleProblem` says why. Nothing changed.
 * - `not_after_last`: the day is not after the last day that was taken. Nothing
 *   changed, so feeding a day twice does no harm.
 */
export type GapSignOutcome =
  DaySignOutcome | "not_begun" | "bad_place" | "before_first"

export interface GapSignStep {
  /** The sign after the day. The object that came in when nothing changed. */
  state: GapSign
  outcome: GapSignOutcome
  /** The kind of the day. Null for a day without a reading, and while the cut points are open. */
  kind: GapDayKind | null
  /** `DaySignStep.high`. Null while the past fills. */
  high: number | null
  /** `DaySignStep.level`. 0 while the past fills. */
  level: number
  /** `DaySignStep.share`. */
  share: number
  /** Whether the alarm went on this day. */
  alarm: boolean
}

/** What is wrong with a rule, in one sentence. Null when it can be used. */
export function gapSignRuleProblem({
  sign,
  leastGaps,
  firstPlace,
}: GapSignRule): string | null {
  const signProblem = daySignRuleProblem(sign)
  if (signProblem !== null) return signProblem
  // Only `leastGaps` is asked about: the cut points do not exist yet.
  const dayProblem = gapDayRuleProblem({ leastGaps, cuts: [0, 0] })
  if (dayProblem !== null) return dayProblem
  if (sign.fillDays < 3)
    return "fillDays has to be 3 or more: the kinds of day are the thirds of the days that fill the past."
  if (firstPlace !== null && !isGapDayPlace(firstPlace))
    return "firstPlace has to be a day counted since 1970, not a time, or null for a series that has not begun."
  return null
}

/** A sign that has taken no day. */
export const startGapSign = (): GapSign => ({
  fill: [],
  cuts: null,
  sign: startDaySign(),
  lastPlace: null,
})

/**
 * The sign after one more day.
 *
 * @param place The UTC day, counted since 1970 (`gapDayPlace`). Days come in the order of their places.
 * @param day What all markets of the series that opened on that day measure (`gapDayOf`).
 * @param isClosed Left out: no day is closed, as for a price that is made around the clock.
 */
export function addGapDay(
  rule: GapSignRule,
  state: GapSign,
  place: number,
  day: GapDay,
  isClosed?: IsClosedDay
): GapSignStep {
  const unchanged = (outcome: GapSignOutcome): GapSignStep => ({
    state,
    outcome,
    kind: null,
    high: null,
    level: eDetectorLevel(state.sign.detector),
    share: alarmShare(state.sign.detector, daySignLine(rule.sign)),
    alarm: false,
  })
  if (gapSignRuleProblem(rule) !== null) return unchanged("bad_rule")
  const { leastGaps, firstPlace } = rule
  if (firstPlace === null) return unchanged("not_begun")
  if (!isGapDayPlace(place)) return unchanged("bad_place")
  if (state.lastPlace !== null && place <= state.lastPlace)
    return unchanged("not_after_last")

  const { fillDays } = rule.sign
  // Only days that this rule can read, and no more than fill the past: so a rule that
  // was changed while the past filled cannot fix cut points from days without a
  // reading, and cannot have a day before `firstPlace` scored.
  const fill = state.fill
    .filter((one) => hasGapDayReading(one.day, leastGaps))
    .slice(-fillDays)
  let { cuts, sign } = state
  // The first day that scores: the days that were kept fix the kinds of day and fill the day sign's past.
  if (cuts === null && place >= firstPlace && fill.length >= fillDays) {
    cuts = gapDayCuts(
      fill.map((one) => one.day),
      leastGaps
    )
    if (cuts !== null)
      for (const one of fill)
        sign = addSignDay(rule.sign, sign, {
          place: one.place,
          reading: gapDayReading(one.day, { leastGaps, cuts }),
        }).sign
  }

  if (cuts === null) {
    const isRead = hasGapDayReading(day, leastGaps)
    const kept = isRead ? [...fill, { place, day }].slice(-fillDays) : fill
    const outcome = place < firstPlace ? "before_first" : "filling"
    return {
      ...unchanged(!isRead && isClosed?.(place) ? "closed" : outcome),
      state: { fill: kept, cuts: null, sign, lastPlace: place },
    }
  }

  const reading = gapDayReading(day, { leastGaps, cuts })
  const step = addSignDay(rule.sign, sign, { place, reading }, isClosed)
  // Neither can come from a sign that this file kept: the rule was checked, and the
  // place is after every day that went in. If one does, the day sign took nothing, and
  // neither does this.
  if (step.outcome === "bad_rule" || step.outcome === "not_after_last")
    return unchanged(step.outcome)
  return {
    state: { fill: [], cuts, sign: step.sign, lastPlace: place },
    outcome: step.outcome,
    kind:
      reading !== null && day.move !== null ? gapDayKind(day.move, cuts) : null,
    high: step.high,
    level: step.level,
    share: step.share,
    alarm: step.alarm,
  }
}
