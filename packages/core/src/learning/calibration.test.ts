import { describe, expect, it } from "vitest"

import type { OddsSource, Prediction } from "../journal"
import { joinOutcomes } from "../records/prediction"
import type { Resolved } from "../records/prediction"
import { hourOfLevels, outcome, prediction } from "../records/testing"
import { createRandom } from "../testing/random"
import { calibrationBins } from "./calibration"

/** Windows per day. */
const DAY = 96

function resolved(
  rows: { window: number; odds: number; won: boolean; over?: object }[]
): Resolved[] {
  return joinOutcomes(
    rows.map(({ window, odds, over }) =>
      prediction(window, 5, { market: odds, ...over })
    ),
    rows.map(({ window, won }) => outcome(window, won ? "yes" : "no"))
  )
}

/** The same results every day: `perDay` windows, all ending alike. */
const days = (results: boolean[], odds: number, perDay = 1) =>
  resolved(
    results.flatMap((won, day) =>
      Array.from({ length: perDay }, (_, i) => ({
        window: day * DAY + i,
        odds,
        won,
      }))
    )
  )
const FOURTEEN_OF_TWENTY = Array.from({ length: 20 }, (_, i) => i < 14)

describe("calibrationBins", () => {
  it("compares the average odds with how often YES won, step by step", () => {
    const rows = resolved([
      { window: 0, odds: 0.62, won: true },
      { window: 1, odds: 0.68, won: false },
      { window: DAY, odds: 0.7, won: true },
      { window: DAY + 1, odds: 0.05, won: false },
    ])
    const bins = calibrationBins(rows, "kalshi")
    expect(bins.map(({ from, to, n }) => [from, to, n])).toEqual([
      [0, 0.1, 1],
      [0.6, 0.7, 2],
      [0.7, 0.8, 1],
    ])
    expect(bins[1]?.predicted).toBeCloseTo(0.65, 12)
    expect(bins[1]?.actual).toBe(0.5)
  })

  it("keeps 0% and 100% in the outer steps", () => {
    const said = (model: number): Partial<Prediction> => ({ model })
    const rows = resolved([
      { window: 0, odds: 0.5, won: false, over: said(0) },
      { window: 1, odds: 0.5, won: true, over: said(1) },
    ])
    const bins = calibrationBins(rows, "model")
    expect(bins.map(({ from, to }) => [from, to])).toEqual([
      [0, 0.1],
      [0.9, 1],
    ])
  })

  it("matches Wilson's interval when every day has one prediction", () => {
    const [bin] = calibrationBins(days(FOURTEEN_OF_TWENTY, 0.7), "kalshi")
    expect(bin).toMatchObject({ n: 20, actual: 0.7 })
    expect(bin?.low).toBeCloseTo(0.4665, 4)
    expect(bin?.high).toBeCloseTo(0.8616, 4)
  })

  it("is no surer with forty windows a day that all end alike", () => {
    const [once] = calibrationBins(days(FOURTEEN_OF_TWENTY, 0.7), "kalshi")
    const [often] = calibrationBins(days(FOURTEEN_OF_TWENTY, 0.7, 40), "kalshi")
    expect(often?.n).toBe(800)
    expect(often?.low).toBeCloseTo(once?.low ?? 0, 12)
    expect(often?.high).toBeCloseTo(once?.high ?? 0, 12)
  })

  it("does not call something impossible because it has not happened yet", () => {
    const never = Array.from({ length: 10 }, () => false)
    const [bin] = calibrationBins(days(never, 0.03, 5), "kalshi")
    expect(bin).toMatchObject({ actual: 0, low: 0 })
    expect(bin?.high).toBeCloseTo(0.3385, 4)
  })

  it("counts an hour once in a step, however many of its price levels are there", () => {
    const mixed = (levels: number) => {
      const parts = [0, 1, 2, 3, 4].flatMap((day) => [
        {
          predictions: [prediction(day * DAY, 5, { market: 0.62 })],
          outcomes: [outcome(day * DAY, day < 4 ? "yes" : "no")],
        },
        hourOfLevels(day * DAY + 1, levels, day < 1 ? "yes" : "no", {
          market: 0.68,
        }),
      ])
      const rows = joinOutcomes(
        parts.flatMap((part) => part.predictions),
        parts.flatMap((part) => part.outcomes)
      )
      return calibrationBins(rows, "kalshi")[0]
    }
    const [one, twenty] = [mixed(1), mixed(20)]
    expect(twenty?.n).toBe(105)
    for (const key of ["predicted", "actual", "low", "high"] as const)
      expect(twenty?.[key]).toBeCloseTo(one?.[key] ?? 0, 12)
    // Five windows and five hours: ten results, of which five came true.
    expect(twenty?.actual).toBeCloseTo(0.5, 12)
    expect(twenty?.predicted).toBeCloseTo(0.65, 12)
  })

  it("is no surer of two hours with many price levels than of two windows", () => {
    // Half the levels of each hour win, so the two days agree to the last digit.
    const hours = [0, 1].map((day) => {
      const hour = hourOfLevels(day * DAY, 20, "yes", { market: 0.55 })
      const half = hour.outcomes.map((one, i) =>
        i % 2 === 0 ? one : { ...one, result: "no" as const }
      )
      return joinOutcomes(hour.predictions, half)
    })
    const [bin] = calibrationBins(hours.flat(), "kalshi")
    const [windows] = calibrationBins(days([true, false], 0.55), "kalshi")
    expect(bin?.n).toBe(40)
    expect(bin?.actual).toBeCloseTo(0.5, 12)
    expect(bin?.low).toBeCloseTo(windows?.low ?? 0, 12)
    expect(bin?.high).toBeCloseTo(windows?.high ?? 0, 12)
  })

  it("claims nothing after a single day", () => {
    const [bin] = calibrationBins(days([true], 0.7, 50), "kalshi")
    expect(bin).toMatchObject({ n: 50, actual: 1, low: 0, high: 1 })
  })

  it("leaves out predictions made while Kalshi had no price", () => {
    const rows = resolved([
      { window: 0, odds: 0.5, won: true, over: { market: null } },
    ])
    expect(calibrationBins(rows, "model")).toEqual([])
  })

  it("accepts right odds and catches odds that are too sure of themselves", () => {
    const random = createRandom(5)
    const rows = resolved(
      Array.from({ length: 30 * DAY }, (_, window) => {
        const odds = random.uniform()
        const tooSure = Math.min(1, Math.max(0, 0.5 + 1.6 * (odds - 0.5)))
        return {
          window,
          odds,
          won: random.uniform() < odds,
          over: { model: tooSure },
        }
      })
    )
    const fits = (source: OddsSource) =>
      calibrationBins(rows, source).map(
        ({ low, high, predicted }) => low <= predicted && predicted <= high
      )
    expect(fits("kalshi").filter(Boolean).length).toBeGreaterThanOrEqual(9)
    const sure = fits("model")
    expect([sure[0], sure[1], sure[8], sure[9]]).toEqual([
      false,
      false,
      false,
      false,
    ])
  })
})
