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
import type { ModelNight } from "@ktrader/core/pricing/nightly"
import { pastForecasts } from "@ktrader/core/pricing/past-forecasts"
import type { MinuteClose } from "@ktrader/core/pricing/volatility"
import { BITCOIN_MODEL, modelOf } from "@ktrader/core/pricing/volatility-coins"
import { squaredMoves } from "@ktrader/core/readings"
import { upDownOf } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { seriesOf, specOf } from "./testing/replay-feed"
import { DAY, MINUTE, SECOND } from "./testing/replay-markets"

const MIDNIGHT = Date.UTC(2026, 10, 2)
/** The minutes that are known before the first window opens. */
const BEFORE = 2 * DAY
const WINDOWS = 48
const WINDOW = 15 * MINUTE

/** Made-up numbers of a night. `more` makes the price livelier in the whole forecast, and one hour in two livelier still. */
const nightOf = (
  ts: number,
  more: number,
  model = BITCOIN_MODEL
): ModelNight => ({
  ts,
  hours: model.hours.map((hour, i) => hour * (i % 2 ? 1 + more : 1)),
  minutes: model.minutes,
  horizons: model.horizons.map((horizon) => ({
    ...horizon,
    weights: horizon.weights.map((weight, i) => weight + (i ? 0 : more)),
  })),
})
/** Two nights in a row, with numbers far enough apart to tell which one gave the odds. */
const NIGHTS = [nightOf(MIDNIGHT - DAY, 0.6), nightOf(MIDNIGHT, -0.4)]

/** What the odds of another coin need: its series, its price and the decimals of its row. */
function dogecoin() {
  const of = upDownOf("KXDOGE15M")
  const model = modelOf("DOGE")
  if (!of || !model) throw new Error("Dogecoin has no row or no numbers.")
  return { series: of.series, coin: of.coin, model, start: 0.0612349 }
}
type Other = ReturnType<typeof dogecoin>

/** A coin by the second, `length` milliseconds long. The first second of a minute repeats the last one, so that only the measure of the minutes can differ. */
function madeUpPrices(
  seed: number,
  from: number,
  length: number,
  start = 60_000
): (ts: number) => number {
  const random = createRandom(seed)
  const normal = (): number =>
    Math.sqrt(-2 * Math.log(1 - random.uniform())) *
    Math.cos(2 * Math.PI * random.uniform())
  const prices = [start]
  let liveliness = 1
  for (let i = 1; i <= length / SECOND; i++) {
    const last = prices[i - 1] ?? 0
    if (i % 60 === 1) {
      liveliness = Math.exp(0.8 * Math.log(liveliness) + 0.5 * normal())
      prices.push(last)
    } else prices.push(last * Math.exp(0.000_06 * liveliness * normal()))
  }
  return (ts) => prices[Math.round((ts - from) / SECOND)] ?? NaN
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
  lookMs: number,
  {
    opens = MIDNIGHT,
    tested: testedOn,
    live: liveOn = testedOn,
    other,
  }: {
    /** When the first window opens. */
    opens?: number
    /** The nights that the backtest goes by, and those that the bot does. Left out, both go by the fixed numbers. */
    tested?: readonly ModelNight[]
    live?: readonly ModelNight[]
    /** Left out, it is Bitcoin. */
    other?: Other
  } = {}
): number[] {
  const from = opens - BEFORE
  const length = BEFORE + WINDOWS * WINDOW
  const exact = madeUpPrices(1, from, length, other?.start)
  // Kalshi's readings have the decimals of the coin's row.
  const priceAt = (ts: number): number =>
    other ? Number(exact(ts).toFixed(other.coin.indexDecimals)) : exact(ts)
  const minutes = Array.from(
    { length: length / MINUTE },
    (_, i): MinuteClose => {
      const ts = from + (i + 1) * MINUTE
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
    const openTs = opens + w * WINDOW
    const side = new Uint16Array(15).fill(5_000)
    return {
      ticker: `${other?.series ?? "TEST"}-${w}`,
      ...(other && { coin: other.coin.id, decimals: other.coin.decimals }),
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
      : minutes,
    testedOn
  )
  // How far the odds are trusted plays no part here. The engine only goes by a night when it knows that.
  const unknown = { first: 0, day: 0, before: [], today: [] }
  const engine = createEngine({
    ...(other && { coin: other.coin.id }),
    closes: minutes.filter(({ ts }) => ts <= opens),
    learned: {},
    events: [],
    settings: { bankroll: 1_000_000_000, risk: "standard" },
    ...(liveOn && {
      nightly: {
        nights: { [other?.coin.id ?? "BTC"]: liveOn },
        learned: Object.fromEntries(
          markets.map((market) => [seriesOf(market), unknown])
        ),
      },
    }),
  })
  const found: number[] = []
  markets.forEach((market, w) => {
    engine.push({ type: "markets", markets: [specOf(market, "open")] })
    for (let ts = market.openTs; ts < market.closeTs; ts += SECOND) {
      engine.push({
        type: "index",
        tick: { ts, value: priceAt(ts), source: "official" },
        ...(other && { coin: other.coin.id }),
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
      const at = ts + (lookMs % SECOND)
      const live = engine.view(ticker, at, liveOn && "nightly")?.model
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

it.each([
  ["at the reading that ends a minute, when a turn begins", 90],
  ["a second later", SECOND + 90],
])(
  "gives the odds of a backtest %s",
  (_when, lookMs) => {
    const found = distances("moves", lookMs)
    expect(found).toHaveLength(WINDOWS * 14)
    expect(found.at(-1)).toBeLessThan(0.3)
  },
  LONG
)

describe("with the numbers of each night, from the evening to the morning", () => {
  const opens = MIDNIGHT - (WINDOWS / 2) * WINDOW

  it(
    "gives the odds of a backtest on both sides of midnight",
    () => {
      const found = distances("moves", 90, { opens, tested: NIGHTS })
      expect(found).toHaveLength(WINDOWS * 14)
      expect(found.at(-1)).toBeLessThan(0.3)
    },
    LONG
  )

  it(
    "gives Dogecoin the odds of a backtest, with its own numbers and decimals",
    () => {
      const other = dogecoin()
      const tested = [
        nightOf(MIDNIGHT - DAY, 0.6, other.model),
        nightOf(MIDNIGHT, -0.4, other.model),
      ]
      const found = distances("moves", 90, { opens, tested, other })
      expect(found).toHaveLength(WINDOWS * 14)
      expect(found.at(-1)).toBeLessThan(0.3)
    },
    LONG
  )

  it(
    "goes on with the night before until the new one is there, where a backtest has it at once",
    () => {
      const known = { opens, tested: NIGHTS, live: NIGHTS.slice(0, 1) }
      const found = distances("moves", 90, known)
      // Half of the windows open before midnight. There the two are the same.
      expect(found[(WINDOWS / 2) * 14 - 1]).toBeLessThan(0.3)
      expect(found.at(-1)).toBeGreaterThan(5)
    },
    LONG
  )
})

it(
  "would differ from a backtest that lacks the minute which has just ended",
  () => {
    // The bot decided without that minute once. The engine closed a minute only when a reading of the
    // next one arrived, a second after a turn begins.
    expect(middleOf(distances("late", 90))).toBeCloseTo(0.427, 2)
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
