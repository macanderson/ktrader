/**
 * What the learner looks at when it corrects Kalshi's odds.
 *
 * Everything here is known at the moment of the prediction. The values are saved
 * with the prediction and learning uses the saved ones. So the list and the
 * scaling may never change quietly: any change needs a new `FEATURE_VERSION`.
 */
import type { FlowStats, TierFlow } from "../flow"
import type { Lookback } from "../engine"
import { impliedOdds } from "../market"
import type { MarketSpec, Quote } from "../market"
import { coinOf, modelOf } from "../pricing/volatility-coins"
import type { FairValue } from "../score"
import { newYork } from "../time"
import { CENT, DOLLAR } from "../units"
import { logit } from "./odds"

export const FEATURE_VERSION = 1

/** Every value runs from about -1 to 1. Unless noted, plus means "in favour of YES", and unknown is 0. */
export const FEATURES = [
  /** Always 1: lets the learner lean one way overall. */
  "constant",
  /** 1 when the contract opens, -1 when it closes. */
  "time_left",
  /** How far the coin is from the strike in standard deviations, whichever side: 0 at the strike, 1 far away. */
  "distance",
  /** Kalshi's log-odds. */
  "market_odds",
  /** ktrader's log-odds minus Kalshi's. The only place where ktrader's own opinion comes in. */
  "model_gap",
  /** The previous 15-minute window's move. */
  "last_window",
  /** The coin's move over the last 10 seconds, minute and five minutes, against a normal move. */
  "momentum_10s",
  "momentum_60s",
  "momentum_300s",
  /** Gap between the best prices: 0 at 1¢, 1 when it is wide. */
  "spread",
  /** Which side the big and the small orders bought over the last minute. */
  "whale_flow",
  "retail_flow",
  /** The coin's volatility against its own ordinary day: 0 is ordinary, 1 is wild. */
  "volatility",
  /** The hour of the day in New York, as a point on a clock face. */
  "hour_sin",
  "hour_cos",
  /** Kalshi's log-odds again, early against late and near against far: is it too sure of itself? */
  "odds_x_time",
  "odds_x_distance",
] as const

export type FeatureName = (typeof FEATURES)[number]

export interface FeatureInputs {
  ts: number
  spec: MarketSpec
  quote: Pick<Quote, "bid" | "ask">
  /** From the pricing model. */
  fair: Pick<FairValue, "yes" | "z">
  /** The coin's index so many seconds ago; 0 is now. */
  index: Lookback["index"]
  /** Size of a normal 15-minute move right now, in dollars. */
  sd15m: number | null
  /** The previous window's move in standard deviations. Null for the hourly markets. */
  lastWindowSd: number | null
  /** Flow over the last 60 seconds. */
  flow: Pick<FlowStats, "tiers"> | null
}

/** Orders worth less than this in total say little about which side is being bought. */
const FEW_DOLLARS = 1_000 * DOLLAR

/** Squeezes a number of standard deviations into -1..1. */
const squeeze = (sds: number): number => Math.tanh(sds / 2)

/** Which way the coin has to move for YES to become more likely. */
function helpfulMove(spec: MarketSpec, index: number): 1 | 0 | -1 {
  if (spec.kind === "updown" || spec.kind === "above") return 1
  if (spec.kind === "other") return 0
  if (spec.floorStrike !== null && index < spec.floorStrike) return 1
  if (spec.capStrike !== null && index > spec.capStrike) return -1
  return 0
}

function lean(...flows: TierFlow[]): number {
  const yes = flows.reduce((sum, flow) => sum + flow.yes, 0)
  const no = flows.reduce((sum, flow) => sum + flow.no, 0)
  return (yes - no) / (yes + no + FEW_DOLLARS)
}

/** The learner's inputs in `FEATURES` order. */
export function buildFeatures(inputs: FeatureInputs): number[] {
  const { ts, spec, quote, fair, index, sd15m, lastWindowSd, flow } = inputs
  const now = index(0)
  const market = impliedOdds(quote)

  const life = (spec.closeTs - ts) / (spec.closeTs - spec.openTs)
  const timeLeft = 2 * Math.min(1, Math.max(0, life)) - 1
  const distance = squeeze(Math.abs(fair.z))
  const marketOdds = market === null ? 0 : logit(market) / 4

  const momentum = (seconds: number): number => {
    const then = index(seconds)
    if (now === null || then === null || !sd15m) return 0
    const normal = sd15m * Math.sqrt(seconds / 900)
    return helpfulMove(spec, now) * squeeze((now - then) / normal)
  }
  const { hour, minute } = newYork(ts)
  const clock = (2 * Math.PI * (hour + minute / 60)) / 24
  // Every coin is measured against its own ordinary day. A coin without numbers has none, and its value is 0.
  const ordinary = modelOf(coinOf(spec))?.ordinaryMove

  const values: Record<FeatureName, number> = {
    constant: 1,
    time_left: timeLeft,
    distance,
    market_odds: marketOdds,
    model_gap: market === null ? 0 : Math.tanh(logit(fair.yes) - logit(market)),
    last_window: squeeze(lastWindowSd ?? 0),
    momentum_10s: momentum(10),
    momentum_60s: momentum(60),
    momentum_300s: momentum(300),
    spread:
      quote.bid === null || quote.ask === null
        ? 0
        : Math.tanh((quote.ask - quote.bid - CENT) / (2 * CENT)),
    whale_flow: flow ? lean(flow.tiers.whale, flow.tiers.mega) : 0,
    retail_flow: flow ? lean(flow.tiers.retail) : 0,
    volatility:
      now === null || !sd15m || !ordinary
        ? 0
        : Math.tanh(Math.log(sd15m / now / ordinary)),
    hour_sin: Math.sin(clock),
    hour_cos: Math.cos(clock),
    odds_x_time: marketOdds * timeLeft,
    odds_x_distance: marketOdds * distance,
  }
  // A broken input must not get into the journal, where it would spoil learning for good.
  return FEATURES.map((name) =>
    Number.isFinite(values[name]) ? Math.min(1, Math.max(-1, values[name])) : 0
  )
}

/**
 * How far the coin moved when a prediction was made, as a multiple of its ordinary day: what `volatility` was
 * worked out from. Null when nobody knew, and in features of another version.
 */
export function livelinessOf(
  features: readonly number[],
  version: number
): number | null {
  const kept = features[FEATURES.indexOf("volatility")]
  return version !== FEATURE_VERSION || kept === undefined || kept === 0
    ? null
    : Math.exp(Math.atanh(kept))
}
