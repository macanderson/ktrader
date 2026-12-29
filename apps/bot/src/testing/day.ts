/** A made-up trading day for seeded tests: two thin markets, their close and their results. Nothing in the app imports this. */
import type {
  Book,
  BookLevel,
  LiveEvent,
  MarketSpec,
  Print,
  Quote,
  RiskLimits,
  Rule,
} from "@ktrader/core"
import { DOLLAR } from "@ktrader/core"
import { parseRule } from "@ktrader/core/rules/schema"
import { market, OPEN, ruleWith } from "@ktrader/core/sim/testing"
import { createRandom } from "@ktrader/core/testing/random"

export interface Moment {
  now: number
  events: LiveEvent[]
}

export const TICK_MS = 500
export const LIFE_MS = 120_000
export const TICKERS = ["TEST-1", "TEST-2"] as const

const quoteOf = ({ ticker, ts, bids, asks }: Book): Quote => ({
  ticker,
  ts,
  bid: bids[0]?.price ?? null,
  bidQty: bids[0]?.qty ?? 0,
  ask: asks[0]?.price ?? null,
  askQty: asks[0]?.qty ?? 0,
  last: null,
})

/**
 * Two minutes of two thin markets, their close, and their results some seconds
 * later. Books come with the quote of their best prices, the way the hub sends
 * them. Now and then a market goes quiet, the connection starts over, or a trade
 * is reported twice.
 */
export function dayOf(seed: number, opens = OPEN): Moment[] {
  const random = createRandom(seed)
  const pick = (limit: number): number => Math.floor(random.uniform() * limit)
  const chance = (p: number): boolean => random.uniform() < p
  const closes = opens + LIFE_MS
  const specs = TICKERS.map((ticker) =>
    market({ ticker, openTs: opens, closeTs: closes })
  )
  const middle = new Map<string, number>(
    TICKERS.map((ticker) => [ticker, 30 + pick(41)])
  )
  const quietUntil = new Map<string, number>()
  const hello = (now: number): LiveEvent => ({
    type: "hello",
    mode: "socket",
    now,
    lifetimeMs: LIFE_MS,
  })
  let index = 50_000
  let prints = 0
  let again: Print[] = []

  const first = opens + TICK_MS
  const moments: Moment[] = [
    { now: first, events: [hello(first), { type: "markets", markets: specs }] },
  ]
  for (let now = first + TICK_MS; now < closes; now += TICK_MS) {
    const events: LiveEvent[] = []
    if (chance(0.004)) events.push(hello(now))
    if (again.length > 0) events.push({ type: "prints", prints: again })
    again = []
    index *= 1 + (pick(11) - 5) / 20_000
    events.push({
      type: "index",
      tick: { ts: now, value: index, source: "estimate" },
    })
    for (const ticker of TICKERS) {
      if (chance(0.01)) quietUntil.set(ticker, now + (2 + pick(8)) * TICK_MS)
      if ((quietUntil.get(ticker) ?? 0) > now) continue
      const before = middle.get(ticker) ?? 50
      const cents = Math.min(92, Math.max(8, before + pick(5) - 2))
      middle.set(ticker, cents)
      const side = (way: 1 | -1): BookLevel[] =>
        Array.from({ length: pick(4) }, (_, n) => ({
          price: (cents + way * (1 + n)) * 100,
          // From a quarter of a contract to fifteen: less than most orders want.
          qty: 25 * (1 + pick(60)),
        }))
      if (chance(0.85)) {
        const book: Book = {
          ticker,
          ts: now - pick(200),
          bids: side(-1),
          asks: side(1),
        }
        events.push({ type: "quotes", quotes: [quoteOf(book)] })
        events.push({ type: "book", book })
      }
      if (chance(0.5)) {
        const print: Print = {
          id: `print-${seed}-${++prints}`,
          ticker,
          ts: now - pick(600),
          price: (cents + pick(5) - 2) * 100,
          qty: 25 * (1 + pick(120)),
          taker: chance(0.5) ? "yes" : "no",
          block: chance(0.02),
        }
        events.push({ type: "prints", prints: [print] })
        if (chance(0.1)) again.push(print)
      }
    }
    moments.push({ now, events })
  }
  // The markets close, and nobody knows the results yet. News about the last orders is still on its way.
  const closed = specs.map((spec): MarketSpec => ({
    ...spec,
    status: "closed",
  }))
  const settled = closed.map((spec): MarketSpec => ({
    ...spec,
    status: "settled",
    result: chance(0.5) ? "yes" : "no",
    settledAt: index,
  }))
  // Most of the time the results come with the close, before the last news is in.
  const settles = closes + (chance(0.75) ? 0 : (1 + pick(16)) * TICK_MS)
  // Long enough after it for every doubt to be cleared up.
  for (let now = closes; now <= settles + 120 * TICK_MS; now += TICK_MS) {
    const markets = now === settles ? settled : now === closes ? closed : null
    const tick: LiveEvent = {
      type: "index",
      tick: { ts: now, value: index, source: "estimate" },
    }
    moments.push({
      now,
      events: markets ? [{ type: "markets", markets }, tick] : [tick],
    })
  }
  return moments
}

/** A rule that trades often, in one of the ways a rule can. */
export function ruleOf(pick: (limit: number) => number): Rule {
  const waits = pick(2) === 0
  const stance = pick(2) === 0 ? "follow" : "fade"
  const moves = pick(3) === 0
  const sides = ["yes", "no", "both"] as const
  const least = 2 + pick(25)
  const rule = ruleWith({
    entry: moves
      ? { kind: "price_move", move: 1 + pick(2), seconds: 3 + pick(8), stance }
      : { kind: "always", side: sides[pick(waits ? 3 : 2)] ?? "yes" },
    filters: { secondsLeft: { min: least, max: 900 }, maxSpread: 10 },
    order: waits
      ? {
          kind: "wait",
          offset: pick(2),
          cancelAfter: 3 + pick(15),
          cancelOnMove: pick(2) === 0 ? null : 1 + pick(5),
        }
      : { kind: "take", maxSlippage: pick(3) },
    exit: {
      target: pick(3) === 0 ? null : 1 + pick(3),
      targetStyle: pick(2) === 0 ? "wait" : "take",
      stop: pick(3) === 0 ? null : 1 + pick(3),
      after: pick(2) === 0 ? null : 3 + pick(20),
      beforeClose: pick(3) === 0 ? null : 1 + pick(Math.min(least - 1, 3)),
      onReversal: moves && pick(2) === 0,
    },
    size: { kind: "contracts", contracts: 1 + pick(9) },
    maxEntries: 100,
    cooldown: pick(3),
  })
  const parsed = parseRule(rule)
  if (!parsed.ok) throw new Error(parsed.problems[0]?.message)
  return rule
}

/** Limits tight enough to be in the way, each in its turn. */
export const limitsOf = (
  pick: (limit: number) => number
): { [K in keyof RiskLimits]: number } => ({
  maxOrderContracts: 3 + pick(8),
  maxMarketLoss: (2 + pick(6)) * DOLLAR,
  maxOpenLoss: (3 + pick(8)) * DOLLAR,
  maxDailyLoss: (2 + pick(10)) * DOLLAR,
  maxTotalLoss: (2 + pick(10)) * DOLLAR,
  maxDrawdown: (1 + pick(10)) * DOLLAR,
  maxOrdersPerMinute: 6 + pick(30),
  maxOpenOrders: 2 + pick(6),
  maxQuoteAgeMs: 1_000 + pick(2_000),
  minSecondsToClose: pick(12),
})
