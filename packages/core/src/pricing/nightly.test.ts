import { describe, expect, it } from "vitest"
import { modelOn, nightAt, scaleAt, scaled } from "./nightly"
import type { ModelNight } from "./nightly"
import { settlementVariance } from "./volatility"
import type { Volatility } from "./volatility"
import { BITCOIN_MODEL, modelOf } from "./volatility-coins"

const MINUTE = 60_000
const DAY = 1_440 * MINUTE
const MIDNIGHT = Date.parse("2026-11-03T00:00:00Z")

const nights: ModelNight[] = [0, 1, 3].map((day) => ({
  ts: MIDNIGHT + day * DAY,
}))

describe("nightAt", () => {
  it("has no night without nights, and none before the first", () => {
    expect(nightAt(undefined, MIDNIGHT + DAY)).toBeNull()
    expect(nightAt([], MIDNIGHT + DAY)).toBeNull()
    expect(nightAt(nights, MIDNIGHT - 1)).toBeNull()
  })

  it("lets a night hold from the moment after its midnight", () => {
    // At midnight sharp the day that ends still holds.
    expect(nightAt(nights, MIDNIGHT)).toBeNull()
    expect(nightAt(nights, MIDNIGHT + 1)).toBe(nights[0])
    expect(nightAt(nights, MIDNIGHT + DAY)).toBe(nights[0])
    expect(nightAt(nights, MIDNIGHT + DAY + 1)).toBe(nights[1])
  })

  it("keeps the newest night when a later one is missing", () => {
    expect(nightAt(nights, MIDNIGHT + 2 * DAY + MINUTE)).toBe(nights[1])
    expect(nightAt(nights, MIDNIGHT + 30 * DAY)).toBe(nights[2])
  })
})

describe("modelOn", () => {
  const hours = BITCOIN_MODEL.hours.map((hour) => hour * 1.1)
  const minutes = BITCOIN_MODEL.minutes.map((minute) => minute * 0.9)
  const horizons = BITCOIN_MODEL.horizons.map((horizon) => ({
    ...horizon,
    weights: horizon.weights.map((weight) => weight + 0.01),
  }))

  it("is the model itself without a night, and with a night that changes nothing", () => {
    expect(modelOn(BITCOIN_MODEL, null)).toBe(BITCOIN_MODEL)
    expect(modelOn(BITCOIN_MODEL, { ts: MIDNIGHT })).toBe(BITCOIN_MODEL)
    expect(modelOn(BITCOIN_MODEL, { ts: MIDNIGHT, scale: [1.2] })).toBe(
      BITCOIN_MODEL
    )
  })

  it("puts the night's rhythm in place of the fixed one and keeps the rest", () => {
    const model = modelOn(BITCOIN_MODEL, { ts: MIDNIGHT, hours, minutes })
    expect(model).toEqual({ ...BITCOIN_MODEL, hours, minutes })
    expect(model.horizons).toBe(BITCOIN_MODEL.horizons)
  })

  it("takes no half rhythm", () => {
    expect(modelOn(BITCOIN_MODEL, { ts: MIDNIGHT, hours })).toBe(BITCOIN_MODEL)
  })

  it("puts the night's weights in place of the fixed ones", () => {
    const ether = modelOf("ETH")
    if (!ether) throw new Error("Ether has numbers")
    const model = modelOn(ether, { ts: MIDNIGHT, horizons })
    expect(model).toEqual({ ...ether, horizons })
    expect(model.hours).toBe(ether.hours)
  })
})

describe("scaleAt", () => {
  const scale = Array.from({ length: 13 }, (_, look) => 1.01 + look / 100)
  const night: ModelNight = { ts: MIDNIGHT, scale }
  const closeTs = MIDNIGHT + 15 * MINUTE
  const left = (minutes: number): number => closeTs - minutes * MINUTE

  it("is 1 without a night and without a scale", () => {
    expect(scaleAt(null, left(9), closeTs)).toBe(1)
    expect(scaleAt({ ts: MIDNIGHT }, left(9), closeTs)).toBe(1)
  })

  it("has one factor for each look, from 14 minutes left to 2", () => {
    expect(scaleAt(night, left(14), closeTs)).toBe(scale[0])
    expect(scaleAt(night, left(9), closeTs)).toBe(scale[5])
    expect(scaleAt(night, left(2), closeTs)).toBe(scale[12])
  })

  it("counts a reading that is a few seconds old to its look", () => {
    expect(scaleAt(night, left(9) - 3_000, closeTs)).toBe(scale[5])
    expect(scaleAt(night, left(9) + 20_000, closeTs)).toBe(scale[5])
  })

  it("is 1 outside the 13 looks", () => {
    expect(scaleAt(night, left(15), closeTs)).toBe(1)
    expect(scaleAt(night, left(1), closeTs)).toBe(1)
    expect(scaleAt(night, left(40), closeTs)).toBe(1)
    expect(scaleAt(night, closeTs + MINUTE, closeTs)).toBe(1)
  })
})

describe("scaled", () => {
  const volatility: Volatility = {
    last: { ts: MIDNIGHT, close: 50_000 },
    moves: Array.from({ length: 1_440 }, () => 1e-7),
    levels: [1e-7, 2e-7, 3e-7, 4e-7],
  }
  const closeTs = MIDNIGHT + 9 * MINUTE

  it("is the same forecast for a factor of 1", () => {
    expect(scaled(volatility, 1)).toBe(volatility)
  })

  it("multiplies the variance to the close and leaves the forecast it came from alone", () => {
    const before = settlementVariance(volatility, MIDNIGHT, closeTs)
    const after = settlementVariance(scaled(volatility, 1.3), MIDNIGHT, closeTs)
    expect(after).toBeCloseTo(1.3 * before, 20)
    expect(after / before).toBeCloseTo(1.3, 12)
    expect(volatility.levels).toEqual([1e-7, 2e-7, 3e-7, 4e-7])
  })
})
