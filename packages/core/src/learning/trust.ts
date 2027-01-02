/**
 * How far our own odds can be trusted against Kalshi's price, learned from results.
 *
 * Kalshi's price is hard to beat, so every forecast starts there. ktrader's own odds
 * pull it their way by a share that they have to earn: at 0 they are ignored, at 1
 * they replace the price. Each part of a contract's life has a share of its own, and
 * all of them are worked out anew at midnight UTC from the days before.
 *
 * Of the learners we tried on three months of 15-minute windows this is the simplest
 * one that made money. More inputs and larger models did worse.
 *
 * It is one step of a logistic regression that starts from Kalshi's price, with a
 * ridge penalty that holds every share near 0 until the results speak up.
 */
import type { MarketBars } from "../backtest"
import { impliedOdds } from "../market"
import { PRICE_ONE } from "../units"
import { logit, sigmoid } from "./odds"

const DAY = 86_400_000

/** A contract is looked at after every fifteenth of its life. For a 15-minute window that is once a minute. */
const LOOKS = 15
/** The first and the last look in each part of its life. The very end is left out. */
export const PARTS: readonly (readonly [first: number, last: number])[] = [
  [1, 3],
  [4, 6],
  [7, 9],
  [10, 11],
  [12, 13],
]
/** Days until a day counts half. */
const HALF_LIFE = 40
/** How far from 0 a share is likely to be before there are results: one standard deviation. */
const PRIOR = 0.2
/** Days with results it takes before any share is used. */
const WATCH = 14
/** Closer than 2¢ to nothing or to a dollar, prices are too coarse to learn from. */
const EDGE = 200
/** A larger gap, in log-odds, says more about a mistake than about the market. */
const WIDEST_GAP = 2

/** What results say about one part. */
interface Evidence {
  /** How much the gaps between the odds could tell. */
  weight: number
  /** How strongly the results took the side of our odds. Below 0 they took Kalshi's. */
  pull: number
  /** The pull of every event, squared and added up: how far luck alone could have pulled. */
  luck: number
}

/** Everything that was learned about one series. Plain data that can be saved as JSON. */
export interface Learned {
  /** The first day with results and the newest one. Days since 1970 in UTC. */
  first: number
  day: number
  /** All days before the newest one, faded, and the newest one itself. */
  before: Evidence[]
  today: Evidence[]
}

/** The trust in our odds during one part of a contract's life. */
export interface PartTrust {
  /** How much of the gap between our odds and Kalshi's was real: 0 for nothing, 1 for all of it. Below 0 our odds misled. */
  share: number
  /** One standard error of that. */
  error: number
}

/** One entry for each of `PARTS`. Empty means none in any of them. */
export type Trust = readonly PartTrust[]

/** What was trusted on one day, from midnight UTC on. */
export interface Night {
  ts: number
  trust: Trust
}

const NOTHING: readonly Evidence[] = PARTS.map(() => ({
  weight: 0,
  pull: 0,
  luck: 0,
}))

const dayOf = (ts: number): number => Math.floor(ts / DAY)

/**
 * Learns from finished markets, first to close first. For every new day it first
 * notes what was trusted on that day, so that the past can be replayed as it was.
 */
export function learnFrom(
  known: Learned | null,
  markets: readonly MarketBars[]
): { learned: Learned | null; nights: Night[] } {
  let learned = known
  const nights: Night[] = []
  const events = new Map<number, MarketBars[]>()
  for (const market of markets) {
    const event = events.get(market.closeTs)
    if (event) event.push(market)
    else events.set(market.closeTs, [market])
  }
  for (const [closeTs, event] of [...events].sort(([a], [b]) => a - b)) {
    // Nobody knows a result before the close. At midnight sharp it is still one of the day that ends.
    const day = dayOf(closeTs - 1)
    if (!learned || day > learned.day)
      nights.push({ ts: day * DAY, trust: trustAt(learned, day * DAY) })
    learned = addEvent(learned, event, day)
  }
  return { learned, nights }
}

/**
 * Adds a 15-minute window, or all price levels of one hour. They were settled by
 * one number, so together they count as one result.
 */
function addEvent(
  known: Learned | null,
  event: readonly MarketBars[],
  day: number
): Learned {
  const learned = known
    ? fade(known, day)
    : { first: day, day, before: [...NOTHING], today: [...NOTHING] }
  const news = evidenceOf(event)
  return {
    ...learned,
    today: learned.today.map((part, i) => add(part, news[i])),
  }
}

/**
 * What is `known`, as if the days of `earlier` had been watched as well. Evidence only
 * adds up and fades, so this is the same as learning from all of them in a row. Days
 * that are already in it never count twice.
 */
export function withEarlier(known: Learned, earlier: Learned): Learned {
  if (earlier.day >= known.first) return known
  const old = fade(earlier, known.day).before
  return {
    ...known,
    first: earlier.first,
    before: known.before.map((part, i) => add(part, old[i])),
  }
}

/** What was trusted at `ts`. Nothing before the first of the nights. */
export const trustOn = (nights: readonly Night[], ts: number): Trust =>
  nights.findLast((night) => night.ts <= ts)?.trust ?? []

/** The trust that was earned by the day of `ts`, from the days before it. Ask in order of time. */
export function trustAt(known: Learned | null, ts: number): Trust {
  const day = dayOf(ts)
  const isReady = known !== null && day - known.first >= WATCH
  const least = 1 / PRIOR ** 2
  return (isReady ? fade(known, day).before : NOTHING).map(
    ({ weight, pull, luck }) => ({
      share: pull / (weight + least),
      error: Math.sqrt(luck + least) / (weight + least),
    })
  )
}

/**
 * Whether results had tested our odds by then: there were `WATCH` days of them, and they said
 * something about at least one part. It says nothing about who was right: that is `PartTrust.share`.
 */
export const isTested = (trust: Trust): boolean =>
  trust.some(({ share }) => share !== 0)

/** The same knowledge on a later day. */
function fade(known: Learned, day: number): Learned {
  const days = day - known.day
  if (days <= 0) return known
  const older = 0.5 ** (days / HALF_LIFE)
  // The newest day counts in full on the day after.
  const newest = 0.5 ** ((days - 1) / HALF_LIFE)
  return {
    ...known,
    day,
    before: known.before.map((part, i) =>
      add(times(part, older), times(known.today[i], newest))
    ),
    today: [...NOTHING],
  }
}

const times = (part: Evidence | undefined, factor: number): Evidence => ({
  weight: (part?.weight ?? 0) * factor,
  pull: (part?.pull ?? 0) * factor,
  luck: (part?.luck ?? 0) * factor ** 2,
})

const add = (a: Evidence, b: Evidence | undefined): Evidence => ({
  weight: a.weight + (b?.weight ?? 0),
  pull: a.pull + (b?.pull ?? 0),
  luck: a.luck + (b?.luck ?? 0),
})

function evidenceOf(event: readonly MarketBars[]): Evidence[] {
  return PARTS.map(([first, last]) => {
    let weight = 0
    let pull = 0
    for (let look = first; look <= last; look++) {
      const seen = event.flatMap((one) => lookAt(one, look) ?? [])
      for (const { market, gap, won } of seen) {
        weight += (gap ** 2 * market * (1 - market)) / seen.length
        pull += (gap * (won - market)) / seen.length
      }
    }
    return { weight, pull, luck: pull ** 2 }
  })
}

/**
 * Null when there was no price to learn from, or no odds of our own. Also for a market
 * that was settled between yes and no: neither side was right, so it says nothing about
 * who had the better odds.
 */
function lookAt(
  { bid, ask, odds, result }: MarketBars,
  look: number
): { market: number; gap: number; won: number } | null {
  if (typeof result === "number") return null
  const bar = Math.round((look / LOOKS) * odds.length) - 1
  const best = { bid: bid[bar] || null, ask: ask[bar] || null }
  const market = impliedOdds(best)
  const model = (odds[bar] ?? 0) / PRICE_ONE
  if (market === null || model === 0) return null
  if ((best.bid ?? 0) < EDGE || (best.ask ?? 0) > PRICE_ONE - EDGE) return null
  return { market, gap: gapOf(model, market), won: result === "yes" ? 1 : 0 }
}

const gapOf = (model: number, market: number): number =>
  Math.max(-WIDEST_GAP, Math.min(WIDEST_GAP, logit(model) - logit(market)))

/**
 * The gap between our own odds and Kalshi's at every look that learning reads of a
 * finished market, first look first: in log-odds and cut off as for learning. A look
 * that `lookAt` leaves out is left out here, so a market that was settled between yes
 * and no gives none. The watch reads how far a day's gaps spread (`watch/gap-day.ts`).
 */
export const learningGaps = (market: MarketBars): number[] =>
  PARTS.flatMap(([first, last]) =>
    Array.from({ length: last - first + 1 }, (_, i) =>
      lookAt(market, first + i)
    )
  ).flatMap((seen) => (seen === null ? [] : [seen.gap]))

/** Both odds combined. */
export interface Combined {
  odds: number
  /** The trust that our own odds got in this. */
  share: number
  /** How far off `odds` may be because that trust is not known better: one standard error. */
  error: number
}

/**
 * Kalshi's odds, moved towards ours as far as those are trusted at `ts`. Where nothing
 * was learned they stay as they are.
 */
export function combine(
  trust: Trust,
  { openTs, closeTs }: Pick<MarketBars, "openTs" | "closeTs">,
  ts: number,
  model: number,
  market: number
): Combined {
  const look = Math.round((LOOKS * (ts - openTs)) / (closeTs - openTs))
  const part = PARTS.findIndex(([first, last]) => first <= look && look <= last)
  const least = EDGE / PRICE_ONE
  const isKnown = market >= least && market <= 1 - least
  const { share, error } = (isKnown && trust[part]) || { share: 0, error: 0 }
  const odds = pulled(market, model, share)
  const gap = gapOf(model, market)
  return { odds, share, error: odds * (1 - odds) * Math.abs(gap) * error }
}

/** Kalshi's odds, moved by this share of the gap towards ours. */
export const pulled = (market: number, model: number, share: number): number =>
  // Worked out, a share of 0 would not give Kalshi's price to the last digit.
  share === 0 ? market : sigmoid(logit(market) + share * gapOf(model, market))
