import { describe, expect, it } from "vitest"
import { market } from "../flow/testing"
import type { IndexTick } from "../market"
import { fairValue } from "./fair-value"
import { addReading, createWindow, forecastAverage } from "./settlement"
import {
  addMinute,
  createVolatility,
  HISTORY_MINUTES,
  modelBehind,
  returnVariance,
  settlementVariance,
} from "./volatility"
import type { MinuteClose, Volatility } from "./volatility"
import {
  BITCOIN,
  BITCOIN_MODEL,
  coinOf,
  MODELLED_COINS,
  modelOf,
  modelProblem,
} from "./volatility-coins"
import type { CoinModel } from "./volatility-coins"
import golden from "./volatility-golden-coins.json"
import bitcoinGolden from "./volatility-golden.json"
import bitcoinFile from "./volatility-params.json"

const MINUTE = 60_000

/** Made-up prices of each coin and what the study's formulas answer for them with that coin's numbers. */
const series = golden.map(
  ({ coin, decimals, start, closes, moved, cases }) => ({
    coin,
    decimals,
    cases,
    closes: closes.map((close, i): MinuteClose => ({
      ts: Date.parse(start) + i * MINUTE,
      close,
      moved: moved[i],
    })),
  })
)

const numbers = (coin: string): CoinModel => {
  const model = modelOf(coin)
  if (!model) throw new Error(`${coin} has no numbers`)
  return model
}
const start = (closes: MinuteClose[], model?: CoinModel): Volatility => {
  const volatility = createVolatility(closes, model)
  if (!volatility) throw new Error("not enough history")
  return volatility
}

describe("the numbers of each coin", () => {
  it("are there for Bitcoin and for every coin that was fitted", () => {
    expect(MODELLED_COINS[0]).toBe(BITCOIN)
    expect(MODELLED_COINS).toEqual(
      expect.arrayContaining(["BTC", "ETH", "SOL", "XRP"])
    )
    expect(new Set(MODELLED_COINS).size).toBe(MODELLED_COINS.length)
    expect(series.map(({ coin }) => coin).sort()).toEqual(
      MODELLED_COINS.filter((coin) => coin !== BITCOIN).sort()
    )
  })

  it.each(MODELLED_COINS)("are complete: %s", (coin) => {
    const model = numbers(coin)
    expect(model.hours).toHaveLength(48)
    expect(model.minutes).toHaveLength(60)
    expect(model.lags).toEqual([2, 5, 15, 30, 120, 480, 1_440])
    expect(model.horizons.map(({ minutes }) => minutes)).toEqual([
      5, 15, 30, 60,
    ])
    for (const { weights } of model.horizons) {
      expect(weights).toHaveLength(1 + model.lags.length)
      weights.forEach((weight) => expect(Number.isFinite(weight)).toBe(true))
    }
    for (const size of [...model.hours, ...model.minutes]) {
      expect(size).toBeGreaterThan(0.3)
      expect(size).toBeLessThan(3)
    }
    expect(model.quietFloor).toBe(0.01)
    expect(model.levelFloor).toBe(0.05)
    // Between a third and three times Bitcoin's 0.18% of the price in 15 minutes.
    expect(model.ordinaryMove).toBeGreaterThan(0.0006)
    expect(model.ordinaryMove).toBeLessThan(0.0054)
    expect(model.twinGap).toBeGreaterThan(0)
    expect(model.estimateError).toBeGreaterThan(0)
    expect(model.estimateError).toBeLessThan(model.ordinaryMove)
  })

  it("leave Bitcoin's as they were", () => {
    expect(modelOf()).toBe(BITCOIN_MODEL)
    expect(modelOf("BTC")).toBe(BITCOIN_MODEL)
    expect(BITCOIN_MODEL).toMatchObject(bitcoinFile)
    expect(BITCOIN_MODEL.ordinaryMove).toBe(0.0018)
    expect(BITCOIN_MODEL.twinGap).toBe(15)
    expect(BITCOIN_MODEL.estimateError).toBe(0.7e-4)
  })

  it("are missing for a coin that was never fitted", () => {
    expect(modelOf("NOPE")).toBeNull()
    expect(modelOf("btc")).toBeNull()
    expect(modelOf("")).toBeNull()
  })

  it("size the three amounts by how lively and how dear the coin is", () => {
    for (const coin of MODELLED_COINS) {
      const { ordinaryMove, estimateError } = numbers(coin)
      // The export program rounds both to three digits.
      expect(estimateError / ordinaryMove).toBeCloseTo(0.7e-4 / 0.0018, 3)
    }
    // Ether costs a fraction of Bitcoin, so strikes have to be far closer in dollars to be the same bet.
    expect(numbers("ETH").twinGap).toBeLessThan(1.5)
    expect(numbers("XRP").twinGap).toBeLessThan(0.01)
  })
})

describe("a coin without numbers", () => {
  it("says so in plain words, with what to do about it", () => {
    expect(modelProblem("NOPE")).toBe(
      "The price model has no numbers for NOPE yet, so NOPE gets no odds of our own. Fit them with research/model/export_coins.py."
    )
  })

  it("is told apart by the exact symbol, as the numbers are", () => {
    for (const coin of ["btc", "", " ETH"])
      expect(modelProblem(coin)).toContain(`no numbers for ${coin} yet`)
  })

  it.each(MODELLED_COINS)("has nothing to say about %s", (coin) => {
    expect(modelOf(coin)).not.toBeNull()
    expect(modelProblem(coin)).toBeNull()
  })

  it("is asked about Bitcoin when no coin is named", () => {
    expect(modelProblem()).toBeNull()
  })
})

describe("the coin of a market", () => {
  const named = <T extends object>(spec: T, coin: string) => ({ ...spec, coin })

  it("is Bitcoin unless the market names another", () => {
    expect(coinOf(market())).toBe("BTC")
    expect(coinOf(named(market(), "ETH"))).toBe("ETH")
  })

  it("is nobody's when the kind is unknown, and never Bitcoin", () => {
    const unknown = { ...market(), kind: "other" } as const
    expect(coinOf(unknown)).toBeNull()
    expect(modelOf(coinOf(unknown))).toBeNull()
    expect(modelProblem(coinOf(unknown))).toBe(
      "ktrader does not know which price decides this contract, so it has no odds for it and buys nothing there."
    )
    // One that names its coin is known by that, whatever is asked about it.
    expect(coinOf(named(unknown, "ETH"))).toBe("ETH")
  })

  it.each(["updown", "above", "range"] as const)(
    "is Bitcoin on every saved market of the kind %s without a coin, as before",
    (kind) => {
      expect(coinOf({ ...market(), kind })).toBe("BTC")
    }
  )
})

describe("the forecast against the study's own code, coin by coin", () => {
  it.each(series)("starting from history: $coin", ({ coin, closes, cases }) => {
    const model = numbers(coin)
    for (const { minute, minutesLeft, variance } of cases) {
      const now = closes[minute]?.ts ?? 0
      const ours = settlementVariance(
        start(closes.slice(0, minute + 1), model),
        now,
        now + minutesLeft * MINUTE
      )
      expect(Math.abs(ours / variance - 1)).toBeLessThan(1e-9)
    }
    expect(cases.length).toBeGreaterThan(30)
  })

  it.each(series)(
    "adding minute after minute: $coin",
    ({ coin, closes, cases }) => {
      const model = numbers(coin)
      let volatility = start(closes.slice(0, HISTORY_MINUTES + 1), model)
      let checked = 0
      for (const [minute, close] of closes.entries()) {
        if (minute > HISTORY_MINUTES) {
          const added = addMinute(volatility, close)
          if (!added) throw new Error("gap too long")
          volatility = added
        }
        expect(volatility.model).toBe(model)
        for (const { minutesLeft, variance } of cases.filter(
          (c) => c.minute === minute
        )) {
          const closeTs = close.ts + minutesLeft * MINUTE
          const ours = settlementVariance(volatility, close.ts, closeTs)
          expect(Math.abs(ours / variance - 1)).toBeLessThan(1e-9)
          checked++
        }
      }
      expect(checked).toBe(cases.length)
    }
  )

  it.each(series)(
    "Bitcoin's numbers give another answer: $coin",
    ({ closes, cases }) => {
      const off = cases.map(({ minute, minutesLeft, variance }) => {
        const now = closes[minute]?.ts ?? 0
        const bitcoins = settlementVariance(
          start(closes.slice(0, minute + 1)),
          now,
          now + minutesLeft * MINUTE
        )
        return Math.abs(bitcoins / variance - 1)
      })
      // Not one answer in ten is within a hundredth of a percent of the coin's own.
      const close = off.filter((error) => error < 1e-4)
      expect(close.length).toBeLessThan(off.length / 10)
    }
  )

  it.each(series)(
    "turns the same variance into the same odds, up to the half step that rounding is worth: $coin",
    ({ coin, decimals, closes, cases }) => {
      const model = numbers(coin)
      for (const { minute, minutesLeft, strike, odds } of cases) {
        const now = closes[minute]
        if (!now) throw new Error("no such minute")
        const closeTs = now.ts + minutesLeft * MINUTE
        const reading: IndexTick = {
          ts: now.ts,
          value: now.close,
          source: "official",
        }
        const forecast = forecastAverage(
          addReading(createWindow(closeTs), reading),
          start(closes.slice(0, minute + 1), model)
        )
        if (!forecast) throw new Error("no forecast")
        const up = market({ closeTs, floorStrike: strike, decimals })
        const ours = fairValue(up, forecast)?.yes ?? NaN
        // Kalshi rounds the result, so "at or above the strike" starts half a step below it.
        const halfStep = 0.5 / 10 ** decimals
        // The bell is nowhere steeper than 0.5 per standard deviation.
        expect(Math.abs(ours - odds[8])).toBeLessThan(
          halfStep / forecast.sd / 2
        )
      }
    }
  )
})

describe("which numbers a forecast carries", () => {
  const closes = (bitcoinGolden[0]?.closes ?? [])
    .slice(0, HISTORY_MINUTES + 1)
    .map((close, i): MinuteClose => ({ ts: i * MINUTE, close }))
  const next = { ts: closes.length * MINUTE, close: 50_100 }
  const ether = numbers("ETH")

  it("leaves Bitcoin's out, however they were asked for", () => {
    const plain = start(closes)
    expect("model" in plain).toBe(false)
    expect(start(closes, BITCOIN_MODEL)).toEqual(plain)
    expect(start(closes, numbers("BTC"))).toEqual(plain)
    expect(modelBehind(plain)).toBe(BITCOIN_MODEL)
    expect(modelBehind({})).toBe(BITCOIN_MODEL)
  })

  it("keeps the coin's own from the start and through every minute", () => {
    const first = start(closes, ether)
    expect(first.model).toBe(ether)
    expect(modelBehind(first)).toBe(ether)
    expect(addMinute(first, next)?.model).toBe(ether)
    expect(first.levels).not.toEqual(start(closes).levels)
  })

  it("makes the same history a different forecast for each coin", () => {
    const to = next.ts + 14 * MINUTE
    const answers = MODELLED_COINS.map((coin) =>
      settlementVariance(start(closes, numbers(coin)), next.ts, to)
    )
    expect(new Set(answers).size).toBe(MODELLED_COINS.length)
    // The same moves are the same order of size for every coin: the numbers differ, not the scale.
    const bitcoin = answers[0] ?? NaN
    for (const answer of answers) {
      expect(answer / bitcoin).toBeGreaterThan(0.5)
      expect(answer / bitcoin).toBeLessThan(2)
    }
  })

  it("follows made-up numbers to the letter", () => {
    // No rhythm, and a memory that only knows the last two minutes: the forecast is their average, 3% up.
    const plain: CoinModel = {
      ...BITCOIN_MODEL,
      hours: Array.from({ length: 48 }, () => 1),
      minutes: Array.from({ length: 60 }, () => 1),
      horizons: [5, 15, 30, 60].map((minutes) => ({
        minutes,
        weights: [Math.log(1.03), 1, 0, 0, 0, 0, 0, 0],
      })),
    }
    const moved = [4e-8, 9e-8]
    const steady = closes.map((close, i) => ({
      ...close,
      moved: moved[i % 2] ?? 0,
    }))
    const volatility = start(steady, plain)
    const perMinute = 1.03 * 6.5e-8
    expect(returnVariance(volatility, next.ts, next.ts + 10 * MINUTE)).toBe(
      10 * volatility.levels[0]!
    )
    volatility.levels.forEach((level) =>
      expect(level / perMinute).toBeCloseTo(1, 12)
    )
    // Ten minutes before the close: nine whole minutes and a third of the last one.
    expect(
      settlementVariance(volatility, next.ts, next.ts + 10 * MINUTE) / perMinute
    ).toBeCloseTo(9 + 1 / 3, 10)
  })
})

describe("the error of our own estimate of the index", () => {
  const CLOSE = Date.UTC(2026, 11, 28, 19, 45)
  const reading = (source: IndexTick["source"]): IndexTick => ({
    ts: CLOSE - 5 * MINUTE,
    value: 200,
    source,
    ...(source === "estimate" && { venues: 2 }),
  })
  const state = (model?: CoinModel): Volatility => ({
    last: { ts: CLOSE - 5 * MINUTE, close: 200 },
    moves: [],
    levels: [2e-7, 2e-7, 2e-7, 2e-7],
    ...(model && { model }),
  })
  const sd = (source: IndexTick["source"], model?: CoinModel): number => {
    const window = addReading(createWindow(CLOSE), reading(source))
    const forecast = forecastAverage(window, state(model))
    if (!forecast) throw new Error("no forecast")
    return forecast.sd
  }

  it.each(MODELLED_COINS)("is the coin's own: %s", (coin) => {
    const model = numbers(coin)
    const added = sd("estimate", model) ** 2 - sd("official", model) ** 2
    expect(added / (200 * model.estimateError) ** 2).toBeCloseTo(1, 9)
  })

  it("is Bitcoin's when the forecast names no coin", () => {
    const added = sd("estimate") ** 2 - sd("official") ** 2
    expect(added / (200 * 0.7e-4) ** 2).toBeCloseTo(1, 9)
  })
})
