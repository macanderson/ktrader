import type { Alert, MarketSpec, ParentOrder, Verdict } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { alertLine } from "./alert-line"

/** 9 December 2026, 2:15 PM in New York. */
const OPEN = Date.UTC(2026, 11, 9, 19, 15)
const MINUTE = 60_000

const windowSpec: MarketSpec = {
  ticker: "WINDOW",
  eventTicker: "WINDOW",
  seriesTicker: "WINDOW",
  kind: "updown",
  title: "",
  label: "Up",
  openTs: OPEN,
  closeTs: OPEN + 15 * MINUTE,
  floorStrike: 50_075.22,
  capStrike: null,
  floorInclusive: true,
  bands: [],
  fees: { kind: "quadratic", multiplier: 1 },
  shard: 0,
  status: "open",
  result: null,
  settledAt: null,
}
const levelSpec: MarketSpec = {
  ...windowSpec,
  ticker: "LEVEL",
  kind: "above",
  label: "$50,300 or above",
  closeTs: OPEN + 45 * MINUTE,
  floorStrike: 50_299.99,
}

const buy = (
  side: "yes" | "no",
  price: number
): Extract<Verdict, { kind: "trade" }> => ({
  kind: "trade",
  side,
  price,
  maxPrice: price + 200,
  edge: 627,
  contracts: 10,
})

const line = (alert: Alert) => alertLine(alert)
const base = { id: "a", ts: OPEN }

describe("an edge", () => {
  it("names the side, its odds and its price", () => {
    expect(
      line({
        ...base,
        kind: "edge",
        spec: windowSpec,
        verdict: buy("yes", 5500),
        model: 0.63,
      })
    ).toMatchObject({
      sort: "up",
      title: "15 min: UP +6.3¢",
      detail: "Odds 63%, price 55¢",
      link: { to: "contract", ticker: "WINDOW", side: "yes" },
    })
  })

  it("turns the odds around for NO", () => {
    expect(
      line({
        ...base,
        kind: "edge",
        spec: levelSpec,
        verdict: buy("no", 6200),
        model: 0.31,
      })
    ).toMatchObject({
      sort: "down",
      title: "3 PM above $50,300: NO +6.3¢",
      detail: "Odds 69%, price 62¢",
    })
  })
})

describe("a big order", () => {
  const order: ParentOrder = {
    id: "o",
    ticker: "WINDOW",
    ts: OPEN,
    taker: "no",
    qty: 1_200_057,
    avgPrice: 4966.67,
    worstPrice: 4900,
    cost: 6_040_000_000,
    effective: 6_040_000_000,
    tier: "mega",
    prints: 9,
    levels: 3,
    sweep: true,
    tail: false,
    direction: -1,
    msToClose: 5 * MINUTE,
  }

  it("says what the buyer of NO paid, without needless decimals", () => {
    expect(
      line({ ...base, kind: "big_order", spec: windowSpec, order })
    ).toMatchObject({
      sort: "order",
      title: "Mega bought NO: 12,001 at 50.3¢",
      detail: "$6.04K on 2:15 – 2:30 PM",
    })
  })
})

describe("a result", () => {
  const settled = (
    result: "yes" | "no" | number,
    call: "yes" | "no" | null
  ) => {
    const { sort, title } = line({
      ...base,
      kind: "settled",
      spec: windowSpec,
      result,
      call,
    })
    return [sort, title]
  }

  it("says whether the call was right", () => {
    expect(settled("no", "no")).toEqual([
      "right",
      "Ended DOWN, the call was right",
    ])
    expect(settled("yes", "no")).toEqual([
      "wrong",
      "Ended UP, the call was wrong",
    ])
    expect(settled("yes", null)).toEqual([
      "window",
      "Ended UP, no call was made",
    ])
  })

  it("says what each contract paid when neither side was right", () => {
    expect(settled(4_000, null)).toEqual([
      "window",
      "Settled at $0.40 for each UP contract",
    ])
    expect(settled(4_000, "yes")).toEqual([
      "window",
      "Settled at $0.40 for each UP contract, the call was neither right nor wrong",
    ])
  })
})

describe("the rest", () => {
  it("names a new window by its target", () => {
    expect(line({ ...base, kind: "opened", spec: windowSpec })).toMatchObject({
      title: "Now trading: 2:15 – 2:30 PM",
      detail: "Target $50,075.22",
    })
  })

  it("says how long an event keeps calls away", () => {
    const event = {
      id: "e",
      ts: OPEN + 15 * MINUTE,
      title: "Fed decision",
      source: "Federal Reserve",
      url: null,
      impact: 3,
      topic: "rates",
      quietFrom: OPEN + 10 * MINUTE,
      quietTo: OPEN + 25 * MINUTE,
      exact: true,
    } as const
    expect(line({ ...base, kind: "event", event })).toMatchObject({
      title: "Fed decision at 2:30 PM",
      detail: "No new calls 2:25 – 2:40 PM",
      link: { to: "page", href: "/news" },
    })
  })

  it("sends a headline to its source", () => {
    const item = {
      id: "n",
      ts: OPEN,
      seenTs: OPEN,
      source: "SEC",
      title: "A headline",
      url: "https://www.sec.gov/news",
      impact: 2,
      topics: [],
    } satisfies Extract<Alert, { kind: "news" }>["item"]
    expect(line({ ...base, kind: "news", item })).toMatchObject({
      title: "A headline",
      detail: "SEC",
      link: { to: "story", url: item.url },
    })
  })
})
