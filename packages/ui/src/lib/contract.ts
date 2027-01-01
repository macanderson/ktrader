/**
 * The contract types the kit shows, copied from `@ktrader/core`.
 *
 * They belong in core. This package cannot type-check core yet: its TypeScript
 * preset wants file extensions on relative imports and core leaves them out.
 * `apps/web/lib/contract.test.ts` stops compiling the moment a copy differs from
 * its original. When the preset is fixed, this whole file becomes one
 * `export type { ... } from "@ktrader/core"`.
 */
import type { Micros, Price, Qty } from "@ktrader/core/units"

export type { Micros, Price, Qty }

export type Side = "yes" | "no"
export type MarketKind = "updown" | "above" | "range" | "other"

/** The part of `MarketSpec` that names a contract on screen. */
export interface MarketName {
  ticker: string
  kind: MarketKind
  title: string
  label: string
  openTs: number
  closeTs: number
  floorStrike: number | null
  capStrike: number | null
  /** How many decimals of a dollar the market settles on. Left out it is 2. */
  decimals?: number
  /** The coin the market is about, by its symbol: "ETH". Left out it is Bitcoin, or nobody knows it when the kind is "other". */
  coin?: string
}

export interface Quote {
  ticker: string
  ts: number
  provenTs?: number
  bid: Price | null
  bidQty: Qty
  ask: Price | null
  askQty: Qty
  last: Price | null
}

export type SizeTier = "retail" | "mid" | "whale" | "mega"

export interface ParentOrder {
  id: string
  ticker: string
  ts: number
  taker: Side
  qty: Qty
  avgPrice: number
  worstPrice: Price
  cost: Micros
  effective: Micros
  tier: SizeTier
  prints: number
  levels: number
  sweep: boolean
  tail: boolean
  direction: 1 | -1 | 0
  msToClose: number
}

export interface TierFlow {
  yes: Micros
  no: Micros
  orders: number
}

export interface FlowStats {
  ticker: string
  ts: number
  spanMs: number
  tiers: Record<SizeTier, TierFlow>
  imbalance: number
  sweeps: number
  ordersPerSecond: number
  tailCost: Micros
}

export type NoTradeReason =
  | "fair_price"
  | "unproven"
  | "no_quote"
  | "wide_spread"
  | "stale_data"
  | "no_model"
  | "just_opened"
  | "closing"
  | "news_window"
  | "no_room"

export type Verdict =
  | {
      kind: "trade"
      side: Side
      price: Price
      maxPrice: Price
      edge: number
      contracts: number
    }
  | { kind: "wait"; reason: NoTradeReason }

export interface Score {
  ticker: string
  ts: number
  model: number | null
  market: number | null
  blended: number | null
  modelWeight: number
  edgeYes: number | null
  edgeNo: number | null
  verdict: Verdict
}

export type Confidence =
  "against" | "unproven" | "unknown" | "margin" | "backed"

/** What a plan's odds are made of, as chances of its `finish`. */
export interface Basis {
  ktrader: number | null
  kalshi: number | null
  weight: number
  low: number | null
  high: number | null
  confidence: Confidence
}

export interface Plan {
  finish: Side
  finishOdds: number
  side: Side
  odds: number
  edge: number | null
  buyUpTo: Price | null
  sellFrom: Price | null
  proven: boolean
  basis: Basis
}

/** One contract with both sets of odds: the fields of `ContractView` a row shows. */
export interface ContractRow {
  spec: MarketName
  quote: Quote | null
  score: Score
  plan: Plan | null
}

/** The last minute, when part of the settlement average is already known. */
export interface Settling {
  readings: number
  average: number
  needed: number | null
}

/** Chance that the hour ends between two neighbouring strikes. */
export interface Bucket {
  from: number | null
  to: number | null
  model: number | null
  market: number | null
}

export type StopReason =
  | "stopped_by_owner"
  | "daily_loss"
  | "total_loss"
  | "drawdown"
  | "stale_data"
  | "too_many_errors"
  | "unknown_order"
  | "position_mismatch"
  | "expired"
  | "shutdown"

export type BacktestVerdict =
  "loses" | "too_few" | "could_be_luck" | "promising"

export interface EquityPoint {
  ts: number
  pnl: Micros
}

export interface CalibrationBin {
  from: number
  to: number
  n: number
  predicted: number
  actual: number
  low: number
  high: number
}

export type FeedState = "connecting" | "live" | "delayed" | "down"

export interface FeedHealth {
  id: string
  label: string
  state: FeedState
  lastTs: number | null
  delayMs: number | null
  /** When the last message came that says how late it is. */
  delayTs?: number
  clockGapMs?: number
  note: string | null
}
