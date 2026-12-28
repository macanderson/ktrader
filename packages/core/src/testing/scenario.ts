/**
 * A made-up trading day, for tests and for working on the pages without a key or
 * a network: Bitcoin as a random walk, contracts priced around their true odds,
 * orders of every size, and results. Nothing in it is market data, and anything
 * that shows it to a person must say so.
 */
import type { Book, BookLevel, MarketSpec, Print, Quote, Side } from "../market"
import { normCdf } from "../math/normal"
import type { LiveEvent } from "../stream"
import { snapDown, snapUp, tickDown, tickUp, WHOLE_CENTS } from "../ticks"
import { newYork } from "../time"
import { PRICE_ONE } from "../units"
import { createRandom } from "./random"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const WINDOW = 15 * MINUTE
const HOUR = 60 * MINUTE
/** Settled contracts stay listed this long, so that listeners see the result. */
const LINGER = 2 * MINUTE

/** The 15-minute contracts trade in tenths of a cent near 0 and 100¢. */
const FINE_TAILS = [
  { from: 10, to: 1_000, step: 10 },
  { from: 1_000, to: 9_000, step: 100 },
  { from: 9_000, to: 9_990, step: 10 },
]

export interface ScenarioOptions {
  seed: number
  startTs: number
  /** Bitcoin at the start, in dollars. */
  price?: number
  /** Yearly volatility: 0.45 is a normal day. */
  volatility?: number
  /** Hourly strikes on each side of the price. */
  rungs?: number
}

export interface Scenario {
  /** One-minute closes of the two days before the start, oldest first. `ts` is when the minute ended. */
  readonly closes: { ts: number; close: number }[]
  readonly now: number
  /** Moves one second on and returns everything that happened in it. */
  next(): LiveEvent[]
}

export function createScenario({
  seed,
  startTs,
  price = 50_000,
  volatility = 0.45,
  rungs = 12,
}: ScenarioOptions): Scenario {
  const random = createRandom(seed)
  const perSecond = volatility / Math.sqrt(365 * 86_400)
  const step = (value: number, seconds: number): number =>
    value * Math.exp(perSecond * Math.sqrt(seconds) * random.normal())

  let now = Math.floor(startTs / SECOND) * SECOND
  let index = price
  const closes: Scenario["closes"] = []
  const firstMinute = Math.floor(now / MINUTE) * MINUTE
  for (let i = 2 * 1_440; i >= 0; i--) {
    index = step(index, 60)
    closes.push({ ts: firstMinute - i * MINUTE, close: index })
  }

  const lastMinute: number[] = Array.from({ length: 60 }, () => index)
  const average = (): number =>
    Math.round(lastMinute.reduce((a, b) => a + b, 0) / 0.6) / 100

  const markets = new Map<string, MarketSpec>()
  const drift = new Map<string, number>()
  let started = false
  let printId = 0
  let listedHour = 0

  /** Chance of finishing above `strike`, allowing for the 60-second average at the end. */
  function above(strike: number, closeTs: number): number {
    const seconds = Math.max((closeTs - now) / SECOND - 40, 0.5)
    return normCdf(Math.log(index / strike) / (perSecond * Math.sqrt(seconds)))
  }

  function odds(spec: MarketSpec): number {
    const { floorStrike, capStrike, closeTs } = spec
    if (floorStrike === null) return capStrike === null ? 0.5 : 0
    return (
      above(floorStrike, closeTs) -
      (capStrike === null ? 0 : above(capStrike, closeTs))
    )
  }

  /** What others charge: the true odds plus a slowly wandering error of about a cent. */
  function quote(spec: MarketSpec): Quote {
    const error =
      (drift.get(spec.ticker) ?? 0) * 0.95 + 0.0025 * random.normal()
    drift.set(spec.ticker, error)
    const middle = Math.min(Math.max(odds(spec) + error, 0), 1) * PRICE_ONE
    const bid = snapDown(middle - 20, spec.bands)
    const ask = bid === null ? snapUp(1, spec.bands) : tickUp(bid, spec.bands)
    const size = (): number =>
      100 * Math.ceil(Math.exp(6 + 0.8 * random.normal()))
    return {
      ticker: spec.ticker,
      ts: now,
      bid,
      bidQty: bid === null ? 0 : size(),
      ask,
      askQty: ask === null ? 0 : size(),
      last: null,
    }
  }

  function book(spec: MarketSpec, best: Quote): Book {
    const side = (
      from: number | null,
      qty: number,
      next: typeof tickUp
    ): BookLevel[] => {
      const levels: BookLevel[] = []
      let at = from
      for (let i = 0; at !== null && i < 12; i++) {
        levels.push({
          price: at,
          qty:
            i === 0 ? qty : 100 * Math.ceil(300 * (i + 1) * random.uniform()),
        })
        at = next(at, spec.bands)
      }
      return levels
    }
    return {
      ticker: spec.ticker,
      ts: now,
      bids: side(best.bid, best.bidQty, tickDown),
      asks: side(best.ask, best.askQty, tickUp),
    }
  }

  /** Orders that crossed the spread. Small ones are common; one in a thousand is a whale. */
  function trade(spec: MarketSpec, best: Quote, mean: number): Print[] {
    const prints: Print[] = []
    for (let n = random.poisson(mean); n > 0; n--) {
      const taker: Side = random.uniform() < odds(spec) ? "yes" : "no"
      const whale = random.uniform() < 0.001
      let left = Math.ceil(
        Math.exp((whale ? 14 : 7.3) + (whale ? 0.5 : 1.3) * random.normal())
      )
      let at = taker === "yes" ? best.ask : best.bid
      const ts = now - Math.floor(random.uniform() * SECOND)
      while (left > 0 && at !== null) {
        const next = (taker === "yes" ? tickUp : tickDown)(at, spec.bands)
        const qty = next === null ? left : Math.min(left, 60_000)
        prints.push({
          id: `practice-${++printId}`,
          ticker: spec.ticker,
          ts,
          price: at,
          qty,
          taker,
          block: false,
        })
        left -= qty
        at = next
      }
    }
    return prints.sort((a, b) => a.ts - b.ts)
  }

  /** Lists, opens, settles and removes contracts. True when anything changed. */
  function schedule(): boolean {
    let changed = false
    const set = (spec: MarketSpec): void => {
      markets.set(spec.ticker, spec)
      changed = true
    }

    const open = Math.floor(now / WINDOW) * WINDOW
    for (const spec of [window(open), window(open + WINDOW)])
      if (!markets.has(spec.ticker)) set(spec)
    const hour = Math.floor(now / HOUR) * HOUR
    if (hour !== listedHour) {
      listedHour = hour
      ladder(hour, index, rungs).forEach(set)
    }

    for (const spec of [...markets.values()]) {
      if (spec.result !== null) {
        if (now <= spec.closeTs + LINGER) continue
        markets.delete(spec.ticker)
        changed = true
      } else if (now >= spec.closeTs) {
        const settledAt = average()
        const result = pays(spec, settledAt) ? "yes" : "no"
        set({ ...spec, status: "settled", result, settledAt })
      } else if (now >= spec.openTs && spec.status === "unopened") {
        const floorStrike = spec.floorStrike ?? average()
        set({ ...spec, status: "open", floorStrike })
      }
    }
    return changed
  }

  return {
    closes,
    get now() {
      return now
    },
    next() {
      const events: LiveEvent[] = []
      if (!started)
        events.push({ type: "hello", mode: "poll", now, lifetimeMs: 290_000 })
      now += SECOND
      index = step(index, 1)
      lastMinute.push(index)
      lastMinute.shift()
      started = true
      if (schedule())
        events.push({ type: "markets", markets: [...markets.values()] })
      events.push({
        type: "index",
        tick: {
          ts: now,
          value: Math.round(index * 100) / 100,
          source: "estimate",
        },
      })

      const quotes: Quote[] = []
      const prints: Print[] = []
      for (const spec of markets.values()) {
        if (spec.result !== null) continue
        const best = quote(spec)
        quotes.push(best)
        if (spec.status !== "open") continue
        const leading = spec.kind === "updown"
        prints.push(...trade(spec, best, leading ? 6 : 0.05))
        if (leading) events.push({ type: "book", book: book(spec, best) })
      }
      events.push({ type: "quotes", quotes })
      if (prints.length > 0) events.push({ type: "prints", prints })
      if (now % (5 * SECOND) === 0)
        events.push({
          type: "health",
          feeds: [
            {
              id: "practice",
              label: "Practice data",
              state: "live",
              lastTs: now,
              delayMs: 0,
              note: "Made-up prices for testing. Nothing here is real.",
            },
          ],
        })
      return events
    },
  }
}

function pays(spec: MarketSpec, settledAt: number): boolean {
  const floor = spec.floorStrike ?? 0
  return (
    (spec.floorInclusive ? settledAt >= floor : settledAt > floor) &&
    (spec.capStrike === null || settledAt <= spec.capStrike)
  )
}

const MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ")
const two = (n: number): string => String(n).padStart(2, "0")

function common(closeTs: number, openTs: number) {
  const { year, month, day, hour, minute } = newYork(closeTs)
  return {
    date: `${two(year % 100)}${MONTHS[month - 1]}${two(day)}${two(hour)}`,
    minute: two(minute),
    base: {
      openTs,
      closeTs,
      fees: { kind: "quadratic", multiplier: 1 },
      shard: 2,
      status: "unopened",
      result: null,
      settledAt: null,
    } as const,
  }
}

function window(openTs: number): MarketSpec {
  const { date, minute, base } = common(openTs + WINDOW, openTs)
  const eventTicker = `KXBTC15M-${date}${minute}`
  return {
    ...base,
    ticker: `${eventTicker}-${minute}`,
    eventTicker,
    seriesTicker: "KXBTC15M",
    kind: "updown",
    title: "BTC price up in next 15 mins?",
    label: "Up",
    floorStrike: null,
    capStrike: null,
    floorInclusive: true,
    bands: FINE_TAILS,
  }
}

function ladder(openTs: number, price: number, rungs: number): MarketSpec[] {
  const { date, base } = common(openTs + HOUR, openTs)
  const middle = Math.round(price / 100) * 100
  const dollars = (n: number): string => `$${n.toLocaleString("en-US")}`
  const specs: MarketSpec[] = []
  for (let i = rungs; i >= -rungs; i--) {
    const strike = middle + i * 100
    specs.push({
      ...base,
      ticker: `KXBTCD-${date}-T${strike - 0.01}`,
      eventTicker: `KXBTCD-${date}`,
      seriesTicker: "KXBTCD",
      kind: "above",
      title: `Bitcoin above ${dollars(strike)}?`,
      label: `${dollars(strike)} or above`,
      floorStrike: strike - 0.01,
      capStrike: null,
      floorInclusive: false,
      bands: WHOLE_CENTS,
    })
    if (i < rungs)
      specs.push({
        ...base,
        ticker: `KXBTC-${date}-B${strike + 50}`,
        eventTicker: `KXBTC-${date}`,
        seriesTicker: "KXBTC",
        kind: "range",
        title: `Bitcoin between ${dollars(strike)} and ${dollars(strike + 99.99)}?`,
        label: `${dollars(strike)} to ${(strike + 99.99).toLocaleString("en-US")}`,
        floorStrike: strike,
        capStrike: strike + 99.99,
        floorInclusive: true,
        bands: WHOLE_CENTS,
      })
  }
  return specs
}
