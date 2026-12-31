import { describe, expect, it } from "vitest"
import { THRESHOLDS } from "../decide"
import type { IndexTick } from "../market"
import { modelOn } from "../pricing/nightly"
import type { ModelNight } from "../pricing/nightly"
import { settling } from "../pricing/settlement"
import {
  createVolatility,
  HISTORY_MINUTES,
  returnVariance,
} from "../pricing/volatility"
import { BITCOIN_MODEL, modelOf } from "../pricing/volatility-coins"
import type { CoinModel } from "../pricing/volatility-coins"
import { squaredMoves } from "../readings"
import { createRandom } from "../testing/random"
import { createCoinPrice } from "./coin-price"
import type { CoinPrice } from "./coin-price"

const SECOND = 1_000
const MINUTE = 60 * SECOND
// A 15-minute window opens here.
const T = Date.UTC(2026, 11, 28, 19, 30)

const official = (seconds: number, value: number): IndexTick => ({
  ts: T + seconds * SECOND,
  value,
  source: "official",
})
const estimate = (seconds: number, value: number): IndexTick => ({
  ...official(seconds, value),
  source: "estimate",
})

/** Closes of made-up minutes, the last one ending at `until`. */
function history(until: number, minutes = 1_500) {
  const random = createRandom(3)
  let close = 50_000
  return Array.from({ length: minutes }, (_, i) => {
    close *= Math.exp(0.0006 * random.normal())
    return { ts: until - (minutes - 1 - i) * MINUTE, close }
  })
}

const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)

function filled(ticks: IndexTick[]) {
  const bitcoin = createCoinPrice()
  for (const tick of ticks) bitcoin.add(tick)
  return bitcoin
}

describe("two sources of the index", () => {
  it("prefers the official one, whichever arrives first", () => {
    const one = filled([official(1, 100), estimate(1.2, 107)])
    const other = filled([estimate(1.2, 107), official(1, 100)])
    for (const bitcoin of [one, other]) {
      expect(bitcoin.latest(T + 2_000)?.value).toBe(100)
      expect(bitcoin.at(T + 2_000)).toBe(100)
    }
  })

  it("switches to the estimate once the official one is more than two seconds old, and back at once", () => {
    const bitcoin = filled([
      official(0, 100),
      estimate(1, 107),
      estimate(1.75, 108),
      estimate(2.25, 109),
      official(3, 103),
      estimate(3.5, 110),
    ])
    expect(bitcoin.latest(T + 2_000)?.value).toBe(100)
    expect(bitcoin.latest(T + 2_001)?.value).toBe(108)
    expect(bitcoin.latest(T + 2_250)?.value).toBe(109)
    expect(bitcoin.latest(T + 3_900)?.value).toBe(103)
  })

  it("always has a reading young enough for odds while one of the two sources goes on", () => {
    // The official index stops after second 10. Our own estimate goes on, half a second after each second.
    const bitcoin = filled([
      ...range(0, 10).map((s) => official(s, 100)),
      ...range(0, 20).map((s) => estimate(s + 0.5, 107)),
    ])
    for (let ms = 0; ms <= 20_000; ms += 100) {
      const reading = bitcoin.latest(T + ms)
      const age = T + ms - (reading?.ts ?? 0)
      expect(age, `${ms} ms`).toBeLessThanOrEqual(THRESHOLDS.maxIndexAgeMs)
      // The official one counts for as long as it is young enough itself, and not a moment longer.
      expect(reading?.source, `${ms} ms`).toBe(
        ms <= 12_000 ? "official" : "estimate"
      )
    }
    // The minute that is running ends with what counted last: the estimate.
    bitcoin.add(official(61, 100))
    expect(bitcoin.closeBefore(T + 61_000)).toBe(107)
  })

  it("stays with an old official reading while our own estimate has nothing newer", () => {
    const bitcoin = filled([estimate(1, 107), official(2, 100)])
    expect(bitcoin.latest(T + 9_000)).toMatchObject({ source: "official" })
    expect(bitcoin.at(T + 9_000)).toBe(100)
  })

  it("does not switch for one late reading", () => {
    // The official reading of second 3 never comes. The one of second 2 is 1.75 seconds old when the next arrives.
    const bitcoin = filled([
      ...[0, 1, 2, 3.75, 5].map((s) => official(s, 100)),
      ...range(0, 5).map((s) => estimate(s + 0.5, 107)),
    ])
    for (let ms = 0; ms <= 5_000; ms += 50)
      expect(bitcoin.latest(T + ms)?.source, `${ms} ms`).toBe("official")
  })

  it("never lets the estimate take a second that the official index has reached", () => {
    // Both are readings of second 11, and the estimate is the newer one.
    const bitcoin = filled([
      official(9, 100),
      official(10.25, 100),
      estimate(10.5, 107),
    ])
    expect(bitcoin.latest(T + 12_500)).toMatchObject({ source: "official" })
    const { readings } = bitcoin.settlement(T + MINUTE, T + 12_500)
    expect(readings.slice(9, 13)).toEqual([100, null, 100, null])
    // The estimate counts from the next second that it reaches.
    bitcoin.add(estimate(11.5, 108))
    expect(bitcoin.latest(T + 12_500)).toMatchObject({ source: "estimate" })
    expect(
      bitcoin.settlement(T + MINUTE, T + 12_500).readings.slice(9, 13)
    ).toEqual([100, null, 100, 108])
  })

  it("adds nothing for repeated and worthless readings", () => {
    const bitcoin = filled([official(1, 100), official(2, 101)])
    expect(bitcoin.add(official(1, 100))).toBe(false)
    expect(bitcoin.add(official(2, 101))).toBe(false)
    expect(bitcoin.add(official(3, 0))).toBe(false)
    expect(bitcoin.add(official(3, Number.NaN))).toBe(false)
    expect(bitcoin.latest(T + 3_000)).toEqual(official(2, 101))
  })
})

describe("looking back", () => {
  it("never answers with a reading from after the moment asked about", () => {
    const bitcoin = filled([official(1, 100), official(1.8, 200)])
    expect(bitcoin.latest(T + 999)).toBeNull()
    expect(bitcoin.latest(T + 1_799)?.value).toBe(100)
    expect(bitcoin.at(T + 1_799)).toBe(100)
    expect(bitcoin.at(T + 1_800)).toBe(200)
    // Nor after a hole, when the next reading came within the same second.
    bitcoin.add(official(30.4, 300))
    expect(bitcoin.at(T + 30_000)).toBeNull()
    expect(bitcoin.at(T + 30_400)).toBe(300)
  })

  it("knows the price of an hour ago, and not one that had gone stale", () => {
    const bitcoin = createCoinPrice()
    for (let s = 1; s <= 3_700; s++)
      if (s < 1_000 || s > 1_030) bitcoin.add(official(s, s))
    expect(bitcoin.at(T + 100_000)).toBe(100)
    expect(bitcoin.at(T + 3_700_000)).toBe(3_700)
    expect(bitcoin.at(T + 1_004_000)).toBe(999)
    expect(bitcoin.at(T + 1_020_000)).toBeNull()
  })
})

describe("the settlement average", () => {
  const close = T + MINUTE

  it("averages the 60 readings, whatever order they came in", () => {
    const ticks = Array.from({ length: 60 }, (_, i) => official(i + 1, i + 1))
    const [first, second, ...rest] = ticks
    if (!first || !second) throw new Error("there are 60")
    const bitcoin = filled([second, first, ...rest, second])
    // 1 + 2 + ... + 60 = 1,830.
    expect(settling(bitcoin.settlement(close, close), null)).toEqual({
      readings: 60,
      average: 30.5,
      needed: null,
    })
  })

  it("fills seconds the official index missed with the estimate, and only those", () => {
    const bitcoin = filled([
      official(1, 100),
      estimate(1, 106),
      official(2, 100),
      estimate(2.5, 106),
      estimate(3.5, 106),
      official(4, 100),
      official(5, 100),
    ])
    // Second 3 comes from the estimate: (4 × 100 + 106) / 5.
    const window = bitcoin.settlement(close, T + 5_000)
    expect(window.readings.slice(1, 6)).toEqual([100, 100, 106, 100, 100])
    expect(settling(window, null)?.average).toBeCloseTo(101.2, 10)
  })

  it("keeps the official readings when the index stops and the estimate takes over", () => {
    const bitcoin = filled([
      official(1, 100),
      official(2, 100),
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((s) => estimate(s, 106)),
    ])
    const { readings, latest } = bitcoin.settlement(close, T + 8_000)
    expect(readings.slice(1, 9)).toEqual([
      100, 100, 106, 106, 106, 106, 106, 106,
    ])
    expect(latest?.source).toBe("estimate")
  })

  it("knows what was known at an earlier moment", () => {
    const bitcoin = filled([official(1, 100), official(2, 200)])
    const then = bitcoin.settlement(close, T + 1_500)
    expect(then.latest?.value).toBe(100)
    expect(settling(then, null)).toMatchObject({ readings: 1, average: 100 })
  })
})

describe("minutes and volatility", () => {
  const closes = history(T)

  it("closes a minute at the reading that stands on it, and the next reading changes nothing", () => {
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(closes)
    bitcoin.add(official(30, 50_100))
    expect(bitcoin.volatility(T + 59_999)?.last.ts).toBe(T)
    bitcoin.add(official(60, 50_200))
    const closed = createVolatility([
      ...closes,
      { ts: T + MINUTE, close: 50_200 },
    ])
    // A rule that decides on the minute has the whole minute in its odds.
    expect(bitcoin.volatility(T + MINUTE)).toEqual(closed)
    bitcoin.add(official(61, 50_999))
    expect(bitcoin.volatility(T + 61_000)).toEqual(closed)
    expect(bitcoin.closeBefore(T + 70_000)).toBe(50_200)
    expect(bitcoin.closeBefore(T + 30_000)).toBe(closes.at(-1)?.close)
    expect(bitcoin.closeBefore(T + 3 * MINUTE)).toBeNull()
  })

  it("closes a minute at the next reading when the one on it never comes", () => {
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(closes)
    for (let s = 0; s <= 59; s++) bitcoin.add(official(s, 50_000 + s))
    expect(bitcoin.volatility(T + MINUTE)?.last.ts).toBe(T)
    bitcoin.add(official(61, 50_999))
    expect(bitcoin.volatility(T + 61_000)?.last).toEqual({
      ts: T + MINUTE,
      close: 50_059,
      moved: squaredMoves([50_000, 50_015, 50_030, 50_045, 50_059]),
    })
  })

  it("does not end the running minute at a late reading that stands on the one before", () => {
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(closes)
    for (let s = 0; s <= 57; s++) bitcoin.add(official(s, 50_000 + s))
    // The official index is late, and the exchanges stand in across the minute.
    bitcoin.add(estimate(60.5, 50_500))
    expect(bitcoin.volatility(T + 60_500)?.last).toEqual({
      ts: T + MINUTE,
      close: 50_057,
    })
    bitcoin.add(official(60, 50_060))
    const now = bitcoin.volatility(T + 60_500)
    expect(now?.last).toEqual({
      ts: T + MINUTE,
      close: 50_060,
      moved: squaredMoves([50_000, 50_015, 50_030, 50_045, 50_060]),
    })
    // The minute that has just begun goes on.
    for (let s = 61; s <= 120; s++) bitcoin.add(official(s, 50_000 + s))
    expect(bitcoin.volatility(T + 2 * MINUTE)?.last).toMatchObject({
      ts: T + 2 * MINUTE,
      close: 50_120,
    })
  })

  it("measures how lively a minute was by its official readings 15 seconds apart", () => {
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(closes)
    // Up 100 and back again: the closes alone would call this a quiet minute.
    const prices = [50_000, 50_100, 50_000, 50_100, 50_000]
    prices.forEach((price, i) => bitcoin.add(official(i * 15, price)))
    const moved = squaredMoves(prices)
    expect(moved).toBeCloseTo(4 * Math.log(50_100 / 50_000) ** 2, 15)
    const measured = createVolatility([
      ...closes,
      { ts: T + MINUTE, close: 50_000, moved },
    ])
    expect(bitcoin.volatility(T + MINUTE)).toEqual(measured)
    bitcoin.add(official(61, 50_000))
    expect(bitcoin.volatility(T + 61_000)).toEqual(measured)
  })

  it("prefers what it measured to a history of the same minutes, whichever comes first", () => {
    // An exchange only knows how a minute ended.
    const newer = [...closes, { ts: T + MINUTE, close: 50_010 }]
    const prices = [50_000, 50_100, 50_000, 50_100, 50_000]
    const readings = [
      ...prices.map((price, i) => official(i * 15, price)),
      official(61, 50_000),
    ]
    const measured = createVolatility([
      ...closes,
      { ts: T + MINUTE, close: 50_000, moved: squaredMoves(prices) },
    ])
    type Step = (bitcoin: ReturnType<typeof createCoinPrice>) => void
    const old: Step = (bitcoin) => bitcoin.addHistory(closes)
    const history: Step = (bitcoin) => bitcoin.addHistory(newer)
    const index: Step = (bitcoin) =>
      readings.forEach((tick) => bitcoin.add(tick))
    // The exchanges can be connected before the server has sent its readings.
    const exchanges: Step = (bitcoin) => bitcoin.add(estimate(61.5, 50_020))
    for (const steps of [
      [old, index, history],
      [index, history],
      [history, index],
      [exchanges, index, history],
      [exchanges, history, index],
      [history, exchanges, index],
    ]) {
      const bitcoin = createCoinPrice()
      steps.forEach((step) => step(bitcoin))
      expect(bitcoin.volatility(T + 62_000)).toEqual(measured)
    }
  })

  it("waits for the last readings of a minute that the history has already", () => {
    const readings = Array.from({ length: 62 }, (_, s) =>
      official(s, 50_000 + s)
    )
    const bitcoin = filled(readings.slice(0, 58))
    bitcoin.addHistory([...closes, { ts: T + MINUTE, close: 50_010 }])
    readings.slice(58, 60).forEach((tick) => bitcoin.add(tick))
    const newest = () => bitcoin.volatility(T + 61_000)?.last
    expect(newest()).toEqual({ ts: T + MINUTE, close: 50_010 })
    const measured = {
      ts: T + MINUTE,
      close: 50_060,
      moved: squaredMoves([50_000, 50_015, 50_030, 50_045, 50_060]),
    }
    for (const tick of readings.slice(60)) {
      bitcoin.add(tick)
      expect(newest()).toEqual(measured)
    }
  })

  it("keeps what it measured for longer than the readings themselves", () => {
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(closes)
    // 25 minutes, and only the readings of the last 20 are kept.
    for (let s = 0; s <= 1_501; s++) bitcoin.add(official(s, 50_000 + (s % 7)))
    const measured = bitcoin.volatility(T + 1_501_000)
    const newer = Array.from({ length: 25 }, (_, i) => ({
      ts: T + (i + 1) * MINUTE,
      close: 50_010,
    }))
    bitcoin.addHistory([...closes, ...newer])
    expect(bitcoin.volatility(T + 1_501_000)).toEqual(measured)
  })

  it("uses what it measured for questions about an earlier moment too", () => {
    const bitcoin = createCoinPrice()
    const [one, two] = [T + MINUTE, T + 2 * MINUTE]
    bitcoin.addHistory([
      ...closes,
      { ts: one, close: 50_010 },
      { ts: two, close: 50_020 },
    ])
    const lastKnown = () => bitcoin.volatility(T + 61_000)?.last
    expect(lastKnown()).toEqual({ ts: one, close: 50_010 })
    for (let s = 0; s <= 61; s++) bitcoin.add(official(s, 50_000 + s))
    expect(lastKnown()).toMatchObject({ ts: one, close: 50_060 })
  })

  it("goes by the closes for a minute with a hole in the official readings", () => {
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(closes)
    for (let s = 0; s <= 61; s++)
      if (s < 40 || s > 45) bitcoin.add(official(s, 50_000 + s))
    expect(bitcoin.volatility(T + 61_000)).toEqual(
      createVolatility([...closes, { ts: T + MINUTE, close: 50_060 }])
    )
  })

  it("gives the same answer when the history arrives late", () => {
    const early = createCoinPrice()
    early.addHistory(closes)
    const late = createCoinPrice()
    for (const tick of [
      official(59, 50_100),
      official(60, 50_050),
      official(61, 50_060),
    ]) {
      early.add(tick)
      late.add(tick)
    }
    const now = T + 61_000
    expect(late.volatility(now)).toBeNull()
    late.addHistory(closes)
    expect(late.volatility(now)).not.toBeNull()
    expect(late.volatility(now)).toEqual(early.volatility(now))
  })

  it("answers for an earlier moment without the minutes that ended later", () => {
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(closes)
    expect(bitcoin.volatility(T - 1)).toEqual(
      createVolatility(closes.slice(0, -1))
    )
    expect(bitcoin.volatility(T - 90_000)).toEqual(
      createVolatility(closes.slice(0, -2))
    )
    // 60 minutes back there are only 1,440 closes left, just enough. One more and there are too few.
    expect(bitcoin.volatility(T - 60 * MINUTE)).not.toBeNull()
    expect(bitcoin.volatility(T - 61 * MINUTE)).toBeNull()
  })

  it("has no answer when the history is too short or too old", () => {
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(history(T, 1_000))
    expect(bitcoin.volatility(T)).toBeNull()
    bitcoin.addHistory(closes)
    expect(bitcoin.volatility(T + 6 * MINUTE)).not.toBeNull()
    expect(bitcoin.volatility(T + 6 * MINUTE + 1)).toBeNull()
    bitcoin.addHistory([])
    expect(bitcoin.volatility(T)).not.toBeNull()
  })

  // A source that fails partway: `loadMinuteHistory` then has Kraken's twelve hours alone.
  it("keeps the minutes that a shorter history does not reach back to", () => {
    const { hours, minutes, horizons } = BITCOIN_MODEL
    const night = { ts: T - 2 * 1_440 * MINUTE, hours, minutes, horizons }
    const [full, short] = [createCoinPrice(), createCoinPrice()]
    for (const price of [full, short]) price.addHistory(closes)
    short.addHistory(closes.slice(-720))
    expect(full.volatility(T, [night])).not.toBeNull()
    expect(short.volatility(T, [night])).toEqual(full.volatility(T, [night]))
    expect(short.windowBefore(T, [night])).toBe(full.windowBefore(T, [night]))
  })

  it("holds no more than two days of minutes for one history after another", () => {
    const bitcoin = createCoinPrice()
    const days = history(T, 3_000)
    bitcoin.addHistory(days.slice(0, 2_000))
    bitcoin.addHistory(days.slice(2_000))
    // 2,880 are held, so the one that ended 2,879 minutes back is the oldest.
    expect(bitcoin.closeBefore(T - 2_879 * MINUTE)).not.toBeNull()
    expect(bitcoin.closeBefore(T - 2_880 * MINUTE)).toBeNull()
  })

  it("starts again after a long gap, once a whole minute has been seen", () => {
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(closes)
    const gap = 20 * 60
    bitcoin.add(official(gap + 10, 50_300))
    expect(bitcoin.volatility(T + (gap + 10) * SECOND)).toBeNull()
    bitcoin.add(official(gap + 59, 50_310))
    bitcoin.add(official(gap + 61, 50_320))
    const after = bitcoin.volatility(T + (gap + 61) * SECOND)
    expect(after?.last).toEqual({ ts: T + 21 * MINUTE, close: 50_310 })
    // The jump across the gap is not a one-minute move.
    expect(after?.moves).toEqual(createVolatility(closes)?.moves)
  })

  it.each([
    ["the official index", official],
    ["our estimates alone", estimate],
  ])(
    "goes on with the minutes after estimates from the future were dropped, by %s",
    (_source, read) => {
      const bitcoin = createCoinPrice()
      bitcoin.addHistory(closes)
      // For a minute and a half our estimates are dated nine minutes ahead.
      for (const s of range(1, 90)) {
        if (read === official) bitcoin.add(official(s, 50_000 + s))
        bitcoin.add(estimate(s + 540, 50_000 + s))
      }
      expect(bitcoin.volatility(T + 10 * MINUTE)?.last.ts).toBe(T + 10 * MINUTE)
      bitcoin.dropEstimates()
      for (const s of range(91, 240)) bitcoin.add(read(s, 50_000 + s))
      const ends = T + 4 * MINUTE
      expect(bitcoin.volatility(ends)?.last).toMatchObject({
        ts: ends,
        close: 50_240,
      })
      expect(bitcoin.closeBefore(ends - 1)).toBe(50_180)
      // None is left from the time that was wrong.
      expect(bitcoin.closeBefore(T + 10 * MINUTE)).toBeNull()
    }
  )

  it("keeps the minutes that ended when dropped estimates were hardly ahead", () => {
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(closes)
    for (const s of range(1, 70)) bitcoin.add(estimate(s, 50_000 + s))
    const before = bitcoin.volatility(T + 70_000)
    bitcoin.dropEstimates()
    bitcoin.add(estimate(68, 50_068))
    expect(bitcoin.volatility(T + 70_000)).toEqual(before)
    expect(before?.last).toMatchObject({ ts: T + MINUTE, close: 50_060 })
  })

  it("draws minutes nobody watched from their last price", () => {
    const bitcoin = createCoinPrice()
    bitcoin.add(official(-30, 49_000))
    bitcoin.addHistory(closes)
    const [before, last] = closes.slice(-2)
    expect(bitcoin.latest(T - MINUTE)).toEqual({
      ts: T - MINUTE,
      value: before?.close,
      source: "estimate",
      venues: 1,
    })
    expect(bitcoin.latest(T - 1)?.value).toBe(49_000)
    expect(bitcoin.latest(T)?.value).toBe(last?.close)
  })
})

describe("the window before", () => {
  it("measures its move against a normal one, as expected at the open", () => {
    const flat = history(T).map(({ ts, close }) => ({
      ts,
      // The minute before the previous window averages 49,900, the one before this window 50,150.
      close:
        ts === T - 16 * MINUTE
          ? 49_800
          : ts === T - 15 * MINUTE
            ? 50_000
            : ts === T - MINUTE
              ? 50_100
              : ts === T
                ? 50_200
                : close,
    }))
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(flat)
    const expected = createVolatility(flat)
    if (!expected) throw new Error("enough history")
    const normal = Math.sqrt(returnVariance(expected, T, T + 15 * MINUTE))
    expect(bitcoin.windowBefore(T)).toBeCloseTo(
      Math.log(50_150 / 49_900) / normal,
      10
    )
  })

  it("knows its move although somebody asked just before the history was long enough", () => {
    const bitcoin = createCoinPrice()
    // One minute short of a full history: the one that ends at the open is still running.
    bitcoin.addHistory(history(T - MINUTE, HISTORY_MINUTES - 1))
    const close = bitcoin.at(T - MINUTE) ?? 0
    for (let s = -59; s < 0; s++) bitcoin.add(official(s, close + 50))
    expect(bitcoin.volatility(T + 500)).toBeNull()
    expect(bitcoin.windowBefore(T)).toBeNull()
    bitcoin.add(official(0, close + 50))
    expect(bitcoin.volatility(T + 500)).not.toBeNull()
    expect(bitcoin.windowBefore(T)).not.toBeNull()
  })

  it("stays the same during the window, and is unknown before the open", () => {
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(history(T))
    const move = bitcoin.windowBefore(T)
    expect(move).not.toBeNull()
    expect(bitcoin.windowBefore(T + 15 * MINUTE)).toBeNull()
    bitcoin.add(official(30, 60_000))
    bitcoin.add(official(90, 70_000))
    expect(bitcoin.windowBefore(T)).toBe(move)
    expect(createCoinPrice().windowBefore(T)).toBeNull()
  })
})

describe("a coin's own numbers", () => {
  const closes = history(T)
  // Up 100 and back again within one minute, and one reading of the next minute.
  const prices = [50_000, 50_100, 50_000, 50_100, 50_000]
  const readings = [
    ...prices.map((price, i) => official(i * 15, price)),
    official(61, 50_000),
  ]
  const minute = { ts: T + MINUTE, close: 50_000, moved: squaredMoves(prices) }

  function numbersOf(coin: string): CoinModel {
    const model = modelOf(coin)
    if (!model) throw new Error(`${coin} has no numbers`)
    return model
  }
  const ether = numbersOf("ETH")

  it("make the forecast, whichever way the minutes arrive", () => {
    const expected = createVolatility([...closes, minute], ether)
    expect(expected).not.toBeNull()
    expect(expected).not.toEqual(createVolatility([...closes, minute]))
    type Step = (price: CoinPrice) => void
    const old: Step = (price) => price.addHistory(closes)
    // An exchange only knows how the minute ended.
    const newer: Step = (price) =>
      price.addHistory([...closes, { ts: T + MINUTE, close: 50_010 }])
    const index: Step = (price) => readings.forEach((tick) => price.add(tick))
    for (const steps of [
      [old, index],
      [index, old],
      [newer, index],
      [index, newer],
      [old, index, newer],
    ]) {
      const price = createCoinPrice(ether)
      steps.forEach((step) => step(price))
      expect(price.volatility(T + 62_000)).toEqual(expected)
    }
  })

  it("make it again after a long gap", () => {
    const price = createCoinPrice(ether)
    price.addHistory(closes)
    const gap = 20 * 60
    price.add(official(gap + 10, 50_300))
    price.add(official(gap + 59, 50_310))
    price.add(official(gap + 61, 50_320))
    const after = createVolatility(
      [...closes, { ts: T + 21 * MINUTE, close: 50_310 }],
      ether
    )
    expect(after).not.toBeNull()
    expect(price.volatility(T + (gap + 61) * SECOND)).toEqual(after)
  })

  it("answer for an earlier moment too", () => {
    const price = createCoinPrice(ether)
    price.addHistory(closes)
    readings.forEach((tick) => price.add(tick))
    expect(price.volatility(T + 30_000)).toEqual(
      createVolatility(closes, ether)
    )
  })

  it("size the move of the window before", () => {
    const [own, bitcoins] = [createCoinPrice(ether), createCoinPrice()]
    for (const price of [own, bitcoins]) price.addHistory(closes)
    const expected = createVolatility(closes, ether)
    if (!expected) throw new Error("enough history")
    const average = (ts: number): number =>
      ((closes.find((one) => one.ts === ts - MINUTE)?.close ?? NaN) +
        (closes.find((one) => one.ts === ts)?.close ?? NaN)) /
      2
    expect(own.windowBefore(T)).toBeCloseTo(
      Math.log(average(T) / average(T - 15 * MINUTE)) /
        Math.sqrt(returnVariance(expected, T, T + 15 * MINUTE)),
      10
    )
    expect(own.windowBefore(T)).not.toBeCloseTo(
      bitcoins.windowBefore(T) ?? NaN,
      6
    )
  })

  it("are Bitcoin's when none are given", () => {
    const [plain, named] = [
      createCoinPrice(),
      createCoinPrice(numbersOf("BTC")),
    ]
    for (const price of [plain, named]) {
      price.addHistory(closes)
      readings.forEach((tick) => price.add(tick))
    }
    expect(plain.volatility(T + 62_000)).toEqual(
      createVolatility([...closes, minute])
    )
    expect(named.volatility(T + 62_000)).toEqual(plain.volatility(T + 62_000))
  })

  it("can be missing: then the price is followed and nothing is forecast", () => {
    const price = createCoinPrice(null)
    price.addHistory(closes)
    readings.forEach((tick) => price.add(tick))
    expect(price.latest(T + 61_000)?.value).toBe(50_000)
    expect(price.at(T + 20_000)).toBe(50_100)
    expect(price.closeBefore(T + 61_000)).toBe(50_000)
    expect(price.closeBefore(T)).toBe(closes.at(-1)?.close)
    const known = price.settlement(T + MINUTE, T + 61_000).readings
    expect([15, 30, 45, 60].map((second) => known[second])).toEqual([
      50_100, 50_000, 50_100, 50_000,
    ])
    expect(price.volatility(T + 62_000)).toBeNull()
    expect(price.volatility(T + 30_000)).toBeNull()
    expect(price.windowBefore(T)).toBeNull()
  })
})

describe("the numbers of each night", () => {
  const midnight = Date.UTC(2026, 11, 28)
  const DAY = 1_440 * MINUTE
  /** A night after which every move is expected to be larger. */
  const nightOf = (ts: number, more: number): ModelNight => ({
    ts,
    hours: BITCOIN_MODEL.hours,
    minutes: BITCOIN_MODEL.minutes.map((minute) => minute * 1.1),
    horizons: BITCOIN_MODEL.horizons.map((horizon) => ({
      ...horizon,
      weights: horizon.weights.map((weight, i) => weight + (i ? 0 : more)),
    })),
  })
  const first = nightOf(midnight - DAY, 0.3)
  const second = nightOf(midnight, 0.6)
  const nights = [first, second]
  const closes = history(T, 3_000)
  const withHistory = (): CoinPrice => {
    const bitcoin = createCoinPrice()
    bitcoin.addHistory(closes)
    return bitcoin
  }
  const expected = (ts: number, night: ModelNight) =>
    createVolatility(
      closes.filter((minute) => minute.ts <= ts),
      modelOn(BITCOIN_MODEL, night)
    )

  it("make the forecast of every moment that they hold for", () => {
    const bitcoin = withHistory()
    expect(bitcoin.volatility(T, nights)).toEqual(expected(T, second))
    // Midnight itself belongs to the day that ends.
    expect(bitcoin.volatility(midnight, nights)).toEqual(
      expected(midnight, first)
    )
    expect(bitcoin.volatility(midnight + MINUTE, nights)).toEqual(
      expected(midnight + MINUTE, second)
    )
    expect(bitcoin.volatility(midnight, [second])).toBeNull()
    expect(bitcoin.volatility(T, [])).toBeNull()
  })

  it("leave the forecast from the coin's own numbers as it was", () => {
    const bitcoin = withHistory()
    const own = bitcoin.volatility(T)
    expect(bitcoin.volatility(T, nights)?.levels).not.toEqual(own?.levels)
    expect(bitcoin.volatility(T)).toBe(own)
    expect(own).toEqual(createVolatility(closes))
  })

  it("count every minute that ends, like the coin's own", () => {
    const bitcoin = withHistory()
    const start = closes.at(-1)?.close ?? 0
    for (const s of range(0, 60)) bitcoin.add(official(s, start + s))
    const now = T + MINUTE
    expect(bitcoin.volatility(now, nights)?.last).toEqual(
      bitcoin.volatility(now)?.last
    )
    expect(bitcoin.volatility(now, nights)?.last.ts).toBe(now)
    // A night that comes in the middle of the day holds from its own midnight on.
    const late = nightOf(midnight, 0.9)
    expect(bitcoin.volatility(now, [first, late])?.levels).not.toEqual(
      bitcoin.volatility(now, nights)?.levels
    )
  })

  it("measure the window before by what they expected at the open", () => {
    const bitcoin = withHistory()
    const own = bitcoin.windowBefore(T) ?? NaN
    const move = bitcoin.windowBefore(T, nights) ?? NaN
    const [fixed, nightly] = [createVolatility(closes), expected(T, second)]
    if (!fixed || !nightly) throw new Error("There is history enough.")
    const usual = (of: typeof fixed) =>
      Math.sqrt(returnVariance(of, T, T + 15 * MINUTE))
    expect(move / own).toBeCloseTo(usual(fixed) / usual(nightly), 10)
    expect(bitcoin.windowBefore(T)).toBe(own)
    expect(bitcoin.windowBefore(T, nights)).toBe(move)
    expect(bitcoin.windowBefore(T, [])).toBeNull()
  })
})
