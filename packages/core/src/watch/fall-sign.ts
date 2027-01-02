/**
 * A sign on the gap between our odds and the price that goes by how far the gap fell.
 *
 * gap-sign.ts ranks a day among the days of its kind. A rank says "lower than all" and never
 * how much lower, so a level that moves slowly by a little gives the same evidence day
 * after day as one that halves. On days like that no line keeps its promise
 * (`gap-sign-lean.ts` in packages/live). This sign asks for the size instead: the mean of the
 * newest days against what is usual for their kind, in logarithms, and it rings when that
 * fall reaches its line.
 *
 * Nothing adds up from day to day. So there is no doubt to tell of, and a slide that takes
 * longer than the window is mostly missed. A small fall is missed by choice: days move that
 * much by themselves.
 *
 * Its promise was counted on made-up days, and a count is no proof. The rule was written
 * down before its first number: macanderson/ktrader-data, `notes/shepherd/PLAN.md`, section 20.
 */
/** What the sign is set to. */
export interface FallSignRule {
  /** The days before the new ones, which say what is usual. */
  oldDays: number
  /** The newest days, the day itself included. */
  newDays: number
  /** A kind with fewer old days has no usual value, and its days say nothing. */
  leastSame: number
  /** The first day that may score, in days since 1970. Null: the sign has not begun. */
  firstPlace: number | null
  /** It rings when the fall reaches this, in logarithms: 0.69 is a fall to half. Above zero. */
  line: number
}

/** A day that could be read. */
export interface FallDay {
  /** In days since 1970. */
  place: number
  /** The spread of the day's gaps. */
  spread: number
  /** The kind of day (`GapDayKind`): a day is compared with those of its own. */
  kind: string
}

/** At least this part of the new days has to have a usual value, and this part of the old days a reading. */
const LEAST_NEW = 0.6
const LEAST_OLD = 0.75

/** From a day on which the sign can score back to the first day that it needs. */
export const fallWindow = ({
  oldDays,
  newDays,
}: Pick<FallSignRule, "oldDays" | "newDays">): number => oldDays + newDays

/** The middle one, or the mean of the two in the middle. `values` is not empty. */
function medianOf(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const half = Math.floor(sorted.length / 2)
  const upper = sorted[half] ?? 0
  return sorted.length % 2 === 1 ? upper : ((sorted[half - 1] ?? 0) + upper) / 2
}

/**
 * How far the gap fell, in logarithms: 0 for no fall, below 0 for a rise.
 * Null for a day that cannot be judged: too few days with a reading or of its kinds.
 *
 * @param days Days with a reading, each one once. Those outside the window of `place` are left out, so a later day changes nothing.
 */
export function fallOn(
  { oldDays, newDays, leastSame }: FallSignRule,
  days: readonly FallDay[],
  place: number
): number | null {
  const firstNew = place - newDays + 1
  const read = days.flatMap(({ place: at, spread, kind }) =>
    at <= place && at >= firstNew - oldDays && spread > 0
      ? [{ at, kind, value: Math.log(spread) }]
      : []
  )
  const old = read.filter(({ at }) => at < firstNew)
  if (old.length < LEAST_OLD * oldDays) return null
  const usual = new Map<string, number>()
  for (const kind of new Set(old.map((one) => one.kind))) {
    const same = old.flatMap((one) => (one.kind === kind ? [one.value] : []))
    if (same.length >= leastSame) usual.set(kind, medianOf(same))
  }
  const restOf = ({ kind, value }: (typeof read)[number]): number[] => {
    const level = usual.get(kind)
    return level === undefined ? [] : [value - level]
  }
  const fresh = read.filter(({ at }) => at >= firstNew).flatMap(restOf)
  return fresh.length < LEAST_NEW * newDays
    ? null
    : -fresh.reduce((sum, one) => sum + one, 0) / fresh.length
}

export type FallOutcome =
  /** A day before the first that may score. */
  | "before_first"
  /** The days after an alarm, until the whole window lies after it. */
  | "blind"
  /** It could have scored and could not be judged. */
  | "refused"
  | "counted"

export interface FallStep {
  outcome: FallOutcome
  /** How far the fall is on its way to the alarm, from 0 to 1. 0 for a day that did not score. */
  share: number
  alarm: boolean
}

/**
 * One day of the sign.
 *
 * @param lastAlarm The day on which it rang last. Null when it never did.
 */
export function fallStep(
  rule: FallSignRule & { firstPlace: number },
  days: readonly FallDay[],
  place: number,
  lastAlarm: number | null
): FallStep {
  const silent = (outcome: FallOutcome): FallStep => ({
    outcome,
    share: 0,
    alarm: false,
  })
  if (place < rule.firstPlace) return silent("before_first")
  if (lastAlarm !== null && place < lastAlarm + fallWindow(rule))
    return silent("blind")
  const fall = fallOn(rule, days, place)
  if (fall === null) return silent("refused")
  return {
    outcome: "counted",
    share: Math.min(1, Math.max(0, fall / rule.line)),
    alarm: fall >= rule.line,
  }
}
