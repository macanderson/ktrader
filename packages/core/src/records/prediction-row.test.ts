import { describe, expect, it } from "vitest"

import { market, OPEN } from "../flow/testing"
import { learnedWith } from "../learning/testing"
import { createEngine } from "../live/engine"
import type { MarketView } from "../engine"
import type { MarketSpec } from "../market"
import type { Rule } from "../rule"
import { ENTRIES_BY_CHANGE } from "../rules/pace-test"
import { LADDER_ABOVE_98 } from "../rules/ladder-above-98"
import { CLOSE, viewWith } from "../sim/testing"
import { DOLLAR } from "../units"
import {
  hashOf,
  ODDS_INPUTS,
  predictionRow,
  type PredictionRow,
  type PredictionSeen,
  rebuildProblem,
  rebuiltOdds,
} from "./prediction-row"

const MINUTE = 60_000
const window = market()

/** An engine that has traded on `minutes` of history, with one contract, its price and the coin's. */
function engineOn(spec: MarketSpec, now: number, value: number) {
  const engine = createEngine({
    closes: Array.from({ length: 2_880 }, (_, i) => ({
      ts: OPEN - (2_879 - i) * MINUTE,
      close: (2_879 - i) % 2 === 0 ? 50_000 : 50_030,
    })),
    learned: { KXBTC15M: learnedWith(0.5, 0.02, OPEN) },
    events: [],
    settings: { bankroll: 1_000 * DOLLAR, risk: "standard" },
  })
  engine.push({ type: "hello", mode: "socket", now, lifetimeMs: 290_000 })
  engine.push({ type: "markets", markets: [spec] })
  engine.push({
    type: "index",
    tick: { ts: now - 700, value, source: "official" },
  })
  return engine
}
const quoted = (ticker: string, ts: number, bid: number, ask: number) => ({
  type: "quotes" as const,
  quotes: [
    { ticker, ts, bid, ask, bidQty: 1_000_000, askQty: 1_000_000, last: null },
  ],
})

const edge: Rule = ENTRIES_BY_CHANGE
/** A view of the engine has no position and no orders. The trader adds them. */
const seen = ({
  view,
  ...over
}: Partial<Omit<PredictionSeen, "view">> & {
  view?: Partial<MarketView>
}): PredictionSeen => ({
  ...{ runId: "run", leg: null, rule: edge, use: "turn", outcome: "fair" },
  ...{ turn: OPEN, decisionOf: [], view: { ...viewWith({}), ...view } },
  ...over,
})
const viewOf = (
  value: number,
  bid: number,
  ask: number,
  spec: MarketSpec = window
) => {
  const now = OPEN + 200_000
  const engine = engineOn(spec, now, value)
  engine.push(quoted(spec.ticker, now - 300, bid, ask))
  const view = engine.view(spec.ticker, now)
  if (!view) throw new Error("no view")
  return view
}
/** A contract of the hour in its last quarter, as a ladder rule sees it. */
function ladderSeen() {
  const spec: MarketSpec = {
    ...window,
    ...{ ticker: "HOUR-1", seriesTicker: "KXBTCD", kind: "above" },
    ...{ floorStrike: 50_000, floorInclusive: false },
  }
  const now = OPEN + 200_000
  const engine = engineOn(spec, now, 50_060)
  engine.push(quoted(spec.ticker, now - 300, 5_500, 5_700))
  const view = engine.view(spec.ticker, now, undefined, "window")
  if (!view) throw new Error("no view")
  return { rule: LADDER_ABOVE_98, view }
}
/** As it comes back from the store. */
const saved = (row: PredictionRow): PredictionRow =>
  JSON.parse(JSON.stringify(row)) as PredictionRow

describe("the record of a prediction", () => {
  it("has the odds of the engine, Kalshi's at the same moment, and how old each input was", () => {
    const view = viewOf(50_060, 5_500, 5_700)
    const row = predictionRow(seen({ view, decisionOf: ["order"] }))
    expect(row).toMatchObject({
      kind: "prediction",
      ticker: window.ticker,
      event: window.eventTicker,
      series: "KXBTC15M",
      madeAt: OPEN + 200_000,
      decisionOf: ["order"],
      modelId: "engine",
      modelVersion: "engine-1",
      role: "champion",
      kalshi: { bid: 5_500, ask: 5_700, implied: 0.56 },
      raw: view.model,
      blended: view.blended,
      state: "ok",
      why: null,
      low: null,
    })
    expect(row.inputs.own_odds_share).toBeGreaterThan(0)
    expect(row.shareError).toBeGreaterThan(0)
    expect(row.ages).toMatchObject({
      ...{ average_mean: 700, kalshi_bid: 300, kalshi_ask: 300 },
    })
    // An input that does not age has none.
    expect(row.ages).not.toHaveProperty("floor_strike")
  })

  it("is made again from its inputs alone, a thousand times, with the same hash and the same odds", () => {
    let blended = 0
    for (let n = 0; n < 1_000; n++) {
      const bid = 300 + ((n * 97) % 90) * 100
      const view = viewOf(49_900 + ((n * 7) % 200), bid, bid + 200)
      const row = saved(predictionRow(seen({ view })))
      if (row.state === "ok") blended++
      expect(rebuildProblem(row)).toBeNull()
    }
    expect(blended).toBe(1_000)
  }, 60_000)

  it("names the model of a ladder rule, whose odds have other tails, and makes its odds again too", () => {
    const { rule, view } = ladderSeen()
    const row = saved(predictionRow(seen({ rule, view })))
    expect(row).toMatchObject({
      ...{ modelId: "engine-window-tails", state: "ok", blended: row.raw },
      inputs: { has_window_tails: 1, is_updown: 0, own_odds_share: null },
    })
    expect(rebuildProblem(row)).toBeNull()
    // With the tails of the hour they are other odds.
    const inputs = { ...row.inputs, has_window_tails: 0 }
    expect(rebuildProblem({ ...row, inputs, inputsHash: hashOf(inputs) })).toBe(
      "odds"
    )
  })

  it("sees an input or odds that are not the ones it was made from", () => {
    const row = predictionRow(seen({ view: viewOf(50_060, 5_500, 5_700) }))
    const moved = {
      ...row.inputs,
      average_sd: 1 + (row.inputs.average_sd ?? 0),
    }
    expect(rebuildProblem({ ...row, inputs: moved })).toBe("hash")
    expect(
      rebuildProblem({ ...row, inputs: moved, inputsHash: hashOf(moved) })
    ).toBe("odds")
    expect(rebuildProblem({ ...row, blended: (row.blended ?? 0) + 2e-9 })).toBe(
      "odds"
    )
  })

  it("gives every input a part in the hash", () => {
    const { inputs } = predictionRow(
      seen({ view: viewOf(50_060, 5_500, 5_700) })
    )
    const hashes = ODDS_INPUTS.map(({ name }) =>
      hashOf({ ...inputs, [name]: 0.123 })
    )
    expect(new Set([hashOf(inputs), ...hashes]).size).toBe(
      ODDS_INPUTS.length + 1
    )
  })

  it("of a model over variables are its one number, and say nothing of the engine's", () => {
    const entry = { ...edge.entry, numbers: "variables", modelVersion: "abc" }
    const rule = { ...edge, entry } as unknown as Rule
    const view = { ...viewOf(50_060, 5_500, 5_700), blended: 0.61 }
    expect(view.basis).not.toBeNull()
    const row = predictionRow(seen({ rule, view: { ...view, model: 0.7 } }))
    expect(row).toMatchObject({
      ...{ raw: 0.7, blended: 0.7, state: "ok", shareError: null },
      inputs: { package_blended: null, own_odds_share: null },
    })
    expect(row.ages).not.toHaveProperty("package_odds")
    // A variable is missing: the engine's own odds are there and do not explain it.
    const lacking = predictionRow(
      seen({ rule, view: { ...view, model: null } })
    )
    expect(lacking).toMatchObject({
      ...{ raw: null, state: "fallback", why: "no_own_odds" },
      blended: lacking.kalshi.implied,
    })
    expect(rebuildProblem(saved(lacking))).toBeNull()
  })
})

describe("odds that are not ktrader's own", () => {
  it("are Kalshi's price while there is no forecast, with the reason", () => {
    const row = predictionRow(
      seen({
        view: viewWith({
          ...{ ts: CLOSE - 400_000, bid: 7_900, ask: 8_000 },
          ...{ model: null, blended: null },
        }),
      })
    )
    expect(row).toMatchObject({
      ...{ state: "fallback", why: "no_own_odds", raw: null },
      blended: row.kalshi.implied,
    })
    expect(rebuildProblem(saved(row))).toBeNull()
  })

  it("are Kalshi's price while the forecast is not trusted, and the row still has what it was", () => {
    const view = viewOf(50_060, 5_500, 5_700)
    const row = predictionRow(
      seen({ view: { ...view, model: null, blended: null } })
    )
    expect(row).toMatchObject({
      ...{ state: "fallback", why: "own_odds_not_trusted", blended: 0.56 },
    })
    expect(row.inputs.average_mean).not.toBeNull()
    expect(rebuildProblem(saved(row))).toBeNull()
  })

  it("are none at all without a price that is fresh enough, and the model's own stay", () => {
    const now = OPEN + 200_000
    const engine = engineOn(window, now, 50_060)
    engine.push(quoted(window.ticker, now - 20_000, 5_500, 5_700))
    const view = engine.view(window.ticker, now)
    if (!view) throw new Error("no view")
    const row = predictionRow(seen({ view }))
    expect(row).toMatchObject({
      ...{ state: "fallback", why: "no_kalshi_price", blended: null },
      // The price that stood there is written down. It is no input.
      kalshi: { bid: 5_500, ask: 5_700, implied: null },
    })
    expect(row.raw).not.toBeNull()
    expect(row.inputs.kalshi_bid).toBeNull()
    expect(rebuildProblem(saved(row))).toBeNull()
  })

  it.each(["package", "variables"])(
    "of a %s carry its version and cannot be made again here",
    (numbers) => {
      const rule = {
        ...edge,
        entry: {
          ...{ kind: "edge", odds: "model", numbers },
          modelVersion: "3.1",
        },
      } as unknown as Rule
      const view = {
        ...viewOf(50_060, 5_500, 5_700),
        ...{ model: 0.7, blended: null, basis: null },
      }
      const row = predictionRow(seen({ rule, view }))
      expect(row).toMatchObject({
        ...{ modelId: numbers, modelVersion: "3.1", state: "ok" },
        ...{ raw: 0.7, blended: 0.7, goesBy: "model" },
        inputs: { package_odds: 0.7 },
      })
      expect(rebuiltOdds(row)).toBeNull()
      expect(rebuildProblem(saved(row))).toBe("unknown")
    }
  )
})
