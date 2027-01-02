/**
 * A line: every open contract on one and the same number, and the groups of them that must pay at
 * least a fixed amount. Which contracts belong on a line is read from their rules
 * (`apps/gap-scan/src/rules`), never from a title. What a group pays at least is worked out here
 * with `assess`, so a wrong group cannot come out of a wrong list.
 */
import type { FeeSchedule } from "../market"
import {
  areApart,
  assess,
  type Certainty,
  contains,
  isSame,
  lessSure,
  moved,
  type NumberRules,
  type Range,
  type Side,
} from "./payout"

export interface ScanContract {
  ticker: string
  event: string
  series: string
  range: Range
  fees: FeeSchedule
  closeTs: number
  /** When Kalshi expects to pay. The money is tied up until then. */
  payTs: number
}

export interface LineRules extends NumberRules {
  id: string
  /** The entry of the declared list that it comes from, and the version of that entry. */
  family: string
  version: number
  /** How sure two contracts of one event are to be settled on the same number, and why not surer. */
  inside: { certainty: Certainty; why: string | null }
  /** The same for contracts of two events. */
  across: { certainty: Certainty; why: string | null }
}

/** What ties the legs of a group together. */
export const RELATIONS = [
  "same_level",
  "order",
  "range",
  "every_no",
  "every_yes",
] as const
export type Relation = (typeof RELATIONS)[number]

/** One contract of a group, by its place on the line. */
export interface Pick {
  at: number
  side: Side
}

export interface Group {
  relation: Relation
  picks: Pick[]
  /** Whole dollars that one of each pays at least. */
  floor: number
  certainty: Certainty
  why: string | null
}

const BY_STEP =
  "The rules do not say how the number is rounded. It is sure only if it moves in the steps seen so far."

/** A set of outcomes of which at most one can come true. */
interface Exclusive {
  members: number[]
  /** One of them has to come true. */
  isComplete: boolean
}

/** The price of one side of a contract with its fee, in price units. Null when it cannot be bought now. */
export type CostOf = (at: number, side: Side) => number | null

const ONE = 10_000
/** The legs of a group whose answer is kept. */
const MOST_KEPT = 3
/** How many answers a line keeps. A ladder of 500 levels has more pairs than memory should hold. */
const MOST_JUDGED = 10_000

export class Line {
  private readonly ranges: Range[]
  /** For each contract those whose numbers all lie in its own. */
  private readonly within: number[][]
  private readonly around: number[][]
  private readonly exclusives: Exclusive[]
  private readonly triples: Pick[][]
  private readonly triplesOf: Pick[][][]
  private readonly judged = new Map<string, Group | null>()

  constructor(
    readonly rules: LineRules,
    readonly contracts: readonly ScanContract[]
  ) {
    const size = rules.step?.size ?? null
    this.ranges = contracts.map(({ range }) => moved(range, size))
    const places = contracts.map((_, at) => at)
    this.within = places.map((a) =>
      places.filter((b) => a !== b && this.has(a, b))
    )
    this.around = places.map((a) =>
      places.filter((b) => a !== b && this.has(b, a))
    )
    this.exclusives = this.findExclusives()
    this.triples = this.findTriples()
    this.triplesOf = places.map((at) =>
      this.triples.filter((picks) => picks.some((pick) => pick.at === at))
    )
  }

  /** Whether anything can be bought together here at all. */
  get isUseful(): boolean {
    return (
      this.within.some((inner) => inner.length > 0) ||
      this.exclusives.length > 0 ||
      this.triples.length > 0
    )
  }

  /**
   * The groups with the contract `at` that cost less than they pay at least, by the best prices
   * alone. `costOf` says what one of each side costs now with its fee.
   */
  cheapWith(at: number, costOf: CostOf): Group[] {
    const found: Pick[][] = []
    const yes = costOf(at, "yes")
    const no = costOf(at, "no")
    if (yes !== null)
      for (const inner of this.within[at] ?? []) {
        const cost = costOf(inner, "no")
        if (cost !== null && yes + cost < ONE)
          found.push([
            { at, side: "yes" },
            { at: inner, side: "no" },
          ])
      }
    if (no !== null)
      for (const outer of this.around[at] ?? []) {
        const cost = costOf(outer, "yes")
        if (cost !== null && no + cost < ONE)
          found.push([
            { at: outer, side: "yes" },
            { at, side: "no" },
          ])
      }
    for (const picks of this.triplesOf[at] ?? []) {
      const costs = picks.map((pick) => costOf(pick.at, pick.side))
      if (costs.every((cost) => cost !== null)) {
        const sum = costs.reduce((all, cost) => all + cost, 0)
        // Two dollars at least with YES on the lower level, one with NO on it.
        if (sum < (picks[0]?.side === "yes" ? 2 : 1) * ONE) found.push(picks)
      }
    }
    for (const exclusive of this.exclusives)
      if (exclusive.members.includes(at))
        found.push(...cheapExclusive(exclusive, costOf))
    return found.map((picks) => this.judge(picks)).filter((one) => one !== null)
  }

  /** What is sure about a group. Null when it does not have to pay more than its legs could lose. */
  judge(picks: readonly Pick[]): Group | null {
    // Of many outcomes any part can be cheap, so there are too many such groups to keep.
    if (picks.length > MOST_KEPT) return this.assessed(picks)
    const key = picks.map(({ at, side }) => `${String(at)}${side}`).join()
    const known = this.judged.get(key)
    if (known !== undefined) return known
    if (this.judged.size >= MOST_JUDGED) this.judged.clear()
    const group = this.assessed(picks)
    this.judged.set(key, group)
    return group
  }

  private assessed(picks: readonly Pick[]): Group | null {
    const members = picks.map(({ at }) => this.contracts[at])
    if (!members.every((one) => one !== undefined)) return null
    const { floor, isByStep } = assess(
      members.map(({ range }, i) => ({
        range,
        side: picks[i]?.side ?? "yes",
      })),
      this.rules
    )
    if (floor < 1) return null
    const isOneEvent = new Set(members.map(({ event }) => event)).size === 1
    const same = isOneEvent ? this.rules.inside : this.rules.across
    const certainty = lessSure(
      same.certainty,
      isByStep ? "nearly_sure" : "sure"
    )
    return {
      relation: this.relationOf(picks),
      picks: [...picks],
      floor,
      certainty,
      why:
        certainty === "sure"
          ? null
          : [same.why, isByStep ? BY_STEP : null].filter(Boolean).join(" "),
    }
  }

  private relationOf(picks: readonly Pick[]): Relation {
    const [first, second] = picks
    const sides = new Set(picks.map(({ side }) => side))
    if (sides.size === 1) return first?.side === "no" ? "every_no" : "every_yes"
    if (picks.length > 2) return "range"
    const [a, b] = [this.ranges[first?.at ?? 0], this.ranges[second?.at ?? 0]]
    return a && b && isSame(a, b) ? "same_level" : "order"
  }

  private has(outer: number, inner: number): boolean {
    const [a, b] = [this.ranges[outer], this.ranges[inner]]
    return a !== undefined && b !== undefined && contains(a, b)
  }

  /** Each event whose outcomes never overlap. */
  private findExclusives(): Exclusive[] {
    const byEvent = new Map<string, number[]>()
    for (const [at, { event }] of this.contracts.entries())
      byEvent.set(event, [...(byEvent.get(event) ?? []), at])
    return [...byEvent.values()]
      .filter(
        (members) =>
          members.length > 1 &&
          members.every((a, i) =>
            members.slice(i + 1).every((b) => {
              const [one, other] = [this.ranges[a], this.ranges[b]]
              return one && other && areApart(one, other)
            })
          )
      )
      .map((members) => ({
        members,
        isComplete:
          this.assessed(members.map((at) => ({ at, side: "yes" }))) !== null,
      }))
  }

  /** A range and the two levels at its ends, both ways round. */
  private findTriples(): Pick[][] {
    const places = this.contracts.map((_, at) => at)
    const levelAt = (cut: Range["from"]): number[] =>
      places.filter((at) => {
        const range = this.ranges[at]
        return range?.to === null && isSame(range, { from: cut, to: null })
      })
    return places.flatMap((at) => {
      const range = this.ranges[at]
      if (!range?.from || !range.to) return []
      const uppers = levelAt(range.to)
      return levelAt(range.from).flatMap((lower) =>
        uppers.flatMap((upper): Pick[][] => [
          [
            { at: lower, side: "yes" },
            { at, side: "no" },
            { at: upper, side: "no" },
          ],
          [
            { at: lower, side: "no" },
            { at, side: "yes" },
            { at: upper, side: "yes" },
          ],
        ])
      )
    })
  }
}

/**
 * NO on those outcomes that are bid for at more than their fee: of any number of them all but one
 * have to pay. And YES on every one, when one has to come true.
 */
function cheapExclusive(
  { members, isComplete }: Exclusive,
  costOf: CostOf
): Pick[][] {
  const found: Pick[][] = []
  const gains = members.flatMap((at) => {
    const cost = costOf(at, "no")
    return cost === null || cost >= ONE ? [] : [{ at, gain: ONE - cost }]
  })
  if (gains.length > 1 && gains.reduce((sum, { gain }) => sum + gain, 0) > ONE)
    found.push(gains.map(({ at }) => ({ at, side: "no" })))
  if (isComplete) {
    const costs = members.map((at) => costOf(at, "yes"))
    if (
      costs.every((cost) => cost !== null) &&
      costs.reduce((sum, cost) => sum + cost, 0) < ONE
    )
      found.push(members.map((at) => ({ at, side: "yes" })))
  }
  return found
}
