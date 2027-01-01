/** Builders for the tests of this package. Nothing in the app imports this. */
import type { Outcome, Prediction } from "../journal"
import { market, OPEN } from "../flow/testing"
import { FEATURE_VERSION, FEATURES } from "../learning/features"
import { predictionId } from "./prediction"

const MINUTE = 60_000

/** A prediction for the window that opened `window` quarter-hours after `OPEN`, made `minute` minutes in. */
export function prediction(
  window: number,
  minute: number,
  over: Partial<Prediction> = {}
): Prediction {
  const openTs = OPEN + window * 15 * MINUTE
  const spec = market({ ticker: `KXBTC15M-W${window}-00` })
  const ts = openTs + minute * MINUTE
  const odds = over.market ?? 0.5
  return {
    id: predictionId(spec.ticker, ts),
    ticker: spec.ticker,
    eventTicker: spec.eventTicker,
    seriesTicker: spec.seriesTicker,
    kind: spec.kind,
    ts,
    closeTs: openTs + 15 * MINUTE,
    floorStrike: spec.floorStrike,
    capStrike: null,
    index: 50_010,
    indexSource: "estimate",
    spot: null,
    bid: Math.round(odds * 10_000) - 50,
    ask: Math.round(odds * 10_000) + 50,
    model: 0.5,
    market: odds,
    blended: odds,
    verdict: { kind: "wait", reason: "fair_price" },
    pick: null,
    features: FEATURES.map(() => 0),
    featureVersion: FEATURE_VERSION,
    modelVersion: "test",
    ...over,
  }
}

/** The result of that same window. */
export function outcome(
  window: number,
  result: Outcome["result"],
  over: Partial<Outcome> = {}
): Outcome {
  const { ticker, eventTicker, seriesTicker, kind, closeTs, floorStrike } =
    prediction(window, 0)
  return {
    ticker,
    eventTicker,
    seriesTicker,
    kind,
    openTs: closeTs - 15 * MINUTE,
    closeTs,
    floorStrike,
    capStrike: null,
    settledAt: 50_020,
    result,
    volume: 4_000_000,
    settledTs: closeTs + 2_000,
    ...over,
  }
}

/**
 * `levels` price levels of the hour that the window belongs to, each with the same odds
 * and result: predictions about one event, which together count as one result.
 */
export function hourOfLevels(
  window: number,
  levels: number,
  result: Outcome["result"],
  over: Partial<Prediction> = {}
): { predictions: Prediction[]; outcomes: Outcome[] } {
  const eventTicker = `KXBTCD-W${window}`
  const tickers = Array.from(
    { length: levels },
    (_, i) => `${eventTicker}-T${i}`
  )
  return {
    predictions: tickers.map((ticker) =>
      prediction(window, 5, {
        ...over,
        ...{ id: `${ticker}-5`, ticker, eventTicker, seriesTicker: "KXBTCD" },
      })
    ),
    outcomes: tickers.map((ticker) =>
      outcome(window, result, { ticker, eventTicker, seriesTicker: "KXBTCD" })
    ),
  }
}
