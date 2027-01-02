/**
 * What a group of contracts on one number pays at least, whatever the number turns out to be.
 * Every relation of the gap scanner rests on `assess`, and nothing else decides that one is sure:
 * it goes through every place where the number can lie, each strike itself included, and adds up
 * what the group pays there. So a tie at a strike is a case like any other.
 */

/** A place between two numbers: just before `at`, or just after it. */
export interface Cut {
  at: number
  isAfter: boolean
}

/** The numbers on which a contract pays YES. Null is no bound. */
export interface Range {
  from: Cut | null
  to: Cut | null
}

export const above = (at: number): Range => ({
  from: { at, isAfter: true },
  to: null,
})
export const atLeast = (at: number): Range => ({
  from: { at, isAfter: false },
  to: null,
})
export const below = (at: number): Range => ({
  from: null,
  to: { at, isAfter: false },
})
export const atMost = (at: number): Range => ({
  from: null,
  to: { at, isAfter: true },
})
/** Both ends included. */
export const between = (low: number, high: number): Range => ({
  from: { at: low, isAfter: false },
  to: { at: high, isAfter: true },
})
/** One of several outcomes that have no number of their own: they are counted 0, 1, 2, in steps of 1. */
export const outcome = (place: number): Range => between(place, place)

/** How sure a relation is. The three are never added together. */
export const CERTAINTIES = ["sure", "nearly_sure", "unconfirmed"] as const
export type Certainty = (typeof CERTAINTIES)[number]

/** The less sure of the two. */
export const lessSure = (one: Certainty, other: Certainty): Certainty =>
  CERTAINTIES[Math.max(CERTAINTIES.indexOf(one), CERTAINTIES.indexOf(other))] ??
  "unconfirmed"

/** What is known about a number apart from its contracts. */
export interface NumberRules {
  /**
   * What the contracts pay when nobody publishes the number. `all_no`: every one pays NO.
   * `another_number`: an older or worked out number takes its place, so the cases are the same.
   * `a_price`: Kalshi pays a price of its own choice, or the rules do not say, so nothing is sure.
   */
  noData: "all_no" | "another_number" | "a_price"
  /** The step that the number is rounded to. Null when it is not known. */
  step: { size: number; isInRules: boolean } | null
  /** Where the number can lie at all, for outcomes that are counted. Null when anywhere. */
  within: Range | null
}

export type Side = "yes" | "no"

export interface PayLeg {
  range: Range
  side: Side
}

/** `-1` before, `0` the same place, `1` after. A missing lower bound is before all, a missing upper one after all. */
const compare = (a: Cut, b: Cut): number =>
  a.at !== b.at ? Math.sign(a.at - b.at) : Number(a.isAfter) - Number(b.isAfter)

/** A strike such as 0.29 is not exactly a number of steps as a float. */
const TINY = 1e-6

/** The cut moved to the last step before it, so that two cuts with no possible number between them are one. */
function onStep(cut: Cut, size: number): Cut {
  const steps = cut.at / size
  const near = Math.round(steps)
  const isOnStep = Math.abs(steps - near) < TINY
  const first = isOnStep ? (cut.isAfter ? near + 1 : near) : Math.ceil(steps)
  return { at: first, isAfter: false }
}

export const moved = (range: Range, size: number | null): Range =>
  size === null
    ? range
    : {
        from: range.from && onStep(range.from, size),
        to: range.to && onStep(range.to, size),
      }

/** Whether every number in `inner` is in `outer` too. */
export const contains = (outer: Range, inner: Range): boolean =>
  (outer.from === null ||
    (inner.from !== null && compare(outer.from, inner.from) <= 0)) &&
  (outer.to === null || (inner.to !== null && compare(inner.to, outer.to) <= 0))

export const isSame = (a: Range, b: Range): boolean =>
  contains(a, b) && contains(b, a)

export const areApart = (a: Range, b: Range): boolean =>
  (a.to !== null && b.from !== null && compare(a.to, b.from) <= 0) ||
  (b.to !== null && a.from !== null && compare(b.to, a.from) <= 0)

/** The fewest dollars that one of each leg pays over every place where the number can lie. */
function leastOf(
  legs: readonly PayLeg[],
  { within, noData }: NumberRules,
  size: number | null
): number {
  const ranges = legs.map(({ range, side }) => ({
    range: moved(range, size),
    side,
  }))
  const room = within && moved(within, size)
  const cuts = [...ranges.map(({ range }) => range), ...(room ? [room] : [])]
    .flatMap(({ from, to }) => [from, to])
    .filter((cut) => cut !== null)
    .sort(compare)
    .filter((cut, i, all) => {
      const before = all[i - 1]
      return before === undefined || compare(before, cut) !== 0
    })
  const places: Range[] = [null, ...cuts].map((from, i) => ({
    from,
    to: cuts[i] ?? null,
  }))
  const pays = places
    .filter((place) => room === null || contains(room, place))
    .map(
      (place) =>
        ranges.filter(
          ({ range, side }) => contains(range, place) === (side === "yes")
        ).length
    )
  if (noData === "all_no")
    pays.push(ranges.filter(({ side }) => side === "no").length)
  return Math.min(...pays)
}

export interface Assessment {
  /** Whole dollars that one of each leg pays at least. */
  floor: number
  /** True when the floor holds only because the number moves in steps that the rules do not promise. */
  isByStep: boolean
}

/** What one of each leg pays at least. */
export function assess(
  legs: readonly PayLeg[],
  rules: NumberRules
): Assessment {
  const { step } = rules
  const proven = leastOf(legs, rules, step?.isInRules ? step.size : null)
  if (step === null || step.isInRules) return { floor: proven, isByStep: false }
  const stepped = leastOf(legs, rules, step.size)
  return stepped > proven
    ? { floor: stepped, isByStep: true }
    : { floor: proven, isByStep: false }
}
