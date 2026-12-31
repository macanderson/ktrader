import { describe, expect, it } from "vitest"

import { SourceError } from "../http"
import { readIncidents, readKalshiStatus, readNetworkFees } from "./conditions"

const NOW = Date.UTC(2026, 11, 28, 15)

describe("readIncidents", () => {
  const page = (...names: string[]) =>
    JSON.stringify({
      page: { url: "https://status.example.com" },
      incidents: names.map((name, index) => ({
        id: `incident-${index}`,
        name,
        status: "investigating",
        created_at: "2026-12-28T14:50:00.000Z",
        shortlink: index === 0 ? "https://stspg.example/x" : null,
      })),
    })

  it("lists trouble with trading and with Bitcoin", () => {
    const names = [
      "Trading has been halted for all markets",
      "Increased Order Entry Latency via FIX and REST",
      "Delayed Transactions - BTC",
    ]
    const items = readIncidents("Kraken", page(...names), NOW)
    expect(items.map(({ title }) => title)).toEqual(
      names.map((name) => `Kraken: ${name}`)
    )
    expect(items[0]).toEqual({
      id: "incident-0",
      ts: Date.UTC(2026, 11, 28, 14, 50),
      seenTs: NOW,
      source: "Kraken status",
      title: "Kraken: Trading has been halted for all markets",
      url: "https://stspg.example/x",
      impact: 2,
      topics: ["exchange"],
    })
    expect(items[1]?.url).toBe("https://status.example.com")
  })

  /** What each incident is worth. Null when it is left out. */
  const impacts = (...names: string[]) => {
    const items = readIncidents("Kraken", page(...names), NOW)
    return names.map(
      (name) =>
        items.find(({ title }) => title === `Kraken: ${name}`)?.impact ?? null
    )
  }

  it("leaves out other coins, other businesses and announcements", () => {
    const names = [
      "Solana (SOL) deposits delayed",
      "Bitcoin Cash (BCH) deposits delayed",
      "Outage for Cosmos deposits",
      "Perps trading unavailable",
      "Card platform unavailable",
      "Prediction markets: orders delayed",
      "Deprecation notice for the spot API",
    ]
    expect(impacts(...names)).toEqual(names.map(() => null))
  })

  it("keeps trouble with trading that other businesses share", () => {
    const names = [
      "Spot and derivatives trading degraded",
      "Trading and card payments unavailable",
      "Full outage, withdrawals and cards included",
      "Issues with platform",
    ]
    expect(impacts(...names)).toEqual([2, 2, 2, 2])
  })

  it("mentions it when nobody can move bitcoin in or out", () => {
    expect(
      impacts("Issues with all withdrawals", "Crypto deposits paused")
    ).toEqual([1, 1])
  })

  it("links to the page itself rather than to anything unsafe", () => {
    const body = page("Trading halted").replace(
      "https://stspg.example/x",
      "javascript:alert(1)"
    )
    const [item] = readIncidents("Kraken", body, NOW)
    expect(item?.url).toBe("https://status.example.com")
  })

  it("is silent when nothing is going on", () => {
    expect(readIncidents("Kraken", page(), NOW)).toEqual([])
  })

  it("does not take an error page for good news", () => {
    expect(() => readIncidents("Kraken", "<html>", NOW)).toThrow(SourceError)
    expect(() => readIncidents("Kraken", "{}", NOW)).toThrow(SourceError)
  })
})

describe("readKalshiStatus", () => {
  const part = (description: string, trading: boolean, exchange = true) => ({
    description,
    exchange_active: exchange,
    trading_active: trading,
  })
  const status = (parts: ReturnType<typeof part>[], more = {}) =>
    JSON.stringify({
      exchange_active: true,
      trading_active: true,
      exchange_index_statuses: parts,
      ...more,
    })

  it("is silent while Bitcoin trades, whatever the other parts do", () => {
    const body = status([
      part("Default", false),
      part("Crypto & Commodities", true),
    ])
    expect(readKalshiStatus(body, NOW)).toEqual([])
  })

  it("reports a pause of the part that has Bitcoin", () => {
    const body = status(
      [part("Default", true), part("Crypto & Commodities", false)],
      { exchange_estimated_resume_time: "2026-12-28T17:30:00Z" }
    )
    expect(readKalshiStatus(body, NOW)).toMatchObject([
      {
        title: "Kalshi has paused trading until about 12:30 New York time",
        impact: 3,
        ts: NOW,
      },
    ])
  })

  it("reports when the exchange itself is down", () => {
    const body = status([part("Crypto & Commodities", true, false)])
    expect(readKalshiStatus(body, NOW)).toMatchObject([
      { title: "Kalshi has paused trading" },
    ])
  })

  it("reads the top level when there are no parts", () => {
    const open = `{"exchange_active":true,"trading_active":true}`
    const paused = `{"exchange_active":true,"trading_active":false}`
    expect(readKalshiStatus(open, NOW)).toEqual([])
    expect(readKalshiStatus(paused, NOW)).toHaveLength(1)
  })

  it("does not take a broken answer for an open or a closed exchange", () => {
    expect(() => readKalshiStatus("", NOW)).toThrow(SourceError)
    expect(() => readKalshiStatus("{}", NOW)).toThrow(SourceError)
  })
})

describe("readNetworkFees", () => {
  it("reports only a crowded network", () => {
    expect(readNetworkFees(`{"fastestFee":4}`, NOW)).toEqual([])
    expect(readNetworkFees(`{"fastestFee":250}`, NOW)).toMatchObject([
      {
        title:
          "The Bitcoin network is congested: 250 sat/vB to get into the next block",
        impact: 1,
      },
    ])
  })

  it("does not take a broken answer for a quiet network", () => {
    expect(() => readNetworkFees("busy", NOW)).toThrow(SourceError)
  })
})
