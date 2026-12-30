/** Builders for tests of rules, orders and backtests. Nothing in the app imports this, and all numbers are made up. */
import type { LadderHour, MarketBars } from "../backtest"
import type { MarketView } from "../engine"
import type { MarketSpec } from "../market"
import { normCdf } from "../math/normal"
import type { Order, OrderRequest } from "../orders"
import { flatPosition } from "../risk/account"
import type { ExitPlan, Filters, Rule } from "../rule"
import { createRandom } from "../testing/random"
import { FINE_TAILS } from "../ticks"
import { CENT, CONTRACT } from "../units"
import { hourName } from "./ladder-hour"

const MINUTE = 60_000
/** 10 AM in New York on a Monday. */
export const OPEN = Date.UTC(2026, 11, 28, 15)
export const CLOSE = OPEN + 15 * MINUTE

export const market = (changes: Partial<MarketSpec> = {}): MarketSpec => ({
  ticker: "TEST-1",
  eventTicker: "TEST",
  seriesTicker: "TEST",
  kind: "updown",
  title: "Bitcoin up in the next 15 minutes?",
  label: "Up",
  openTs: OPEN,
  closeTs: CLOSE,
  floorStrike: 50_000,
  capStrike: null,
  floorInclusive: true,
  bands: FINE_TAILS,
  fees: { kind: "quadratic", multiplier: 1 },
  shard: 2,
  status: "open",
  result: null,
  settledAt: null,
  ...changes,
})

export const NO_EXIT: ExitPlan = {
  target: null,
  stop: null,
  after: null,
  beforeClose: null,
  onReversal: false,
  targetStyle: "wait",
}

/** Buys one YES contract at once and holds it to the result, unless told otherwise. */
export const ruleWith = ({
  filters,
  exit,
  ...changes
}: Partial<Omit<Rule, "filters" | "exit">> & {
  filters?: Partial<Filters>
  exit?: Partial<ExitPlan>
} = {}): Rule => ({
  version: 1,
  market: "updown",
  entry: { kind: "always", side: "yes" },
  filters: {
    secondsLeft: { min: 0, max: 900 },
    price: { min: 10, max: 90 },
    maxSpread: 10,
    hours: null,
    skipNews: false,
    ...filters,
  },
  order: { kind: "take", maxSlippage: 0 },
  exit: { ...NO_EXIT, ...exit },
  size: { kind: "contracts", contracts: 1 },
  maxEntries: 1,
  cooldown: 0,
  ...changes,
})

/** What a rule sees one minute after the open, with YES at 48 to 50 cents. */
export const viewWith = (changes: Partial<MarketView> = {}): MarketView => ({
  ts: OPEN + MINUTE,
  spec: market(),
  bid: 4_800,
  ask: 5_000,
  bidQty: 100 * CONTRACT,
  askQty: 100 * CONTRACT,
  quoteAgeMs: 0,
  model: null,
  blended: null,
  lastWindowSd: null,
  newsWindow: false,
  past: {
    mid: () => null,
    index: (secondsAgo) => (secondsAgo === 0 ? 50_000 : null),
    bigNet: () => 0,
  },
  position: flatPosition("TEST-1"),
  orders: [],
  ...changes,
})

/** A waiting bid for one contract at 50 cents that expires in ten seconds. */
export const requestWith = (
  changes: Partial<OrderRequest> = {}
): OrderRequest => ({
  clientId: "run-1",
  ticker: "TEST-1",
  book: "bid",
  price: 5_000,
  qty: CONTRACT,
  tif: "gtc",
  postOnly: true,
  reduceOnly: false,
  expiresTs: OPEN + MINUTE + 10_000,
  reason: "A test.",
  ...changes,
})

export const orderWith = (changes: Partial<Order> = {}): Order => ({
  ...requestWith(),
  orderId: "exchange-1",
  status: "resting",
  filledQty: 0,
  avgPrice: null,
  fees: 0,
  createdTs: OPEN + MINUTE,
  updatedTs: OPEN + MINUTE,
  error: null,
  ...changes,
})

/** One bar in cents: the last bid and ask, and the lowest and highest trade. Without trades leave those out. */
export type Row = readonly [
  bid: number,
  ask: number,
  low?: number,
  high?: number,
]

/** A market made of these bars, one a minute if not said otherwise. */
export function barsFrom(
  rows: readonly Row[],
  changes: Partial<MarketBars> = {}
): MarketBars {
  const stepMs = changes.stepMs ?? MINUTE
  const openTs = changes.openTs ?? OPEN
  const prices = (pick: (row: Row) => number | undefined): Uint16Array =>
    Uint16Array.from(rows, (row) => Math.round((pick(row) ?? 0) * CENT))
  return {
    ticker: "TEST-1",
    kind: "updown",
    openTs,
    closeTs: openTs + rows.length * stepMs,
    floorStrike: 50_000,
    capStrike: null,
    result: "yes",
    stepMs,
    bid: prices((row) => row[0]),
    ask: prices((row) => row[1]),
    low: prices((row) => row[2]),
    high: prices((row) => row[3]),
    odds: new Uint16Array(rows.length),
    bigNet: new Float32Array(rows.length),
    index: new Float64Array(rows.length).fill(50_000),
    history: new Float64Array(30).fill(50_000),
    expectedMove: null,
    lastWindowSd: null,
    ...changes,
  }
}

/** What a strike of an hour offers at the end of a minute, in cents: YES at `ask`, and NO at 100 less `bid`. `odds` are those of YES. */
export interface StrikeOffer {
  bid?: number
  ask?: number
  odds: number
}
/** YES at 99¢, and NO at 99¢, with these odds in percent that the side wins. */
export const yesAt99 = (odds: number): StrikeOffer => ({ ask: 99, odds })
export const noAt99 = (odds: number): StrikeOffer => ({
  bid: 1,
  ask: 2,
  odds: 100 - odds,
})

/**
 * A strike as an hour of a ladder rule has it: 100 dollars above the one before it, with
 * these offers at the end of minutes 1 to 15 of the last quarter. In a minute that is
 * left out, YES costs 60¢ and is worth it, so the rule buys nothing.
 */
export function ladderStrike(
  n: number,
  offers: Readonly<Record<number, StrikeOffer>>,
  changes: Partial<MarketBars> = {}
): MarketBars {
  const all = Array.from(
    { length: 15 },
    (_, bar): StrikeOffer => offers[bar + 1] ?? { ask: 60, odds: 60 }
  )
  return barsFrom(
    all.map(({ ask = 0, bid = Math.max(0, ask - 1) }) => [bid, ask]),
    {
      ticker: `STRIKE-${n}`,
      kind: "above",
      floorStrike: 50_000 + 100 * n,
      odds: Uint16Array.from(all, ({ odds }) => Math.round(odds * CENT)),
      ...changes,
    }
  )
}

/** The hour that these strikes belong to, as `ladderHours` makes it. */
export const ladderHour = (...strikes: MarketBars[]): LadderHour => {
  const [first] = strikes
  if (!first) throw new Error("An hour has a strike at least.")
  const { openTs, closeTs, stepMs } = first
  const ticker = hourName(first)
  return { kind: "ladder", ticker, openTs, closeTs, stepMs, strikes }
}

/**
 * Markets one after the other in which every price is fair: Bitcoin walks at random
 * and a contract costs just what its chance is worth, give or take the spread. No
 * rule can make money in them, except by luck or by seeing the future.
 */
export function fairMarkets({
  seed,
  count,
  bars,
  stepMs,
  spread = 1,
}: {
  seed: number
  count: number
  bars: number
  stepMs: number
  /** In cents. */
  spread?: number
}): MarketBars[] {
  const random = createRandom(seed)
  /** One standard deviation of a bar, as a share of the price. */
  const sd = 0.45 * Math.sqrt(stepMs / (365 * 86_400_000))
  /** Steps inside a bar, so that prices touch more than where the bars end. */
  const inside = Math.max(2, stepMs / 5_000)
  let index = 50_000
  return Array.from({ length: count }, (_, number) => {
    const before = index
    const history = Float64Array.from({ length: 30 }, () => {
      index *= Math.exp(sd * random.normal())
      return index
    })
    const strike = index
    const life = bars * stepMs
    const prices = barsFrom(
      Array.from({ length: bars }, () => [0, 0] as const),
      {
        ticker: `TEST-${number}`,
        openTs: OPEN + number * life,
        floorStrike: strike,
        stepMs,
        history,
        lastWindowSd: Math.log(strike / before) / (sd * Math.sqrt(30)),
      }
    )
    for (let bar = 0; bar < bars; bar++) {
      let low = 10_000
      let high = 0
      let middle = 0
      for (let part = 1; part <= inside; part++) {
        index *= Math.exp((sd / Math.sqrt(inside)) * random.normal())
        const left = bars - bar - part / inside
        const z = Math.log(index / strike) / (sd * Math.sqrt(left))
        middle = normCdf(left > 0 ? z : index >= strike ? 9 : -9) * 10_000
        low = Math.min(low, middle)
        high = Math.max(high, middle)
      }
      const bid = Math.round(middle / CENT - spread / 2) * CENT
      const ask = bid + spread * CENT
      prices.bid[bar] = Math.max(0, Math.min(bid, 9_900))
      prices.ask[bar] = ask >= 10_000 ? 0 : Math.max(ask, CENT)
      prices.low[bar] = Math.max(CENT, Math.floor(low / CENT) * CENT)
      prices.high[bar] = Math.min(9_900, Math.ceil(high / CENT) * CENT)
      prices.index[bar] = index
      prices.bigNet[bar] = 1_000 * random.normal()
    }
    return { ...prices, result: index >= strike ? "yes" : "no" }
  })
}
