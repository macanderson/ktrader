import { describe, expect, it } from "vitest"
import type { BacktestTrade } from "../backtest"
import { CONTRACT } from "../units"
import type { PlaybookSettings } from "./choose"
import { catchUp, follow, isWild, KNOWN_AFTER_MS, newMemory } from "./memory"
import type { PastWindow } from "../strategy/window"

const OPEN = Date.UTC(2026, 8, 1, 4)
const CLOSE = OPEN + 15 * 60_000

const set: PlaybookSettings = {
  start: [-200, 0],
  spread: [125, 100],
  halfLife: 14,
  noise: 1_000,
  noiseWorth: 100,
  trust: 0.9,
}

/** A contract bought and sold that made 3 cents. */
const TRADE: BacktestTrade = {
  ticker: "TEST-1",
  side: "yes",
  entryTs: OPEN,
  entryPrice: 5_000,
  exitTs: CLOSE,
  exitPrice: 5_300,
  exit: "time",
  qty: CONTRACT,
  fees: 0,
  pnl: 300 * CONTRACT,
  waited: false,
}
const windowWith = (changes: Partial<PastWindow> = {}): PastWindow => ({
  openTs: OPEN,
  closeTs: CLOSE,
  expectedMove: 0.002,
  trades: new Map([["rule", [TRADE]]]),
  ...changes,
})
const fresh = newMemory(["rule"], set)

describe("follow", () => {
  it("notes in which kind of market a rule made its money", () => {
    const inputs = (usual: number | null, expectedMove: number | null) =>
      follow({ ...fresh, usual }, windowWith({ expectedMove }), set).memory
        .news[0]?.result.inputs
    // The second number is one step apart between a wild and a calm market.
    expect(inputs(0.001, 0.002)).toEqual([1, 0.5])
    expect(inputs(0.003, 0.002)).toEqual([1, -0.5])
    expect(inputs(null, 0.002)).toEqual([1, 0])
    expect(inputs(0.001, null)).toEqual([1, 0])
  })

  it("learns nothing about a rule that did not trade", () => {
    const { memory } = follow(
      fresh,
      windowWith({ trades: new Map([["rule", []]]) }),
      set
    )
    expect(memory.news).toEqual([])
  })
})

describe("catchUp", () => {
  it("learns from a result once, from the moment it is known", () => {
    const { memory } = follow(fresh, windowWith(), set)
    const known = CLOSE + KNOWN_AFTER_MS
    expect(memory.news).toMatchObject([{ result: { ts: known, net: 300 } }])

    const early = catchUp(memory, set, known - 1)
    expect(early.beliefs.get("rule")?.results).toBe(0)
    expect(early.news).toEqual(memory.news)
    const onTime = catchUp(early, set, known)
    expect(onTime.beliefs.get("rule")?.results).toBe(1)
    expect(onTime.news).toEqual([])
    expect(catchUp(onTime, set, known)).toEqual(onTime)
  })
})

describe("isWild", () => {
  it("goes by what has been usual of late", () => {
    let memory = newMemory([], set)
    const add = (count: number, expectedMove: number | null): void => {
      const window = windowWith({ expectedMove, trades: new Map() })
      for (let i = 0; i < count; i++)
        memory = follow(memory, window, set).memory
    }
    expect(isWild(memory, 0.002)).toBeNull()
    add(100, 0.002)
    expect(isWild(memory, 0.0021)).toBe(true)
    expect(isWild(memory, 0.0019)).toBe(false)
    expect(isWild(memory, null)).toBeNull()
    // After a week of twice the moves, what lies between the two is no longer wild.
    add(672, 0.004)
    expect(memory.usual).toBeCloseTo(0.002 * Math.SQRT2, 6)
    add(10, null)
    expect(memory.usual).toBeCloseTo(0.002 * Math.SQRT2, 6)
  })
})
