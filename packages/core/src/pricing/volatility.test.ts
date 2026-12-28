import { describe, expect, it } from "vitest"
import golden from "./volatility-golden.json"
import {
  addMinute,
  createVolatility,
  HISTORY_MINUTES,
  LONGEST_GAP,
  returnVariance,
  settlementVariance,
} from "./volatility"
import type { MinuteClose, Volatility } from "./volatility"

const MINUTE = 60_000

const series = golden.map(({ name, start, closes, moved, cases }) => ({
  name,
  cases,
  closes: closes.map((close, i): MinuteClose => ({
    ts: Date.parse(start) + i * MINUTE,
    close,
    moved: moved[i],
  })),
}))
const busy = series[0]?.closes ?? []

const start = (closes: MinuteClose[]): Volatility => {
  const volatility = createVolatility(closes)
  if (!volatility) throw new Error("not enough history")
  return volatility
}
const add = (volatility: Volatility, next: MinuteClose): Volatility => {
  const added = addMinute(volatility, next)
  if (!added) throw new Error("gap too long")
  return added
}
const day = busy.slice(0, HISTORY_MINUTES + 1)
const T = day.at(-1)?.ts ?? 0

describe("the forecast against the study's own code", () => {
  it.each(series)("starting from history: $name", ({ closes, cases }) => {
    for (const { minute, minutesLeft, variance } of cases) {
      const now = closes[minute]?.ts ?? 0
      const ours = settlementVariance(
        start(closes.slice(0, minute + 1)),
        now,
        now + minutesLeft * MINUTE
      )
      expect(Math.abs(ours / variance - 1)).toBeLessThan(1e-9)
    }
  })

  it.each(series)("adding minute after minute: $name", ({ closes, cases }) => {
    let volatility = start(closes.slice(0, HISTORY_MINUTES + 1))
    let checked = 0
    for (const [minute, close] of closes.entries()) {
      if (minute > HISTORY_MINUTES) volatility = add(volatility, close)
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
  })
})

describe("history", () => {
  it("needs 1,440 closes", () => {
    expect(createVolatility(busy.slice(0, HISTORY_MINUTES))).not.toBeNull()
    expect(createVolatility(busy.slice(0, HISTORY_MINUTES - 1))).toBeNull()
    expect(createVolatility([])).toBeNull()
  })

  it("only looks at the last 24 hours", () => {
    const longer = busy.slice(0, HISTORY_MINUTES + 61)
    expect(start(longer)).toEqual(start(longer.slice(60)))
  })

  it("has no answer for a price that never moved", () => {
    const still = day.map(({ ts }) => ({ ts, close: 1, moved: 0 }))
    expect(createVolatility(still)).toBeNull()
  })

  it("ignores repeated, late and impossible closes", () => {
    const volatility = start(day)
    const messy = day.flatMap((c, i) => [
      c,
      { ts: c.ts, close: 1 },
      { ts: c.ts + 10, close: i % 2 ? NaN : 0 },
      { ts: c.ts - 5 * MINUTE, close: 99_999 },
    ])
    expect(start(messy)).toEqual(volatility)
    expect(addMinute(volatility, { ts: T, close: 1 })).toBe(volatility)
    expect(addMinute(volatility, { ts: T - MINUTE, close: 1 })).toBe(volatility)
    expect(addMinute(volatility, { ts: T + MINUTE, close: NaN })).toBe(
      volatility
    )
  })

  it("takes a close that is no price for a minute without one", () => {
    const without = day.filter((_, i) => i !== 700)
    for (const close of [0, -1, NaN, Infinity]) {
      const broken = day.map((c, i) => (i === 700 ? { ...c, close } : c))
      expect(start(broken)).toEqual(start(without))
    }
  })

  it("treats a few minutes without a price as quiet ones", () => {
    const later = { ts: T + (LONGEST_GAP + 1) * MINUTE, close: 50_123 }
    const last = day.at(-1)?.close ?? 0
    let step = start(day)
    for (let i = 1; i <= LONGEST_GAP; i++)
      step = add(step, { ts: T + i * MINUTE, close: last })
    expect(addMinute(start(day), later)).toEqual(addMinute(step, later))
  })

  it("asks for a fresh start after a longer gap, but steps over a hole in the history", () => {
    const later = { ts: T + (LONGEST_GAP + 2) * MINUTE, close: 60_000 }
    expect(addMinute(start(day), later)).toBeNull()
    const holed = start([...day, later])
    // The jump across the hole says nothing about one minute, so it is left out.
    expect(holed.moves).toEqual(start(day).moves)
    expect(holed.last).toEqual(later)
  })
})

describe("how much the price moved on the way", () => {
  const next = { ts: T + MINUTE, close: day.at(-1)?.close ?? 0 }
  const quiet = add(start(day), next)
  const lively = add(start(day), { ...next, moved: 1e-6 })

  it("counts even when the price ends where it began", () => {
    expect(quiet.moves.at(-1)).toBe(0)
    expect(lively.moves.at(-1)).toBeGreaterThan(0)
    lively.levels.forEach((level, i) =>
      expect(level).toBeGreaterThan(quiet.levels[i] ?? Infinity)
    )
  })

  it("is worth the same as a step of that size between the closes", () => {
    const step = { ts: next.ts, close: next.close * Math.exp(1e-3) }
    const moves = add(start(day), step).moves
    expect(lively.moves.at(-1)).toBeCloseTo(moves.at(-1) ?? 0, 15)
  })

  it("does not hide what happened while minutes were missing", () => {
    const later = { ts: T + 3 * MINUTE, close: next.close * 1.01 }
    const plain = add(start(day), later)
    expect(add(start(day), { ...later, moved: 0 }).moves).toEqual(plain.moves)
  })
})

describe("between whole minutes", () => {
  const volatility = start(day)
  const closeTs = T + 14 * MINUTE

  it("falls in a straight line within a minute until the last one", () => {
    const at = (seconds: number) =>
      settlementVariance(volatility, T + seconds * 1_000, closeTs)
    expect(at(30)).toBeCloseTo((at(0) + at(60)) / 2, 18)
    expect(at(15) - at(45)).toBeCloseTo((at(0) - at(60)) / 2, 18)
    expect(at(1)).toBeLessThan(at(0))
  })

  it("falls with the cube of the time left inside the last minute", () => {
    const left = (seconds: number) =>
      settlementVariance(volatility, closeTs - seconds * 1_000, closeTs)
    expect(left(30) / left(60)).toBeCloseTo(1 / 8, 12)
    expect(left(6) / left(60)).toBeCloseTo(1 / 1_000, 12)
    expect(left(0)).toBe(0)
    expect(left(-5)).toBe(0)
  })

  it("counts everything before the last minute in full and a third of that minute", () => {
    // Both spans are closest to the 15-minute horizon, so they share a level.
    const from = T + 20_000
    const whole = returnVariance(volatility, from, closeTs)
    const before = returnVariance(volatility, from, closeTs - MINUTE)
    expect(settlementVariance(volatility, from, closeTs)).toBeCloseTo(
      before + (whole - before) / 3,
      18
    )
  })

  it("uses the shorter horizon when two are equally close", () => {
    const perMinute = (minutes: number) => {
      const to = T + minutes * MINUTE
      const flat = { ...volatility, levels: [1, 10, 100, 1_000] }
      const one = { ...volatility, levels: [1, 1, 1, 1] }
      return returnVariance(flat, T, to) / returnVariance(one, T, to)
    }
    const levels = [1, 10, 10.01, 22.5, 22.51, 45, 46, 600].map(perMinute)
    const expected = [1, 1, 10, 10, 100, 100, 1_000, 1_000]
    levels.forEach((level, i) => expect(level).toBeCloseTo(expected[i] ?? 0, 9))
  })
})
