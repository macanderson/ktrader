/**
 * The prediction journal. A prediction is written before the result is known and
 * never edited; the outcome is a separate record. Every later claim about how
 * good the odds are comes from joining the two.
 */
import type { Confidence } from "./desk"
import type { SizeTier } from "./flow"
import type { MarketKind, Side } from "./market"
import type { Verdict } from "./score"
import type { Micros, Price } from "./units"

/**
 * What the card said about a contract when the prediction was made: the parts of
 * the plan that are scored afterwards. Prices are those of `side`, not YES prices.
 */
export interface SavedPick {
  /** The result ktrader thought was more likely. */
  finish: Side
  /** The side to buy. */
  side: Side
  /** The most to pay for it. Null when no price was worth paying. */
  buyUpTo: Price | null
  /** Where to sell again. Null when it was better to hold. */
  sellFrom: Price | null
  confidence: Confidence
}

/** What a coin cost on one exchange when a prediction was made. It is not the index that settles the contract. */
export interface SavedSpot {
  /** The middle between the best bid and the best ask, in dollars. */
  price: number
  /** The exchange: "kraken". */
  venue: string
  /** When the quote reached us. */
  ts: number
}

export interface Prediction {
  /** `<ticker>@<minute>`: writing the same one twice changes nothing. */
  id: string
  ticker: string
  eventTicker: string
  seriesTicker: string
  kind: MarketKind
  ts: number
  closeTs: number
  floorStrike: number | null
  capStrike: number | null
  /** Bitcoin when the prediction was made. The official index may be used but not kept, so storage makes it null. */
  index: number | null
  indexSource: "official" | "estimate"
  /** Null in predictions from before it was saved, and when no exchange had a fresh price. */
  spot: SavedSpot | null
  bid: Price | null
  ask: Price | null
  /**
   * Odds of YES, which is UP in an up-or-down market: ktrader's own, Kalshi's, and the
   * blend the verdict used. `model` and `blended` are null for a series that ktrader has no
   * odds for. Where only `market` is null, `blended` is `model`.
   */
  model: number | null
  market: number | null
  blended: number | null
  verdict: Verdict
  /** Null in predictions from before picks were saved. */
  pick: SavedPick | null
  /** What the odds rested on, exactly as it was, in `FEATURES` order. Later learning uses these and never works them out again. */
  features: number[]
  featureVersion: number
  modelVersion: string
}

export interface Outcome {
  ticker: string
  eventTicker: string
  seriesTicker: string
  kind: MarketKind
  openTs: number
  closeTs: number
  floorStrike: number | null
  capStrike: number | null
  /** The index average the market settled on. */
  settledAt: number | null
  result: Side
  /** Contracts traded, in whole contracts. */
  volume: number
  settledTs: number
}

/** What one size class did in one finished market, and how it turned out. */
export interface TierResult {
  ticker: string
  closeTs: number
  tier: SizeTier
  orders: number
  /** Dollars spent on each side. */
  yes: Micros
  no: Micros
  /** What the class made after fees if everything was held to the result. */
  profit: Micros
  /** Size-weighted price move in their favour 60 seconds after each order, in price units. */
  after60s: number | null
}

/** ktrader's own odds, Kalshi's price, or both combined. */
export type OddsSource = "blended" | "kalshi" | "model"

/** How well one source of odds has done. Lower scores are better. */
export interface ScoreLine {
  source: OddsSource
  label: string
  n: number
  /** Independent days behind the numbers. */
  days: number
  brier: number
  logLoss: number
  /** Log loss minus Kalshi's on the same predictions, and the half-width of its 95% interval. Below zero beats Kalshi. */
  versusMarket: number
  margin: number
}

export interface CalibrationBin {
  from: number
  to: number
  n: number
  /** Average odds given, and how often YES really won. */
  predicted: number
  actual: number
  /** 95% interval for `actual`. */
  low: number
  high: number
}

/** What buying at the price a pick named would have made, one contract each time, held to the result. */
export interface PickBuying {
  /** Picks that named a price to buy at. */
  priced: number
  /** Those whose side was on offer at that price or less in a later minute. The others would have bought nothing. */
  bought: number
  /** Trading days with something bought. */
  days: number
  /** Average per bought contract after the fee, in price units. Null when nothing was bought. */
  made: number | null
  /** Half-width of its 95% interval. Null with fewer than two days. */
  margin: number | null
  /** Whether that is enough to go on, by the same bar as a backtest. */
  hasEnough: boolean
}

/** How the picks of one confidence turned out. */
export interface PickLine {
  /** Null for all picks together. */
  confidence: Confidence | null
  /** Settled contracts: one pick of each. */
  contracts: number
  /** Independent trading days behind the numbers. */
  days: number
  /** How often the likely finish was the result, with its 95% interval. */
  right: number
  low: number
  high: number
  /** How often it should have been, by the odds on the card. */
  expected: number
  /** Whether that is enough to go on, by the same bar as a backtest. */
  hasEnough: boolean
  buying: PickBuying
}

export interface PickRecord {
  all: PickLine
  /** One for every confidence that was given, the strongest first. */
  lines: PickLine[]
}
