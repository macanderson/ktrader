/**
 * Writes predictions down before the result is known, and joins them with the
 * results afterwards. Learning and every score start from that join.
 */
import type { Plan } from "../desk"
import type {
  OddsSource,
  Outcome,
  Prediction,
  SavedPick,
  SavedSpot,
} from "../journal"
import type { IndexTick, MarketSpec, Quote } from "../market"
import type { Score } from "../score"

const MINUTE = 60_000

/** One prediction per contract and minute, so a job that runs twice writes the same row twice. */
export const predictionId = (ticker: string, ts: number): string =>
  `${ticker}@${Math.floor(ts / MINUTE)}`

export interface PredictionInputs {
  spec: MarketSpec
  score: Score
  quote: Pick<Quote, "bid" | "ask"> | null
  /** What the card says about the contract, by the same odds as `score`. */
  plan: Plan | null
  index: Pick<IndexTick, "value" | "source">
  /** The coin's price on an exchange at this moment. */
  spot: SavedSpot | null
  /** What the odds rest on, from the engine's `features`. */
  features: readonly number[]
  featureVersion: number
  modelVersion: string
}

const pickOf = ({
  finish,
  side,
  buyUpTo,
  sellFrom,
  basis,
}: Plan): SavedPick => ({
  finish,
  side,
  buyUpTo,
  sellFrom,
  confidence: basis.confidence,
})

/** Null when there is nothing to predict: no odds of our own yet, or the contract has closed. */
export function buildPrediction(inputs: PredictionInputs): Prediction | null {
  const { spec, score, quote, index, plan } = inputs
  if (score.model === null || score.ts >= spec.closeTs) return null
  return {
    id: predictionId(spec.ticker, score.ts),
    ticker: spec.ticker,
    eventTicker: spec.eventTicker,
    seriesTicker: spec.seriesTicker,
    kind: spec.kind,
    ts: score.ts,
    closeTs: spec.closeTs,
    floorStrike: spec.floorStrike,
    capStrike: spec.capStrike,
    index: index.value,
    indexSource: index.source,
    spot: inputs.spot,
    bid: quote?.bid ?? null,
    ask: quote?.ask ?? null,
    model: score.model,
    market: score.market,
    // Without a price from Kalshi there is nothing to combine.
    blended: score.blended ?? score.model,
    verdict: score.verdict,
    pick: plan && pickOf(plan),
    features: [...inputs.features],
    featureVersion: inputs.featureVersion,
    modelVersion: inputs.modelVersion,
  }
}

/** The odds of YES from one source. Null when that source had none. */
export const oddsOf = (
  prediction: Prediction,
  source: OddsSource
): number | null =>
  source === "kalshi" ? prediction.market : prediction[source]

/** A prediction with its result. */
export interface Resolved {
  prediction: Prediction
  outcome: Outcome
  /** 1 when YES won, 0 when NO won. */
  won: 0 | 1
  /**
   * How much it counts as evidence. Every prediction about one event, a window
   * or an hour, is settled by the same number, so together they count as one
   * result. 0 when Kalshi had no real price at the time: nothing to compare with.
   */
  weight: number
}

/**
 * Pairs predictions with results. Pass every prediction made about an event, or
 * those that are there count for too much. Repeated predictions, predictions
 * made after the close and results dated before it are left out. Of two
 * predictions for one minute the first one stands, as in the journal.
 */
export function joinOutcomes(
  predictions: readonly Prediction[],
  outcomes: readonly Outcome[]
): Resolved[] {
  const results = new Map(
    outcomes
      .filter((outcome) => outcome.settledTs >= outcome.closeTs)
      .map((outcome) => [outcome.ticker, outcome])
  )
  const unique = new Map<string, Prediction>()
  for (const row of predictions)
    if (!unique.has(row.id)) unique.set(row.id, row)
  const priced = new Map<string, number>()
  for (const row of unique.values())
    if (row.market !== null)
      priced.set(row.eventTicker, (priced.get(row.eventTicker) ?? 0) + 1)

  return Array.from(unique.values()).flatMap((prediction) => {
    const outcome = results.get(prediction.ticker)
    if (!outcome || prediction.ts >= outcome.closeTs) return []
    const together = priced.get(prediction.eventTicker) ?? 0
    const weight = prediction.market === null ? 0 : 1 / together
    const won = outcome.result === "yes" ? 1 : 0
    return [{ prediction, outcome, won, weight }]
  })
}
