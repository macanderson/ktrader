/** The forecast of a price that is made in trading hours only: a closed night is no hole in it, and its jump is no move of a minute. */
import { describe, expect, it } from "vitest"

import { createCoinPrice } from "../live/coin-price"
import { createRandom } from "../testing/random"
import { CLOSES_AT_NIGHT } from "../testing/trading-hours"
import { isTradingMinute, tradingSince } from "../trading-hours"
import { pastForecasts } from "./past-forecasts"
import { addReading, createWindow, forecastAverage } from "./settlement"
import {
  addMinute,
  createVolatility,
  HISTORY_MINUTES,
  isOutdated,
} from "./volatility"
import type { MinuteClose, Volatility } from "./volatility"
import { BITCOIN_MODEL } from "./volatility-coins"

const MINUTE = 60_000
/** Friday, 4 PM in New York. */
const EVENING = Date.parse("2027-01-08T21:00:00Z")
/** Monday, 9:30 AM. */
const MORNING = Date.parse("2027-01-11T14:30:00Z")
const JUMP = 1.05

/** Every trading minute from some days before the weekend until an hour after it. The price jumps over the weekend. */
function tradingMinutes(): MinuteClose[] {
  const random = createRandom(5)
  const closes: MinuteClose[] = []
  const first = tradingSince(CLOSES_AT_NIGHT, EVENING, 1_600 * MINUTE)
  let close = 5_000
  for (let ts = first + MINUTE; ts <= MORNING + 60 * MINUTE; ts += MINUTE) {
    if (!isTradingMinute(CLOSES_AT_NIGHT, ts)) continue
    if (ts === MORNING + MINUTE) close *= JUMP
    close *= Math.exp(random.normal() * 3e-4)
    closes.push({ ts, close })
  }
  return closes
}
const CLOSES = tradingMinutes()
const until = (ts: number): MinuteClose[] =>
  CLOSES.filter((one) => one.ts <= ts)
const closeAt = (ts: number): number =>
  CLOSES.find((one) => one.ts === ts)?.close ?? NaN
const monday = (minute: number, moved?: number): MinuteClose => {
  const ts = MORNING + minute * MINUTE
  return { ts, close: closeAt(ts), ...(moved !== undefined && { moved }) }
}

const need = (volatility: Volatility | null): Volatility => {
  if (!volatility) throw new Error("There is no forecast.")
  return volatility
}
const friday = need(
  createVolatility(until(EVENING), BITCOIN_MODEL, CLOSES_AT_NIGHT)
)

describe("the forecast over a closed weekend", () => {
  it("goes on where it stopped, and leaves the jump out", () => {
    const next = need(addMinute(friday, monday(1)))
    expect(next.last.ts).toBe(MORNING + MINUTE)
    expect(next.moves).toEqual(friday.moves)
    expect(next.levels).toEqual(friday.levels)
    // The history gives the same, however it comes in.
    expect(
      createVolatility(until(MORNING + MINUTE), BITCOIN_MODEL, CLOSES_AT_NIGHT)
    ).toEqual(next)
  })

  it("leaves the first minute out also when it was measured, and counts from the second one on", () => {
    // The source had its old price until after the open, so the jump is in the measure too.
    const next = need(addMinute(friday, monday(1, Math.log(JUMP) ** 2)))
    expect(next.moves).toEqual(friday.moves)
    expect(next.levels).toEqual(friday.levels)
    const second = need(addMinute(next, monday(2, 9e-8)))
    expect(second.moves).toHaveLength(HISTORY_MINUTES)
    expect(second.moves.slice(0, -1)).toEqual(friday.moves.slice(1))
    expect(second.moves.at(-1)).toBeGreaterThan(0)
  })

  it("would begin again if the price were made around the clock", () => {
    const always = need(createVolatility(until(EVENING)))
    expect(addMinute(always, monday(1))).toBeNull()
    expect(isOutdated(always, MORNING)).toBe(true)
  })

  it("is good until more than a few minutes of trading are missing", () => {
    expect(isOutdated(friday, MORNING - 1)).toBe(false)
    expect(isOutdated(friday, MORNING + 6 * MINUTE)).toBe(false)
    expect(isOutdated(friday, MORNING + 6 * MINUTE + 1)).toBe(true)
    expect(addMinute(friday, monday(6))).not.toBeNull()
    expect(addMinute(friday, monday(7))).toBeNull()
  })

  it("says how far an average may still move, from the first minute on", () => {
    const window = addReading(createWindow(MORNING + 15 * MINUTE), {
      ts: MORNING,
      value: 5_000,
      source: "official",
    })
    expect(forecastAverage(window, friday)?.sd).toBeGreaterThan(0)
  })
})

describe("the live price over a closed weekend", () => {
  const start = (tradingHours?: typeof CLOSES_AT_NIGHT) => {
    const price = createCoinPrice(BITCOIN_MODEL, tradingHours)
    price.addHistory(until(EVENING))
    // The source repeats its last price until the morning.
    for (let ts = EVENING + MINUTE; ts <= MORNING; ts += MINUTE)
      price.add({ ts, value: closeAt(EVENING), source: "official" })
    return price
  }

  it("does not take the repeated price of the nights for a quiet market", () => {
    const price = start(CLOSES_AT_NIGHT)
    expect(price.volatility(MORNING)).toEqual(friday)
    expect(price.at(MORNING)).toBe(closeAt(EVENING))
    // Around the clock, two days without a move leave nothing to forecast from.
    expect(start().volatility(MORNING)).toBeNull()
  })

  it("goes on with the numbers of a night too", () => {
    const { hours, minutes, horizons } = BITCOIN_MODEL
    const night = { ts: Date.parse("2027-01-11T00:00:00Z") }
    const price = start(CLOSES_AT_NIGHT)
    expect(
      price.volatility(MORNING, [{ ...night, hours, minutes, horizons }])
    ).toMatchObject(friday)
  })

  it("adds the minutes of the morning to those of the evening", () => {
    const price = start(CLOSES_AT_NIGHT)
    for (const { ts, close } of CLOSES.filter(({ ts }) => ts > MORNING))
      price.add({ ts, value: close, source: "estimate", venues: 1 })
    const now = MORNING + 60 * MINUTE
    const said = need(price.volatility(now))
    expect(said.last.ts).toBe(now)
    // The first minute has no move, because the step into it is the weekend's.
    expect(said.moves.slice(0, -59)).toEqual(friday.moves.slice(59))
  })

  it("does not take the jump at the open for a move when the source repeats its last price until then", () => {
    const price = createCoinPrice(BITCOIN_MODEL, CLOSES_AT_NIGHT)
    price.addHistory(until(EVENING))
    const evening = closeAt(EVENING)
    const morning = evening * JUMP
    const minutes = 5
    for (
      let ts = MORNING - 2 * MINUTE;
      ts <= MORNING + minutes * MINUTE;
      ts += 1_000
    ) {
      const wave = Math.sin(ts / 9_000) * 1e-4
      // At the opening second it still says what it said in the evening.
      const value = ts <= MORNING ? evening : morning * (1 + wave)
      price.add({ ts, value, source: "official" })
    }
    const said = need(price.volatility(MORNING + minutes * MINUTE))
    expect(said.last.moved).toBeGreaterThan(0)
    const added = minutes - 1
    expect(said.moves.slice(0, -added)).toEqual(friday.moves.slice(added))
    for (const move of said.moves.slice(-added)) expect(move).toBeLessThan(1e-6)
    said.levels.forEach((level, i) =>
      expect(level).toBeLessThan(2 * (friday.levels[i] ?? 0))
    )
  })

  it("adds a history that holds the closed minutes too", () => {
    const flat = Array.from({ length: 600 }, (_, i) => ({
      ts: EVENING + (i + 1) * MINUTE,
      close: closeAt(EVENING),
    }))
    const price = createCoinPrice(BITCOIN_MODEL, CLOSES_AT_NIGHT)
    price.addHistory([...until(EVENING), ...flat])
    expect(price.volatility(MORNING)).toEqual(friday)
  })
})

describe("past markets after a closed weekend", () => {
  const market = {
    kind: "updown",
    openTs: MORNING,
    closeTs: MORNING + 15 * MINUTE,
    floorStrike: closeAt(MORNING + MINUTE),
    capStrike: null,
    stepMs: MINUTE,
    index: Float64Array.from({ length: 15 }, (_, bar) =>
      closeAt(MORNING + (bar + 1) * MINUTE)
    ),
  } as const

  it("have a normal move to be measured against at the open, and none around the clock", () => {
    const [said] = pastForecasts([market], CLOSES, undefined, CLOSES_AT_NIGHT)
    expect(said?.expectedMove).toBeGreaterThan(0)
    expect([...(said?.odds.slice(0, 14) ?? [])].every((one) => one > 0)).toBe(
      true
    )
    const [none] = pastForecasts([market], CLOSES)
    expect(none?.expectedMove).toBeNull()
  })

  it("know no window before the first one of the day, as live, also when the source repeats its price at night", () => {
    const night = Array.from(
      { length: (MORNING - EVENING) / MINUTE },
      (_, i) => ({ ts: EVENING + (i + 1) * MINUTE, close: closeAt(EVENING) })
    )
    const minutes = [
      ...until(EVENING),
      ...night,
      ...CLOSES.filter(({ ts }) => ts > MORNING),
    ]
    const price = createCoinPrice(BITCOIN_MODEL, CLOSES_AT_NIGHT)
    price.addHistory(minutes)
    const later = {
      ...market,
      openTs: MORNING + 30 * MINUTE,
      closeTs: MORNING + 45 * MINUTE,
    }
    const [first, third] = pastForecasts(
      [market, later],
      minutes,
      undefined,
      CLOSES_AT_NIGHT
    )
    expect(first?.expectedMove).toBeGreaterThan(0)
    expect(first?.lastWindowSd).toBeNull()
    expect(price.windowBefore(market.openTs)).toBeNull()
    // The third window has a whole one before it that traded from its first minute on.
    expect(third?.lastWindowSd).not.toBeNull()
    expect(third?.lastWindowSd).toBeCloseTo(
      price.windowBefore(later.openTs) ?? NaN,
      10
    )
  })
})

describe("a price that is made around the clock", () => {
  it("is forecast the same whether that is said or not", () => {
    const closes = Array.from({ length: 1_600 }, (_, i) => ({
      ts: EVENING + i * MINUTE,
      close: 50_000 * (i % 2 === 0 ? 1 : 1.0004),
    }))
    const plain = createVolatility(closes)
    expect(createVolatility(closes, BITCOIN_MODEL, "always")).toEqual(plain)
    expect(plain).not.toHaveProperty("tradingHours")
  })
})
