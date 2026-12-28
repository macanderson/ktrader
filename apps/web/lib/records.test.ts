import type { Outcome, Prediction } from "@ktrader/core"
import { scoreboard } from "@ktrader/core/learning/scoreboard"
import { describe, expect, it } from "vitest"

import {
  isKalshi,
  predictedContract,
  tickerName,
  tradeWords,
  versusKalshi,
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
    bid: 5000,
    ask: 5200,
    model: 0.7,
    market: 0.51,
    blended: 0.6,
    verdict: { kind: "wait", reason: "fair_price" },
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
    expect(tickerName("KXBTC15M-26DEC091500-00")).toBe("2:45 – 3:00 PM")
    expect(tickerName("KXBTCD-26DEC0915-T50299.99")).toBe("3 PM above $50,300")
    expect(tickerName("KXBTC-26DEC0915-B50150")).toBe("3 PM around $50,150")
    expect(tickerName("KXBTC-26DEC0915-T49400")).toBe("3 PM below $49,400")
    expect(tickerName("KXBTC-26DEC0915-T50799.99")).toBe("3 PM above $50,800")
  })

  it("leaves a ticker it does not know as it is", () => {
    expect(tickerName("KXETHD-26DEC0915-T3000")).toBe("KXETHD-26DEC0915-T3000")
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
