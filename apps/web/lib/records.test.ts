import type { Outcome, PickBuying, Prediction } from "@ktrader/core"
import { scoreboard } from "@ktrader/core/learning/scoreboard"
import { describe, expect, it } from "vitest"

import {
  dayAndTime,
  heldBackWords,
  isKalshi,
  kindOf,
  levelOf,
  pickWords,
  predictedContract,
  tickerMoment,
  tickerName,
  tradeWords,
  utcDate,
  versusKalshi,
  weightLines,
} from "./records"

/** 9 December 2026, 3 PM in New York. */
const CLOSE = Date.UTC(2026, 11, 9, 20)

describe("versusKalshi", () => {
  const verdict = (versusMarket: number, days = 20) =>
    versusKalshi({ versusMarket, margin: 0.004, days })

  it("believes a difference only beyond its margin", () => {
    expect(verdict(-0.0041)).toBe("better")
    expect(verdict(0.0041)).toBe("worse")
    expect(verdict(-0.0039)).toBe("unclear")
    expect(verdict(0.0039)).toBe("unclear")
    expect(verdict(0)).toBe("unclear")
  })

  it("claims nothing after a single day, however good it was", () => {
    expect(verdict(-0.5, 1)).toBe("early")
  })
})

describe("pickWords", () => {
  const words = (
    hasEnough: boolean,
    buying: Partial<PickBuying> = {},
    contracts = 2_000
  ) =>
    pickWords({
      contracts,
      days: hasEnough ? 25 : 1,
      hasEnough,
      buying: {
        priced: 1_500,
        bought: 600,
        days: 25,
        made: 100,
        margin: 90,
        hasEnough: true,
        ...buying,
      },
    })

  it("says plainly when there is too little, however good it looks", () => {
    expect(words(false, {}, 1)).toBe(
      "Too little to go on: 1 contract over 1 day. It takes 100 over 20 days."
    )
    expect(words(true, { bought: 12, days: 3, hasEnough: false })).toContain(
      "too little to judge their prices: 12 contracts over 3 days could be bought"
    )
    const none = { bought: 0, days: 0, made: null, margin: null }
    expect(words(true, { ...none, hasEnough: false })).toContain(
      "too little to judge their prices"
    )
  })

  it("believes a profit or a loss only beyond its margin", () => {
    expect(words(true)).toContain("would have made money")
    expect(words(true, { made: -100 })).toContain("would have lost money")
    expect(words(true, { made: 80 })).toContain("cannot be told yet")
    expect(words(true, { made: -80 })).toContain("cannot be told yet")
  })
})

it("recognizes Kalshi's own line among those core reports", () => {
  const prediction: Prediction = {
    id: "SAMPLE@1",
    ticker: "SAMPLE",
    eventTicker: "SAMPLE",
    seriesTicker: "SAMPLE",
    kind: "updown",
    ts: CLOSE - 60_000,
    closeTs: CLOSE,
    floorStrike: 50_000,
    capStrike: null,
    index: 50_010,
    indexSource: "estimate",
    spot: null,
    bid: 5000,
    ask: 5200,
    model: 0.7,
    market: 0.51,
    blended: 0.6,
    verdict: { kind: "wait", reason: "fair_price" },
    pick: null,
    features: [],
    featureVersion: 1,
    modelVersion: "sample",
  }
  const outcome: Outcome = {
    ticker: "SAMPLE",
    eventTicker: "SAMPLE",
    seriesTicker: "SAMPLE",
    kind: "updown",
    openTs: CLOSE - 900_000,
    closeTs: CLOSE,
    floorStrike: 50_000,
    capStrike: null,
    settledAt: 50_020,
    result: "yes",
    volume: 100,
    settledTs: CLOSE + 60_000,
  }
  const lines = scoreboard([{ prediction, outcome, won: 1, weight: 1 }])
  expect(lines.length).toBeGreaterThan(1)
  const own = lines.filter(isKalshi)
  expect(own).toHaveLength(1)
  // Measured against itself, Kalshi's price can only be even.
  expect(own[0]?.versusMarket).toBe(0)
  expect(lines.every((line) => versusKalshi(line) === "early")).toBe(true)
})

describe("names of contracts", () => {
  it("reads them off a ticker", () => {
    expect(tickerName("KXBTC15M-26DEC091500-00")).toBe(
      "Bitcoin, 2:45 – 3:00 PM"
    )
    expect(tickerName("KXBTCD-26DEC0915-T50299.99")).toBe(
      "Bitcoin, 3 PM above $50,300"
    )
    expect(tickerName("KXBTC-26DEC0915-B50150")).toBe(
      "Bitcoin, 3 PM around $50,150"
    )
    expect(tickerName("KXBTC-26DEC0915-T49400")).toBe(
      "Bitcoin, 3 PM below $49,400"
    )
    expect(tickerName("KXBTC-26DEC0915-T50799.99")).toBe(
      "Bitcoin, 3 PM above $50,800"
    )
  })

  it("names what the contract is about first, whatever it is", () => {
    expect(tickerName("KXETH15M-26DEC091500-00")).toBe(
      "Ethereum, 2:45 – 3:00 PM"
    )
    expect(tickerName("KXXRP15M-26DEC091500-00")).toBe("XRP, 2:45 – 3:00 PM")
    // A list of one type alone leaves that out.
    expect(tickerMoment("KXETH15M-26DEC091500-00")).toBe("2:45 – 3:00 PM")
  })

  it("leaves a ticker it cannot read as it is, behind the name of what it is about", () => {
    expect(tickerName("KXMADE-26DEC0915-T3000")).toBe("KXMADE-26DEC0915-T3000")
    expect(tickerName("KXINXU-26DEC09-T6900")).toBe(
      "S&P 500, KXINXU-26DEC09-T6900"
    )
  })

  it("names an hourly level of every coin in dollars, as exact as the coin's price", () => {
    expect(tickerName("KXETHD-26DEC0915-T2999.99")).toBe(
      "Ethereum, 3 PM above $3,000"
    )
    expect(tickerName("KXHYPED-26DEC0907-T99.7499")).toBe(
      "Hyperliquid, 7 AM above $99.75"
    )
    expect(tickerName("KXDOGED-26DEC0916-T0.0563999")).toBe(
      "Dogecoin, 4 PM above $0.0564"
    )
  })

  it("names an hourly level of an index in points", () => {
    expect(tickerName("KXINXU-26DEC09H1500-T6899.9999")).toBe(
      "S&P 500, 3 PM above 6,900"
    )
    expect(tickerMoment("KXINXU-26DEC09H1000-T6912.5")).toBe(
      "10 AM above 6,912.5"
    )
  })

  it.each([
    ["1.16999", "1.17"],
    ["1.16749", "1.16749"],
    ["1.1675", "1.1675"],
    ["1.16499", "1.165"],
    ["1", "1"],
  ])("keeps every decimal of a currency's level: %s", (written, level) => {
    expect(tickerName(`KXEURUSDAH-26DEC09H1500-T${written}`)).toBe(
      `Euro, 3 PM above ${level}`
    )
  })

  it("calls a window on something that nobody here knows by its ticker alone", () => {
    expect(tickerName("KXOIL15M-26DEC091500-00")).toBe(
      "KXOIL15M-26DEC091500-00"
    )
    expect(kindOf("KXOIL15M-26DEC091500-00")).toBe("other")
  })

  it("tells the price of an hourly level alone, and of nothing else", () => {
    expect(levelOf("KXBTCD-26DEC0915-T50299.99")).toBe("$50,300")
    // A range, a 15-minute window, and a whole hour have no single level.
    expect(levelOf("KXBTC-26DEC0915-B50150")).toBeNull()
    expect(levelOf("KXBTC15M-26DEC091500-00")).toBeNull()
    expect(levelOf("KXBTCD-26DEC0915")).toBeNull()
  })

  it("names a past prediction like the contract it was about", () => {
    const past = { ticker: "SAMPLE", closeTs: CLOSE, capStrike: null }
    expect(
      predictedContract({ ...past, kind: "updown", floorStrike: 50_000 })
    ).toBe("2:45 – 3:00 PM")
    expect(
      predictedContract({ ...past, kind: "above", floorStrike: 50_299.99 })
    ).toBe("3 PM above $50,300")
  })
})

describe("tradeWords", () => {
  it("opens with a bid for YES, or an offer of YES that buys NO", () => {
    expect(tradeWords("bid", 5500, false)).toEqual({
      verb: "Buy",
      side: "yes",
      price: 5500,
    })
    expect(tradeWords("ask", 5500, false)).toEqual({
      verb: "Buy",
      side: "no",
      price: 4500,
    })
  })

  it("closes the other way round", () => {
    expect(tradeWords("ask", 5500, true)).toEqual({
      verb: "Sell",
      side: "yes",
      price: 5500,
    })
    expect(tradeWords("bid", 5500, true)).toEqual({
      verb: "Sell",
      side: "no",
      price: 4500,
    })
  })
})

describe("the days that are held back", () => {
  const held = {
    until: Date.UTC(2027, 0, 17),
    from: {
      KXBTC15M: Date.UTC(2026, 11, 6),
      KXBTCD: Date.UTC(2026, 11, 17),
      KXBTC: Date.UTC(2026, 11, 17),
    },
  }

  it("are named by kind of contract, earliest first, each kind once", () => {
    expect(heldBackWords(held)).toEqual({
      what: "15-minute windows from Dec 6, 2026 and hourly contracts from Dec 17, 2026",
      until: "Jan 17, 2027",
    })
  })

  it("are named by ticker for a series without a name here", () => {
    expect(
      heldBackWords({
        until: held.until,
        from: { ...held.from, KXETH15M: Date.UTC(2026, 11, 1) },
      }).what
    ).toBe(
      "KXETH15M from Dec 1, 2026, 15-minute windows from Dec 6, 2026 and hourly contracts from Dec 17, 2026"
    )
  })

  it("have their dates in UTC, where the seal begins and ends", () => {
    // In New York this moment is the evening of the 16th.
    expect(utcDate(Date.UTC(2027, 0, 17))).toBe("Jan 17, 2027")
    expect(utcDate(Date.UTC(2027, 0, 17) - 1)).toBe("Jan 16, 2027")
  })
})

describe("the learner's weights as lines", () => {
  const NIGHT = Date.UTC(2026, 11, 1)
  const DAY = 24 * 60 * 60_000
  const trust = (share: number) =>
    [0, 1, 2, 3, 4].map((part) => ({ share: share + part / 8, error: 0.05 }))
  const nights = [
    { ts: NIGHT, trust: [] },
    { ts: NIGHT + DAY, trust: trust(0.25) },
    { ts: NIGHT + 2 * DAY, trust: trust(0.5) },
  ]

  it("give each part of a 15-minute window its minutes, its newest share and its history", () => {
    const lines = weightLines(nights, 15)
    expect(lines.map(({ part, when }) => `${part}: ${when}`)).toEqual([
      "Start: Minutes 1 to 3",
      "Early: Minutes 4 to 6",
      "Middle: Minutes 7 to 9",
      "Late: Minutes 10 to 11",
      "Near the end: Minutes 12 to 13",
    ])
    expect(lines[4]?.now).toEqual({ share: 1, error: 0.05 })
    // A night without any trust is not a point on the line.
    expect(lines[4]?.history).toEqual([
      { ts: NIGHT + DAY, share: 0.75 },
      { ts: NIGHT + 2 * DAY, share: 1 },
    ])
  })

  it("name the parts of a contract without a fixed length by their share of its time", () => {
    expect(weightLines(nights, null).map(({ when }) => when)).toEqual([
      "7% to 20% of its time",
      "27% to 40% of its time",
      "47% to 60% of its time",
      "67% to 73% of its time",
      "80% to 87% of its time",
    ])
  })

  it("have no share while our odds are not used", () => {
    const lines = weightLines(nights.slice(0, 1), 15)
    expect(lines.map(({ now }) => now)).toEqual([null, null, null, null, null])
    expect(
      weightLines([], 15).every(({ history }) => history.length === 0)
    ).toBe(true)
  })
})

describe("a day and a time", () => {
  it("is in New York", () => {
    expect(dayAndTime(Date.UTC(2026, 11, 28, 17, 15))).toBe("Dec 28, 12:15 PM")
  })
})
