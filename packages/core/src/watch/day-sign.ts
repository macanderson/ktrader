/**
 * A sign of the watch that is fed once a day: where the day's value stands among the
 * days of its own kind in a window before it, and an e-detector on that place.
 *
 * rank-shift.ts ranks a value among all values so far. That never forgets, so a level
 * that moves slowly for a reason that is no loss, such as a market that grows, ends in
 * an alarm. This sign forgets: it compares a day with `windowDays` days before it only,
 * and only with days of the same kind (docs/shepherd.md: "A rank compares a day only
 * with days it could change places with").
 *
 * What it can see depends on `gapDays`, the days right before the day that are left out
 * of the window. Without a gap the window takes in a new level within days. A break
 * then gives evidence for a few days only, so a long run length can miss it, and a slow
 * slide is mostly missed: the window slides along. With a gap the days after a break are
 * read against days before it for longer, and a smaller fall and a slide show.
 * day-sign.test.ts shows both on made-up days.
 *
 * Where the kinds of day come in runs, a window holds fewer days of the day's kind.
 * The sign then refuses more days, and without a gap it misses about every second
 * break at a long run length (day-sign.test.ts).
 *
 * A gap has two prices, and made-up days show only the first. A window that leaves out
 * the recent days holds still fewer days of the day's kind when kinds come in runs, and
 * about twice as many days are refused. The second price is a level that moves for a
 * reason that is no loss: with a gap it looks like a fall sooner, as it does for a
 * place among all values. Only real days show how often that happens. So a gap is
 * chosen by a rule that is written down before those days are read (docs/shepherd.md),
 * never because made-up days look better with it.
 *
 * The window has a second price, and it is part of what this sign promises. While the
 * days of one kind can change places, each day's place is spread evenly between 0 and
 * 1, so each day's evidence is fair on average. It is not fair after every past, which
 * is what e-detector.ts asks for: days in a row share most of their window. With a
 * window of one day and no gap, a day above the day before is followed by a lower day
 * two times in three. So "at most one false alarm in `runLength` days" is proven for a
 * place among all values and only counted for this sign. day-sign.test.ts counts it on
 * made-up days that can change places, with a gap and without: fewer false alarms than
 * the promise allows. A count is no proof.
 *
 * Days that lean on the day before cannot change places, and the plain sign then rings
 * too often: a high day is followed by high days. `leanFactor` pays for that with a line
 * that lies higher. How high it has to lie is counted for each series before its sign is
 * set, and it grows with the run length: `gap-sign-lean.ts` in packages/live has the
 * numbers of the gap signs, and day-sign.test.ts counts one lean with and without. That
 * is about a lean on the day before alone. Where the level of the series moves over weeks
 * by itself, the factor that is enough for the day before is not enough: the same test
 * counts that too.
 *
 * The first `fillDays` days with a reading only fill the past. After that every day
 * either gives evidence or is refused, and a day that was never fed counts as refused.
 * A day on which the market behind the series is closed is neither (`IsClosedDay`).
 * After an alarm the detector starts again at zero and the window stays.
 */
import {
  addEvidence,
  alarmShare,
  eDetectorLevel,
  isAlarm,
  runLengthFor,
  startEDetector,
} from "./e-detector"
import type { EDetector } from "./e-detector"
import { rankAmong, shiftEvidence, startRanks, tieBreak } from "./rank-shift"

const DAY_MS = 86_400_000

/** What a day sign is set to. Written down before the data is read (docs/shepherd.md). */
export interface DaySignRule {
  /** How many days a day is compared with. A whole number, 1 or more. */
  windowDays: number
  /** How many days right before the day are left out of its window. A whole number, 0 or more. 0: the window ends on the day before. */
  gapDays: number
  /** A day with fewer days of its kind in the window is refused. From 1 to `windowDays`. */
  leastSame: number
  /** So many of the first days with a reading only fill the past. A whole number, 0 or more. */
  fillDays: number
  /** Values that differ by less than this count as the same. Above zero. */
  step: number
  /** `down` rings when the values fall, `up` when they rise, `both` for either. */
  side: "up" | "down" | "both"
  /** Days until a false alarm, on average. Above 1. `daySignRunLength` works it out. */
  runLength: number
  /**
   * The sign rings at `runLength` times this, so that days which lean on the day before
   * keep the promise of `runLength` too, as far as the header says. 1 or more. Left out: 1, for days that can change places.
   */
  leanFactor?: number
  /** Any whole number that stands for the series. Equal values share their places by it. */
  seed: number
}

/** What was measured on a day. */
export interface DayReading {
  value: number
  /** The kind of day, such as quiet or wild. The rule that gives a day its kind is fixed before the data is read. */
  kind: string
}

export interface SignDay {
  /** The day as a whole number that grows by one a day, such as the days since a fixed date. */
  place: number
  /** Null for a day on which nothing could be measured. */
  reading: DayReading | null
}

/** A day sign between two days. Plain numbers and texts, so it can be stored as it is. */
export interface DaySign {
  /** The readings of the days in the window and in the gap, oldest first. */
  past: readonly { place: number; value: number; kind: string }[]
  /** The last day that went in. Null before the first. */
  lastPlace: number | null
  /** Days with a reading so far. */
  readings: number
  /** The detector since the last alarm. */
  detector: EDetector
  /** Days whose evidence went in. */
  counted: number
  /** Days after the filling that gave no evidence: without a reading, with too few days of their kind, or never fed. Closed days are not among them (`IsClosedDay`). More than a few means that the feed is broken or the kinds are too fine. */
  refused: number
  alarms: number
  /** The day of the last alarm. Null when there was none. */
  lastAlarmPlace: number | null
}

/**
 * Whether the market behind the series is closed on the whole of a day, told by its
 * place: a weekend or a holiday of a price that is not made around the clock. Such a day
 * without a reading is no fault, so it is not refused.
 */
export type IsClosedDay = (place: number) => boolean

export type DaySignOutcome =
  /** The rule cannot be used: `daySignRuleProblem` says why. Nothing changed. */
  | "bad_rule"
  /** The day is not after the last day that went in, or its place is no whole number. Nothing changed, so feeding a day twice does no harm. */
  | "not_after_last"
  /** One of the first days: it filled the past and gave no evidence. */
  | "filling"
  /** Refused: nothing was measured, or the value is no number. */
  | "no_reading"
  /** Not refused: nothing was measured, and nothing could be on a closed day (`IsClosedDay`). */
  | "closed"
  /** Refused: fewer than `leastSame` days of its kind in the window. */
  | "too_few_same"
  /** Its evidence went in. */
  | "counted"

export interface DaySignStep {
  /** The sign after the day. */
  sign: DaySign
  outcome: DaySignOutcome
  /** Where the day stands among the days of its kind in the window, itself included: the share that is higher. Null without a reading or with too few days of its kind. */
  high: number | null
  /** The level after the day. On the day of an alarm it is the level that rang, and the sign starts again at zero. */
  level: number
  /** How far that level is on its way to the alarm, from 0 to 1 (`alarmShare`). */
  share: number
  /** Whether the alarm went on this day. */
  alarm: boolean
}

const isWhole = (one: number, least: number): boolean =>
  Number.isSafeInteger(one) && one >= least

/** The level at which the sign rings. Every reader of its detector goes by this, and what it promises is `runLength`. */
export const daySignLine = ({
  runLength,
  leanFactor = 1,
}: Pick<DaySignRule, "runLength" | "leanFactor">): number =>
  runLength * leanFactor

/** What is wrong with a rule, in one sentence. Null when it can be used. */
export function daySignRuleProblem(rule: DaySignRule): string | null {
  const { windowDays, gapDays, leastSame, fillDays, step, runLength } = rule
  const { leanFactor = 1 } = rule
  if (!isWhole(windowDays, 1))
    return "windowDays has to be a whole number of 1 or more."
  if (!isWhole(gapDays, 0))
    return "gapDays has to be a whole number of 0 or more."
  if (!isWhole(leastSame, 1) || leastSame > windowDays)
    return "leastSame has to be a whole number from 1 to windowDays, or no day could ever be counted."
  if (!isWhole(fillDays, 0))
    return "fillDays has to be a whole number of 0 or more."
  if (!(step > 0) || !Number.isFinite(step))
    return "step has to be a number above zero."
  if (!(runLength > 1) || !Number.isFinite(runLength))
    return "runLength has to be a number above 1: it is the days until a false alarm."
  if (!(leanFactor >= 1) || !Number.isFinite(leanFactor))
    return "leanFactor has to be a number of 1 or more, or left out."
  if (!Number.isSafeInteger(rule.seed)) return "seed has to be a whole number."
  return null
}

/** A sign that has seen no day. */
export const startDaySign = (): DaySign => ({
  past: [],
  lastPlace: null,
  readings: 0,
  detector: startEDetector(1),
  counted: 0,
  refused: 0,
  alarms: 0,
  lastAlarmPlace: null,
})

/**
 * The share of the days of this kind in the window, the day itself included, that are
 * higher. Null with fewer than `leastSame` of them.
 *
 * @param past The days that the sign keeps: those of the window and of the gap.
 */
function placeInWindow(
  rule: DaySignRule,
  past: DaySign["past"],
  { value, kind }: DayReading,
  place: number
): number | null {
  const same = past.filter(
    (one) => one.kind === kind && one.place < place - rule.gapDays
  )
  if (same.length < rule.leastSame) return null
  let ranks = startRanks(rule.step)
  // The tie of an earlier day does not matter here: only the last value's place is read.
  for (const one of same)
    ranks = rankAmong(ranks, one.value, 0.5)?.history ?? ranks
  return rankAmong(ranks, value, tieBreak(rule.seed, place))?.high ?? null
}

/**
 * The sign after one more day.
 *
 * @param day Days come in the order of their places. A place that is left out counts as a day without a reading.
 * @param isClosed Left out: no day is closed, as for a price that is made around the clock.
 */
export function addSignDay(
  rule: DaySignRule,
  sign: DaySign,
  day: SignDay,
  isClosed?: IsClosedDay
): DaySignStep {
  const unchanged = (outcome: DaySignOutcome): DaySignStep => ({
    sign,
    outcome,
    high: null,
    level: eDetectorLevel(sign.detector),
    share: alarmShare(sign.detector, daySignLine(rule)),
    alarm: false,
  })
  if (daySignRuleProblem(rule) !== null) return unchanged("bad_rule")
  const { place } = day
  if (
    !Number.isSafeInteger(place) ||
    (sign.lastPlace !== null && place <= sign.lastPlace)
  )
    return unchanged("not_after_last")

  const reading =
    day.reading !== null && Number.isFinite(day.reading.value)
      ? day.reading
      : null
  const readings = sign.readings + (reading === null ? 0 : 1)
  const kept = sign.past.filter(
    (one) => one.place >= place - rule.gapDays - rule.windowDays
  )
  const high =
    reading === null ? null : placeInWindow(rule, kept, reading, place)
  const past =
    reading === null
      ? kept
      : [...kept, { place, value: reading.value, kind: reading.kind }]

  const base = { ...sign, past, lastPlace: place, readings }
  const isShut = reading === null && (isClosed?.(place) ?? false)

  // The day that completes the past fills it too.
  if (
    readings < rule.fillDays ||
    (reading !== null && readings === rule.fillDays)
  )
    return {
      sign: base,
      outcome: isShut ? "closed" : "filling",
      high,
      level: eDetectorLevel(sign.detector),
      share: alarmShare(sign.detector, daySignLine(rule)),
      alarm: false,
    }

  // Places that were left out had no reading. They are refused like a day that was fed without one.
  let leftOut = sign.lastPlace === null ? 0 : place - sign.lastPlace - 1
  if (isClosed)
    for (let one = place - leftOut; one < place; one++)
      if (isClosed(one)) leftOut--
  // shiftEvidence gives null only for a place outside 0 to 1, which a place with a tie never is.
  const evidence = high === null ? null : shiftEvidence(high, rule.side)
  const fed = isShut ? sign.detector : addEvidence(sign.detector, evidence)
  // A level that no evidence moved does not ring because the run length has changed.
  const alarm = evidence !== null && isAlarm(fed, daySignLine(rule))
  return {
    sign: {
      ...base,
      detector: alarm
        ? startEDetector(1)
        : { ...fed, refused: fed.refused + leftOut },
      counted: sign.counted + (evidence === null ? 0 : 1),
      refused: sign.refused + leftOut + (evidence === null && !isShut ? 1 : 0),
      alarms: sign.alarms + (alarm ? 1 : 0),
      lastAlarmPlace: alarm ? place : sign.lastAlarmPlace,
    },
    outcome:
      evidence !== null
        ? "counted"
        : isShut
          ? "closed"
          : reading === null
            ? "no_reading"
            : "too_few_same",
    high,
    level: eDetectorLevel(fed),
    share: alarmShare(fed, daySignLine(rule)),
    alarm,
  }
}

/**
 * The run length of each day sign of a watch that may ring by mistake once in `years`
 * years at most, all its signs together. False alarms of several signs add up, so each
 * sign gets so many times the length of one.
 *
 * @param signs How many day signs the watch has.
 */
export const daySignRunLength = (years: number, signs: number): number =>
  runLengthFor(DAY_MS, years) * signs
