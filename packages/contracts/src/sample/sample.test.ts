import type { IndexTick, MarketSpec, Quote } from "@ktrader/core"
import { FINE_TAILS } from "@ktrader/core"
import type { SignalModel } from "@ktrader/core/platform/contract-type"
import { createScenario } from "@ktrader/core/testing/scenario"
import { describe, expect, it } from "vitest"

import { sampleType } from "./contract-type"
import { sampleStrategy } from "./strategy"

const MINUTE = 60_000
const CLOSE = Date.parse("2027-02-03T20:30:00Z")
const NOW = CLOSE - 5 * MINUTE
const NOTHING = { markets: [], centers: new Map(), results: new Map() }

const spec: MarketSpec = {
  ticker: "KXBTC15M-27FEB031530-30",
  eventTicker: "KXBTC15M-27FEB031530",
  seriesTicker: "KXBTC15M",
  kind: "updown",
  title: "Bitcoin up or down",
  label: "Up",
  openTs: CLOSE - 15 * MINUTE,
  closeTs: CLOSE,
  floorStrike: 50_000,
  capStrike: null,
  floorInclusive: true,
  bands: FINE_TAILS,
  fees: { kind: "quadratic", multiplier: 1 },
  shard: 0,
  status: "open",
  result: null,
  settledAt: null,
}
const quote = (bid: number, ts = NOW): Quote => ({
  ticker: spec.ticker,
  ts,
  bid,
  bidQty: 700,
  ask: bid + 100,
  askQty: 900,
  last: null,
})
const tick = (value: number, ts = NOW): IndexTick => ({
  ts,
  value,
  source: "official",
})

/** A model that has seen one contract, one quote and one Bitcoin price. */
function modelWith(price: Quote, index: IndexTick): SignalModel {
  const model = sampleType.createModel(
    { closes: [], learned: {}, events: [] },
    [sampleStrategy]
  )
  model.push({ type: "markets", markets: [spec] })
  model.push({ type: "quotes", quotes: [price] })
  model.push({ type: "index", tick: index })
  return model
}

describe("the sample's contract type", () => {
  it("reads its own tickers only", () => {
    expect(sampleType.readTicker(spec.ticker)).toEqual({
      ticker: spec.ticker,
      eventTicker: spec.eventTicker,
      closeTs: CLOSE,
      kind: "updown",
    })
    expect(sampleType.readTicker("KXBTCD-27FEB0315-T50199.99")).toBeNull()
    expect(sampleType.readTicker("anything")).toBeNull()
  })

  it("knows which contracts matter now", () => {
    expect(sampleType.events(NOW)).toEqual([
      {
        series: "KXBTC15M",
        eventTicker: spec.eventTicker,
        openTs: spec.openTs,
        closeTs: CLOSE,
      },
    ])
    expect(sampleType.events(CLOSE + MINUTE)).toHaveLength(2)
  })

  it("follows a contract until its result has been seen", () => {
    const other = { ...spec, ticker: "OTHER", seriesTicker: "OTHER" }
    const first = sampleType.follow([other, spec], null, NOW, NOTHING)
    expect(first.markets).toEqual([spec])
    const settled: MarketSpec = { ...spec, status: "settled", result: "yes" }
    const after = CLOSE + MINUTE
    const second = sampleType.follow([settled], null, after, first)
    expect(second.results.get(spec.ticker)).toBe(after)
    const third = sampleType.follow([settled], null, after + MINUTE, second)
    expect(third.results.get(spec.ticker)).toBe(after)
    expect(
      sampleType.follow([settled], null, CLOSE + 3 * MINUTE, third).markets
    ).toEqual([])
  })
})

describe("the sample's model", () => {
  it("signals a clear gap once, on the side that is too cheap", () => {
    const model = modelWith(quote(4_000), tick(50_100))
    const { board, signals } = model.read(NOW)
    expect(board).toMatchObject({ contractTypeId: "sample-btc-15m", ts: NOW })
    expect(signals).toHaveLength(1)
    expect(signals[0]).toMatchObject({
      id: `sample-edge:${spec.ticker}:${NOW}`,
      side: "yes",
      price: 4_100,
      maxPrice: 4_200,
      capacity: 900,
      strategyChecksum: sampleStrategy.checksum,
    })
    const { odds = 0, edge = 0 } = signals[0] ?? {}
    expect(odds).toBeGreaterThan(0.8)
    // What is left of the odds after the price and the fee of 7% of 0.41 × 0.59.
    expect(edge).toBeCloseTo(odds * 10_000 - 4_100 - 169.33, 2)
    expect(model.read(NOW + 1_000).signals).toEqual([])
  })

  it("gives the numbers of NO when NO is too cheap", () => {
    const [signal] = modelWith(quote(6_000), tick(49_900)).read(NOW).signals
    expect(signal).toMatchObject({
      side: "no",
      price: 4_000,
      maxPrice: 4_100,
      capacity: 700,
    })
    expect(signal?.odds).toBeGreaterThan(0.8)
  })

  it("stays quiet at a fair price", () => {
    const { board, signals } = modelWith(quote(4_950), tick(50_000)).read(NOW)
    expect(signals).toEqual([])
    expect(board.contracts[0]?.score.verdict.kind).toBe("wait")
  })

  it("never uses a price from after the moment it is asked about", () => {
    const late = modelWith(quote(4_000, NOW + 1), tick(50_100, NOW + 1))
    const [contract] = late.read(NOW).board.contracts
    expect(contract).toMatchObject({ quote: null, fair: null })
    expect(late.read(NOW).signals).toEqual([])
    expect(late.read(NOW + 1).signals).toHaveLength(1)
  })

  it("forgets everything when the connection starts again", () => {
    const model = modelWith(quote(4_000), tick(50_100))
    model.push({ type: "hello", mode: "poll", now: NOW, lifetimeMs: 1 })
    expect(model.read(NOW)).toMatchObject({
      board: { contracts: [] },
      signals: [],
    })
  })

  it("has odds between 0 and 1 for every second of a made-up hour", () => {
    const market = createScenario({ seed: 7, startTs: CLOSE - 60 * MINUTE })
    const model = sampleType.createModel(
      { closes: [], learned: {}, events: [] },
      [sampleStrategy]
    )
    let seen = 0
    for (let second = 0; second < 3_600; second++) {
      for (const event of market.next()) model.push(event)
      for (const { fair } of model.read(market.now).board.contracts) {
        if (!fair) continue
        seen++
        if (!(fair.yes >= 0 && fair.yes <= 1))
          throw new Error(`Odds of ${fair.yes}`)
      }
    }
    expect(seen).toBeGreaterThan(3_000)
  })
})
