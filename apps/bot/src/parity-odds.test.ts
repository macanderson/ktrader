/**
 * Our odds in the live engine, which the bot asks, against those that a backtest works
 * out from finished minutes. The other parity tests give both sides the same odds, so
 * they cannot see a difference here. The prices are made up.
 *
 * None of these tests shows that the engine buys what the research bought. The research
 * has odds of its own, in Python. The table that holds the two against each other is in
 * the private repository ktrader-data, under `notes/edge/coin-model`.
 */
import type { MarketBars } from "@ktrader/core"
import { createEngine } from "@ktrader/core/live/engine"
import { createRandom } from "@ktrader/core/math/random"
import { pastForecasts } from "@ktrader/core/pricing/past-forecasts"
import type { MinuteClose } from "@ktrader/core/pricing/volatility"
import { squaredMoves } from "@ktrader/core/readings"
import { expect, it } from "vitest"

import { specOf } from "./testing/replay-feed"
import { DAY, MINUTE, SECOND } from "./testing/replay-markets"

const START = Date.UTC(2026, 10, 2)
const FROM = START - 2 * DAY
const WINDOWS = 48
const WINDOW = 15 * MINUTE

/** Bitcoin by the second. The first second of a minute repeats the last one, so that only the measure of the minutes can differ. */
function madeUpPrices(seed: number): (ts: number) => number {
  const random = createRandom(seed)
  const normal = (): number =>
    Math.sqrt(-2 * Math.log(1 - random.uniform())) *
    Math.cos(2 * Math.PI * random.uniform())
  const prices = [60_000]
  let liveliness = 1
  for (let i = 1; i <= (START - FROM + WINDOWS * WINDOW) / SECOND; i++) {
    const last = prices[i - 1] ?? 0
    if (i % 60 === 1) {
      liveliness = Math.exp(0.8 * Math.log(liveliness) + 0.5 * normal())
      prices.push(last)
    } else prices.push(last * Math.exp(0.000_06 * liveliness * normal()))
  }
  return (ts) => prices[Math.round((ts - FROM) / SECOND)] ?? NaN
}

/** Distance between the two odds at each full minute, in points, smallest first. */
function distances(
  /**
   * What the backtest knows of a finished minute. `moves` is what the app gives it: the
   * moves of 15 seconds, at the end of the minute. `late` is the same a moment later, so
   * that the minute which has just ended is missing. `closes` leaves the moves out.
   */
  told: "moves" | "late" | "closes",
  /** How long after the minute the bot looks. */
  lookMs: number
): number[] {
  const priceAt = madeUpPrices(1)
  const minutes = Array.from(
    { length: (START - FROM + WINDOWS * WINDOW) / MINUTE },
    (_, i): MinuteClose => {
      const ts = FROM + (i + 1) * MINUTE
      const moved = squaredMoves(
        [60, 45, 30, 15, 0].map((ago) => priceAt(ts - ago * SECOND))
      )
      return {
        ts,
        close: priceAt(ts),
        ...(told !== "closes" && { moved }),
      }
    }
  )
  const markets = Array.from({ length: WINDOWS }, (_, w): MarketBars => {
    const openTs = START + w * WINDOW
    const side = new Uint16Array(15).fill(5_000)
    return {
      ticker: `TEST-${w}`,
      kind: "updown",
      openTs,
      closeTs: openTs + WINDOW,
      floorStrike: priceAt(openTs),
      capStrike: null,
      result: "yes",
      stepMs: MINUTE,
      bid: side,
      ask: side,
      low: side,
      high: side,
      odds: new Uint16Array(15),
      bigNet: new Float32Array(15),
      history: new Float64Array(0),
      expectedMove: null,
      lastWindowSd: null,
      index: Float64Array.from(side, (_, b) =>
        priceAt(openTs + (b + 1) * MINUTE)
      ),
    }
  })
  const tested = pastForecasts(
    markets,
    told === "late"
      ? minutes.map((one) => ({ ...one, ts: one.ts + 1 }))
      : minutes
  )
  const engine = createEngine({
    closes: minutes.filter(({ ts }) => ts <= START),
    learned: {},
    events: [],
    settings: { bankroll: 1_000_000_000, risk: "standard" },
  })
  const found: number[] = []
  markets.forEach((market, w) => {
    engine.push({ type: "markets", markets: [specOf(market, "open")] })
    for (let ts = market.openTs; ts < market.closeTs; ts += SECOND) {
      engine.push({
        type: "index",
        tick: { ts, value: priceAt(ts), source: "official" },
      })
      const { ticker } = market
      const quote = { ticker, ts, bid: 4_900, ask: 5_000, bidQty: 100 }
      engine.push({
        type: "quotes",
        quotes: [{ ...quote, askQty: 100, last: null }],
      })
      const bar = Math.floor((ts - market.openTs) / MINUTE) - 1
      const into = ts % MINUTE
      if (bar < 0 || into !== lookMs - (lookMs % SECOND)) continue
      const live = engine.view(ticker, ts + (lookMs % SECOND))?.model
      const past = tested[w]?.odds[bar]
      if (live == null || past == null) throw new Error("There are no odds.")
      found.push(Math.abs(live * 100 - past / 100))
    }
  })
  return found.sort((a, b) => a - b)
}

const middleOf = (sorted: readonly number[]): number =>
  sorted[sorted.length >> 1] ?? NaN

const LONG = 120_000

it(
  "gives the odds of a backtest from the second reading of a minute on",
  () => {
    const found = distances("moves", SECOND + 90)
    expect(found).toHaveLength(WINDOWS * 14)
    expect(found.at(-1)).toBeLessThan(0.3)
  },
  LONG
)

it(
  "lacks the minute that has just ended until its next reading, a second after a turn can begin",
  () => {
    // The engine closes a minute when a reading of the next one arrives. So in the first second the
    // newest minute that it has measured ended a minute before the price it reads.
    expect(middleOf(distances("moves", 90))).toBeCloseTo(0.427, 2)
    // That is the whole difference: a backtest that lacks the minute too says the same.
    expect(distances("late", 90).at(-1)).toBeLessThan(0.3)
  },
  LONG
)

it(
  "differs from a backtest that is given minutes without their moves, which the app never does",
  () => {
    const found = distances("closes", SECOND + 90)
    expect(middleOf(found)).toBeCloseTo(0.996, 2)
  },
  LONG
)
