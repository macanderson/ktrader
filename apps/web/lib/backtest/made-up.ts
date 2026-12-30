/**
 * Made-up 15-minute contracts for the practice mode of the Backtest page. Bitcoin
 * walks at random, a contract costs what its chance is worth, and odds of ours know a
 * little of the result, so that a rule has something to find. The same every time,
 * and none of it is market data.
 */
import type { MarketBars } from "@ktrader/core"
import { normCdf, normInv } from "@ktrader/core/math/normal"

export const MINUTE = 60_000
export const DAY = 24 * 60 * MINUTE
/** Minutes in a contract, and one price for each. */
const BARS = 15
const LIFE = BARS * MINUTE
const CENT = 100
/** One standard deviation of a minute, as a share of the price. */
const SD = 0.45 * Math.sqrt(MINUTE / (365 * DAY))
/** Steps inside a minute, so that prices touch more than where the minutes end. */
const STEPS = 12

/** Numbers that look random and are the same for the same seed, as steps of a normal walk. */
function walker(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0
    let x = Math.imul(state ^ (state >>> 15), state | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return normInv((((x ^ (x >>> 14)) >>> 0) + 0.5) / 4_294_967_296)
  }
}

const cents = (price: number): number => Math.round(price / CENT) * CENT

/** One contract. `from` is where Bitcoin stands before its half hour of history. */
function contract(
  next: () => number,
  from: number,
  closeTs: number,
  knowing: number
): { market: MarketBars; last: number } {
  let index = from
  const history = Float64Array.from({ length: 30 }, () => {
    index *= Math.exp(SD * next())
    return index
  })
  const strike = index
  const market: MarketBars = {
    ticker: `PRACTICE-${closeTs / LIFE}`,
    kind: "updown",
    openTs: closeTs - LIFE,
    closeTs,
    floorStrike: strike,
    capStrike: null,
    result: "no",
    stepMs: MINUTE,
    bid: new Uint16Array(BARS),
    ask: new Uint16Array(BARS),
    low: new Uint16Array(BARS),
    high: new Uint16Array(BARS),
    odds: new Uint16Array(BARS),
    bigNet: new Float32Array(BARS),
    index: new Float64Array(BARS),
    history,
    expectedMove: null,
    lastWindowSd: Math.log(strike / from) / (SD * Math.sqrt(30)),
  }
  for (let bar = 0; bar < BARS; bar++) {
    let low = 10_000
    let high = 0
    let middle = 0
    for (let step = 1; step <= STEPS; step++) {
      index *= Math.exp((SD / Math.sqrt(STEPS)) * next())
      const left = BARS - bar - step / STEPS
      const chance =
        left > 0
          ? normCdf(Math.log(index / strike) / (SD * Math.sqrt(left)))
          : Number(index >= strike)
      middle = chance * 10_000
      low = Math.min(low, middle)
      high = Math.max(high, middle)
    }
    const bid = Math.max(0, Math.min(cents(middle - CENT / 2), 9_900))
    market.bid[bar] = bid
    market.ask[bar] = bid >= 9_900 ? 0 : bid + CENT
    market.low[bar] = Math.max(CENT, cents(low))
    market.high[bar] = Math.min(9_900, cents(high))
    market.index[bar] = index
    market.bigNet[bar] = 1_000 * next()
  }
  const isYes = index >= strike
  const target = isYes ? 9_900 : 100
  market.odds.set(
    market.bid.map((bid) => {
      const middle = bid + CENT / 2
      return Math.round(middle + knowing * (target - middle))
    })
  )
  return { market: { ...market, result: isYes ? "yes" : "no" }, last: index }
}

/** The same number of contracts on each UTC day, the last one closing at its last midnight. */
export function madeUpDays({
  firstDay,
  days,
  perDay,
  knowing,
  seed = 7,
}: {
  /** The first UTC day, at midnight. */
  firstDay: number
  days: number
  /** 96 at most. */
  perDay: number
  /** How much of the result our odds know, from 0 to 1. */
  knowing: number
  seed?: number
}): MarketBars[][] {
  const next = walker(seed)
  let index = 50_000
  return Array.from({ length: days }, (_, day) =>
    Array.from({ length: perDay }, (_, slot) => {
      const closeTs = firstDay + (day + 1) * DAY - (perDay - 1 - slot) * LIFE
      const { market, last } = contract(next, index, closeTs, knowing)
      index = last
      return market
    })
  )
}
