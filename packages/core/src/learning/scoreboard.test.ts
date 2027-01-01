import { describe, expect, it } from "vitest"

import type { OddsSource, Prediction } from "../journal"
import { joinOutcomes } from "../records/prediction"
import type { Resolved } from "../records/prediction"
import { hourOfLevels, outcome, prediction } from "../records/testing"
import { createRandom } from "../testing/random"
import { logLoss } from "./odds"
import { scoreboard } from "./scoreboard"

/** Windows per day. */
const DAY = 96

/** One prediction for each window with its result. */
const board = (
  rows: { window: number; won: 0 | 1; said: Partial<Prediction> }[]
): Resolved[] =>
  joinOutcomes(
    rows.map(({ window, said }) => prediction(window, 5, said)),
    rows.map(({ window, won }) => outcome(window, won ? "yes" : "no"))
  )

const line = (resolved: Resolved[], source: OddsSource) =>
  scoreboard(resolved).find((row) => row.source === source)

const TWO_DAYS = board([
  { window: 0, won: 1, said: { market: 0.5, model: 0.8, blended: 0.5 } },
  { window: 1, won: 0, said: { market: 0.6, model: 0.7, blended: 0.6 } },
  { window: DAY, won: 0, said: { market: 0.4, model: 0.3, blended: 0.4 } },
])

describe("scoreboard", () => {
  it("matches an example worked out by hand", () => {
    const model = line(TWO_DAYS, "model")
    expect(model).toMatchObject({ n: 3, days: 2, label: "ktrader's own odds" })
    expect(model?.brier).toBeCloseTo(0.206667, 6)
    expect(model?.logLoss).toBeCloseTo(0.594597, 6)
    expect(model?.versusMarket).toBeCloseTo(-0.112157, 6)
    expect(model?.margin).toBeCloseTo(0.355717, 6)
  })

  it("measures everyone against Kalshi, so Kalshi itself is at zero", () => {
    const kalshi = line(TWO_DAYS, "kalshi")
    expect(kalshi).toMatchObject({ versusMarket: 0, margin: 0 })
    expect(kalshi?.logLoss).toBeCloseTo(0.706755, 6)
    expect(line(TWO_DAYS, "blended")).toMatchObject({
      versusMarket: 0,
      logLoss: kalshi?.logLoss,
    })
  })

  it("does not become surer when one day is counted many times", () => {
    /** Every day the model is better or worse all day long. */
    const days = (windows: number) =>
      board(
        [0, 1, 2, 3, 4, 5].flatMap((day) =>
          Array.from({ length: windows }, (_, i) => ({
            window: day * DAY + i,
            won: 1 as const,
            said: { market: 0.5, model: day % 3 === 0 ? 0.4 : 0.6 },
          }))
        )
      )
    const few = line(days(1), "model")
    const many = line(days(40), "model")
    expect(many?.n).toBe(240)
    expect(many?.versusMarket).toBeCloseTo(few?.versusMarket ?? 0, 12)
    expect(many?.margin).toBeCloseTo(few?.margin ?? 0, 12)
  })

  it("counts an hour once, however many of its price levels were priced", () => {
    // Each day the blend wins a window by a little and loses the hour by a little.
    const mixed = (levels: number): Resolved[] => {
      const parts = [0, 1, 2].flatMap((day) => {
        const window = day * DAY
        const said = {
          market: 0.5,
          model: 0.6,
          blended: day === 0 ? 0.55 : 0.6,
        }
        return [
          {
            predictions: [prediction(window, 5, said)],
            outcomes: [outcome(window, "yes")],
          },
          hourOfLevels(window + 1, levels, "no", {
            ...{ market: 0.5, model: 0.55, blended: 0.55 },
          }),
        ]
      })
      return joinOutcomes(
        parts.flatMap((part) => part.predictions),
        parts.flatMap((part) => part.outcomes)
      )
    }
    const [one, twenty] = [mixed(1), mixed(20)]
    for (const source of ["blended", "model"] as const) {
      const few = line(one, source)
      const many = line(twenty, source)
      expect(many?.n).toBe(63)
      expect(many?.versusMarket).toBeCloseTo(few?.versusMarket ?? 0, 12)
      expect(many?.margin).toBeCloseTo(few?.margin ?? 0, 12)
      expect(many?.brier).toBeCloseTo(few?.brier ?? 0, 12)
      expect(many?.logLoss).toBeCloseTo(few?.logLoss ?? 0, 12)
    }
  })

  it("claims nothing after a single day", () => {
    const model = line(TWO_DAYS.slice(0, 2), "model")
    expect(model?.days).toBe(1)
    // No difference in log loss can be larger than this.
    expect(model?.margin).toBeGreaterThan(logLoss(0, 1) - 0.001)
  })

  it("leaves out predictions made while Kalshi had no price", () => {
    const said = { market: null, model: 0.99 }
    const extra = board([{ window: 2, won: 1, said }])
    expect(scoreboard([...TWO_DAYS, ...extra])).toEqual(scoreboard(TWO_DAYS))
    expect(scoreboard(extra)).toEqual([])
  })

  it("leaves out contracts that ktrader had no odds for, so all three answer the same questions", () => {
    const extra = board([{ window: 2, won: 1, said: { market: 0.9 } }])
    const without = extra.map((row) => ({
      ...row,
      prediction: { ...row.prediction, model: null, blended: null },
    }))
    expect(scoreboard([...TWO_DAYS, ...without])).toEqual(scoreboard(TWO_DAYS))
  })

  it("holds the truth about 95 times out of 100 when whole days go one way", () => {
    // On half of the days the model is right about every window, on the others Kalshi is.
    const random = createRandom(11)
    const [market, model] = [0.5, 0.73]
    const expected = (chance: number) =>
      chance * (logLoss(model, 1) - logLoss(market, 1)) +
      (1 - chance) * (logLoss(model, 0) - logLoss(market, 0))
    const truth = (expected(model) + expected(market)) / 2

    let held = 0
    for (let trial = 0; trial < 200; trial++) {
      const rows = Array.from({ length: 12 }, (_, day) => {
        const chance = random.uniform() < 0.5 ? model : market
        return Array.from({ length: 20 }, (_, i) => ({
          window: day * DAY + i,
          won: random.uniform() < chance ? (1 as const) : (0 as const),
          said: { market, model },
        }))
      }).flat()
      const { versusMarket, margin } = line(board(rows), "model") ?? {
        versusMarket: Number.NaN,
        margin: 0,
      }
      if (Math.abs(versusMarket - truth) <= margin) held += 1
    }
    expect(held).toBeGreaterThan(180)
    expect(held).toBeLessThan(200)
  })
})
