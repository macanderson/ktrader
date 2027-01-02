/** Made-up rows for the tests. None of the numbers is market data. */
import type {
  BacktestStats,
  Fill,
  MarketBars,
  NewsItem,
  Order,
  Outcome,
  ParentOrder,
  Prediction,
  Rule,
  SizeTier,
  TierResult,
  TrialRecord,
} from "@ktrader/core"
import { DEFAULT_LIMITS } from "@ktrader/core"
import type { BenchMove } from "@ktrader/core/bench/moves"
import { predictionId } from "@ktrader/core/records/prediction"
import { toBody } from "@ktrader/core/strategy/body"
import type { VersionWish } from "@ktrader/core/strategy/record"

import type { ReadingWish } from "../experiment-readings"
import type { ExperimentWish } from "../experiments"
import type { OldExperiment } from "../experiments-import"
import type { BotRun } from "../personal"
import type { predictions } from "../schema"
import type { StrategyWish } from "../strategies"

const MINUTE = 60_000
/** A quarter past eight in the morning in New York, on a winter Monday. */
export const NOW = Date.UTC(2026, 11, 28, 13, 15)

export const prediction = (changes: Partial<Prediction> = {}): Prediction => {
  const ticker = changes.ticker ?? "TEST-A"
  const ts = changes.ts ?? NOW
  return {
    id: predictionId(ticker, ts),
    ticker,
    eventTicker: "TEST",
    seriesTicker: "TESTS",
    kind: "updown",
    ts,
    closeTs: ts + 5 * MINUTE,
    floorStrike: 50_000.25,
    capStrike: null,
    index: 50_012.34,
    indexSource: "estimate",
    spot: { price: 50_011.5, venue: "kraken", ts: ts - 250 },
    bid: 5_600,
    ask: 5_700,
    model: 0.1 + 0.2,
    market: 0.565,
    blended: 1 / 3,
    verdict: { kind: "wait", reason: "fair_price" },
    pick: {
      finish: "no",
      side: "yes",
      buyUpTo: 5_400,
      sellFrom: null,
      confidence: "unproven",
    },
    features: [1, -0.1, 1 / 3, 5e-324, 0],
    featureVersion: 1,
    modelVersion: "test-1",
    ...changes,
  }
}

/** A row that makes ktrader's journal follow a contract, so that its result has to be there one day. */
export const followed = (
  ticker: string,
  ts = NOW
): typeof predictions.$inferInsert => ({
  ...{ ticker, ts, eventTicker: "TEST", seriesTicker: "TESTS" },
  ...{ closeTs: ts + 5 * MINUTE, minute: Math.floor(ts / MINUTE) },
  ...{ kind: "updown", indexSource: "estimate", verdict: "fair_price" },
  ...{ model: 0.5, blended: 0.5, features: [] },
  ...{ featureVersion: 1, modelVersion: "test-1" },
})

/** The first row of a leg in the log of the bench. */
export const benchMove = (changes: Partial<BenchMove> = {}): BenchMove => ({
  ...{ hash: "a".repeat(64), series: "TESTS", version: "sample@1" },
  ...{ name: "Sample 1", experiment: "sample-exit-65" },
  ...{ n: 1, from: null, to: "live", at: NOW, by: "bench-moves" },
  condition: "real_bot_trades_it",
  numbers: { stakePercent: 40.5, stakeBeganAtPercent: 25 },
  why: '"Heron" has it with real money.',
  ...{ candidate: 3, bots: ["b1", "b2"] },
  ...changes,
})

export const outcome = (changes: Partial<Outcome> = {}): Outcome => {
  const closeTs = changes.closeTs ?? NOW + 5 * MINUTE
  return {
    ticker: "TEST-A",
    eventTicker: "TEST",
    seriesTicker: "TESTS",
    kind: "updown",
    openTs: closeTs - 15 * MINUTE,
    closeTs,
    floorStrike: 50_000.25,
    capStrike: null,
    settledAt: 50_020.5,
    result: "yes",
    volume: 12_345.67,
    settledTs: closeTs + MINUTE,
    ...changes,
  }
}

export const tierResult = (
  tier: SizeTier,
  changes: Partial<TierResult> = {}
): TierResult => ({
  ticker: "TEST-A",
  closeTs: NOW + 5 * MINUTE,
  tier,
  orders: 10,
  yes: 3_000_000,
  no: 1_000_000,
  profit: -250_001,
  after60s: 12.5,
  ...changes,
})

export const whaleOrder = (
  changes: Partial<ParentOrder> = {}
): ParentOrder => ({
  id: "print-1",
  ticker: "TEST-A",
  ts: NOW,
  taker: "no",
  qty: 1_000_050,
  avgPrice: 5_633.25,
  worstPrice: 5_600,
  cost: 4_367_000_000,
  effective: 4_367_000_000,
  tier: "whale",
  prints: 12,
  levels: 2,
  sweep: false,
  tail: false,
  direction: -1,
  msToClose: 300_000,
  ...changes,
})

export const newsItem = (changes: Partial<NewsItem> = {}): NewsItem => ({
  id: "news-1",
  ts: NOW - MINUTE,
  seenTs: NOW,
  source: "Test wire",
  title: "Nothing happened, “again” 📈",
  url: "https://example.com/1",
  impact: 2,
  topics: ["rates", "market"],
  ...changes,
})

export const RULE: Rule = {
  version: 1,
  market: "updown",
  entry: { kind: "edge", minEdge: 2, odds: "blended" },
  filters: {
    secondsLeft: { min: 60, max: 600 },
    price: { min: 10, max: 90 },
    maxSpread: 3,
    hours: { from: 9, to: 17 },
    skipNews: true,
  },
  order: { kind: "wait", offset: 1, cancelAfter: 30, cancelOnMove: null },
  exit: {
    target: 10,
    stop: null,
    after: null,
    beforeClose: 20,
    onReversal: false,
    targetStyle: "wait",
  },
  size: { kind: "kelly", fraction: 0.25, maxDollars: 20 },
  maxEntries: 1,
  cooldown: 0,
}

const STATS: BacktestStats = {
  trades: 120,
  markets: 110,
  days: 30,
  net: -12.5,
  margin: 40,
  t: -0.6,
  winRate: 0.48,
  avgPaid: 5_100,
  pnl: -1_500_000,
  fees: 900_000,
  maxDrawdown: 4_000_000,
  worstDay: -2_000_000,
  bestDay: 1_000_000,
}

export const trial = (
  changes: Partial<Omit<TrialRecord, "userId">> = {}
): Omit<TrialRecord, "userId" | "ruleHash"> => ({
  id: "trial-1",
  ts: NOW,
  datasetId: "windows",
  datasetVersion: "v1",
  rule: RULE,
  reaction: { kind: "bot", delayMs: 250 },
  locked: false,
  stats: STATS,
  verdict: "loses",
  ...changes,
})

export const order = (changes: Partial<Order> = {}): Order => ({
  clientId: "order-1",
  ticker: "TEST-A",
  book: "bid",
  price: 5_600,
  qty: 1_000,
  tif: "gtc",
  postOnly: true,
  reduceOnly: false,
  expiresTs: NOW + 2 * MINUTE,
  reason: "Test",
  orderId: null,
  status: "pending",
  filledQty: 0,
  avgPrice: null,
  fees: 0,
  createdTs: NOW,
  updatedTs: NOW,
  error: null,
  ...changes,
})

export const fill = (changes: Partial<Fill> = {}): Fill => ({
  id: "fill-1",
  orderId: "exchange-1",
  clientId: "order-1",
  ticker: "TEST-A",
  book: "bid",
  price: 5_600,
  qty: 300,
  maker: true,
  fee: 0,
  ts: NOW + 1_000,
  ...changes,
})

/** A finished 15-minute window in one-minute bars. */
export function bars(ticker: string, openTs: number): MarketBars {
  const steps = 15
  return {
    ticker,
    kind: "updown",
    openTs,
    closeTs: openTs + steps * MINUTE,
    floorStrike: 50_000.25,
    capStrike: null,
    result: "no",
    stepMs: MINUTE,
    bid: new Uint16Array(steps).fill(5_600),
    ask: new Uint16Array(steps).fill(5_700),
    low: new Uint16Array(steps).fill(5_500),
    high: new Uint16Array(steps).fill(5_800),
    odds: new Uint16Array(steps).fill(5_700),
    bigNet: new Float32Array(steps),
    index: new Float64Array(steps).fill(50_010.75),
    history: new Float64Array(30).fill(49_990.5),
    expectedMove: 0.0015,
    lastWindowSd: -0.5,
  }
}

export const run = (changes: Partial<BotRun> = {}): BotRun => ({
  id: "run-1",
  mode: "paper",
  plan: { kind: "rule", rule: RULE, counted: false, checksum: null },
  limits: DEFAULT_LIMITS,
  limitChanges: [],
  startedTs: NOW,
  updatedTs: NOW,
  endedTs: null,
  stopReason: null,
  pnl: 0,
  fees: 0,
  ...changes,
})

/** An experiment that nobody ran: no result of ktrader's research is in this repository. */
export const experimentWish = (
  changes: Partial<ExperimentWish> = {}
): ExperimentWish => ({
  id: "sample-exit-65",
  title: "A sample exit",
  question: "Does the sample rule earn more when it sells early?",
  hypothesis: "Selling at 65 cents earns 1 cent a contract more.",
  subject: "sample-rule",
  variation: { exit: "bid<=65", delaySeconds: 1 },
  data: { source: "made-up books", from: "2026-11-01", to: "2026-11-30" },
  links: {},
  registeredBy: "cli",
  seen: [],
  ...changes,
})

export const readingWish = (
  changes: Partial<ReadingWish> = {}
): ReadingWish => ({
  experimentId: experimentWish().id,
  kind: "judge",
  dataFrom: "2026-11-01",
  dataTo: "2026-11-30",
  metric: "net per contract",
  unit: "cents",
  value: 0.1 + 0.2,
  margin: 0.5,
  baselineValue: -1.25,
  sampleCount: 40,
  sampleDays: 30,
  versionsTried: 3,
  luckShare: 0.04,
  passed: true,
  provenance: "lab",
  program: "sample.py",
  commit: "0123abc",
  runUrl: "https://example.com/run/1",
  outputSha256: "ab".repeat(32),
  note: null,
  by: "tester",
  corrects: null,
  ...changes,
})

export const strategyWish = (
  changes: Partial<StrategyWish> = {}
): StrategyWish => ({
  id: "sample-strategy",
  name: "A sample strategy",
  thesis: "Made-up markets are kind.",
  payer: null,
  contractTypeId: "test-15m",
  originExperimentId: null,
  ...changes,
})

/** Another `cooldown` is another body, and so another version. */
export const versionWish = (
  cooldown: number,
  changes: Partial<VersionWish> = {}
): VersionWish => ({
  body: toBody({ ...RULE, cooldown }, "test-15m"),
  name: `Waits ${cooldown}`,
  note: "",
  parentVersionId: null,
  by: "tester",
  ...changes,
})

/** A line of the old record (`experiments-import.ts`), one variant of the study `partOf` when that is given. */
export const oldExperiment = (
  line: number,
  partOf?: string
): OldExperiment => ({
  id: `old-${String(line)}`,
  title: `Line ${String(line)}`,
  question: "Does it pay?",
  hypothesis: "Does it pay?",
  subject: "old-rule",
  variation: { line },
  data: { source: "the old record", from: null, to: null },
  status: "done",
  verdict: "fails",
  result: "It lost 1 cent.",
  luck: null,
  links: {},
  imported: {
    ...{ file: "notes/old.md", line, date: `2026-12-${String(20 + line)}` },
    ...(partOf !== undefined && { partOf }),
  },
})
