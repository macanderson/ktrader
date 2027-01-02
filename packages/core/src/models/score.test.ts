/**
 * The three sums by hand were worked out apart from this code, with 50 digits:
 * `ln(p / (1 - p))` of the base, the terms, then `1 / (1 + e^-sum)` in 1/10,000.
 */
import { describe, expect, it } from "vitest"

import { createRegistry } from "../variables/registry"
import { createSeconds } from "../variables/seconds"
import {
  ALL_SETTINGS,
  inOrder,
  madeUpFacts,
  madeUpMarket,
  madeUpMinutes,
  neverCloses,
  NOON,
  TICKER,
} from "../variables/testing"
import type { VariableModel } from "./model"
import { score } from "./score"
import type { ScoreRows } from "./score"
import { COLUMNS, EXAMPLE, REGISTRY_ID } from "./testing"

const columns = {
  market: ["spread_v1", "bid_volume_v1", "minute_log_odds_v1"],
  index: ["index_move_per_s_5s_v1"],
}

const MARKET = "KXTEST15M-30JAN021200-00"

/** The three inputs of `EXAMPLE` and a base column. The part that nothing reads holds 777. */
const rowsOf = (
  spread: number | null,
  volume: number | null,
  move: number | null,
  logOdds: number | null = 0.8
): ScoreRows => ({
  ticker: MARKET,
  registry: REGISTRY_ID,
  columns,
  market: {
    of: MARKET,
    raw: [spread, 777, logOdds],
    value: [777, volume, 777],
  },
  index: { raw: [move], value: [777] },
})

const ROWS = rowsOf(12, 0.5, 0.0003)
const ON_COLUMN: VariableModel = {
  ...EXAMPLE,
  base: { column: "minute_log_odds_v1" },
}
/** No intercept and no weight: the odds are the base's. */
const BARE: VariableModel = {
  ...EXAMPLE,
  form: {
    ...EXAMPLE.form,
    intercept: 0,
    inputs: EXAMPLE.form.inputs.map((input) => ({ ...input, weight: 0 })),
  },
}

describe("score", () => {
  it("adds three inputs to the log-odds of our own odds", () => {
    // 0.48955 + 0.05 + 0.15 - 0.30 (clipped) - 0.30 = 0.08955, which is 5223.72.
    expect(score(EXAMPLE, 0.62, ROWS)).toEqual({ odds: 5_224, missing: null })
  })

  it("clips on both sides", () => {
    const model = {
      ...EXAMPLE,
      form: {
        ...EXAMPLE.form,
        intercept: -0.2,
        inputs: [
          { ...EXAMPLE.form.inputs[0]!, center: 100, scale: 50, clip: 2.5 },
          { ...EXAMPLE.form.inputs[1]!, scale: 0.5, clip: 4 },
          { ...EXAMPLE.form.inputs[2]!, clip: 3 },
        ].map((input, i) => ({ ...input, weight: [0.4, -0.35, 0.15][i]! })),
      },
    }
    // -0.80012 - 0.2 + 1.00 (clipped) - 0.525 - 0.30 = -0.82512, which is 3046.78.
    expect(score(model, 0.31, rowsOf(900, 1.75, -0.0002)).odds).toBe(3_047)
  })

  it("takes a column of log-odds as it is, and then no odds of ours", () => {
    // 0.8 + 0.05 + 0.15 - 0.30 - 0.30 = 0.4, which is 5986.88.
    for (const pricing of [null, 0.1, NaN])
      expect(score(ON_COLUMN, pricing, ROWS).odds).toBe(5_987)
  })

  it.each<[string, ScoreRows, string, string, string]>([
    ["raw", rowsOf(null, 0.5, 0.0003), "spread_v1", "market", "raw"],
    ["value", rowsOf(12, null, 0.0003), "bid_volume_v1", "market", "value"],
    ["index", rowsOf(12, 0.5, null), "index_move_per_s_5s_v1", "index", "raw"],
  ])("has no odds without the %s input", (_, rows, column, of, part) => {
    expect(score(EXAMPLE, 0.62, rows)).toEqual({
      odds: null,
      missing: { column, of, part },
    })
  })

  it.each([NaN, Infinity, -Infinity])("has no odds for %d", (bad) => {
    expect(score(EXAMPLE, 0.62, rowsOf(bad, 0.5, 0.0003)).odds).toBeNull()
    expect(score(EXAMPLE, bad, ROWS).missing).toBe("base")
    expect(score(ON_COLUMN, null, rowsOf(12, 0.5, 0, bad)).missing).toBe("base")
  })

  it("has no odds without a row, a column or a number in its place", () => {
    const spread = { column: "spread_v1", of: "market", part: "raw" }
    expect(score(EXAMPLE, 0.62, { ...ROWS, market: null }).missing).toEqual(
      spread
    )
    expect(score(EXAMPLE, 0.62, { ...ROWS, index: null }).odds).toBeNull()
    const without = { ...columns, market: ["bid_volume_v1"] }
    expect(score(EXAMPLE, 0.62, { ...ROWS, columns: without }).missing).toEqual(
      spread
    )
    const short = { ...ROWS, market: { of: MARKET, raw: [], value: [] } }
    expect(score(EXAMPLE, 0.62, short).missing).toEqual(spread)
  })

  it("has no odds without a base", () => {
    for (const pricing of [null, -0.01, 1.01])
      expect(score(EXAMPLE, pricing, ROWS).missing).toBe("base")
    expect(score(ON_COLUMN, 0.5, rowsOf(12, 0.5, 0.0003, null)).missing).toBe(
      "base"
    )
  })

  it("refuses the rows of another registry", () => {
    const other = createRegistry({ ...ALL_SETTINGS, bigAbove: 0.9 }, COLUMNS).id
    expect(score(EXAMPLE, 0.62, { ...ROWS, registry: other })).toEqual({
      odds: null,
      missing: "registry",
    })
  })

  it("refuses the row of a market that the model was not fitted on", () => {
    const refused = { odds: null, missing: "asset" }
    const other = "KXTEST15MX-30JAN021200-00"
    const ofOther = { ...ROWS.market!, of: other }
    for (const rows of [
      { ...ROWS, ticker: other, market: ofOther },
      { ...ROWS, ticker: other, market: null },
      { ...ROWS, market: ofOther },
      // The same series, but the row is of its next market.
      { ...ROWS, market: { ...ofOther, of: "KXTEST15M-30JAN021215-15" } },
    ])
      expect(score(EXAMPLE, 0.62, rows)).toEqual(refused)
  })

  it("takes a settled base at the floor of `logit`, half of 1/1,000", () => {
    expect(score(BARE, 0, ROWS).odds).toBe(5)
    expect(score(BARE, 1, ROWS).odds).toBe(9_995)
  })

  it("takes our own odds in 1/10,000, as the simulator keeps them", () => {
    // From a base this near 0, an intercept this large makes 25 steps out of one.
    const steep = { ...BARE, form: { ...BARE.form, intercept: 4.6 } }
    const at = (pricing: number) => score(steep, pricing, ROWS).odds
    expect(at(0.010049)).toBe(at(0.01))
    expect(at(0.0101)).not.toBe(at(0.01))
    // To the nearest one, and not down.
    expect(at(0.01006)).toBe(at(0.0101))
  })

  it("keeps the odds within 1 and 9,999", () => {
    const pushed = (intercept: number): VariableModel => ({
      ...EXAMPLE,
      form: { ...EXAMPLE.form, intercept },
    })
    expect(score(pushed(1_000), 0.5, ROWS).odds).toBe(9_999)
    expect(score(pushed(-1_000), 0.5, ROWS).odds).toBe(1)
  })

  it("reads the rows of a runner of the variables", () => {
    const registry = createRegistry(ALL_SETTINGS, COLUMNS)
    const seconds = createSeconds({
      registry,
      tallies: () => [],
      closeOf: neverCloses,
    })
    for (const event of inOrder([
      madeUpFacts(NOON),
      ...madeUpMinutes(1, NOON),
      ...madeUpMarket({ seed: 1, seconds: 100 }),
    ]))
      seconds.hear(event)
    const market = seconds.latest(TICKER)
    const index = seconds.latest("TESTI")
    const rawOf = (column: string): number =>
      (column.startsWith("index") ? index : market)!.raw[
        seconds.columns[
          column.startsWith("index") ? "index" : "market"
        ].indexOf(column)
      ]!
    const inputs = [EXAMPLE.form.inputs[0]!, EXAMPLE.form.inputs[2]!]
    const model: VariableModel = {
      ...ON_COLUMN,
      asset: TICKER.split("-", 1)[0]!,
      form: { ...EXAMPLE.form, inputs },
    }
    let sum = rawOf("minute_log_odds_v1") + 0.05
    sum += 0.3 * Math.max(-3, Math.min(3, (rawOf("spread_v1") - 10) / 4))
    const move = rawOf("index_move_per_s_5s_v1") / 0.0001
    sum -= 0.1 * Math.max(-5, Math.min(5, move))
    const rows = {
      ticker: TICKER,
      registry: registry.id,
      columns: seconds.columns,
      market,
      index,
    }
    expect(score(model, null, rows)).toEqual({
      odds: Math.round(10_000 / (1 + Math.exp(-sum))),
      missing: null,
    })
  })
})
