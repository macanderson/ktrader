/**
 * Made-up numbers for the gallery. None of them is real market data, and only
 * the gallery may import this file. The clock is frozen at 2:23:18 PM New York
 * time on 9 December 2026, so every countdown stands still.
 */
import type {
  Alert,
  BacktestResult,
  BacktestStats,
  BacktestTrade,
  BotStatus,
  Bucket,
  CalendarEvent,
  CalibrationBin,
  ContractView,
  Desk,
  EquityPoint,
  FeedHealth,
  FlowStats,
  HourView,
  MarketSpec,
  NewsItem,
  NoTradeReason,
  Order,
  Outcome,
  ParentOrder,
  PathPoint,
  PickLine,
  PickRecord,
  Plan,
  Prediction,
  Print,
  Quote,
  Price,
  Rule,
  Score,
  ScoreLine,
  Side,
  SourceStatus,
  TrialRecord,
  Verdict,
  WindowView,
} from "@ktrader/core"
import {
  BOT_REACTION,
  CONTRACT,
  DEFAULT_LIMITS,
  feePerContract,
  normCdf,
  opposite,
  PRICE_ONE,
} from "@ktrader/core"
import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import type { AccountResult } from "@ktrader/core/account"
import { createFlowTracker } from "@ktrader/core/flow/stats"
import { planOf } from "@ktrader/core/plan"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { createRandom } from "@ktrader/core/testing/random"
import { formatEvent, formatMarket } from "@ktrader/kalshi/tickers"
import type { EdgeChartPoint } from "@ktrader/ui/kit/edge-chart"

import type { Accounts } from "@/app/bot/api"
import type { TierRecord } from "@/lib/records"

export const SAMPLE_NOW = Date.UTC(2026, 11, 9, 19, 23, 18)
const SECOND = 1000
const MINUTE = 60 * SECOND
const DAY = 86_400_000
const OPEN = Date.UTC(2026, 11, 9, 19, 15)
const CLOSE = Date.UTC(2026, 11, 9, 19, 30)
/** When the largest order of the window came in. */
const MEGA_TS = SAMPLE_NOW - 271 * SECOND
const HOUR_CLOSE = Date.UTC(2026, 11, 9, 20)
const STRIKE = 50_075.22
const PRICE = 50_113.42

const cents = (value: number) => Math.round(value * 100)
const dollars = (value: number) => Math.round(value * 1_000_000)

const windowTicker = (closeTs: number) =>
  formatMarket({ series: "KXBTC15M", closeTs, strike: { kind: "updown" } })

const FLAT_FEES: MarketSpec["fees"] = { kind: "quadratic", multiplier: 1 }

export const windowSpec: MarketSpec = {
  ticker: windowTicker(CLOSE),
  eventTicker: formatEvent("KXBTC15M", CLOSE),
  seriesTicker: "KXBTC15M",
  kind: "updown",
  title: "Bitcoin up or down in 15 minutes?",
  label: "Up",
  openTs: OPEN,
  closeTs: CLOSE,
  floorStrike: STRIKE,
  capStrike: null,
  floorInclusive: true,
  bands: [{ from: 100, to: 9900, step: 100 }],
  fees: FLAT_FEES,
  shard: 0,
  status: "open",
  result: null,
  settledAt: null,
}

const nextSpec: MarketSpec = {
  ...windowSpec,
  ticker: windowTicker(CLOSE + 15 * MINUTE),
  eventTicker: formatEvent("KXBTC15M", CLOSE + 15 * MINUTE),
  openTs: CLOSE,
  closeTs: CLOSE + 15 * MINUTE,
  floorStrike: null,
  status: "unopened",
}

const quoteOf = (
  ticker: string,
  bid: number | null,
  ask: number | null
): Quote => ({
  ticker,
  ts: SAMPLE_NOW,
  bid: bid === null ? null : cents(bid),
  bidQty: 41_200,
  ask: ask === null ? null : cents(ask),
  askQty: 38_500,
  last: ask === null ? null : cents(ask),
})

/** Both edges after the fee, worked out the way the engine does. `chance` is from 0 to 1. */
const edgesOf = (chance: number | null, { bid, ask }: Quote) => {
  const edge = (odds: number, price: Price) =>
    Math.round(
      odds * PRICE_ONE - price - feePerContract(price, FLAT_FEES, "taker")
    )
  return {
    edgeYes: chance === null || ask === null ? null : edge(chance, ask),
    edgeNo:
      chance === null || bid === null ? null : edge(1 - chance, opposite(bid)),
  }
}

const scoreOf = (
  quote: Quote,
  odds: Pick<Score, "model" | "blended" | "modelWeight">,
  verdict: Verdict
): Score => ({
  ticker: quote.ticker,
  ts: SAMPLE_NOW,
  ...odds,
  market:
    quote.bid === null || quote.ask === null
      ? null
      : (quote.bid + quote.ask) / 2 / PRICE_ONE,
  ...edgesOf(odds.blended, quote),
  verdict,
})

/** The sample's doubt about its odds. Small, so that every sample call clears it. */
const ODDS_ERROR = 0.005

/** ktrader's plan for a sample, by the engine's own rules. */
export const samplePlan = (
  spec: MarketSpec,
  quote: Quote,
  { ts, model, blended, modelWeight }: Score
): Plan | null =>
  planOf({
    now: ts,
    spec,
    quote,
    fair:
      model === null
        ? null
        : {
            ticker: spec.ticker,
            ts,
            yes: model,
            expected: PRICE,
            sd: 96,
            z: 0,
          },
    blended,
    modelWeight,
    oddsError: blended === null ? null : ODDS_ERROR,
  })

export const windowQuote = quoteOf(windowSpec.ticker, 53, 55)
export const upScore = scoreOf(
  windowQuote,
  { model: 0.67, blended: 0.63, modelWeight: 0.6 },
  {
    kind: "trade",
    side: "yes",
    price: cents(55),
    maxPrice: cents(58),
    edge: cents(6.27),
    contracts: 160,
  }
)

export const downQuote = quoteOf(windowSpec.ticker, 41, 42)
export const downScore = scoreOf(
  downQuote,
  { model: 0.29, blended: 0.34, modelWeight: 0.6 },
  {
    kind: "trade",
    side: "no",
    price: cents(59),
    maxPrice: cents(61),
    edge: cents(5.31),
    contracts: 85,
  }
)

/** Near the end one side is almost certain, and Kalshi trades in tenths of a cent. */
export const decidedQuote = quoteOf(windowSpec.ticker, 99.5, 99.6)
export const decidedScore = scoreOf(
  decidedQuote,
  { model: 0.991, blended: 0.993, modelWeight: 0.6 },
  { kind: "wait", reason: "fair_price" }
)

export const emptyQuote = quoteOf(windowSpec.ticker, null, null)
export const waitScore = (reason: NoTradeReason): Score =>
  reason === "no_quote"
    ? scoreOf(
        emptyQuote,
        { model: 0.56, blended: null, modelWeight: 0.3 },
        { kind: "wait", reason }
      )
    : scoreOf(
        windowQuote,
        {
          model: 0.56,
          blended: reason === "unproven" ? 0.54 : 0.55,
          modelWeight: reason === "unproven" ? 0 : 0.3,
        },
        { kind: "wait", reason }
      )

/** A wandering line that starts at the target and is at the current price at `until`. */
const pathUntil = (until: number): PathPoint[] => {
  const next = createRandom(11).uniform
  const seconds = (until - OPEN) / SECOND
  let walk = 0
  const walked = Array.from({ length: seconds + 1 }, () => {
    walk += (next() - 0.5) * 9 - walk * 0.004
    return walk
  })
  const end = walked.at(-1) ?? 0
  return walked.map((value, i) => {
    const ts = OPEN + i * SECOND
    const share = i / seconds
    const index =
      STRIKE +
      value -
      end * share +
      (PRICE - STRIKE) * share +
      Math.sin(Math.min(1, share * 2.6) * Math.PI) * -26
    // The closer the end, the less Bitcoin can still move, and the closer Kalshi's price gets to ours.
    const left = (CLOSE - ts) / (CLOSE - SAMPLE_NOW)
    const model = normCdf((index - STRIKE) / (87 * Math.sqrt(left)))
    const pull = left > 1 ? 0.25 : 1 - 0.75 * left
    return {
      ts,
      index,
      model,
      market: Math.round((0.5 + (model - 0.5) * pull) * 100) / 100,
    }
  })
}

export const samplePath = pathUntil(SAMPLE_NOW)

/**
 * Made-up trades, read by the same code that reads the real ones. The orders in
 * the list and the totals beside it cannot disagree that way.
 */
const tape = createFlowTracker()
tape.follow([windowSpec])

const buyOf = (
  id: string,
  ts: number,
  taker: Side,
  quantity: number,
  prices: number[]
): Print[] =>
  prices.map((price, level) => ({
    id: `${id}-${level}`,
    ticker: windowSpec.ticker,
    ts,
    price: cents(price),
    qty: Math.round((quantity * 100) / prices.length),
    taker,
    block: false,
  }))

/** Newest first. Large orders lean towards YES here and small ones towards NO. */
export const sampleOrders: ParentOrder[] = (() => {
  const next = createRandom(13).uniform
  const prints = buyOf("mega", MEGA_TS, "yes", 12_000, [49, 50, 51])
  for (let i = 0, ts = OPEN + 900; ts < SAMPLE_NOW; i++) {
    const roll = next()
    const [least, most, likesYes] =
      roll > 0.98
        ? [2300, 4800, 0.8]
        : roll > 0.9
          ? [650, 1700, 0.6]
          : [0.3, 240, 0.4]
    const taker = next() < likesYes ? "yes" : "no"
    const best = 50 + Math.round(next() * 5)
    const levels = least < 650 ? 1 : 1 + Math.floor(next() * 4)
    const prices = Array.from({ length: levels }, (_, level) =>
      taker === "yes" ? best + level : best - level
    )
    // Most orders sit near the small end of their class.
    const quantity = least + next() ** 3 * (most - least)
    prints.push(...buyOf(`${i}`, ts, taker, quantity, prices))
    ts += Math.round(150 + next() * 1300)
  }
  return tape.add(prints).reverse()
})()

const flowOver = (spanMs: number): FlowStats => {
  const stats = tape.stats(windowSpec.ticker, spanMs, SAMPLE_NOW)
  if (!stats) throw new Error("The sample window has no tape.")
  return stats
}

export const sampleFlow = {
  minute: flowOver(MINUTE),
  five: flowOver(5 * MINUTE),
  all: flowOver(0),
}

const tradeAt = (
  side: "yes" | "no",
  price: number,
  edge: number
): Extract<Verdict, { kind: "trade" }> => ({
  kind: "trade",
  side,
  price: cents(price),
  maxPrice: cents(price + 2),
  edge: cents(edge),
  contracts: 40,
})

/** The sample's own bar for a call. The real one depends on the record so far. */
const LEAST_EDGE = cents(3)

const contract = (
  spec: MarketSpec,
  bid: number | null,
  ask: number | null,
  percent: number
): ContractView => {
  const quote = quoteOf(spec.ticker, bid, ask)
  const odds = percent / 100
  // The engine weighs its odds against Kalshi's price, and that takes a buyer and a seller.
  const blended = bid === null || ask === null ? null : odds
  const { edgeYes, edgeNo } = edgesOf(blended, quote)
  const side = (edgeNo ?? -Infinity) > (edgeYes ?? -Infinity) ? "no" : "yes"
  const edge = (side === "yes" ? edgeYes : edgeNo) ?? 0
  const price = side === "yes" ? (ask ?? 0) : 100 - (bid ?? 0)
  const score = scoreOf(
    quote,
    { model: odds, blended, modelWeight: 1 },
    edge >= LEAST_EDGE
      ? tradeAt(side, price, edge / 100)
      : { kind: "wait", reason: blended === null ? "no_quote" : "fair_price" }
  )
  return {
    spec,
    quote,
    fair: {
      ticker: spec.ticker,
      ts: SAMPLE_NOW,
      yes: odds,
      expected: PRICE,
      sd: 260,
      z: 0,
    },
    score,
    plan: samplePlan(spec, quote, score),
  }
}

const levelTicker = (closeTs: number, level: number) =>
  formatMarket({
    series: "KXBTCD",
    closeTs,
    strike: { kind: "above", floor: level - 0.01 },
  })

const levelSpec = (closeTs: number, level: number): MarketSpec => ({
  ...windowSpec,
  ticker: levelTicker(closeTs, level),
  eventTicker: formatEvent("KXBTCD", closeTs),
  seriesTicker: "KXBTCD",
  kind: "above",
  title: "Bitcoin price above a level?",
  label: `$${level.toLocaleString("en-US")} or above`,
  openTs: closeTs - 60 * MINUTE,
  closeTs,
  floorStrike: level - 0.01,
  floorInclusive: false,
})

/** [level, bid, ask, ktrader's odds], in cents and percent. $49,700 and $49,600 contradict each other on purpose. */
const LEVELS: [number, number | null, number | null, number][] = [
  [51_300, null, 1, 0.1],
  [51_200, null, 1, 0.1],
  [51_100, null, 1, 0.2],
  [51_000, null, 1, 0.5],
  [50_900, null, 1, 1.0],
  [50_800, null, 1, 2.1],
  [50_700, 1, 2, 4.2],
  [50_600, 2, 4, 7.8],
  [50_500, 5, 7, 13],
  [50_400, 12, 14, 21],
  [50_300, 20, 22, 31],
  [50_200, 35, 37, 43],
  [50_100, 51, 53, 55],
  [50_000, 66, 68, 67],
  [49_900, 79, 81, 77],
  [49_800, 89, 91, 85],
  [49_700, 96, 97, 91.2],
  [49_600, 94, 95, 95.1],
  [49_500, 98, 99, 97.5],
  [49_400, 99, null, 98.8],
  [49_300, 99, null, 99.4],
  [49_200, 99, null, 99.7],
  [49_100, 99, null, 99.8],
  [49_000, 99, null, 99.9],
  [48_900, 99, null, 99.9],
]

/** [from, Kalshi's chance, ktrader's chance] of each $100 range. */
const RANGES: [number, number, number][] = [
  [48_900, 0, 0],
  [49_000, 0, 0.1],
  [49_100, 0.1, 0.1],
  [49_200, 0.1, 0.3],
  [49_300, 0.2, 0.6],
  [49_400, 0.6, 1.3],
  [49_500, 1.4, 2.4],
  [49_600, 3.0, 4.0],
  [49_700, 5.6, 6.0],
  [49_800, 9.3, 8.4],
  [49_900, 12.9, 10.4],
  [50_000, 15.4, 11.8],
  [50_100, 15.7, 12.2],
  [50_200, 13.7, 11.6],
  [50_300, 10.0, 9.9],
  [50_400, 6.5, 7.7],
  [50_500, 3.6, 5.6],
  [50_600, 1.7, 3.6],
  [50_700, 0.8, 2.1],
  [50_800, 0.3, 1.1],
  [50_900, 0.1, 0.5],
  [51_000, 0.1, 0.3],
  [51_100, 0, 0.1],
  [51_200, 0, 0],
]

const buckets: Bucket[] = [
  { from: null, to: 48_900, model: 0.001, market: 0 },
  ...RANGES.map(([from, market, model]) => ({
    from,
    to: from + 100,
    model: model / 100,
    market: market / 100,
  })),
  { from: 51_300, to: null, model: 0.001, market: 0 },
]

/** What is left when Kalshi lists only a few levels and ktrader has no forecast yet. */
export const fewBuckets: Bucket[] = [
  { from: null, to: 49_900, model: null, market: 0.21 },
  { from: 49_900, to: 50_000, model: null, market: 0.13 },
  { from: 50_000, to: 50_100, model: null, market: 0.15 },
  { from: 50_100, to: 50_200, model: null, market: 0.16 },
  { from: 50_200, to: 50_300, model: null, market: 0.14 },
  { from: 50_300, to: null, model: null, market: 0.21 },
]

const rangeSpec = (closeTs: number, from: number): MarketSpec => ({
  ...levelSpec(closeTs, from),
  ticker: formatMarket({
    series: "KXBTC",
    closeTs,
    strike: { kind: "range", middle: from + 50 },
  }),
  eventTicker: formatEvent("KXBTC", closeTs),
  seriesTicker: "KXBTC",
  kind: "range",
  title: "Bitcoin price range?",
  label: `$${from.toLocaleString("en-US")} to ${(from + 99.99).toLocaleString("en-US")}`,
  floorStrike: from,
  capStrike: from + 99.99,
  floorInclusive: true,
})

const hourOf = (closeTs: number, locks: HourView["locks"]): HourView => ({
  eventTicker: formatEvent("KXBTCD", closeTs),
  closeTs,
  above: LEVELS.map(([level, bid, ask, odds]) =>
    contract(levelSpec(closeTs, level), bid, ask, odds)
  ),
  ranges: RANGES.map(([from, market, odds]) => {
    const ask = Math.max(1, Math.round(market + 0.5))
    const bid = ask > 2 ? ask - 2 : null
    return contract(rangeSpec(closeTs, from), bid, ask, odds)
  }).reverse(),
  buckets,
  locks,
})

export const sampleHour = hourOf(HOUR_CLOSE, [
  {
    legs: [
      {
        ticker: levelTicker(HOUR_CLOSE, 49_600),
        side: "yes",
        price: cents(95),
      },
      { ticker: levelTicker(HOUR_CLOSE, 49_700), side: "no", price: cents(4) },
    ],
    profit: cents(0.4),
    qty: 25 * CONTRACT,
  },
])

/**
 * The ranges once Bitcoin costs more than $100,000: their names are the longest
 * there are. Two of the rows say the widest that the other columns can say.
 */
export const SIX_DIGIT_PRICE = 110_113.42
const WIDEST_PLAN: Partial<Plan> = {
  finish: "yes",
  finishOdds: 0.944,
  side: "yes",
  buyUpTo: cents(58),
  sellFrom: cents(66),
}
export const sixDigitRanges: ContractView[] = sampleHour.ranges.map(
  (range, i) => {
    const from = (range.spec.floorStrike ?? 0) + 60_000
    const spec = rangeSpec(range.spec.closeTs, from)
    const { ticker } = spec
    return {
      ...range,
      spec,
      quote: range.quote && { ...range.quote, ticker },
      score: {
        ...range.score,
        ticker,
        verdict:
          i === 11
            ? tradeAt("yes", 58, 5.2)
            : i === 12
              ? { kind: "wait", reason: "wide_spread" }
              : range.score.verdict,
      },
      plan: range.plan && {
        ...range.plan,
        ...(i === 11 && WIDEST_PLAN),
        ...(i === 12 && { ...WIDEST_PLAN, proven: false }),
      },
    }
  }
)

/** What the practice mode of the real app reports about itself. */
export const practiceFeed: FeedHealth = {
  id: "practice",
  label: "Practice data",
  state: "live",
  lastTs: SAMPLE_NOW,
  delayMs: 0,
  note: null,
}

export const sampleFeeds: FeedHealth[] = [
  {
    id: "kalshi",
    label: "Kalshi",
    state: "live",
    lastTs: SAMPLE_NOW,
    delayMs: 7,
    note: null,
  },
  {
    id: "index",
    label: "Index",
    state: "live",
    lastTs: SAMPLE_NOW,
    delayMs: 84,
    note: "Official index",
  },
  {
    id: "kraken",
    label: "Kraken",
    state: "delayed",
    lastTs: SAMPLE_NOW - 3400,
    delayMs: 3400,
    note: "Slower than usual",
  },
  {
    id: "bitstamp",
    label: "Bitstamp",
    state: "down",
    lastTs: SAMPLE_NOW - 95_000,
    delayMs: null,
    note: "Trying again",
  },
]

const sampleEvent: CalendarEvent = {
  id: "sample-fomc",
  ts: CLOSE,
  title: "Fed press conference",
  source: "Federal Reserve",
  url: "https://www.federalreserve.gov/newsevents/calendar.htm",
  impact: 3,
  topic: "rates",
  quietFrom: CLOSE - 2 * MINUTE,
  quietTo: CLOSE + 10 * MINUTE,
  exact: true,
}

const currentWindow: WindowView = {
  spec: windowSpec,
  quote: windowQuote,
  fair: {
    ticker: windowSpec.ticker,
    ts: SAMPLE_NOW,
    yes: 0.67,
    expected: 50_114,
    sd: 96,
    z: 0.4,
  },
  score: upScore,
  plan: samplePlan(windowSpec, windowQuote, upScore),
  path: samplePath,
  settling: null,
  book: null,
  flow: sampleFlow,
  flowFrom: null,
  flowState: "some",
}

const nextQuote = quoteOf(nextSpec.ticker, 49, 52)

export const sampleDesk: Desk = {
  ts: SAMPLE_NOW,
  mode: "socket",
  index: {
    ts: SAMPLE_NOW,
    value: PRICE,
    source: "official",
    change1m: 6.1,
    change1h: 154.9,
    sd15m: 124,
  },
  current: currentWindow,
  next: {
    ...currentWindow,
    spec: nextSpec,
    quote: nextQuote,
    fair: null,
    score: scoreOf(
      nextQuote,
      { model: null, blended: null, modelWeight: 0.6 },
      { kind: "wait", reason: "no_quote" }
    ),
    plan: null,
    path: [],
    flow: null,
    flowState: "not_open",
  },
  hours: [sampleHour, hourOf(HOUR_CLOSE + 60 * MINUTE, [])],
  nextEvent: sampleEvent,
  quiet: false,
  feeds: sampleFeeds.slice(0, 2),
}

/** Half a minute before the close, with almost half of the result counted. */
const LAST_SECONDS = CLOSE - 32 * SECOND
const lastQuote = quoteOf(windowSpec.ticker, 91, 92)
const lastScore = scoreOf(
  lastQuote,
  { model: 0.94, blended: 0.93, modelWeight: 0.6 },
  { kind: "wait", reason: "news_window" }
)
const waitForNews = (view: ContractView): ContractView => ({
  ...view,
  score: { ...view.score, verdict: { kind: "wait", reason: "news_window" } },
})
/** The same page then, with an event about to start. It was opened after the window. */
export const closingDesk: Desk = {
  ...sampleDesk,
  ts: LAST_SECONDS,
  quiet: true,
  hours: sampleDesk.hours.map((hour) => ({
    ...hour,
    above: hour.above.map(waitForNews),
    ranges: hour.ranges.map(waitForNews),
  })),
  current: {
    ...currentWindow,
    quote: lastQuote,
    fair: {
      ticker: windowSpec.ticker,
      ts: LAST_SECONDS,
      yes: 0.94,
      expected: 50_109.2,
      sd: 21,
      z: 1.56,
    },
    score: lastScore,
    plan: samplePlan(windowSpec, lastQuote, lastScore),
    path: pathUntil(LAST_SECONDS),
    settling: { readings: 28, average: 50_104.31, needed: 50_049.77 },
    flowFrom: OPEN + 97 * SECOND,
  },
}

const MAINTENANCE = Date.UTC(2026, 11, 10, 8)
/** Twenty minutes into the weekly maintenance, when nothing trades. */
export const closedDesk: Desk = {
  ...sampleDesk,
  ts: MAINTENANCE + 20 * MINUTE,
  current: null,
  next: null,
  hours: [],
  nextEvent: {
    ...sampleEvent,
    id: "sample-maintenance",
    ts: MAINTENANCE,
    title: "Kalshi maintenance",
    source: "Kalshi",
    impact: 2,
    topic: "exchange",
    quietFrom: MAINTENANCE - 5 * MINUTE,
    quietTo: MAINTENANCE + 135 * MINUTE,
  },
  quiet: true,
}

const level = (value: number) => levelSpec(HOUR_CLOSE, value)

export const sampleNews: NewsItem[] = [
  {
    id: "news-1",
    ts: SAMPLE_NOW - 4 * MINUTE,
    seenTs: SAMPLE_NOW - 4 * MINUTE,
    source: "Sample wire",
    title: "Sample headline: central bank leaves rates where they are",
    url: "https://example.com/rates",
    impact: 3,
    topics: ["rates", "market"],
  },
  {
    id: "news-2",
    ts: SAMPLE_NOW - 26 * MINUTE,
    seenTs: SAMPLE_NOW - 25 * MINUTE,
    source: "Sample journal",
    title:
      "Sample headline: exchange pauses withdrawals for forty minutes after an upgrade goes wrong",
    url: "https://example.com/exchange",
    impact: 2,
    topics: ["exchange"],
  },
  {
    id: "news-3",
    ts: SAMPLE_NOW - 3 * 60 * MINUTE,
    seenTs: SAMPLE_NOW - 3 * 60 * MINUTE,
    source: "Sample wire",
    title: "Sample headline: mining difficulty adjusts slightly upwards",
    url: "https://example.com/network",
    impact: 1,
    topics: ["network"],
  },
]

export const sampleAlerts: Alert[] = [
  {
    id: "a1",
    ts: SAMPLE_NOW - 16 * SECOND,
    kind: "edge",
    spec: windowSpec,
    verdict: tradeAt("yes", 55, 6.27),
    model: 0.63,
  },
  {
    id: "a2",
    ts: SAMPLE_NOW - 98 * SECOND,
    kind: "edge",
    spec: level(50_300),
    verdict: tradeAt("yes", 22, 7.8),
    model: 0.31,
  },
  ...sampleOrders
    .filter(({ tier }) => tier === "mega")
    .map((order): Alert => ({
      id: "a3",
      ts: order.ts,
      kind: "big_order",
      spec: windowSpec,
      order,
    })),
  {
    id: "a4",
    ts: SAMPLE_NOW - 326 * SECOND,
    kind: "edge",
    spec: level(49_800),
    verdict: tradeAt("no", 11, 3.32),
    model: 0.85,
  },
  {
    id: "a5",
    ts: SAMPLE_NOW - 380 * SECOND,
    kind: "edge_gone",
    spec: level(50_100),
  },
  {
    id: "a6",
    ts: SAMPLE_NOW - 433 * SECOND,
    kind: "event",
    event: sampleEvent,
  },
  { id: "a7", ts: OPEN + SECOND, kind: "opened", spec: windowSpec },
  {
    id: "a8",
    ts: OPEN,
    kind: "settled",
    spec: {
      ...windowSpec,
      openTs: OPEN - 15 * MINUTE,
      closeTs: OPEN,
      result: "yes",
    },
    result: "yes",
    call: "yes",
  },
  {
    id: "a9",
    ts: SAMPLE_NOW - 26 * MINUTE,
    kind: "news",
    item: sampleNews[1] as NewsItem,
  },
]

export const sampleBins: CalibrationBin[] = [
  [0.04, 0.05, 612],
  [0.15, 0.13, 344],
  [0.25, 0.27, 291],
  [0.36, 0.33, 262],
  [0.45, 0.47, 318],
  [0.55, 0.53, 325],
  [0.64, 0.68, 240],
  [0.75, 0.72, 286],
  [0.85, 0.89, 331],
  [0.96, 0.95, 590],
].map(([predicted = 0, actual = 0, n = 0], i) => {
  const margin = 1.96 * Math.sqrt((actual * (1 - actual)) / n)
  return {
    from: i / 10,
    to: (i + 1) / 10,
    n,
    predicted,
    actual,
    low: Math.max(0, actual - margin),
    high: Math.min(1, actual + margin),
  }
})

/** Enough picks in all, too few that results have backed. */
const pickLine = (
  confidence: PickLine["confidence"],
  contracts: number,
  days: number,
  [low, right, high, expected]: [number, number, number, number],
  [bought, made, margin]: [number, number, number]
): PickLine => ({
  confidence,
  contracts,
  days,
  right,
  low,
  high,
  expected,
  hasEnough: contracts >= 100 && days >= 20,
  buying: {
    priced: Math.round(contracts * 0.9),
    bought,
    days,
    made: made * 100,
    margin: margin * 100,
    hasEnough: bought >= 100 && days >= 20,
  },
})
export const samplePicks: PickRecord = {
  all: pickLine(
    null,
    1_980,
    21,
    [0.762, 0.784, 0.804, 0.791],
    [604, -1.3, 2.9]
  ),
  lines: [
    pickLine("backed", 38, 9, [0.63, 0.82, 0.92, 0.79], [17, 4.1, 21.6]),
    pickLine("margin", 412, 21, [0.74, 0.79, 0.83, 0.78], [131, -0.4, 6.8]),
    pickLine(
      "unproven",
      1_530,
      21,
      [0.757, 0.782, 0.805, 0.794],
      [456, -1.8, 3.4]
    ),
  ],
}

/** A random walk from nothing to `total` dollars, with a trade every three hours or every `gap`. */
export const equityOf = (
  seed: number,
  total: number,
  steps = 700,
  gap = DAY / 8
): EquityPoint[] => {
  const next = createRandom(seed).uniform
  const walk = [0]
  let sum = 0
  for (let i = 1; i < steps; i += 1) {
    sum += (next() - 0.5) * 9
    walk.push(sum)
  }
  return walk.map((value, i) => ({
    ts: SAMPLE_NOW - (steps - 1 - i) * gap,
    pnl: dollars(value + (total - sum) * (i / (steps - 1))),
  }))
}

/** The first evening of a rule that trades one contract at a time. */
export const smallStakes: EquityPoint[] = equityOf(8, -9, 12, 15 * MINUTE).map(
  ({ ts, pnl }) => ({ ts, pnl: Math.round(pnl / 20) })
)

/** What a contract made over 30 days, day by day: nine cents at first, and a loss in the end. */
export const fadingEdge: EdgeChartPoint[] = Array.from(
  { length: 100 },
  (_, day) => ({
    ts: SAMPLE_NOW - (99 - day) * DAY,
    net: 900 * Math.cos(day / 50) + 120 * Math.sin(day / 4),
    margin: 330,
  })
)
/** The same rule, silent for five weeks in the middle. */
export const brokenEdge: EdgeChartPoint[] = [
  ...fadingEdge.slice(0, 35),
  ...fadingEdge.slice(70),
]

/** For ten contracts a trade. The fewer the trades, the wider the margin. */
const stats = (trades: number, net: number, days = 88): BacktestStats => {
  const margin = 25.4 / Math.sqrt(trades)
  return {
    trades,
    markets: Math.round(trades * 0.8),
    days,
    net: cents(net),
    margin: cents(margin),
    t: (net / margin) * 1.99,
    winRate: 0.571,
    avgPaid: cents(52.4),
    pnl: dollars((trades * net) / 10),
    fees: dollars(trades * 0.175),
    maxDrawdown: dollars(118.4),
    worstDay: dollars(-41.2),
    bestDay: dollars(63.9),
  }
}

/** Parts of equal width, the first one from `from` on, each with its trades and what they made. */
const slices = (from: number, width: number, parts: [number, number][]) =>
  parts.map(([trades, net], i) => ({
    from: from + i * width,
    to: from + (i + 1) * width,
    stats: stats(trades, net),
  }))

export const sampleRule: Rule = {
  version: 1,
  market: "updown",
  entry: { kind: "bitcoin_move", bps: 3, seconds: 15, stance: "follow" },
  filters: {
    secondsLeft: { min: 120, max: 720 },
    price: { min: 20, max: 80 },
    maxSpread: 2,
    hours: null,
    skipNews: true,
  },
  order: { kind: "take", maxSlippage: 1 },
  exit: {
    target: 8,
    stop: 6,
    after: 90,
    beforeClose: null,
    onReversal: false,
    targetStyle: "wait",
  },
  size: { kind: "contracts", contracts: 10 },
  maxEntries: 1,
  cooldown: 30,
}

const EXITS = ["target", "time", "stop", "target", "result"] as const

const sampleTrades: BacktestTrade[] = Array.from({ length: 40 }, (_, i) => {
  const closeTs = OPEN - (40 - i) * 45 * MINUTE
  const exit = EXITS[i % EXITS.length] ?? "time"
  const entry = 38 + ((i * 7) % 27)
  const move = { target: 8, stop: -6, time: 1, result: 100 - entry }[exit]
  const fees = dollars(0.35)
  return {
    ticker: windowTicker(closeTs),
    side: i % 3 === 0 ? "no" : "yes",
    entryTs: closeTs - 7 * MINUTE,
    entryPrice: cents(entry),
    exitTs: closeTs - 6 * MINUTE,
    exitPrice: cents(entry + move),
    exit,
    qty: 1000,
    fees,
    pnl: dollars(move / 10) - fees,
    waited: false,
  }
})

/** What the sample's rule made of a hundred dollars. */
const sampleAccount = ((): AccountResult => {
  const start = DEFAULT_ACCOUNT.start
  const curve = equityOf(5, 112, 300, (88 * DAY) / 300).map(({ ts, pnl }) => ({
    ts,
    worth: Math.max(dollars(20), start + pnl),
  }))
  const worths = curve.map(({ worth }) => worth)
  let high = start
  let worstFall = 0
  let worstFallShare = 0
  for (const worth of worths) {
    high = Math.max(high, worth)
    worstFall = Math.max(worstFall, high - worth)
    worstFallShare = Math.max(worstFallShare, (high - worth) / high)
  }
  const months = new Map<string, number>()
  for (const { ts, worth } of curve)
    months.set(new Date(ts).toISOString().slice(0, 7), worth)
  const end = worths.at(-1) ?? start
  let before = start
  return {
    kScores: {
      profit: 17,
      safety: 73,
      days: 90,
      paths: 2_000,
      start,
      low: dollars(88),
      middle: dollars(214),
      high: dollars(480),
      profitable: 0.93,
      dead: 0,
      fall: 0.21,
      basis: {
        ...{ from: SAMPLE_NOW - 90 * DAY, to: SAMPLE_NOW - 2 * DAY },
        ...{ trades: 1284, tradingDays: 86, net: 62, margin: 48 },
        ...{ tradesADay: 14.6, lately: 11.2, isLocked: false, looks: 412 },
      },
      weaker: {
        half: {
          ...{ low: dollars(71), middle: dollars(143), high: dollars(318) },
          profitable: 0.74,
        },
        none: {
          ...{ low: dollars(52), middle: dollars(91), high: dollars(168) },
          profitable: 0.31,
        },
      },
    },
    settings: DEFAULT_ACCOUNT,
    end,
    lowest: Math.min(...worths),
    highest: Math.max(...worths),
    worstFall,
    worstFallShare,
    days: 88,
    tradingDays: 86,
    trades: 1271,
    orders: 1271,
    capped: 0,
    skipped: 13,
    fees: dollars(96.4),
    monthlyGrowth: (end / start) ** (30 / 88) - 1,
    byMonth: [...months].map(([month, worth]) => {
      const row = { month, start: before, end: worth, trades: 318 }
      before = worth
      return row
    }),
    curve,
    range: {
      paths: 2_000,
      low: dollars(61.2),
      middle: dollars(188.5),
      high: dollars(604.1),
      profitable: 0.83,
    },
  }
})()

export const sampleBacktest: BacktestResult = {
  datasetId: "sample-15m",
  datasetVersion: "sample",
  rule: sampleRule,
  reaction: BOT_REACTION,
  locked: false,
  all: stats(1284, 0.62),
  firstHalf: stats(655, 0.94, 44),
  secondHalf: stats(629, 0.29, 44),
  byMonth: [
    { month: "2026-09", stats: stats(214, 1.1, 17) },
    { month: "2026-10", stats: stats(431, 0.9, 31) },
    { month: "2026-11", stats: stats(502, 0.4, 30) },
    { month: "2026-12", stats: stats(137, -0.2, 10) },
  ],
  byPrice: slices(cents(20), cents(10), [
    [96, 2.1],
    [224, 1.1],
    [331, 0.4],
    [309, 0.25],
    [214, 0.7],
    [110, -0.1],
  ]),
  bySecondsLeft: slices(120, 60, [
    [141, -0.4],
    [132, 0.3],
    [129, 0.9],
    [137, 1.2],
    [124, 0.8],
    [126, 0.5],
    [119, 1.1],
    [128, 0.6],
    [122, 0.7],
    [126, 0.6],
  ]),
  equity: equityOf(3, 79.6),
  trades: sampleTrades,
  unfilled: 0,
  verdict: "could_be_luck",
  tried: 14,
  neededT: 2.69,
  account: sampleAccount,
}

/** A rule that waits for a move so large that it never came. */
export const quietBacktest: BacktestResult = {
  ...sampleBacktest,
  rule: {
    ...sampleRule,
    entry: { kind: "bitcoin_move", bps: 90, seconds: 15, stance: "follow" },
  },
  equity: [{ ts: SAMPLE_NOW - 88 * DAY, pnl: 0 }],
  all: stats(0, 0, 0),
  firstHalf: stats(0, 0, 0),
  secondHalf: stats(0, 0, 0),
  byMonth: [],
  byPrice: [],
  bySecondsLeft: [],
  trades: [],
  verdict: "too_few",
  account: undefined,
}

const trial = (
  id: string,
  days: number,
  rule: Rule,
  trades: number,
  net: number,
  verdict: TrialRecord["verdict"]
): TrialRecord => ({
  id,
  userId: "sample",
  ts: SAMPLE_NOW - days * DAY,
  datasetId: sampleBacktest.datasetId,
  datasetVersion: sampleBacktest.datasetVersion,
  ruleHash: id,
  rule,
  reaction: BOT_REACTION,
  locked: false,
  stats: stats(trades, net),
  verdict,
})

export const sampleTrials: TrialRecord[] = [
  trial("t4", 0, sampleRule, 1284, 0.62, "could_be_luck"),
  trial(
    "t3",
    0,
    { ...sampleRule, exit: { ...sampleRule.exit, target: 14, stop: 10 } },
    1207,
    0.31,
    "could_be_luck"
  ),
  trial(
    "t2",
    1,
    {
      ...sampleRule,
      entry: {
        kind: "big_orders",
        dollars: 2500,
        seconds: 60,
        stance: "follow",
      },
    },
    902,
    -0.94,
    "loses"
  ),
  trial(
    "t1",
    2,
    { ...sampleRule, entry: { kind: "leader", pick: "leader" } },
    1630,
    -1.71,
    "loses"
  ),
]

export const sampleTiers: TierRecord[] = [
  ["mega", 214, 1_310_000, 1_242_000, 18_400, 40],
  ["whale", 3120, 1_874_000, 1_902_000, -21_700, 12],
  ["mid", 41_800, 1_530_000, 1_488_000, -46_900, -3],
  ["retail", 268_000, 912_000, 874_000, -58_200, -21],
].map(([tier, orders, yes, no, profit, after60s]) => ({
  tier: tier as TierRecord["tier"],
  orders: Number(orders),
  yes: dollars(Number(yes)),
  no: dollars(Number(no)),
  profit: dollars(Number(profit)),
  after60s: Number(after60s),
}))

export const sampleScoreLines: ScoreLine[] = [
  {
    source: "blended",
    label: "Both combined",
    n: 3599,
    days: 21,
    brier: 0.1742,
    logLoss: 0.5236,
    versusMarket: -0.0021,
    margin: 0.0034,
  },
  {
    source: "kalshi",
    label: "Kalshi's price",
    n: 3599,
    days: 21,
    brier: 0.1751,
    logLoss: 0.5257,
    versusMarket: 0,
    margin: 0,
  },
  {
    source: "model",
    label: "ktrader's own odds",
    n: 3599,
    days: 21,
    brier: 0.1786,
    logLoss: 0.5341,
    versusMarket: 0.0084,
    margin: 0.0061,
  },
]

/** [ktrader's odds, Kalshi's price, the call, the result], newest first, in percent. */
const PAST: [number, number, Side | null, Side | null][] = [
  [63, 54, "yes", null],
  [58, 57, null, "yes"],
  [44, 46, null, "no"],
  [71, 70, null, "yes"],
  [62, 55, "yes", "yes"],
  [38, 40, null, "no"],
  [66, 66, null, "yes"],
  [52, 50, null, "yes"],
  [39, 47, "no", "no"],
  [31, 30, null, "no"],
  [60, 53, "yes", "no"],
  [49, 51, null, "no"],
]

export const samplePredictions: {
  prediction: Prediction
  outcome: Outcome | null
}[] = PAST.map(([blended, market, call, result], i) => {
  const closeTs = CLOSE - i * 15 * MINUTE
  const ts = closeTs - 10 * MINUTE
  const contract = {
    ticker: windowTicker(closeTs),
    eventTicker: formatEvent("KXBTC15M", closeTs),
    seriesTicker: "KXBTC15M",
    kind: "updown" as const,
    closeTs,
    floorStrike: STRIKE - i * 21,
    capStrike: null,
  }
  return {
    prediction: {
      ...contract,
      id: `${contract.ticker}@${ts}`,
      ts,
      index: PRICE - i * 19,
      indexSource: "official",
      spot: { price: PRICE - i * 19 + 4, venue: "kraken", ts },
      bid: cents(market - 1),
      ask: cents(market + 1),
      model: (blended + 2) / 100,
      market: market / 100,
      blended: blended / 100,
      verdict: call
        ? tradeAt(call, call === "yes" ? market + 1 : 101 - market, 5.2)
        : { kind: "wait", reason: i % 3 === 0 ? "unproven" : "fair_price" },
      pick: null,
      features: [],
      featureVersion: 1,
      modelVersion: "sample",
    },
    outcome: result && {
      ...contract,
      openTs: closeTs - 15 * MINUTE,
      settledAt: PRICE - i * 19,
      result,
      volume: 42_000 + i * 900,
      settledTs: closeTs + 6 * SECOND,
    },
  }
})

export const sampleSources: SourceStatus[] = [
  {
    id: "fed",
    label: "Federal Reserve",
    okTs: SAMPLE_NOW - 40 * SECOND,
    error: null,
  },
  {
    id: "bls",
    label: "Bureau of Labor Statistics",
    okTs: SAMPLE_NOW - 3 * MINUTE,
    error: null,
  },
  {
    id: "wire",
    label: "Sample wire",
    okTs: SAMPLE_NOW - 58 * MINUTE,
    error: "Answered with an error twice in a row",
  },
]

export const sampleCalendar: CalendarEvent[] = [
  sampleEvent,
  {
    id: "sample-cpi",
    ts: Date.UTC(2026, 11, 10, 13, 30),
    title: "Consumer prices",
    source: "Bureau of Labor Statistics",
    url: "https://www.bls.gov/schedule/",
    impact: 3,
    topic: "inflation",
    quietFrom: Date.UTC(2026, 11, 10, 13, 28),
    quietTo: Date.UTC(2026, 11, 10, 13, 40),
    exact: true,
  },
  {
    id: "sample-expiry",
    ts: Date.UTC(2026, 11, 11, 8),
    title: "Weekly options expire",
    source: "Exchange calendar",
    url: null,
    impact: 2,
    topic: "options",
    quietFrom: Date.UTC(2026, 11, 11, 7, 55),
    quietTo: Date.UTC(2026, 11, 11, 8, 5),
    exact: false,
  },
]

const sampleOrder: Order = {
  clientId: "sample-order",
  orderId: "sample-order",
  ticker: windowSpec.ticker,
  book: "ask",
  price: cents(63),
  qty: 1000,
  tif: "gtc",
  postOnly: true,
  reduceOnly: false,
  expiresTs: SAMPLE_NOW + 8 * SECOND,
  reason: "Target of 8¢",
  status: "resting",
  filledQty: 0,
  avgPrice: null,
  fees: 0,
  createdTs: SAMPLE_NOW - 34 * SECOND,
  updatedTs: SAMPLE_NOW - 2 * SECOND,
  error: null,
}

export const sampleBot: BotStatus = {
  runId: "sample-run",
  heartbeatTs: SAMPLE_NOW - 2 * SECOND,
  revision: 7,
  mode: "paper",
  state: "running",
  stopReason: null,
  note: "Watching the 2:15 to 2:30 window. The rule has no signal right now.",
  limits: DEFAULT_LIMITS,
  cash: dollars(1000),
  atRisk: dollars(5.5),
  pnlToday: dollars(3.42),
  pnlTotal: dollars(-8.1),
  feesTotal: dollars(6.24),
  drawdown: dollars(11.52),
  armedUntil: SAMPLE_NOW + 4 * 60 * MINUTE,
  rule: { checksum: "r1-0f3a9c2d41b7e85c6a1d9e04b3f7", counted: false },
  shift: {
    holder: "sample-shift",
    startedTs: SAMPLE_NOW - 12 * MINUTE,
    endsTs: null,
    leaseUntil: SAMPLE_NOW + 28 * SECOND,
  },
  signals: { seq: 0, hash: "0".repeat(64) },
  problem: null,
  openOrders: [sampleOrder],
  positions: [
    {
      ticker: windowSpec.ticker,
      qty: 1000,
      cost: dollars(5.5),
      realized: 0,
      fees: dollars(0.18),
    },
  ],
}

export const stoppedBot: BotStatus = {
  ...sampleBot,
  mode: "demo",
  state: "halted",
  stopReason: "daily_loss",
  note: "Lost $25.10 today",
  atRisk: 0,
  pnlToday: dollars(-25.1),
  pnlTotal: dollars(-31.4),
  openOrders: [],
  positions: [],
}

/** What the accounts of a made-up owner are worth. */
export const sampleAccounts: Accounts = {
  real: {
    ...{ total: 212_400_000, elsewhere: 50_000_000 },
    ...{ ts: SAMPLE_NOW, isOld: false },
  },
  paper: { total: 1_036_720_000, ts: SAMPLE_NOW, isOld: false },
  signal: {
    side: "paper",
    rule: EVERY_MINUTE,
    name: "Learned odds 2: every minute",
  },
}
