import { describe, expect, it } from "vitest"

import { createCoinPrice } from "../live/coin-price"
import { createRandom } from "../testing/random"
import { fairValue } from "./fair-value"
import { modelOn } from "./nightly"
import type { ModelNight } from "./nightly"
import { pastForecasts } from "./past-forecasts"
import type { PastMarket } from "./past-forecasts"
import { addReading, createWindow, forecastAverage } from "./settlement"
import { createVolatility, returnVariance } from "./volatility"
import type { MinuteClose } from "./volatility"
import {
  BITCOIN_MODEL,
  coinOf,
  modelOf,
  modelProblem,
} from "./volatility-coins"
import type { CoinModel } from "./volatility-coins"

const MINUTE = 60_000
const OPEN = Date.UTC(2026, 9, 14, 15)
const DAY = 1_440

/** A day and more of minutes before the open, and an hour after it. */
function minutes(seed: number, open = OPEN): MinuteClose[] {
  const random = createRandom(seed)
  let close = 50_000
  return Array.from({ length: DAY + 120 }, (_, i) => {
    close *= Math.exp(random.normal() * 6e-4)
    return { ts: open + (i - DAY - 59) * MINUTE, close, moved: 3.6e-7 }
  })
}

const priceAt = (closes: readonly MinuteClose[], ts: number): number =>
  closes.find((one) => one.ts === ts)?.close ?? 0

function marketFrom(
  closes: readonly MinuteClose[],
  changes: Partial<PastMarket> = {}
): PastMarket {
  const openTs = changes.openTs ?? OPEN
  return {
    kind: "updown",
    openTs,
    closeTs: openTs + 15 * MINUTE,
    floorStrike: priceAt(closes, openTs),
    capStrike: null,
    stepMs: MINUTE,
    index: Float64Array.from({ length: 15 }, (_, bar) =>
      priceAt(closes, openTs + (bar + 1) * MINUTE)
    ),
    ...changes,
  }
}

/** The same question put to the pieces the live page uses. Without `model`: Bitcoin's numbers. */
function liveOdds(
  market: PastMarket,
  closes: readonly MinuteClose[],
  bar: number,
  model?: CoinModel
): number {
  const { openTs, closeTs, kind, floorStrike, capStrike } = market
  const ts = openTs + (bar + 1) * MINUTE
  const known = closes.filter((one) => one.ts <= ts)
  const volatility = model
    ? createVolatility(known, model)
    : createVolatility(known)
  const window = addReading(createWindow(closeTs), {
    ts,
    value: priceAt(closes, ts),
    source: "official",
  })
  const forecast = volatility && forecastAverage(window, volatility)
  const contract = { ticker: "", kind, closeTs, floorStrike, capStrike }
  const fair =
    forecast &&
    fairValue({ ...contract, floorInclusive: kind !== "above" }, forecast)
  // 0 means that there are no odds, so even a sure thing is one step away from it.
  return fair
    ? Math.min(9_999, Math.max(1, Math.round(fair.yes * 10_000)))
    : NaN
}

const pastOdds = (
  markets: readonly PastMarket[],
  closes: readonly MinuteClose[]
) => pastForecasts(markets, closes).map(({ odds }) => odds)

describe("pastForecasts", () => {
  it("gives the odds the page would have shown", () => {
    const closes = minutes(1)
    const next = marketFrom(closes, { openTs: OPEN + 15 * MINUTE })
    const level = marketFrom(closes, {
      kind: "above",
      closeTs: OPEN + 60 * MINUTE,
      floorStrike: priceAt(closes, OPEN) + 100,
      index: Float64Array.from({ length: 60 }, (_, bar) =>
        priceAt(closes, OPEN + (bar + 1) * MINUTE)
      ),
    })
    const markets = [marketFrom(closes), next, level]
    const odds = pastOdds(markets, closes)
    markets.forEach((market, i) => {
      const last = market.index.length - 1
      for (const bar of [0, 1, 7, last - 1])
        expect(odds[i]?.[bar]).toBe(liveOdds(market, closes, bar))
      // At the close the result is known, and nobody trades on odds any more.
      expect(odds[i]?.[last]).toBe(0)
    })
  })

  it("never uses anything that happened later", () => {
    const closes = minutes(2)
    const market = marketFrom(closes)
    const [before] = pastOdds([market], closes)
    const now = OPEN + 6 * MINUTE
    const later = closes.map((one) =>
      one.ts > now ? { ...one, close: one.close * 1.1, moved: 1e-3 } : one
    )
    const index = Float64Array.from(market.index, (value, bar) =>
      bar > 5 ? value * 1.1 : value
    )
    const [after] = pastOdds([{ ...market, index }], later)
    expect(after?.slice(0, 6)).toEqual(before?.slice(0, 6))
    expect(after?.slice(6, 14)).not.toEqual(before?.slice(6, 14))
  })

  describe("with a bar every second", () => {
    const closes = minutes(3)
    const strike = 50_000
    /** The odds after each second when the index stands at `price(bar)`. */
    const oddsOf = (
      price: (bar: number) => number,
      changes: Partial<PastMarket> = {}
    ) => {
      const index = Float64Array.from({ length: 900 }, (_, bar) => price(bar))
      const market = marketFrom(closes, {
        stepMs: 1_000,
        floorStrike: strike,
        index,
        ...changes,
      })
      return pastOdds([market], closes)[0] ?? []
    }

    it("counts the seconds of the last minute that are already known", () => {
      // Above the strike for the first half of the last minute, then further below it.
      const odds = oddsOf((bar) => (bar < 870 ? strike + 20 : strike - 30))
      expect(odds[868]).toBeGreaterThan(9_900)
      // Halfway through, one low price does not decide it yet.
      expect(odds[870]).toBeGreaterThan(1)
      // With 59 seconds known, the average ends below the strike whatever the last one does.
      expect(odds[898]).toBe(1)
      expect(oddsOf(() => strike + 20)[898]).toBe(9_999)
    })

    it("knows which contracts pay when Bitcoin ends exactly on the strike", () => {
      expect(oddsOf(() => strike)[898]).toBeGreaterThan(5_000)
      expect(oddsOf(() => strike, { kind: "above" })[898]).toBeLessThan(5_000)
    })
  })

  it("says nothing without a price, a strike or a day of history", () => {
    const closes = minutes(4)
    const market = marketFrom(closes)
    const index = Float64Array.from(market.index, (value, bar) =>
      bar === 3 ? 0 : value
    )
    const [odds] = pastOdds([{ ...market, index }], closes)
    expect(odds?.[3]).toBe(0)
    expect(odds?.[4]).toBeGreaterThan(0)
    expect(pastOdds([{ ...market, floorStrike: 0 }], closes)[0]?.[5]).toBe(0)
    expect(pastOdds([market], closes.slice(100))[0]?.[5]).toBe(0)
  })

  it("knows how lively Bitcoin seemed when each market opened", () => {
    const closes = minutes(6)
    const openTs = OPEN + 15 * MINUTE
    const level = {
      kind: "above",
      openTs,
      closeTs: openTs + 60 * MINUTE,
    } as const
    const [window, hour] = pastForecasts(
      [marketFrom(closes, { openTs }), marketFrom(closes, level)],
      closes
    )
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(closes.filter(({ ts }) => ts <= openTs))
    const move = bitcoin.windowBefore(openTs)
    expect(move).not.toBeNull()
    expect(window?.lastWindowSd).toBeCloseTo(move ?? NaN, 10)
    const volatility = bitcoin.volatility(openTs)
    const expected = (closeTs: number): number =>
      volatility ? Math.sqrt(returnVariance(volatility, openTs, closeTs)) : NaN
    expect(window?.expectedMove).toBeCloseTo(expected(openTs + 15 * MINUTE), 12)
    expect(hour?.expectedMove).toBeCloseTo(expected(openTs + 60 * MINUTE), 12)
    // There is no window before an hourly contract.
    expect(hour?.lastWindowSd).toBeNull()
  })

  it("starts again after a hole in the history", () => {
    const closes = minutes(5)
    const hole = closes.filter(
      ({ ts }) => ts < OPEN - 30 * MINUTE || ts > OPEN - 10 * MINUTE
    )
    const [after] = pastForecasts([marketFrom(closes)], hole)
    expect(after?.odds[5]).toBeGreaterThan(0)
    expect(after?.expectedMove).toBeGreaterThan(0)
    // The price a quarter of an hour before the open fell into the hole.
    expect(after?.lastWindowSd).toBeNull()

    // Up to six minutes after the last price the forecast still counts.
    const opened = (minutesLate: number): number | null | undefined =>
      pastForecasts(
        [marketFrom(closes, { index: new Float64Array(15) })],
        closes.filter(({ ts }) => ts <= OPEN - minutesLate * MINUTE)
      )[0]?.expectedMove
    expect(opened(6)).toBeGreaterThan(0)
    expect(opened(7)).toBeNull()
  })

  it("goes by all decimals of a coin that costs less than a dollar", () => {
    const closes = minutes(5).map((one) => ({
      ...one,
      close: one.close / 65_000,
    }))
    const strike = Math.round(priceAt(closes, OPEN) * 10_000) / 10_000
    // Half a cent below and above it, which is one whole cent apart.
    const [below, above] = [-0.004, 0.004].map((distance) =>
      pastForecasts(
        [
          {
            ...marketFrom(closes, { floorStrike: strike, decimals: 4 }),
            index: [strike + distance],
          },
        ],
        closes
      )
    )
    expect(below?.[0]?.odds[0]).toBeLessThan(2_000)
    expect(above?.[0]?.odds[0]).toBeGreaterThan(8_000)
  })
})

describe("the markets of another coin", () => {
  const closes = minutes(7)
  const nothing = {
    odds: new Uint16Array(15),
    expectedMove: null,
    lastWindowSd: null,
  }

  function numbersOf(coin: string): CoinModel {
    const model = modelOf(coin)
    if (!model) throw new Error(`${coin} has no numbers`)
    return model
  }

  it.each(["ETH", "SOL", "XRP"])("get the odds of %s's own numbers", (coin) => {
    const market = marketFrom(closes, { coin })
    const [said] = pastForecasts([market], closes)
    for (const bar of [0, 1, 7, 13])
      expect(said?.odds[bar]).toBe(
        liveOdds(market, closes, bar, numbersOf(coin))
      )
    // What was expected at the open comes from the same numbers.
    const price = createCoinPrice(numbersOf(coin))
    price.addHistory(closes.filter(({ ts }) => ts <= OPEN))
    const volatility = price.volatility(OPEN)
    expect(said?.expectedMove).toBeCloseTo(
      volatility
        ? Math.sqrt(returnVariance(volatility, OPEN, market.closeTs))
        : NaN,
      12
    )
    expect(said?.lastWindowSd).toBeCloseTo(price.windowBefore(OPEN) ?? NaN, 10)
    // The same prices with Bitcoin's numbers: another forecast.
    const [bitcoins] = pastForecasts([marketFrom(closes)], closes)
    expect(said?.expectedMove).not.toBeCloseTo(bitcoins?.expectedMove ?? NaN, 6)
    expect(Array.from(said?.odds ?? [])).not.toEqual(
      Array.from(bitcoins?.odds ?? [])
    )
  })

  it("are Bitcoin's whether they name Bitcoin or not", () => {
    const named = pastForecasts([marketFrom(closes, { coin: "BTC" })], closes)
    expect(named).toEqual(pastForecasts([marketFrom(closes)], closes))
    expect(named[0]?.odds[7]).toBe(liveOdds(marketFrom(closes), closes, 7))
  })

  it("get no forecast for a coin without numbers, and the reason in words", () => {
    const market = marketFrom(closes, { coin: "NOPE" })
    expect(pastForecasts([market], closes)).toEqual([nothing])
    // Bitcoin's numbers would have made odds here. The caller asks why there are none.
    expect(pastForecasts([marketFrom(closes)], closes)).not.toEqual([nothing])
    expect(modelProblem(coinOf(market))).toBe(
      "The price model has no numbers for NOPE yet, so NOPE gets no odds of our own. Fit them with research/model/export_coins.py."
    )
    expect(modelProblem(coinOf(marketFrom(closes)))).toBeNull()
  })

  it("get no forecast from the prices of another coin", () => {
    // The minutes are those of the first market's coin. They say nothing about the second one.
    const ether = marketFrom(closes, { coin: "ETH" })
    const bitcoin = marketFrom(closes, { openTs: OPEN + 15 * MINUTE })
    const [first, second] = pastForecasts([ether, bitcoin], closes)
    expect(first).toEqual(pastForecasts([ether], closes)[0])
    expect(first?.odds[7]).toBeGreaterThan(0)
    expect(second).toEqual(nothing)
  })
})

describe("odds with the numbers of each night", () => {
  // A window that opens half an hour after midnight, and one from the evening before.
  const midnight = Date.UTC(2026, 9, 14)
  const closes = minutes(6, midnight)
  const evening = marketFrom(closes, { openTs: midnight - 30 * MINUTE })
  const morning = marketFrom(closes, { openTs: midnight + 30 * MINUTE })
  /** A night whose numbers expect livelier times than the fixed ones. */
  const night = (ts: number, more: number): ModelNight => ({
    ts,
    hours: BITCOIN_MODEL.hours.map((hour, i) => hour * (i % 2 ? 1.2 : 0.8)),
    minutes: BITCOIN_MODEL.minutes,
    horizons: BITCOIN_MODEL.horizons.map((horizon) => ({
      ...horizon,
      weights: horizon.weights.map((weight, i) => weight + (i ? 0 : more)),
    })),
  })
  const first = night(midnight - DAY * MINUTE, 0.4)
  const second = night(midnight, 0.9)

  it("judge every moment with the night that held then", () => {
    const [before, after] = pastForecasts([evening, morning], closes, [
      first,
      second,
    ])
    for (const bar of [0, 1, 7, 13]) {
      expect(before?.odds[bar]).toBe(
        liveOdds(evening, closes, bar, modelOn(BITCOIN_MODEL, first))
      )
      expect(after?.odds[bar]).toBe(
        liveOdds(morning, closes, bar, modelOn(BITCOIN_MODEL, second))
      )
    }
    // A night that comes later changes nothing about what was said before it.
    expect(pastForecasts([evening], closes, [first])).toEqual([before])
    // The fixed numbers would have said something else, also about the next move.
    const [fixed] = pastForecasts([morning], closes)
    expect(after?.expectedMove).not.toBeCloseTo(fixed?.expectedMove ?? NaN, 6)
    expect(after?.odds).not.toEqual(fixed?.odds)
  })

  it("are not there before the first night", () => {
    const [before, after] = pastForecasts([evening, morning], closes, [second])
    expect(before).toEqual({
      odds: new Uint16Array(evening.index.length),
      expectedMove: null,
      lastWindowSd: null,
    })
    expect(after?.odds[7]).toBeGreaterThan(0)
    expect(pastForecasts([morning], closes, [])).toEqual([before])
  })
})
