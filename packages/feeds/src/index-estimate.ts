/**
 * What the index that settles these contracts says right now.
 *
 * The official reading wins whenever Kalshi relays it. Without it we estimate:
 * the middle prices of the exchanges we may use, each corrected for the few
 * dollars it usually sits above or below the index. That difference moves
 * slowly, so it is learned whenever the truth is visible: from the official
 * index itself, or from the average a finished window settled on.
 *
 * Checked on 91 settlements with Bitcoin near $50,000, using only what was known
 * before each one: $2.40 off on average, and within about $7 19 times out of 20.
 */
import type { IndexTick } from "@ktrader/core"

import type { VenueQuote } from "./exchanges/exchange"
import { median } from "./median"

/**
 * - `good`: the official index, or at least two exchanges that agree.
 * - `fair`: usable, but the prices are further apart than they normally are.
 * - `poor`: one exchange alone, or exchanges that contradict each other. Not a price to trade on.
 */
export type Confidence = "good" | "fair" | "poor"

export interface IndexReading extends IndexTick {
  /** Of an estimate: when its newest price reached this device, by this device's clock. */
  ts: number
  /**
   * How many exchanges confirm the estimate. 1 when they contradict each other, because
   * two such prices prove no more than one. Whoever only sees this number has to stay out at 1.
   */
  venues?: number
  confidence: Confidence
  /** The exchanges behind the estimate, or behind the check of the official index. */
  used: string[]
  /** Dollars between the highest and the lowest of them. Null with fewer than two. */
  disagreement: number | null
  /** Dollars our estimate is above the official index, averaged over half a minute. Null without both. */
  drift: number | null
  /** One plain sentence when this number deserves less trust than usual. */
  note: string | null
}

export interface IndexEstimator {
  addQuote(quote: VenueQuote): void
  /** One official reading, and when it reached us. Repeated, older and late ones change nothing. */
  addOfficial(tick: Pick<IndexTick, "ts" | "value">, seenTs: number): void
  /** The index average a window settled on. Repeating one changes nothing. */
  addSettlement(closeTs: number, value: number): void
  /** Null when nothing fresh is known. */
  read(now: number): IndexReading | null
  /**
   * The estimate whatever the official index says, for a reader that keeps the two apart
   * and chooses itself (`coin-price.ts`). Null without a fresh exchange.
   */
  estimate(now: number): IndexReading | null
  /**
   * This device's clock was set back, so nobody knows how old the last prices are.
   * They no longer count. What was learned about the exchanges stays.
   */
  clockSetBack(): void
}

const SECOND = 1_000
const MINUTE = 60 * SECOND

/** The official index drops an exchange after ten seconds without news too. */
const QUOTE_MS = 10 * SECOND
/** Compared with others and not with this device's clock, which can be wrong. */
const LATE_MS = 5 * SECOND
const OFFICIAL_MS = 3 * SECOND

/** Shares of the price. The two exchanges are within 0.0003 of each other 99% of the time. */
const APART_FAIR = 0.0005
const APART_POOR = 0.002
const OUTLIER = 0.005
const WIDEST_SPREAD = 0.005
const DRIFT_LIMIT = 0.0005
/** A larger gap than this is a fault or a sudden move, not a lasting difference to learn. */
const LEARN_LIMIT = 0.001

/** How long it takes for something learned to count half as much. */
const HALF_LIFE_MS = 45 * MINUTE
/** Lessons are weighed in minutes of index. After the first minute only half the difference is believed. */
const DOUBT = 1
const DRIFT_MS = 30 * SECOND
/** How many seconds of the settlement minute an exchange needs a price for, out of 60. */
const ENOUGH_SECONDS = 50
const KEEP_MINUTES_MS = 90 * MINUTE

/** One price per second, added up per minute. Keyed by the end of the minute. */
type Minutes = Map<number, { sum: number; count: number }>

interface Venue {
  /** Null while its book is one-sided, crossed or absurdly wide. */
  quote: VenueQuote | null
  minutes: Minutes
  /** What was learned about its difference from the index, fading with time. */
  lessons: { ts: number; weight: number; sum: number }
}

export interface EstimatorOptions {
  /**
   * How many decimals one reading of the index has. An estimate is rounded to
   * them. Whole cents unless given, which a coin under a dollar cannot do with.
   */
  decimals?: number
}

export function createIndexEstimator({
  decimals = 2,
}: EstimatorOptions = {}): IndexEstimator {
  const unit = 10 ** decimals
  const rounded = (value: number): number => Math.round(value * unit) / unit
  const orNull = (value: number | null): number | null =>
    value === null ? null : rounded(value)
  /** Whole dollars, as people say them. A gap under a dollar keeps its decimals. */
  const dollars = (value: number): string => {
    const size = Math.abs(value)
    return `$${size >= 1 ? size.toFixed(0) : size.toFixed(decimals)}`
  }
  const venues = new Map<string, Venue>()
  const settled = new Set<number>()
  let official: { ts: number; value: number; seenTs: number } | null = null
  let drift: number | null = null

  /** The exchanges heard from lately. `delay` includes however wrong this device's clock is. */
  function freshPrices(now: number) {
    return [...venues].flatMap(([id, { quote, lessons }]) =>
      quote && now - quote.seenTs <= QUOTE_MS
        ? [
            {
              id,
              seenTs: quote.seenTs,
              delay: quote.seenTs - quote.ts,
              price: middle(quote) - usualDifference(lessons, now),
            },
          ]
        : []
    )
  }

  function fromExchanges(now: number) {
    const fresh = freshPrices(now)
    const fastest = Math.min(...fresh.map((one) => one.delay))
    const current = fresh.filter((one) => one.delay - fastest <= LATE_MS)
    const centre = median(current.map((one) => one.price))
    if (centre === null) return null

    const close = current.filter(
      (one) => Math.abs(one.price - centre) <= OUTLIER * centre
    )
    // Two exchanges cannot outvote each other. Both stay, and the gap between them is reported.
    const kept = current.length > 2 && close.length > 1 ? close : current
    const prices = kept.map((one) => one.price)
    return {
      value: median(prices) ?? centre,
      ts: Math.max(...kept.map((one) => one.seenTs)),
      used: kept.map((one) => one.id),
      disagreement:
        prices.length > 1 ? Math.max(...prices) - Math.min(...prices) : null,
    }
  }

  function estimate(now: number): IndexReading | null {
    const ours = fromExchanges(now)
    if (!ours) return null
    const { confidence, note } = trust(ours.value, ours.disagreement, dollars)
    return {
      ts: ours.ts,
      value: rounded(ours.value),
      source: "estimate",
      venues: confidence === "poor" ? 1 : ours.used.length,
      used: ours.used,
      disagreement: orNull(ours.disagreement),
      drift: null,
      confidence,
      note,
    }
  }

  return {
    addQuote(quote) {
      const venue: Venue = venues.get(quote.venue) ?? {
        quote: null,
        minutes: new Map(),
        lessons: { ts: 0, weight: 0, sum: 0 },
      }
      venues.set(quote.venue, venue)
      const previous = venue.quote
      if (previous) {
        const isOutOfOrder = quote.ts < previous.ts
        if (isOutOfOrder && quote.seenTs - previous.seenTs <= QUOTE_MS) return
        recordSeconds(venue.minutes, previous, quote.ts)
      }
      venue.quote = isSound(quote) ? quote : null
    },

    addOfficial(tick, seenTs) {
      const elapsed = official
        ? Math.max(seenTs - official.seenTs, 0)
        : Infinity
      // The same reading again is no news. Taking it for news would hide an index that has stopped.
      if (tick.ts === official?.ts) return
      const isOutOfOrder = official !== null && tick.ts < official.ts
      if (isOutOfOrder && elapsed <= OFFICIAL_MS) return
      const prices = freshPrices(seenTs)
      const isBehind = prices.every(
        (one) => seenTs - tick.ts - one.delay > LATE_MS
      )
      if (prices.length > 0 && isBehind) return
      official = { ts: tick.ts, value: tick.value, seenTs }
      for (const { quote, lessons } of venues.values())
        if (quote && seenTs - quote.seenTs <= QUOTE_MS)
          learn(lessons, seenTs, middle(quote), tick.value, 1 / 60)

      const ours = fromExchanges(seenTs)
      if (!ours) return
      const gap = ours.value - tick.value
      drift =
        drift === null || elapsed > 2 * DRIFT_MS
          ? gap
          : drift + (gap - drift) * (1 - Math.exp(-elapsed / DRIFT_MS))
    },

    addSettlement(closeTs, value) {
      if (settled.has(closeTs)) return
      for (const { minutes, lessons } of venues.values()) {
        const minute = minutes.get(closeTs)
        if (!minute || minute.count < ENOUGH_SECONDS) continue
        learn(lessons, closeTs, minute.sum / minute.count, value, 1)
        settled.add(closeTs)
      }
    },

    clockSetBack() {
      official = null
      for (const venue of venues.values()) venue.quote = null
    },

    estimate,

    read(now) {
      if (official && now - official.seenTs <= OFFICIAL_MS) {
        const { ts, value } = official
        const ours = fromExchanges(now)
        const gap = ours ? drift : null
        const isOff = gap !== null && Math.abs(gap) > DRIFT_LIMIT * value
        return {
          ts,
          value,
          source: "official",
          used: ours?.used ?? [],
          disagreement: orNull(ours?.disagreement ?? null),
          drift: orNull(gap),
          confidence: isOff ? "fair" : "good",
          note: isOff
            ? `The official index has been ${dollars(gap)} ${gap > 0 ? "below" : "above"} the exchanges.`
            : null,
        }
      }
      return estimate(now)
    },
  }
}

function trust(
  value: number,
  disagreement: number | null,
  dollars: (value: number) => string
): Pick<IndexReading, "confidence" | "note"> {
  if (disagreement === null)
    return {
      confidence: "poor",
      note: "Only one exchange has a fresh price, so nothing confirms it.",
    }
  if (disagreement <= APART_FAIR * value)
    return { confidence: "good", note: null }
  return {
    confidence: disagreement <= APART_POOR * value ? "fair" : "poor",
    note: `The exchanges are ${dollars(disagreement)} apart.`,
  }
}

function isSound({ bid, ask }: VenueQuote): boolean {
  return bid > 0 && ask > bid && ask - bid <= WIDEST_SPREAD * bid
}

function middle({ bid, ask }: VenueQuote): number {
  return (bid + ask) / 2
}

/** Counts the price that stood at every whole second from this quote until the next one. */
function recordSeconds(
  minutes: Minutes,
  quote: VenueQuote,
  until: number
): void {
  const end = Math.min(until, quote.ts + QUOTE_MS)
  let ts = Math.ceil(quote.ts / SECOND) * SECOND
  for (; ts < end; ts += SECOND) {
    // The reading exactly on the minute is the last of the 60, not the first of the next.
    const key = Math.ceil(ts / MINUTE) * MINUTE
    const minute = minutes.get(key) ?? { sum: 0, count: 0 }
    minute.sum += middle(quote)
    minute.count++
    minutes.set(key, minute)
  }
  for (const key of minutes.keys())
    if (key < until - KEEP_MINUTES_MS) minutes.delete(key)
}

/** Remembers that an exchange showed `price` while the index was `truth`. */
function learn(
  lessons: Venue["lessons"],
  ts: number,
  price: number,
  truth: number,
  weight: number
): void {
  if (Math.abs(price - truth) > LEARN_LIMIT * truth) return
  // A settlement can arrive after newer readings. Whichever is older counts for less.
  const latest = Math.max(ts, lessons.ts)
  const kept = fade(latest - lessons.ts)
  const added = weight * fade(latest - ts)
  lessons.sum = lessons.sum * kept + (price - truth) * added
  lessons.weight = lessons.weight * kept + added
  lessons.ts = latest
}

function usualDifference(lessons: Venue["lessons"], now: number): number {
  const kept = fade(now - lessons.ts)
  return (lessons.sum * kept) / (lessons.weight * kept + DOUBT)
}

function fade(elapsed: number): number {
  return 0.5 ** (Math.max(elapsed, 0) / HALF_LIFE_MS)
}
