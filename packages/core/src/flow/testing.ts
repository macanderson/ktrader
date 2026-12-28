/** Builders for the tests of this package. Nothing in the app imports this. */
import type { MarketSpec, Print } from "../market"
import { createRandom } from "../testing/random"
import type { Random } from "../testing/random"
import { CENT, CONTRACT } from "../units"

export const OPEN = Date.UTC(2026, 11, 28, 15, 0)
const MINUTE = 60_000

/** A 15-minute market that opened at `OPEN`. */
export function market(over: Partial<MarketSpec> = {}): MarketSpec {
  const ticker = over.ticker ?? "KXBTC15M-26DEC281015-15"
  return {
    ticker,
    eventTicker: ticker.replace(/-[^-]*$/, ""),
    seriesTicker: ticker.replace(/-.*$/, ""),
    kind: "updown",
    title: "Bitcoin up in the next 15 minutes?",
    label: "Up",
    openTs: OPEN,
    closeTs: OPEN + 15 * MINUTE,
    floorStrike: 50_000,
    capStrike: null,
    floorInclusive: true,
    bands: [{ from: 0, to: 10_000, step: CENT }],
    fees: { kind: "quadratic", multiplier: 1 },
    shard: 2,
    status: "open",
    result: null,
    settledAt: null,
    ...over,
  }
}

let nextId = 0

/** A trade, in cents and contracts. `cents` is a YES price, as on the real tape. */
export function print(
  ts: number,
  taker: Print["taker"],
  cents: number,
  contracts: number,
  over: Partial<Print> = {}
): Print {
  nextId += 1
  return {
    id: `print-${nextId}`,
    ticker: market().ticker,
    ts,
    price: Math.round(cents * CENT),
    qty: Math.round(contracts * CONTRACT),
    taker,
    block: false,
    ...over,
  }
}

export function shuffled<T>(items: readonly T[], random: Random): T[] {
  return items
    .map((item) => ({ item, at: random.uniform() }))
    .sort((a, b) => a.at - b.at)
    .map(({ item }) => item)
}

/** A busy stretch of trading: many small orders, a few large ones, some at near-certain prices. */
export function busyTape(seed: number, count: number, lengthMs: number) {
  const random = createRandom(seed)
  const prints: Print[] = []
  for (let i = 0; i < count; i++) {
    const ts = OPEN + Math.floor(random.uniform() * lengthMs)
    const taker = random.uniform() < 0.5 ? "yes" : "no"
    const cents =
      random.uniform() < 0.2
        ? 96 + 3 * random.uniform()
        : 20 + 60 * random.uniform()
    // Sizes with a heavy tail, as on the real tape: one in a thousand is about 700 times the smallest.
    const contracts = 5 * random.uniform() ** -0.95
    const levels = random.uniform() < 0.05 ? 3 : 1
    for (let level = 0; level < levels; level++) {
      const step = taker === "yes" ? level : -level
      prints.push(print(ts, taker, Math.round(cents) + step, contracts))
    }
  }
  return prints.sort((a, b) => a.ts - b.ts)
}
