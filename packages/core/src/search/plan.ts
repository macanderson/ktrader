/**
 * What a search tries, as data: the lanes, where each column is cut, and the ways to
 * trade. A plan is declared before its first round and never changes. Another plan has
 * another version, and the days it may use stand in it too.
 *
 * The rules come from it in one fixed order, drawn with its seed: first the base of a
 * lane by itself, then every single condition and every pair, and triples only as a
 * sample. So a round can stop after any rule and the next one goes on behind it, and what
 * is left untried is spread evenly over the lane and not one corner of it.
 *
 * Ways to trade are not multiplied with all of that. Every set of conditions is first
 * bought plainly (`plainly`), and only the best sets of a round are tried in every way.
 */
import { createRandom } from "../math/random"
import { columnOf, offeredRows } from "./columns"
import { hasBit } from "./bits"
import type { Looks } from "./looks"
import { canonicalRule, featureKey, plainly, searchHash } from "./rule"
import type {
  Comparison,
  Condition,
  Feature,
  SearchExit,
  SearchOrder,
  SearchRule,
} from "./rule"
import { variableOf } from "./variables"

/** A column with the places at which it is cut. */
export interface Axis extends Feature {
  /** In the unit of the variable. Left out: at the quantiles of the plan, on the search days. */
  cuts?: readonly number[]
  /** Left out, both. */
  comparisons?: readonly Comparison[]
}

export interface Way {
  order: SearchOrder
  exit: SearchExit
  most: number
}

export interface Lane {
  id: string
  /** What it looks for, in one sentence. */
  words: string
  /** One of each list goes into every rule of the lane. Each of them is some conditions. Empty: no base. */
  base: readonly (readonly (readonly Condition[])[])[]
  axes: readonly Axis[]
  /** How many conditions of the axes are added at most, all of them tried: 1 or 2. */
  depth: 1 | 2
  /** Sets of three conditions of the axes, drawn. */
  triples: number
  ways: readonly Way[]
  /** How many of the best sets of a round are tried in every way. */
  waysFor: number
  /** Rules with conditions alone in one round, at most. */
  perRound: number
}

export interface SearchPlan {
  id: string
  version: number
  seed: number
  /** The dataset: "btc-15m". */
  dataset: string
  /** UTC midnights, `to` excluded, by the close of a market. Rules are chosen on the first and checked once on the second. */
  search: { from: number; to: number }
  check: { from: number; to: number }
  quantiles: readonly number[]
  lanes: readonly Lane[]
  /** What the bots trade today. A new rule is worth a place by what it adds to these. */
  known: readonly { name: string; rule: SearchRule }[]
}

const DAY = 86_400_000

/** What is wrong with a plan, in one sentence. Null when nothing is. */
export function planProblem(
  plan: SearchPlan,
  lockedFrom: number
): string | null {
  const { search, check, quantiles, lanes } = plan
  const spans = [search, check]
  if (spans.some(({ from, to }) => from % DAY !== 0 || to % DAY !== 0))
    return "The days of a plan begin and end at midnight UTC."
  if (spans.some(({ from, to }) => from >= to)) return "A plan needs days."
  if (check.from < search.to)
    return "The days of the check lie behind those of the search."
  if (check.to > lockedFrom)
    return "The days of the check reach into days that are locked."
  if (quantiles.some((one) => !(one > 0 && one < 1)))
    return "A quantile lies between 0 and 1."
  if (new Set(lanes.map(({ id }) => id)).size < lanes.length || !lanes.length)
    return "A plan needs lanes, each with a name of its own."
  for (const { id, axes, triples, perRound } of lanes) {
    if (!(perRound > 0)) return `Lane ${id} tries nothing in a round.`
    if (!(Number.isInteger(triples) && triples >= 0))
      return `Lane ${id} draws a number of triples that is none.`
    for (const axis of axes) variableOf(axis.variable)
  }
  const cutAt = new Map<string, string>()
  for (const axis of lanes.flatMap((lane) => lane.axes)) {
    const [key, cuts] = [featureKey(axis), JSON.stringify(axis.cuts ?? null)]
    if ((cutAt.get(key) ?? cuts) !== cuts)
      return `Two lanes cut ${key} at other places.`
    cutAt.set(key, cuts)
  }
  return null
}

/** Cents are cut where a price can lie, and everything else at three digits. */
const roundCut = (value: number, axis: Axis): number =>
  axis.transform.kind !== "relative" &&
  variableOf(axis.variable).unit === "cents"
    ? Math.round(value) / 100
    : Number(value.toPrecision(3))

/** Where each axis of a lane is cut, by its feature. */
export type Cuts = Record<string, number[]>

/**
 * Where a plan cuts one axis, on the looks of its search days. It is worked out once and
 * then kept with the plan: a day that is added later moves no cut.
 */
export function cutsOn(
  looks: Looks,
  { quantiles }: SearchPlan,
  axis: Axis
): number[] {
  if (axis.cuts) return [...axis.cuts]
  const offered = offeredRows(looks)
  const values = columnOf(looks, axis)
    .filter((value, row) => !Number.isNaN(value) && hasBit(offered, row))
    .sort()
  const at = quantiles.map((one) =>
    roundCut(values[Math.floor(one * (values.length - 1))] ?? NaN, axis)
  )
  return [...new Set(at)].filter((one) => Number.isFinite(one))
}

/** All cuts of a plan. It takes seconds on a year: whoever shares a process goes axis by axis. */
export const cutsOf = (looks: Looks, plan: SearchPlan): Cuts =>
  Object.fromEntries(
    axesOf(plan).map((axis) => [featureKey(axis), cutsOn(looks, plan, axis)])
  )

/** Every axis of a plan once. Two lanes that share one cut it at the same places: the first one says where. */
export const axesOf = ({ lanes }: SearchPlan): Axis[] => {
  const axes = new Map<string, Axis>()
  for (const axis of lanes.flatMap((lane) => lane.axes))
    if (!axes.has(featureKey(axis))) axes.set(featureKey(axis), axis)
  return [...axes.values()]
}

/** A choice of one from each list. */
const product = <T>(lists: readonly (readonly T[])[]): T[][] =>
  lists.reduce<T[][]>(
    (sets, list) => sets.flatMap((set) => list.map((one) => [...set, one])),
    [[]]
  )

function shuffled<T>(list: T[], seed: number): T[] {
  const random = createRandom(seed)
  for (let at = list.length - 1; at > 0; at--) {
    const other = Math.floor(random.uniform() * (at + 1))
    const one = list[at] as T
    list[at] = list[other] as T
    list[other] = one
  }
  return list
}

const conditionsOn = (axis: Axis, cuts: Cuts): Condition[] =>
  (cuts[featureKey(axis)] ?? []).flatMap((threshold) =>
    (axis.comparisons ?? (["at_least", "at_most"] as const)).map(
      (comparison) => ({
        variable: axis.variable,
        lookback: axis.lookback,
        transform: axis.transform,
        comparison,
        threshold,
      })
    )
  )

/** A rule with its name. */
export interface Variant {
  rule: SearchRule
  hash: string
}

export const variantOf = (rule: SearchRule): Variant | null => {
  const one = canonicalRule(rule)
  return one && { rule: one, hash: searchHash(one) }
}

/**
 * Every set of conditions of a lane in its one order, bought plainly. Two conditions on one
 * axis never stand together: a band of a value is made by the base of a lane.
 */
export function variantsOf(
  plan: SearchPlan,
  lane: Lane,
  cuts: Cuts
): Variant[] {
  const bases = product(lane.base).map((sets) => sets.flat())
  const byAxis = lane.axes.map((axis) => conditionsOn(axis, cuts))
  const extras: Condition[][] = byAxis.flat().map((one) => [one])
  if (lane.depth === 2)
    byAxis.forEach((mine, at) => {
      for (const others of byAxis.slice(at + 1))
        for (const one of mine)
          for (const other of others) extras.push([one, other])
    })
  const found = new Map<string, Variant>()
  const add = (when: readonly Condition[]): void => {
    if (when.length === 0) return
    const one = variantOf(plainly(when))
    if (one && !found.has(one.hash)) found.set(one.hash, one)
  }
  for (const base of bases) add(base)
  const pairs = bases.flatMap((_, at) => extras.map((__, extra) => [at, extra]))
  for (const [base = 0, extra = 0] of shuffled(pairs, plan.seed))
    add([...(bases[base] ?? []), ...(extras[extra] ?? [])])

  const random = createRandom(plan.seed + 1)
  const pick = <T>(list: readonly T[]): T | undefined =>
    list[Math.floor(random.uniform() * list.length)]
  const wanted = found.size + lane.triples
  // A lane with few axes runs out of new triples, so the drawing ends by itself.
  for (
    let tries = 0;
    found.size < wanted && tries < 20 * lane.triples;
    tries++
  ) {
    const axes = new Set<Condition[]>()
    while (axes.size < Math.min(3, byAxis.length)) {
      const axis = pick(byAxis)
      if (axis) axes.add(axis)
    }
    const when = [...axes].flatMap((axis) => pick(axis) ?? [])
    if (when.length === 3) add([...(pick(bases) ?? []), ...when])
  }
  return [...found.values()]
}

/** One set of conditions in every other way of its lane. */
export const inEveryWay = ({ rule }: Variant, lane: Lane): Variant[] =>
  lane.ways.flatMap((way) => variantOf({ ...rule, ...way }) ?? [])

/** Every place at which a lane cuts a feature, those of its base too: where the neighbours of a rule are. */
export function placesOf({ base }: Lane, cuts: Cuts): Cuts {
  const places: Cuts = { ...cuts }
  for (const one of base.flat(2)) {
    const key = featureKey(one)
    places[key] = [...new Set([...(places[key] ?? []), one.threshold])]
  }
  return places
}

/**
 * The rules beside one: each cut moved halfway to the next place on its axis, up and down.
 * An edge that is real is there too. Not the whole way: the places of a plan are far apart,
 * and the next one can lie outside of an edge that is there. A condition that is cut at no
 * known place has no neighbours.
 */
export function neighboursOf(
  { when, ...rest }: SearchRule,
  cuts: Cuts
): Variant[] {
  return when.flatMap((one, at) => {
    const places = (cuts[featureKey(one)] ?? []).toSorted((a, b) => a - b)
    const mine = places.indexOf(one.threshold)
    if (mine < 0) return []
    return [places[mine - 1], places[mine + 1]].flatMap((threshold) =>
      threshold === undefined
        ? []
        : (variantOf({
            ...rest,
            when: when.with(at, {
              ...one,
              threshold: (one.threshold + threshold) / 2,
            }),
          }) ?? [])
    )
  })
}
