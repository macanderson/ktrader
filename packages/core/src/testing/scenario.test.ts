import { describe, expect, it } from "vitest"
import type { MarketSpec, Print, Quote } from "../market"
import type { LiveEvent } from "../stream"
import { isValidPrice } from "../ticks"
import { createScenario } from "./scenario"

// 14:29:00 in New York: one minute before a window closes and another opens.
const START = Date.UTC(2026, 11, 28, 19, 29)

function run(seconds: number, seed = 1) {
  const scenario = createScenario({ seed, startTs: START, rungs: 4 })
  const events: LiveEvent[] = []
  for (let i = 0; i < seconds; i++) events.push(...scenario.next())
  return { scenario, events }
}

const of = <T extends LiveEvent["type"]>(events: LiveEvent[], type: T) =>
  events.filter((e): e is Extract<LiveEvent, { type: T }> => e.type === type)

describe("createScenario", () => {
  it("gives the same day for the same seed and another one for another seed", () => {
    expect(run(30).events).toEqual(run(30).events)
    expect(run(30).events).not.toEqual(run(30, 2).events)
  })

  it("starts with hello, then the markets, using Kalshi's ticker format", () => {
    const { events, scenario } = run(1)
    expect(events[0]?.type).toBe("hello")
    expect(events[1]?.type).toBe("markets")
    const tickers = of(events, "markets")[0]?.markets.map((m) => m.ticker)
    expect(tickers).toContain("KXBTC15M-26DEC281430-30")
    expect(tickers).toContain("KXBTC15M-26DEC281445-45")
    expect(tickers?.some((t) => /^KXBTCD-26DEC2815-T\d+\.99$/.test(t))).toBe(
      true
    )
    expect(tickers?.some((t) => /^KXBTC-26DEC2815-B\d+50$/.test(t))).toBe(true)
    expect(scenario.closes).toHaveLength(2_881)
  })

  it("settles each window on the average of its last minute, which is the next one's strike", () => {
    const { events } = run(75)
    const specs = new Map<string, MarketSpec>()
    for (const { markets } of of(events, "markets"))
      for (const spec of markets) specs.set(spec.ticker, spec)
    const closed = specs.get("KXBTC15M-26DEC281430-30")
    const opened = specs.get("KXBTC15M-26DEC281445-45")
    const last = of(events, "index")
      .map((e) => e.tick)
      .filter((t) => t.ts > START && t.ts <= START + 60_000)
    const mean = last.reduce((sum, t) => sum + t.value, 0) / last.length
    expect(last).toHaveLength(60)
    expect(closed?.settledAt).toBeCloseTo(mean, 1)
    expect(opened?.floorStrike).toBe(closed?.settledAt)
    expect(closed?.result).toBe(
      (closed?.settledAt ?? 0) >= (closed?.floorStrike ?? 0) ? "yes" : "no"
    )
  })

  it("only quotes and trades at valid prices, with the bid below the ask", () => {
    const { events } = run(90)
    const bands = new Map(
      of(events, "markets").flatMap((e) =>
        e.markets.map((m) => [m.ticker, m.bands] as const)
      )
    )
    const quotes: Quote[] = of(events, "quotes").flatMap((e) => e.quotes)
    const prints: Print[] = of(events, "prints").flatMap((e) => e.prints)
    expect(quotes.length).toBeGreaterThan(1_000)
    expect(prints.length).toBeGreaterThan(300)
    for (const { ticker, bid, ask } of quotes) {
      for (const price of [bid, ask])
        if (price !== null)
          expect(isValidPrice(price, bands.get(ticker) ?? [])).toBe(true)
      if (bid !== null && ask !== null) expect(bid).toBeLessThan(ask)
    }
    for (const { ticker, price } of prints)
      expect(isValidPrice(price, bands.get(ticker) ?? [])).toBe(true)
    expect(new Set(prints.map((p) => p.id)).size).toBe(prints.length)
  })

  it("prices contracts near their true odds", () => {
    let gap = 0
    let windows = 0
    for (let seed = 1; seed <= 150; seed++) {
      const { events } = run(61, seed)
      const ticker = "KXBTC15M-26DEC281430-30"
      const quote = of(events, "quotes")[0]?.quotes.find(
        (q) => q.ticker === ticker
      )
      const spec = of(events, "markets")
        .flatMap((e) => e.markets)
        .find((m) => m.ticker === ticker && m.result !== null)
      if (!quote || !spec) continue
      windows++
      gap +=
        ((quote.bid ?? 0) + (quote.ask ?? 10_000)) / 20_000 -
        (spec.result === "yes" ? 1 : 0)
    }
    expect(windows).toBe(150)
    // Three standard errors of 150 coin flips.
    expect(Math.abs(gap / windows)).toBeLessThan(0.125)
  })
})
