import { describe, expect, it } from "vitest"
import type { IndexTick } from "../market"
import { settling } from "../pricing/settlement"
import {
  createVolatility,
  HISTORY_MINUTES,
  returnVariance,
} from "../pricing/volatility"
import { squaredMoves } from "../readings"
import { createRandom } from "../testing/random"
import { createBitcoin } from "./bitcoin"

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

function filled(ticks: IndexTick[]) {
  const bitcoin = createBitcoin()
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

  it("switches to the estimate once the official one has been silent for five seconds, and back at once", () => {
    const bitcoin = filled([
      official(0, 100),
      estimate(1, 107),
      estimate(4.9, 108),
      estimate(5.2, 109),
      official(6, 103),
      estimate(6.5, 110),
    ])
    expect(bitcoin.latest(T + 5_100)?.value).toBe(100)
    expect(bitcoin.latest(T + 5_200)?.value).toBe(109)
    expect(bitcoin.latest(T + 6_900)?.value).toBe(103)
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
    const bitcoin = createBitcoin()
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

  it("closes a minute with its last reading, the one on the minute included", () => {
    const bitcoin = createBitcoin()
    bitcoin.addHistory(closes)
    bitcoin.add(official(30, 50_100))
    bitcoin.add(official(60, 50_200))
    expect(bitcoin.volatility(T + MINUTE)?.last.ts).toBe(T)
    bitcoin.add(official(61, 50_999))
    expect(bitcoin.volatility(T + 61_000)).toEqual(
      createVolatility([...closes, { ts: T + MINUTE, close: 50_200 }])
    )
    expect(bitcoin.closeBefore(T + 70_000)).toBe(50_200)
    expect(bitcoin.closeBefore(T + 30_000)).toBe(closes.at(-1)?.close)
    expect(bitcoin.closeBefore(T + 3 * MINUTE)).toBeNull()
  })

  it("measures how lively a minute was by its official readings 15 seconds apart", () => {
    const bitcoin = createBitcoin()
    bitcoin.addHistory(closes)
    // Up 100 and back again: the closes alone would call this a quiet minute.
    const prices = [50_000, 50_100, 50_000, 50_100, 50_000]
    prices.forEach((price, i) => bitcoin.add(official(i * 15, price)))
    bitcoin.add(official(61, 50_000))
    const moved = squaredMoves(prices)
    expect(moved).toBeCloseTo(4 * Math.log(50_100 / 50_000) ** 2, 15)
    expect(bitcoin.volatility(T + 61_000)).toEqual(
      createVolatility([...closes, { ts: T + MINUTE, close: 50_000, moved }])
    )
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
    type Step = (bitcoin: ReturnType<typeof createBitcoin>) => void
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
      const bitcoin = createBitcoin()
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
    readings.slice(58).forEach((tick) => bitcoin.add(tick))
    expect(bitcoin.volatility(T + 61_000)?.last).toEqual({
      ts: T + MINUTE,
      close: 50_060,
      moved: squaredMoves([50_000, 50_015, 50_030, 50_045, 50_060]),
    })
  })

  it("keeps what it measured for longer than the readings themselves", () => {
    const bitcoin = createBitcoin()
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
    const bitcoin = createBitcoin()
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
    const bitcoin = createBitcoin()
    bitcoin.addHistory(closes)
    for (let s = 0; s <= 61; s++)
      if (s < 40 || s > 45) bitcoin.add(official(s, 50_000 + s))
    expect(bitcoin.volatility(T + 61_000)).toEqual(
      createVolatility([...closes, { ts: T + MINUTE, close: 50_060 }])
    )
  })

  it("gives the same answer when the history arrives late", () => {
    const early = createBitcoin()
    early.addHistory(closes)
    const late = createBitcoin()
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
    const bitcoin = createBitcoin()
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
    const bitcoin = createBitcoin()
    bitcoin.addHistory(history(T, 1_000))
    expect(bitcoin.volatility(T)).toBeNull()
    bitcoin.addHistory(closes)
    expect(bitcoin.volatility(T + 6 * MINUTE)).not.toBeNull()
    expect(bitcoin.volatility(T + 6 * MINUTE + 1)).toBeNull()
    bitcoin.addHistory([])
    expect(bitcoin.volatility(T)).not.toBeNull()
  })

  it("starts again after a long gap, once a whole minute has been seen", () => {
    const bitcoin = createBitcoin()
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

  it("draws minutes nobody watched from their last price", () => {
    const bitcoin = createBitcoin()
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
    const bitcoin = createBitcoin()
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
    const bitcoin = createBitcoin()
    // One minute short of a full history: the one that ends at the open is still running.
    bitcoin.addHistory(history(T - MINUTE, HISTORY_MINUTES - 1))
    const close = bitcoin.at(T - MINUTE) ?? 0
    for (let s = -59; s <= 0; s++) bitcoin.add(official(s, close + 50))
    expect(bitcoin.volatility(T + 500)).toBeNull()
    bitcoin.add(official(1, close + 50))
    expect(bitcoin.volatility(T + 1_000)).not.toBeNull()
    expect(bitcoin.windowBefore(T)).not.toBeNull()
  })

  it("stays the same during the window, and is unknown before the open", () => {
    const bitcoin = createBitcoin()
    bitcoin.addHistory(history(T))
    const move = bitcoin.windowBefore(T)
    expect(move).not.toBeNull()
    expect(bitcoin.windowBefore(T + 15 * MINUTE)).toBeNull()
    bitcoin.add(official(30, 60_000))
    bitcoin.add(official(90, 70_000))
    expect(bitcoin.windowBefore(T)).toBe(move)
    expect(createBitcoin().windowBefore(T)).toBeNull()
  })
})
