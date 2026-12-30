import { describe, expect, it } from "vitest"
import type { ContractView, Desk, WindowView } from "../desk"
import type { ParentOrder, SizeTier } from "../flow"
import type { MarketSpec, Side } from "../market"
import type { CalendarEvent } from "../news"
import type { Verdict } from "../score"
import { createAlertTracker, type AlertInput } from "./alerts"

const T = 1_798_416_000_000
const NOTHING: AlertInput = { orders: [], settled: [] }
const WAIT: Verdict = { kind: "wait", reason: "fair_price" }
const buy = (side: Side): Verdict => ({
  kind: "trade",
  side,
  price: 5500,
  maxPrice: 5800,
  edge: 300,
  contracts: 10,
})

function spec(ticker: string, over: Partial<MarketSpec> = {}): MarketSpec {
  return {
    ticker,
    eventTicker: ticker,
    seriesTicker: "KXBTC15M",
    kind: "updown",
    title: "",
    label: "Up",
    openTs: T,
    closeTs: T + 900_000,
    floorStrike: 50_000,
    capStrike: null,
    floorInclusive: true,
    bands: [],
    fees: { kind: "quadratic", multiplier: 1 },
    shard: 2,
    status: "open",
    result: null,
    settledAt: null,
    ...over,
  }
}

function contract(ticker: string, verdict: Verdict): ContractView {
  return {
    spec: spec(ticker),
    quote: null,
    fair: null,
    score: {
      ticker,
      ts: T,
      model: 0.6,
      market: 0.55,
      blended: 0.6,
      modelWeight: 1,
      edgeYes: 300,
      edgeNo: -500,
      verdict,
    },
    plan: null,
  }
}

function desk(
  ts: number,
  verdict: Verdict = WAIT,
  over: Partial<Desk> = {},
  ticker = "A"
): Desk {
  const current: WindowView = {
    ...contract(ticker, verdict),
    path: [],
    settling: null,
    book: null,
    flow: null,
    flowFrom: null,
    flowState: "unknown",
  }
  return {
    ts,
    mode: "socket",
    index: null,
    current,
    next: null,
    hours: [],
    nextEvent: null,
    quiet: false,
    feeds: [],
    ...over,
  }
}

function order(tier: SizeTier, over: Partial<ParentOrder> = {}): ParentOrder {
  return {
    id: tier,
    ticker: "A",
    ts: T,
    taker: "yes",
    qty: 100_000,
    avgPrice: 5000,
    worstPrice: 5000,
    cost: 500_000_000,
    effective: 500_000_000,
    tier,
    prints: 1,
    levels: 1,
    sweep: false,
    tail: false,
    direction: 1,
    msToClose: 60_000,
    ...over,
  }
}

const kinds = (alerts: { kind: string }[]) => alerts.map((a) => a.kind)

describe("edges", () => {
  it("announces an edge once, after it has held for two seconds", () => {
    const tracker = createAlertTracker()
    expect(tracker.update(desk(T, buy("yes")), NOTHING)).toEqual([])
    expect(tracker.update(desk(T + 1_900, buy("yes")), NOTHING)).toEqual([])
    const [alert] = tracker.update(desk(T + 2_000, buy("yes")), NOTHING)
    expect(alert).toMatchObject({ kind: "edge", model: 0.6 })
    expect(tracker.update(desk(T + 9_000, buy("yes")), NOTHING)).toEqual([])
  })

  it("says nothing about an edge that only flickers", () => {
    const tracker = createAlertTracker()
    for (let i = 0; i < 20; i++)
      expect(
        tracker.update(desk(T + i * 1_000, i % 2 ? WAIT : buy("yes")), NOTHING)
      ).toEqual([])
  })

  it("rides out a short gap, then reports the edge gone and can announce it again", () => {
    const tracker = createAlertTracker()
    tracker.update(desk(T, buy("yes")), NOTHING)
    tracker.update(desk(T + 2_000, buy("yes")), NOTHING)
    expect(tracker.update(desk(T + 6_000), NOTHING)).toEqual([])
    expect(tracker.update(desk(T + 6_500, buy("yes")), NOTHING)).toEqual([])
    expect(kinds(tracker.update(desk(T + 11_500), NOTHING))).toEqual([
      "edge_gone",
    ])
    tracker.update(desk(T + 12_000, buy("yes")), NOTHING)
    expect(
      kinds(tracker.update(desk(T + 14_000, buy("yes")), NOTHING))
    ).toEqual(["edge"])
  })

  it("treats a change of side as a new edge", () => {
    const tracker = createAlertTracker()
    tracker.update(desk(T, buy("yes")), NOTHING)
    tracker.update(desk(T + 2_000, buy("yes")), NOTHING)
    expect(tracker.update(desk(T + 3_000, buy("no")), NOTHING)).toEqual([])
    expect(
      tracker.update(desk(T + 5_000, buy("no")), NOTHING)[0]
    ).toMatchObject({ kind: "edge", verdict: { side: "no" } })
  })
})

describe("windows and results", () => {
  it("marks a new window, but not the one already open at the start", () => {
    const tracker = createAlertTracker()
    expect(tracker.update(desk(T), NOTHING)).toEqual([])
    expect(
      kinds(tracker.update(desk(T + 900_000, WAIT, {}, "B"), NOTHING))
    ).toEqual(["opened"])
    expect(tracker.update(desk(T + 901_000, WAIT, {}, "B"), NOTHING)).toEqual(
      []
    )
  })

  it("compares the result with what was announced", () => {
    const tracker = createAlertTracker()
    tracker.update(desk(T, buy("yes")), NOTHING)
    tracker.update(desk(T + 2_000, buy("yes")), NOTHING)
    const settled = [
      spec("A", { result: "no" }),
      spec("quiet window", { result: "yes" }),
      spec("a level nobody called", { kind: "above", result: "yes" }),
      spec("not decided yet"),
    ]
    const alerts = tracker.update(desk(T + 903_000, WAIT, {}, "B"), {
      orders: [],
      settled,
    })
    expect(alerts.filter((a) => a.kind === "settled")).toMatchObject([
      { spec: { ticker: "A" }, result: "no", call: "yes" },
      { spec: { ticker: "quiet window" }, result: "yes", call: null },
    ])
  })

  it("says what a contract paid that was settled between yes and no", () => {
    const tracker = createAlertTracker()
    tracker.update(desk(T, buy("yes")), NOTHING)
    tracker.update(desk(T + 2_000, buy("yes")), NOTHING)
    const alerts = tracker.update(desk(T + 903_000, WAIT, {}, "B"), {
      orders: [],
      settled: [
        spec("A", { result: null, payout: 4_000 }),
        spec("a level nobody called", { kind: "above", payout: 4_000 }),
      ],
    })
    expect(alerts.filter((a) => a.kind === "settled")).toMatchObject([
      { spec: { ticker: "A" }, result: 4_000, call: "yes" },
    ])
  })
})

describe("orders and events", () => {
  it("reports whales on contracts we follow and leaves out near-certain prices", () => {
    const tracker = createAlertTracker()
    const orders = [
      order("retail"),
      order("mid"),
      order("whale"),
      order("mega"),
      order("whale", { id: "tail", tail: true }),
      order("mega", { id: "elsewhere", ticker: "Z" }),
    ]
    expect(
      tracker.update(desk(T), { orders, settled: [] }).map((a) => a.id)
    ).toEqual(["order:whale", "order:mega"])
  })

  it("warns once, ten minutes before a scheduled event", () => {
    const tracker = createAlertTracker()
    const nextEvent = { id: "cpi", ts: T + 700_000 } as CalendarEvent
    expect(tracker.update(desk(T, WAIT, { nextEvent }), NOTHING)).toEqual([])
    expect(
      kinds(tracker.update(desk(T + 100_000, WAIT, { nextEvent }), NOTHING))
    ).toEqual(["event"])
    expect(
      tracker.update(desk(T + 101_000, WAIT, { nextEvent }), NOTHING)
    ).toEqual([])
  })
})
