import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import { DOLLAR } from "../units"
import {
  COLD_START,
  countSizes,
  newSizeHistory,
  readSizeHistory,
  tierOf,
  tierThresholds,
} from "./tiers"
import type { SizeHistory } from "./tiers"

const NOON = Date.UTC(2026, 11, 28, 17)
const HOUR = 3_600_000

/** Orders whose size exceeds `scale` × k with probability 1/k. */
function heavyTailed(count: number, scale: number, ts: number, seed: number) {
  const random = createRandom(seed)
  return Array.from({ length: count }, () => ({
    ts,
    effective: Math.round((scale / (1 - random.uniform())) * DOLLAR),
  }))
}

const learned = (scale: number, count = 200_000, from?: SizeHistory) =>
  countSizes(
    from ?? newSizeHistory(),
    heavyTailed(count, scale, from ? from.ts + 24 * HOUR : NOON, 7)
  )

describe("size limits", () => {
  it("starts from fixed limits and keeps them until 10,000 orders are in", () => {
    expect(tierThresholds(newSizeHistory())).toEqual(COLD_START)
    expect(tierThresholds(learned(2, 9_999))).toEqual(COLD_START)
    expect(tierThresholds(learned(20, 10_000))).not.toEqual(COLD_START)
  })

  it("settles on the top 1% and the top 0.1% of the orders", () => {
    // By construction 1% are above 100 times the scale and 0.1% above 1,000 times.
    const limits = tierThresholds(learned(3))
    expect(limits.mid / DOLLAR / 300).toBeCloseTo(1, 1)
    expect(limits.whale / DOLLAR / 3_000 - 1).toBeLessThan(0.15)
    expect(limits.whale / DOLLAR / 3_000 - 1).toBeGreaterThan(-0.15)
    expect(limits.mega).toBe(5 * limits.whale)
  })

  it("is off by 3% at most when many orders have the same round size", () => {
    const lump = (count: number, dollars: number) =>
      Array.from({ length: count }, () => ({
        ts: NOON,
        effective: dollars * DOLLAR,
      }))
    const orders = [...lump(50_000, 20), ...lump(1_000, 500), ...lump(100, 2e3)]
    const { mid, whale } = tierThresholds(countSizes(newSizeHistory(), orders))
    expect(Math.abs(mid / DOLLAR / 500 - 1)).toBeLessThan(0.03)
    expect(Math.abs(whale / DOLLAR / 2_000 - 1)).toBeLessThan(0.03)
  })

  it("never drops below a third of the cold-start values", () => {
    const limits = tierThresholds(learned(0.01))
    expect(limits).toEqual({
      mid: 100 * DOLLAR,
      whale: 334 * DOLLAR,
      mega: 1_670 * DOLLAR,
    })
    for (const tier of ["mid", "whale", "mega"] as const)
      expect(limits[tier]).toBeGreaterThanOrEqual(COLD_START[tier] / 3)
  })

  it("follows recent orders and forgets old ones", () => {
    const busy = learned(10)
    const quiet = learned(2, 200_000, busy)
    expect(tierThresholds(busy).mid).toBeGreaterThan(900 * DOLLAR)
    // A day later the busy day counts for a sixteenth.
    expect(tierThresholds(quiet).mid).toBeLessThan(320 * DOLLAR)
  })

  it("stays the same size however many orders it has seen", () => {
    const small = JSON.stringify(learned(3, 1_000)).length
    const large = JSON.stringify(learned(3, 200_000)).length
    expect(learned(3, 200_000).bands).toHaveLength(
      newSizeHistory().bands.length
    )
    expect(large).toBeLessThan(small + 2_000)
  })

  it("counts an order that grew once, at its final size", () => {
    const before = { ts: NOON, effective: 250 * DOLLAR }
    const after = { ts: NOON, effective: 2_500 * DOLLAR }
    const later = { ts: NOON + HOUR, effective: 20 * DOLLAR }
    const grown = countSizes(
      countSizes(newSizeHistory(), [before, later]),
      [after],
      [before]
    )
    const direct = countSizes(newSizeHistory(), [after, later])
    expect(grown.ts).toBe(direct.ts)
    grown.bands.forEach((count, band) => {
      expect(count).toBeCloseTo(direct.bands[band] ?? 0, 12)
    })
  })

  it("gives a late order the weight of its own time", () => {
    const now = { ts: NOON, effective: 200 * DOLLAR }
    const old = { ts: NOON - 6 * HOUR, effective: 900 * DOLLAR }
    const total = (history: SizeHistory) =>
      history.bands.reduce((sum, count) => sum + count, 0)
    expect(total(countSizes(newSizeHistory(), [now, old]))).toBeCloseTo(1.5)
    expect(
      total(countSizes(countSizes(newSizeHistory(), [old]), [now]))
    ).toBeCloseTo(1.5)
  })

  it("survives being saved, and rejects anything else", () => {
    const history = learned(3, 20_000)
    const saved: unknown = JSON.parse(JSON.stringify(history))
    expect(readSizeHistory(saved)).toEqual(history)
    expect(readSizeHistory(null)).toBeNull()
    expect(readSizeHistory({ ts: 1, bands: [1, 2, 3] })).toBeNull()
    expect(readSizeHistory({ ...history, ts: "today" })).toBeNull()
  })
})

describe("size classes", () => {
  it("starts each class exactly at its limit", () => {
    expect(tierOf(299.99 * DOLLAR, COLD_START)).toBe("retail")
    expect(tierOf(300 * DOLLAR, COLD_START)).toBe("mid")
    expect(tierOf(1_000 * DOLLAR, COLD_START)).toBe("whale")
    expect(tierOf(5_000 * DOLLAR, COLD_START)).toBe("mega")
  })
})
