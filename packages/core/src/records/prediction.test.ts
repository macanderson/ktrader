import { describe, expect, it } from "vitest"

import { market, OPEN } from "../flow/testing"
import { planOf } from "../plan"
import type { Score } from "../score"
import { CENT } from "../units"
import {
  buildPrediction,
  joinOutcomes,
  oddsOf,
  predictionId,
} from "./prediction"
import type { PredictionInputs } from "./prediction"
import { outcome, prediction } from "./testing"

const spec = market()
const score: Score = {
  ticker: spec.ticker,
  ts: OPEN + 90_000,
  model: 0.7,
  market: 0.61,
  blended: 0.62,
  modelWeight: 0.1,
  edgeYes: -100,
  edgeNo: -300,
  verdict: { kind: "wait", reason: "fair_price" },
}
/** YES is worth 62¢ and costs as much now: a pick, but no call. */
const plan = planOf({
  now: score.ts,
  spec,
  quote: {
    ticker: spec.ticker,
    ts: score.ts,
    bid: 60 * CENT,
    bidQty: 100,
    ask: 62 * CENT,
    askQty: 100,
    last: null,
  },
  fair: {
    ticker: spec.ticker,
    ts: score.ts,
    yes: 0.7,
    expected: 50_010,
    sd: 40,
    z: 0.5,
  },
  blended: 0.62,
  modelWeight: 0.1,
  oddsError: 0.01,
})
const INPUTS: PredictionInputs = {
  spec,
  score,
  quote: { bid: 60 * CENT, ask: 62 * CENT },
  plan,
  index: { value: 50_010, source: "official" },
  spot: { price: 50_008, venue: "kraken", ts: OPEN },
  features: [1, 0.5],
  featureVersion: 1,
  modelVersion: "v1",
}

describe("predictionId", () => {
  it("is the same for a whole minute, so a repeated job writes nothing new", () => {
    const minute = OPEN / 60_000
    expect(predictionId("T", OPEN)).toBe(`T@${minute}`)
    expect(predictionId("T", OPEN + 59_999)).toBe(`T@${minute}`)
    expect(predictionId("T", OPEN + 60_000)).toBe(`T@${minute + 1}`)
  })
})

describe("buildPrediction", () => {
  it("writes down everything that was known", () => {
    expect(buildPrediction(INPUTS)).toEqual({
      id: predictionId(spec.ticker, score.ts),
      ticker: spec.ticker,
      eventTicker: spec.eventTicker,
      seriesTicker: "KXBTC15M",
      kind: "updown",
      ts: score.ts,
      closeTs: spec.closeTs,
      floorStrike: 50_000,
      capStrike: null,
      index: 50_010,
      indexSource: "official",
      spot: INPUTS.spot,
      bid: 60 * CENT,
      ask: 62 * CENT,
      model: 0.7,
      market: 0.61,
      blended: 0.62,
      verdict: score.verdict,
      pick: {
        finish: "yes",
        side: "yes",
        buyUpTo: plan?.buyUpTo,
        sellFrom: plan?.sellFrom,
        confidence: "margin",
      },
      features: [1, 0.5],
      featureVersion: 1,
      modelVersion: "v1",
    })
  })

  it("saves the pick only when there was one", () => {
    expect(plan?.buyUpTo).toBeGreaterThan(50 * CENT)
    expect(buildPrediction({ ...INPUTS, plan: null })?.pick).toBeNull()
  })

  it("falls back to ktrader's own odds when Kalshi has no price", () => {
    const alone = { ...score, market: null, blended: null }
    const made = buildPrediction({ ...INPUTS, score: alone, quote: null })
    expect(made).toMatchObject({
      market: null,
      blended: 0.7,
      bid: null,
      ask: null,
    })
  })

  it("predicts nothing without odds of its own, or once the contract has closed", () => {
    const at = (over: Partial<Score>) =>
      buildPrediction({ ...INPUTS, score: { ...score, ...over } })
    expect(at({ model: null })).toBeNull()
    expect(at({ ts: spec.closeTs })).toBeNull()
    expect(at({ ts: spec.closeTs - 1 })).not.toBeNull()
  })
})

describe("oddsOf", () => {
  it("finds the odds of each source, and none where Kalshi had no price", () => {
    const made = prediction(0, 1, { market: 0.6, model: 0.7, blended: 0.61 })
    expect(oddsOf(made, "kalshi")).toBe(0.6)
    expect(oddsOf(made, "model")).toBe(0.7)
    expect(oddsOf(made, "blended")).toBe(0.61)
    expect(oddsOf(prediction(0, 1, { market: null }), "kalshi")).toBeNull()
  })
})

describe("joinOutcomes", () => {
  const weights = (rows: ReturnType<typeof joinOutcomes>) =>
    rows.map(({ prediction: made, won, weight }) => [made.id, won, weight])

  it("counts all predictions of one window as one result", () => {
    const made = [prediction(0, 1), prediction(0, 2), prediction(1, 1)]
    const joined = joinOutcomes(made, [outcome(0, "yes"), outcome(1, "no")])
    expect(weights(joined)).toEqual([
      [made[0]?.id, 1, 0.5],
      [made[1]?.id, 1, 0.5],
      [made[2]?.id, 0, 1],
    ])
  })

  it("counts all strikes of one hour as one result, also those still to come", () => {
    const strike = (name: string) => ({
      ...prediction(0, 1),
      ticker: name,
      id: `${name}@1`,
    })
    const made = ["A", "B", "C", "D"].map(strike)
    const results = ["A", "B"].map((ticker) => outcome(0, "yes", { ticker }))
    expect(weights(joinOutcomes(made, results))).toEqual([
      ["A@1", 1, 0.25],
      ["B@1", 1, 0.25],
    ])
  })

  it("gives no weight to predictions made while Kalshi had no price", () => {
    const made = [
      prediction(0, 0, { market: null }),
      prediction(0, 1),
      prediction(0, 2),
    ]
    const joined = joinOutcomes(made, [outcome(0, "yes")])
    expect(joined.map((row) => row.weight)).toEqual([0, 0.5, 0.5])
  })

  it("counts a prediction that was written twice once, as it was written first", () => {
    const made = [0.6, 0.9].map((model) => prediction(0, 1, { model }))
    const joined = joinOutcomes(made, [outcome(0, "yes")])
    expect(joined).toHaveLength(1)
    expect(joined[0]).toMatchObject({ weight: 1, prediction: { model: 0.6 } })
  })

  it("never lets a result in that was known before the prediction", () => {
    const late = prediction(0, 15)
    expect(joinOutcomes([late], [outcome(0, "yes")])).toEqual([])
    const { closeTs } = outcome(0, "yes")
    const early = outcome(0, "yes", { settledTs: closeTs - 1 })
    expect(joinOutcomes([prediction(0, 1)], [early])).toEqual([])
  })

  it("leaves out predictions still waiting for their result", () => {
    expect(joinOutcomes([prediction(0, 1)], [outcome(1, "yes")])).toEqual([])
  })
})
