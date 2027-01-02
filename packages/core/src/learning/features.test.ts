import { describe, expect, it } from "vitest"

import { market, OPEN } from "../flow/testing"
import type { MarketSpec } from "../market"
import { MODELLED_COINS, modelOf } from "../pricing/volatility-coins"
import { createRandom } from "../testing/random"
import { CENT, DOLLAR } from "../units"
import {
  buildFeatures,
  FEATURE_VERSION,
  FEATURES,
  livelinessOf,
} from "./features"
import type { FeatureInputs, FeatureName } from "./features"

const NONE = { yes: 0, no: 0, orders: 0 }
/** Bitcoin so many seconds ago. */
const PATH: Record<number, number> = {
  0: 50_010,
  10: 50_000,
  60: 50_030,
  300: 49_960,
}
const INPUTS: FeatureInputs = {
  ts: OPEN + 5 * 60_000,
  spec: market(),
  quote: { bid: 60 * CENT, ask: 62 * CENT },
  fair: { yes: 0.7, z: -0.5 },
  index: (secondsAgo) => PATH[secondsAgo] ?? null,
  sd15m: 90,
  lastWindowSd: -1,
  flow: {
    tiers: {
      retail: { yes: 1_000 * DOLLAR, no: 2_000 * DOLLAR, orders: 300 },
      mid: { yes: 0, no: 9_000 * DOLLAR, orders: 9 },
      whale: { yes: 2_000 * DOLLAR, no: 0, orders: 1 },
      mega: { yes: 1_000 * DOLLAR, no: 0, orders: 1 },
    },
  },
}

const named = (over: Partial<FeatureInputs> = {}) => {
  const values = buildFeatures({ ...INPUTS, ...over })
  return Object.fromEntries(
    FEATURES.map((name, i) => [name, values[i] ?? Number.NaN])
  ) as Record<FeatureName, number>
}

describe("buildFeatures", () => {
  it("gives exactly these numbers for as long as the version stays 1", () => {
    expect(FEATURE_VERSION).toBe(1)
    const worked: [FeatureName, number][] = [
      ["constant", 1],
      ["time_left", 0.333333],
      ["distance", 0.244919],
      ["market_odds", 0.111828],
      ["model_gap", 0.379937],
      ["last_window", -0.462117],
      ["momentum_10s", 0.48312],
      ["momentum_60s", -0.405598],
      ["momentum_300s", 0.447144],
      ["spread", 0.462117],
      ["whale_flow", 0.75],
      ["retail_flow", -0.25],
      ["volatility", -0.0002],
      ["hour_sin", 0.480989],
      ["hour_cos", -0.876727],
      ["odds_x_time", 0.037276],
      ["odds_x_distance", 0.027389],
    ]
    expect(FEATURES).toEqual(worked.map(([name]) => name))
    const values = buildFeatures(INPUTS)
    worked.forEach(([name, value], i) => {
      expect(values[i], name).toBeCloseTo(value, 6)
    })
  })

  it("uses 0 for everything that is not known", () => {
    const { constant, time_left, hour_sin, hour_cos, ...rest } = named({
      quote: { bid: null, ask: 62 * CENT },
      fair: { yes: 0.7, z: 0 },
      index: () => null,
      sd15m: null,
      lastWindowSd: null,
      flow: null,
    })
    expect(constant).toBe(1)
    expect(time_left).toBeCloseTo(1 / 3)
    expect(hour_sin ** 2 + hour_cos ** 2).toBeCloseTo(1)
    expect(Object.values(rest).every((value) => value === 0)).toBe(true)
  })

  it("lets ktrader's own odds in through one input only", () => {
    const before = named()
    const after = named({ fair: { ...INPUTS.fair, yes: 0.2 } })
    expect(after.model_gap).toBeLessThan(0)
    expect({ ...after, model_gap: before.model_gap }).toEqual(before)
  })

  it("has no gap when ktrader agrees with Kalshi", () => {
    const fair = { ...INPUTS.fair, yes: 0.61 }
    expect(named({ fair }).model_gap).toBeCloseTo(0, 12)
  })

  it("runs time from 1 at the open to -1 at the close", () => {
    const { openTs, closeTs } = INPUTS.spec
    expect(named({ ts: openTs }).time_left).toBe(1)
    expect(named({ ts: closeTs }).time_left).toBe(-1)
    // The next window is predicted before it opens.
    const early = named({ ts: openTs - 10 * 60_000 })
    expect(early.time_left).toBe(1)
    expect(early.odds_x_time).toBeCloseTo(early.market_odds, 12)
  })

  it("points a rise in Bitcoin at YES only where a rise helps YES", () => {
    const rise = (secondsAgo: number) => 50_000 - secondsAgo
    const range = (floorStrike: number | null, capStrike: number | null) =>
      ({ kind: "range", floorStrike, capStrike }) as const
    const cases: [Partial<MarketSpec>, number][] = [
      [{ kind: "updown" }, 1],
      [{ kind: "above" }, 1],
      [range(51_000, 51_100), 1],
      [range(49_000, 49_100), -1],
      [range(49_950, 50_050), 0],
      [range(null, 49_000), -1],
      [range(51_000, null), 1],
      [{ kind: "other" }, 0],
    ]
    for (const [over, sign] of cases) {
      const { momentum_60s } = named({ spec: market(over), index: rise })
      expect(Math.sign(momentum_60s), JSON.stringify(over)).toBe(sign)
    }
  })

  it("stays between -1 and 1 whatever comes in", () => {
    const random = createRandom(3)
    const strange = [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1e12, 1e-12]
    const pick = () =>
      strange[Math.floor(random.uniform() * strange.length)] ?? 0
    for (let i = 0; i < 2_000; i++) {
      const values = buildFeatures({
        ts: OPEN + Math.round(1e10 * (random.uniform() - 0.5)),
        spec: market({
          closeTs: OPEN + Math.round(random.uniform()) * 900_000,
        }),
        quote: { bid: pick(), ask: pick() },
        fair: { yes: pick(), z: pick() },
        index: pick,
        sd15m: pick(),
        lastWindowSd: pick(),
        flow: {
          tiers: {
            retail: { yes: pick(), no: 0, orders: 1 },
            mid: NONE,
            whale: { yes: 0, no: pick(), orders: 1 },
            mega: NONE,
          },
        },
      })
      expect(values).toHaveLength(FEATURES.length)
      expect(values.every((value) => Math.abs(value) <= 1)).toBe(true)
    }
  })
})

describe("the volatility of a coin", () => {
  /** The same market on another coin. */
  const on = (coin: string): MarketSpec => {
    const named = { ...market(), coin }
    return named
  }
  const lively = (coin: string, price: number, times: number) => {
    const ordinary = modelOf(coin)?.ordinaryMove ?? Number.NaN
    return named({
      spec: on(coin),
      index: () => price,
      sd15m: times * ordinary * price,
    }).volatility
  }

  it.each(MODELLED_COINS)(
    "is measured against the coin's own ordinary day: %s",
    (coin) => {
      for (const price of [0.08, 1.27, 95.8, 2_292, 78_195]) {
        expect(lively(coin, price, 1)).toBeCloseTo(0, 12)
        expect(lively(coin, price, 2)).toBeCloseTo(0.6, 12)
        expect(lively(coin, price, 0.5)).toBeCloseTo(-0.6, 12)
      }
    }
  )

  it("calls a move ordinary for Ether that would be lively for Bitcoin", () => {
    const sd15m = 0.00235 * 2_292
    const ether = named({ spec: on("ETH"), index: () => 2_292, sd15m })
    const bitcoin = named({ spec: market(), index: () => 2_292, sd15m })
    expect(ether.volatility).toBeCloseTo(0, 6)
    // tanh(ln(0.00235 / 0.0018))
    expect(bitcoin.volatility).toBeCloseTo(0.260485, 6)
  })

  it("is unknown for a coin without numbers, and that leaves the other values alone", () => {
    const known = named({ spec: on("BTC") })
    const unknown = named({ spec: on("NOPE") })
    expect(unknown.volatility).toBe(0)
    expect({ ...unknown, volatility: known.volatility }).toEqual(known)
    expect(known).toEqual(named())
  })
})

describe("how far the coin moved", () => {
  const kept = (volatility: number) =>
    FEATURES.map((name) => (name === "volatility" ? volatility : 0))

  it("comes back as the multiple of an ordinary day that it was", () => {
    for (const ratio of [0.2, 2 / 3, 1.5, 3])
      expect(
        livelinessOf(kept(Math.tanh(Math.log(ratio))), FEATURE_VERSION)
      ).toBeCloseTo(ratio, 10)
  })

  it("is unknown where nobody knew it, and in features of another version", () => {
    expect(livelinessOf(kept(0), FEATURE_VERSION)).toBeNull()
    expect(livelinessOf([], FEATURE_VERSION)).toBeNull()
    expect(livelinessOf(kept(0.5), FEATURE_VERSION + 1)).toBeNull()
  })
})
