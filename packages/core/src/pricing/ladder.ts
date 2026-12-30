/**
 * The hourly ladder: dozens of contracts on a single number, the average that
 * Bitcoin settles on at the end of the hour. Because it is one number, their
 * prices have to fit together. That tells us where Kalshi expects the hour to
 * end, and sometimes that quotes contradict each other.
 *
 * ktrader's own odds need nothing from here: price every contract with
 * `fairValue` from the same forecast.
 */
import type { Bucket, Lock } from "../desk"
import { cashChange, tradeFee } from "../fees"
import { impliedOdds, quoteAge } from "../market"
import type { FeeSchedule, MarketSpec, Quote } from "../market"
import { studentInv, studentPdf } from "../math/student"
import { CONTRACT, opposite, PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"
import {
  HOURLY_TAILS,
  oddsFrom,
  payingRange,
  resultsPerDollar,
} from "./fair-value"
import type { Distribution } from "./fair-value"

/** One contract with its best prices. A `ContractView` is one too. */
export interface Rung {
  spec: MarketSpec
  quote: Quote | null
}

/** Odds closer to 0 or 1 than this hardly depend on the middle, and wider quotes than this are guesses. */
const LEAST_ODDS = 0.03
const WIDEST_SPREAD: Price = 500
const FEWEST_RUNGS = 3
/** How far a quote may be from the odds the others imply. At a third of that it already counts half as much. */
const OUTLIER = 0.03

/**
 * Where Kalshi's prices expect the average to land. Null unless at least three
 * quotes agree on an answer.
 *
 * The price of an "above" contract says how many standard deviations the middle
 * lies above its strike. Against the strikes those distances form a straight
 * line, which gives both the middle and the spread. A line needs no particular
 * strike, so missing quotes do not matter, and a wrong one stands out. Ranges are
 * left out: they trade for a few cents, too little next to their own spread.
 */
export function impliedDistribution(
  rungs: readonly Rung[]
): Distribution | null {
  const points = rungs.flatMap(({ spec, quote }) => {
    const pays = payingRange(spec)
    const odds = quote && impliedOdds(quote)
    if (!pays || pays.to < Infinity || odds === null) return []
    const spread = (quote?.ask ?? 0) - (quote?.bid ?? 0)
    if (spread <= 0 || spread > WIDEST_SPREAD) return []
    if (odds < LEAST_ODDS || odds > 1 - LEAST_ODDS) return []
    const z = studentInv(odds, HOURLY_TAILS)
    const strike = pays.from / resultsPerDollar(spec)
    return [{ x: Math.log(strike), z, density: studentPdf(z, HOURLY_TAILS) }]
  })

  /** How far each quote is from a line, in odds. */
  const misses = (middle: number, slope: number): number[] =>
    points.map((p) => (p.z - slope * (p.x - middle)) * p.density)
  const trust = (miss: number): number => 1 / (1 + (miss / (OUTLIER / 3)) ** 2)

  // Start from the two quotes whose line most others agree with. Starting from
  // all of them would let one wrong quote pull the line away for good.
  let middle = Number.NaN
  let slope = Number.NaN
  let agreement = 0
  points.forEach((a, i) => {
    for (const b of points.slice(i + 1)) {
      const steepness = (b.z - a.z) / (b.x - a.x)
      const zero = a.x - a.z / steepness
      const agree = sum(misses(zero, steepness).map(trust))
      // A higher strike has to be less likely.
      if (steepness >= 0 || !(agree > agreement)) continue
      middle = zero
      slope = steepness
      agreement = agree
    }
  })

  // Then draw the line through all of them, each counting by how well it fits.
  for (let round = 0; round < 5; round++) {
    const weights = misses(middle, slope).map(
      (miss, i) => trust(miss) * (points[i]?.density ?? 0) ** 2
    )
    const mean = (values: number[]): number =>
      sum(values.map((v, i) => v * (weights[i] ?? 0))) / sum(weights)
    const x = mean(points.map((p) => p.x))
    const z = mean(points.map((p) => p.z))
    slope =
      mean(points.map((p) => (p.x - x) * (p.z - z))) /
      mean(points.map((p) => (p.x - x) ** 2))
    middle = x - z / slope
  }
  const agreeing = misses(middle, slope).filter(
    (miss) => Math.abs(miss) <= OUTLIER
  )
  if (agreeing.length < FEWEST_RUNGS || !(slope < 0)) return null
  const mean = Math.exp(middle)
  return { mean, sd: -mean / slope }
}

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0)

/**
 * Chances that the average lands between neighbouring strikes, lowest first.
 * The two ends are open. Each range includes its lower edge.
 */
export function ladderBuckets(
  specs: readonly MarketSpec[],
  model: Distribution | null,
  market: Distribution | null
): Bucket[] {
  const strikes = strikesOf(specs).filter(Number.isFinite)
  if (strikes.length === 0) return []
  // All of them settle on one number, so they round it alike.
  const perDollar = resultsPerDollar(specs[0] ?? {})
  const edges = [-Infinity, ...strikes, Infinity]
  return edges.slice(1).map((to, i) => {
    const from = edges[i] ?? -Infinity
    const chance = (ending: Distribution | null): number | null =>
      ending &&
      oddsFrom(from, ending, HOURLY_TAILS, perDollar) -
        oddsFrom(to, ending, HOURLY_TAILS, perDollar)
    const dollars = (result: number): number | null =>
      Number.isFinite(result) ? result / perDollar : null
    return {
      from: dollars(from),
      to: dollars(to),
      model: chance(model),
      market: chance(market),
    }
  })
}

/** Every price at which some contract starts or stops paying, in the steps of `payingRange`, lowest first. */
function strikesOf(specs: readonly MarketSpec[]): number[] {
  const strikes = new Set<number>()
  for (const spec of specs) {
    const pays = payingRange(spec)
    if (pays) strikes.add(pays.from).add(pays.to)
  }
  return [...strikes].sort((a, b) => a - b)
}

/** A quote older than this may be gone. An old quote next to a new one looks like a contradiction and is none. */
const FRESHNESS_MS = 5_000

/**
 * A road from one strike to another. The roads are chosen so that a round trip
 * that costs less than nothing is a set of trades that pays more than it costs.
 */
interface Road {
  from: number
  to: number
  /**
   * What it costs to go this way with `qty` contracts in one order: a whole number, so a
   * set that makes exactly nothing adds up to exactly 0. The balance is rounded once for
   * each order, so a part of a contract costs up to a cent a contract more than a whole one.
   */
  costOf: (qty: Qty) => Micros
  /** `costOf` one contract, in price units. The search goes by it. */
  cost: number
  /** The purchase this road stands for, and how much of it is left. */
  offer?: Offer
}

interface Offer {
  leg: Lock["legs"][number]
  left: Qty
}

const roadOf = (
  from: number,
  to: number,
  costOf: Road["costOf"],
  offer?: Offer
): Road => ({ from, to, costOf, cost: costOf(CONTRACT) / CONTRACT, offer })

/**
 * Sets of quotes that pay more than they cost whatever happens, after fees. The
 * largest total profit comes first, and no contract on offer is counted twice.
 * Each leg is a separate order, so in practice one can fail while others fill.
 *
 * Buying YES says that the chance of landing in its range is at most the price
 * plus the fee, buying NO that it is at least the price less the fee. If no
 * distribution at all can satisfy every quote, some of them lock in a profit.
 */
export function findLocks(rungs: readonly Rung[], now: number): Lock[] {
  const closes = new Set(rungs.map(({ spec }) => spec.closeTs))
  return [...closes]
    .flatMap((closeTs) =>
      locksAmong(
        rungs.filter(({ spec }) => spec.closeTs === closeTs),
        now
      )
    )
    .sort((a, b) => b.profit * b.qty - a.profit * a.qty)
}

function locksAmong(rungs: readonly Rung[], now: number): Lock[] {
  const strikes = [
    -Infinity,
    ...strikesOf(rungs.map(({ spec }) => spec)).filter(Number.isFinite),
    Infinity,
  ]
  // What is true without any quote: a higher strike is never likelier than a lower one ...
  const roads: Road[] = strikes
    .slice(1)
    .map((from, i) => roadOf(from, strikes[i] ?? -Infinity, () => 0))
  // ... and some price is certain to come out. It takes and gives a full dollar to go around that way.
  roads.push(
    roadOf(-Infinity, Infinity, (qty) => PRICE_ONE * qty),
    roadOf(Infinity, -Infinity, (qty) => -PRICE_ONE * qty)
  )
  roads.push(...rungs.flatMap((rung) => offersOf(rung, now)))

  const locks: Lock[] = []
  for (;;) {
    const trip = roundTripBelowZero(
      strikes,
      roads.filter(({ offer }) => !offer || offer.left > 0)
    )
    if (!trip) return locks
    const offers = trip.flatMap(({ offer }) => (offer ? [offer] : []))
    const qty = Math.min(...offers.map(({ left }) => left))
    const made: Micros = -sum(trip.map(({ costOf }) => costOf(qty)))
    // The rounding of so small an order takes all of it. Then the offer that is too small for this one counts as sold.
    if (made <= 0) {
      for (const offer of offers) if (offer.left === qty) offer.left = 0
      continue
    }
    for (const offer of offers) offer.left -= qty
    locks.push({ legs: offers.map(({ leg }) => leg), profit: made / qty, qty })
  }
}

/** What can be bought right now on one contract. */
function offersOf({ spec, quote }: Rung, now: number): Road[] {
  const pays = payingRange(spec)
  if (!pays || !quote || spec.status !== "open") return []
  if (!(Math.abs(quoteAge(quote, now)) <= FRESHNESS_MS)) return []
  const { bid, ask, bidQty, askQty } = quote
  // A bid at or above the ask is a book that is being rebuilt, not a bargain.
  if (bid !== null && ask !== null && bid >= ask) return []

  const { from, to } = pays
  const { ticker, fees } = spec
  const roads: Road[] = []
  if (ask !== null)
    roads.push(
      roadOf(from, to, (qty) => cashToBuy(ask, qty, fees), {
        leg: { ticker, side: "yes", price: ask },
        left: askQty,
      })
    )
  if (bid !== null) {
    const price = opposite(bid)
    // NO pays wherever YES does not: a dollar for certain, less what YES would have paid.
    const costOf = (qty: Qty): Micros =>
      cashToBuy(price, qty, fees) - PRICE_ONE * qty
    roads.push(
      roadOf(to, from, costOf, {
        leg: { ticker, side: "no", price },
        left: bidQty,
      })
    )
  }
  return roads
}

/** What one order that buys at once takes out of the account, fee and rounding included. */
const cashToBuy = (price: Price, qty: Qty, fees: FeeSchedule): Micros =>
  -cashChange(price, qty, tradeFee(price, qty, fees, "taker"), -1)

/** Bellman-Ford: when costs keep falling after as many rounds as there are strikes, they go around in a circle. */
function roundTripBelowZero(
  strikes: readonly number[],
  roads: readonly Road[]
): Road[] | null {
  const cheapest = new Map<number, number>()
  const arrival = new Map<number, Road>()
  let improved: Road | undefined
  for (let round = 0; round < strikes.length; round++) {
    improved = undefined
    for (const road of roads) {
      const cost = (cheapest.get(road.from) ?? 0) + road.cost
      if (cost >= (cheapest.get(road.to) ?? 0)) continue
      cheapest.set(road.to, cost)
      arrival.set(road.to, road)
      improved = road
    }
    if (!improved) return null
  }
  // Going back that many roads ends up inside the circle. Then go around it once.
  let road = improved
  for (let i = 0; road && i < strikes.length; i++) road = arrival.get(road.from)
  const first = road
  const trip: Road[] = []
  while (road) {
    trip.push(road)
    road = arrival.get(road.from)
    if (road === first) return trip
  }
  return null
}
