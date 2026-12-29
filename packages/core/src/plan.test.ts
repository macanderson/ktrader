import { describe, expect, it } from "vitest"
import { offer, score } from "./decide"
import type { ScoreInputs } from "./decide"
import { feePerContract } from "./fees"
import type { MarketSpec, Quote, Side } from "./market"
import { planOf } from "./plan"
import { createRandom } from "./testing/random"
import {
  FINE_TAILS,
  isValidPrice,
  mirrorBands,
  tickDown,
  WHOLE_CENTS,
} from "./ticks"
import { microsFromDollars } from "./units"

const NOW = Date.UTC(2026, 11, 28, 19, 40)

const spec: MarketSpec = {
  ticker: "WINDOW",
  eventTicker: "WINDOW",
  seriesTicker: "WINDOW",
  kind: "updown",
  title: "",
  label: "Up",
  openTs: NOW - 600_000,
  closeTs: NOW + 300_000,
  floorStrike: 50_000,
  capStrike: null,
  floorInclusive: true,
  bands: FINE_TAILS,
  fees: { kind: "quadratic", multiplier: 1 },
  shard: 0,
  status: "open",
  result: null,
  settledAt: null,
}

const quoteOf = (bid: number | null, ask: number | null): Quote => ({
  ticker: "WINDOW",
  ts: NOW - 100,
  bid,
  bidQty: 50_000,
  ask,
  askQty: 50_000,
  last: null,
})

const fairOf = (yes: number) => ({
  ticker: "WINDOW",
  ts: NOW - 400,
  yes,
  expected: 50_010,
  sd: 40,
  z: 0.25,
})

/** YES costs 50¢ and is worth 56¢. */
const good: ScoreInputs = {
  now: NOW,
  spec,
  quote: quoteOf(4_900, 5_000),
  fair: fairOf(0.6),
  blended: 0.56,
  modelWeight: 0.5,
  oddsError: 0.01,
  newsWindow: false,
  bankroll: microsFromDollars(10_000),
  atRisk: 0,
}
const plan = (changes: Partial<ScoreInputs> = {}) => {
  const made = planOf({ ...good, ...changes })
  if (!made) throw new Error("no plan")
  return made
}

describe("a plan", () => {
  it("names the side, the price to get in and the price to get out", () => {
    const made = plan()
    expect(made).toMatchObject({
      finish: "yes",
      finishOdds: 0.56,
      side: "yes",
      odds: 0.56,
      // It has to keep 2¢: 52¢ plus a fee of 1.75¢ leaves 2.25¢.
      buyUpTo: 5_200,
      // 57¢ less 1.72¢ brings in 55.28¢, 58¢ less 1.71¢ brings in 56.29¢.
      sellFrom: 5_800,
      proven: true,
    })
    expect(made.edge).toBeCloseTo(425, 9)
  })

  it("treats both sides alike", () => {
    const { odds, edge, finishOdds, basis, ...no } = plan({
      quote: quoteOf(5_000, 5_100),
      blended: 0.44,
    })
    expect(no).toEqual({
      finish: "no",
      side: "no",
      buyUpTo: 5_200,
      sellFrom: 5_800,
      proven: true,
    })
    expect(odds).toBeCloseTo(0.56, 12)
    expect(finishOdds).toBeCloseTo(0.56, 12)
    expect(edge).toBeCloseTo(425, 9)
    // YES is 60% by ktrader and 50.5% by Kalshi. Both are told as the chance of NO.
    expect(basis.ktrader).toBeCloseTo(0.4, 12)
    expect(basis.kalshi).toBeCloseTo(0.495, 12)
  })

  it("names the likely side while neither is worth its price", () => {
    // Both sides lose after the fee, and YES loses less. NO is still the likely end.
    const made = plan({ quote: quoteOf(4_300, 4_400), blended: 0.44 })
    expect(made).toMatchObject({ finish: "no", side: "no" })
    expect(made.edge).toBeLessThan(0)
  })

  it("buys the unlikely side when that is the cheap one, and says which is likely", () => {
    const made = plan({ quote: quoteOf(2_900, 3_000), blended: 0.4 })
    expect(made).toMatchObject({
      finish: "no",
      finishOdds: 0.6,
      side: "yes",
      odds: 0.4,
    })
  })

  it("goes by ktrader's own odds where results have not backed them, and says so", () => {
    const alone = { modelWeight: 0, blended: 0.495, oddsError: 0 }
    expect(score({ ...good, ...alone }).verdict.kind).toBe("wait")
    expect(plan(alone)).toMatchObject({
      odds: 0.6,
      proven: false,
    })
  })

  it("asks for a price that is good by Kalshi's odds too, while its own are not proven", () => {
    const alone = { modelWeight: 0, blended: 0.495, oddsError: 0 }
    // Kalshi says 49.5¢: 46¢ plus a fee of 1.74¢ leaves 1.76¢, and 47¢ would leave less than the cent it needs.
    expect(plan(alone).buyUpTo).toBe(4_600)
    // The price to sell at stays with ktrader's own odds: 62¢ less 1.65¢ brings in 60.35¢.
    expect(plan(alone).sellFrom).toBe(6_200)
    // NO by the same odds, turned around.
    expect(
      plan({
        ...alone,
        quote: quoteOf(5_000, 5_100),
        fair: fairOf(0.4),
        blended: 0.505,
      })
    ).toMatchObject({ side: "no", buyUpTo: 4_600 })
    // Where Kalshi thinks more of the side than ktrader does, ktrader's own odds are the careful ones.
    expect(
      plan({ ...alone, quote: quoteOf(6_100, 6_200), blended: 0.615 })
    ).toMatchObject({ side: "yes", buyUpTo: 5_700 })
  })

  it("is there without a price from Kalshi, but names no prices of its own", () => {
    const nobody = { quote: null, blended: null, oddsError: null }
    expect(plan({ ...nobody, modelWeight: 0 })).toEqual({
      finish: "yes",
      finishOdds: 0.6,
      side: "yes",
      odds: 0.6,
      edge: null,
      buyUpTo: null,
      sellFrom: null,
      proven: false,
      basis: {
        ktrader: 0.6,
        kalshi: null,
        weight: 0,
        low: null,
        high: null,
        confidence: "unknown",
      },
    })
  })

  it("says what its odds are made of and how far they can be relied on", () => {
    const { basis } = plan()
    expect(basis).toMatchObject({
      ktrader: 0.6,
      kalshi: 0.495,
      weight: 0.5,
      confidence: "backed",
    })
    // 56%, give or take two standard errors of 1%.
    expect(basis.low).toBeCloseTo(0.54, 12)
    expect(basis.high).toBeCloseTo(0.58, 12)
    // Give or take 8%, Kalshi's 49.5% is as good an answer.
    expect(plan({ oddsError: 0.04 }).basis.confidence).toBe("margin")
    expect(plan({ oddsError: 0.4 }).basis).toMatchObject({ low: 0, high: 1 })
    const none = { low: null, high: null }
    for (const oddsError of [null, NaN, -1])
      expect(plan({ oddsError }).basis).toMatchObject({
        ...none,
        confidence: "unknown",
      })
    expect(plan({ modelWeight: 0 }).basis).toMatchObject({
      ...none,
      confidence: "unproven",
    })
  })

  it("names no price when past results speak against its odds", () => {
    const against = plan({ modelWeight: -0.2, blended: 0.474 })
    expect(against).toMatchObject({
      odds: 0.6,
      buyUpTo: null,
      sellFrom: null,
      proven: false,
      basis: { weight: -0.2, low: null, high: null, confidence: "against" },
    })
  })

  it("keeps the cheap side until half of the edge that made it one is gone", () => {
    // YES costs 30¢ and a fee of 1.47¢. NO is the likely end throughout.
    const sideAt = (blended: number, previous: Side | null) =>
      planOf({ ...good, quote: quoteOf(2_900, 3_000), blended }, previous)?.side
    expect(sideAt(0.33, "no")).toBe("yes")
    expect(sideAt(0.322, "yes")).toBe("yes")
    expect(sideAt(0.322, "no")).toBe("no")
    expect(sideAt(0.322, null)).toBe("no")
    expect(sideAt(0.317, "yes")).toBe("no")
  })

  it("keeps the likely side until its odds are down to 49%", () => {
    const at = (blended: number, previous: Side | null) =>
      planOf({ ...good, blended }, previous)
    // It still says which end is the likelier one.
    expect(at(0.495, "yes")).toMatchObject({ side: "yes", finish: "no" })
    expect(at(0.495, null)).toMatchObject({ side: "no", finish: "no" })
    expect(at(0.485, "yes")).toMatchObject({ side: "no", finish: "no" })
    // A side worth buying never waits.
    expect(at(0.56, "no")).toMatchObject({ side: "yes" })
  })

  it("names no price while the odds or the quote cannot be relied on", () => {
    const none = { buyUpTo: null, sellFrom: null }
    expect(plan({ oddsError: null })).toMatchObject(none)
    expect(plan({ oddsError: NaN })).toMatchObject(none)
    const old = { ...quoteOf(4_900, 5_000), ts: NOW - 2_001 }
    expect(plan({ quote: old })).toMatchObject(none)
    expect(plan({ quote: { ...old, ts: NaN } })).toMatchObject(none)
  })

  it("holds to the result when no price brings in more", () => {
    expect(
      plan({ quote: quoteOf(9_700, 9_800), blended: 0.9995 }).sellFrom
    ).toBeNull()
  })

  it("does not exist without odds", () => {
    const nothing = { fair: null, blended: null, modelWeight: 0 }
    expect(planOf({ ...good, ...nothing })).toBeNull()
    expect(planOf({ ...good, ...nothing, fair: fairOf(NaN) })).toBeNull()
  })
})

describe("whatever the market does", () => {
  const random = createRandom(7)
  const samples = Array.from({ length: 5_000 }, (): ScoreInputs => {
    const bid = 100 + 100 * Math.floor(random.uniform() * 95)
    const market = (bid + 50) / 10_000
    const model = Math.min(1, Math.max(0, market + 0.08 * random.normal()))
    const modelWeight = random.uniform() < 0.3 ? 0 : random.uniform()
    return {
      ...good,
      spec: {
        ...spec,
        bands: random.uniform() < 0.5 ? FINE_TAILS : WHOLE_CENTS,
      },
      quote: quoteOf(bid, bid + 100),
      fair: fairOf(model),
      blended: market + modelWeight * (model - market),
      modelWeight,
      oddsError: 0.02 * random.uniform(),
    }
  })

  it("agrees with every call", () => {
    let calls = 0
    for (const inputs of samples) {
      const { verdict } = score(inputs)
      if (verdict.kind !== "trade") continue
      calls++
      const other = verdict.side === "yes" ? "no" : "yes"
      expect(planOf(inputs, other)?.side).toBe(verdict.side)
      const { side, edge, buyUpTo, proven, basis } = plan(inputs)
      const { confidence } = basis
      expect({ side, edge, buyUpTo, proven, confidence }).toEqual({
        side: verdict.side,
        edge: verdict.edge,
        buyUpTo: verdict.maxPrice,
        proven: true,
        confidence: "backed",
      })
    }
    expect(calls).toBeGreaterThan(200)
  })

  it("never asks to pay today's price on unproven odds", () => {
    let unproven = 0
    for (const inputs of samples) {
      const { side, odds, buyUpTo, proven } = plan(inputs)
      if (proven || buyUpTo === null) continue
      unproven++
      const now = offer(side, odds, inputs.quote, inputs.spec)
      expect(buyUpTo).toBeLessThan(now?.price ?? 0)
    }
    expect(unproven).toBeGreaterThan(200)
  })

  it("sells at the lowest valid price that beats the result, always above the price paid", () => {
    for (const inputs of samples) {
      const { side, odds, buyUpTo, sellFrom } = plan(inputs)
      if (sellFrom === null) continue
      const { bands, fees } = inputs.spec
      const valid = side === "yes" ? bands : mirrorBands(bands)
      const brings = (price: number) =>
        price - feePerContract(price, fees, "taker")
      expect(isValidPrice(sellFrom, valid)).toBe(true)
      expect(brings(sellFrom)).toBeGreaterThanOrEqual(odds * 10_000)
      const lower = tickDown(sellFrom, valid)
      if (lower !== null) expect(brings(lower)).toBeLessThan(odds * 10_000)
      if (buyUpTo !== null) expect(sellFrom).toBeGreaterThan(buyUpTo)
    }
  })
})
