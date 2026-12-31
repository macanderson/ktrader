/**
 * Made-up 15-minute contracts for the practice mode of the Backtest page. Bitcoin
 * walks at random, a contract costs what its chance is worth, and odds of ours know a
 * little of the result, so that a rule has something to find. The same every time,
 * and none of it is market data.
 */
import type { MarketBars } from "@ktrader/core"
import { normCdf } from "@ktrader/core/math/normal"
import { createRandom, type Random } from "@ktrader/core/math/random"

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

/** How far our odds lean from the price toward the result they expect. */
const LEAN = 0.08
/** The same for the numbers of each night. ktrader's strategies buy favorites by them, and there is less left to lean. */
const NIGHTLY_LEAN = 0.5

const cents = (price: number): number => Math.round(price / CENT) * CENT

/** One contract. `from` is where Bitcoin stands before its half hour of history. */
function contract(
  random: Random,
  from: number,
  closeTs: number,
  knowing: number
): { market: MarketBars; last: number } {
  const next = random.normal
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
  // Right a little more often than wrong, one time for the whole contract.
  const isRight = random.uniform() < 0.5 + knowing
  const target = isYes === isRight ? 9_900 : 100
  const leaning = (lean: number): Uint16Array =>
    market.bid.map((bid) => {
      const middle = bid + CENT / 2
      return Math.round(middle + lean * (target - middle))
    })
  market.odds.set(leaning(LEAN))
  const { expectedMove, lastWindowSd } = market
  const nightly = { odds: leaning(NIGHTLY_LEAN), expectedMove, lastWindowSd }
  return {
    market: { ...market, nightly, result: isYes ? "yes" : "no" },
    last: index,
  }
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
  /** How much more often than half of the time our odds lean the right way: 0.05 is 55 of 100. */
  knowing: number
  seed?: number
}): MarketBars[][] {
  const random = createRandom(seed)
  let index = 50_000
  return Array.from({ length: days }, (_, day) =>
    Array.from({ length: perDay }, (_, slot) => {
      const closeTs = firstDay + (day + 1) * DAY - (perDay - 1 - slot) * LIFE
      const { market, last } = contract(random, index, closeTs, knowing)
      index = last
      return market
    })
  )
}
