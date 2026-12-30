import { describe, expect, it } from "vitest"

import {
  loadBitstampCandles,
  loadMinuteHistory,
  mergeCandles,
  parseBitstampCandles,
  parseKrakenCandles,
} from "./history"

const MINUTE = 60_000
/** 15:00 exactly. */
const T = Date.UTC(2027, 0, 5, 15, 0)

const candle = (ts: number, close: number, volume = 1) => ({
  ts,
  close,
  volume,
})

describe("mergeCandles", () => {
  it("takes the geometric mean of the exchanges that traded", () => {
    const merged = mergeCandles(
      [
        [candle(T, 100), candle(T + MINUTE, 100, 0)],
        [candle(T, 400), candle(T + MINUTE, 400)],
      ],
      T,
      T + MINUTE
    )
    expect(merged.map((one) => Math.round(one.close))).toEqual([200, 400])
    expect(merged.map((one) => one.traded)).toEqual([true, true])
  })

  it("carries the last price through minutes without trades", () => {
    expect(
      mergeCandles(
        [
          [
            candle(T, 100),
            // Missing minute, then one that is listed without a trade.
            candle(T + 2 * MINUTE, 999, 0),
            candle(T + 3 * MINUTE, 130),
          ],
        ],
        T,
        T + 3 * MINUTE
      ).map((one) => ({ ...one, close: Math.round(one.close) }))
    ).toEqual([
      { ts: T, close: 100, traded: true },
      { ts: T + MINUTE, close: 100, traded: false },
      { ts: T + 2 * MINUTE, close: 100, traded: false },
      { ts: T + 3 * MINUTE, close: 130, traded: true },
    ])
  })

  it("starts at the first trade instead of inventing a flat past", () => {
    const closes = mergeCandles([[candle(T, 100)]], T - 100 * MINUTE, T)
    expect(closes).toHaveLength(1)
  })

  it("leaves out minutes outside the range and stops at the last known one", () => {
    const closes = mergeCandles(
      [[candle(T - MINUTE, 1), candle(T, 2), candle(T + MINUTE, 3)]],
      T,
      T
    )
    expect(closes.map((one) => one.ts)).toEqual([T])
    expect(mergeCandles([[], []], T, T + MINUTE)).toEqual([])
  })
})

/** A minute as each exchange writes it: stamped with its first second. */
const seconds = (end: number) => (end - MINUTE) / 1_000
const bitstampCandle = (end: number, close: number, volume = 1) => ({
  timestamp: String(seconds(end)),
  open: "1",
  high: "1",
  low: "1",
  close: String(close),
  volume: volume.toFixed(8),
})
const krakenRow = (end: number, close: number, volume = 1) => [
  seconds(end),
  "1",
  "1",
  "1",
  String(close),
  "1",
  volume.toFixed(8),
  12,
]

describe("parsers", () => {
  it("reads Bitstamp's candles", () => {
    expect(
      parseBitstampCandles({
        data: { pair: "BTC/USD", ohlc: [bitstampCandle(T, 60_000.5, 0.25)] },
      })
    ).toEqual([{ ts: T, close: 60_000.5, volume: 0.25 }])
    expect(() => parseBitstampCandles({ code: "error" })).toThrow("no candles")
  })

  it("reads Kraken's candles whatever the pair is called", () => {
    expect(
      parseKrakenCandles({
        error: [],
        result: { XXBTZUSD: [krakenRow(T, 60_000.5, 0.25)], last: 1 },
      })
    ).toEqual([{ ts: T, close: 60_000.5, volume: 0.25 }])
  })

  it("recognises an error that Kraken sends with HTTP 200", () => {
    expect(() =>
      parseKrakenCandles({ error: ["EGeneral:Too many requests"] })
    ).toThrow("Kraken said: EGeneral:Too many requests")
    expect(() => parseKrakenCandles({ error: [], result: {} })).toThrow(
      "no candles"
    )
  })
})

describe("loadMinuteHistory", () => {
  /** Answers like the real endpoints: Bitstamp pages of up to 1,000 from `start`, Kraken its last 720 minutes. */
  function exchanges(now: number) {
    const asked: string[] = []
    const forming = Math.floor(now / MINUTE) * MINUTE + MINUTE
    const fetch = (url: string) => {
      asked.push(url)
      const { hostname, searchParams } = new URL(url)
      if (hostname === "www.bitstamp.net") {
        const first = Number(searchParams.get("start")) * 1_000 + MINUTE
        const ohlc = []
        for (let i = 0; i < Number(searchParams.get("limit")); i++) {
          const end = first + i * MINUTE
          if (end <= forming) ohlc.push(bitstampCandle(end, 60_000))
        }
        return Promise.resolve(Response.json({ data: { ohlc } }))
      }
      const rows = Array.from({ length: 721 }, (_, i) =>
        krakenRow(forming - (720 - i) * MINUTE, 60_006)
      )
      return Promise.resolve(
        Response.json({ error: [], result: { XXBTZUSD: rows, last: 1 } })
      )
    }
    return { fetch, asked }
  }

  it("covers two days, ending with the last finished minute", async () => {
    const now = T + 20_000
    const { fetch, asked } = exchanges(now)
    const { closes, statuses } = await loadMinuteHistory({ now, fetch })
    expect(asked).toHaveLength(4)
    expect(closes).toHaveLength(2_880)
    expect(closes.every((one) => one.traded)).toBe(true)
    expect(closes.at(-1)?.ts).toBe(T)
    // Kraken joins for its last 720 minutes, one of which is still forming.
    const mixed = closes.filter((one) => one.close > 60_001)
    expect(mixed).toHaveLength(720)
    expect(closes.at(-1)?.close).toBeCloseTo(60_003, 2)
    expect(statuses).toEqual([
      {
        id: "bitstamp-history",
        label: "Bitstamp price history",
        okTs: now,
        error: null,
      },
      {
        id: "kraken-history",
        label: "Kraken price history",
        okTs: now,
        error: null,
      },
    ])
  })

  it("asks for Bitcoin's pair unless another coin is named", async () => {
    const now = T + 20_000
    const bitcoin = exchanges(now)
    await loadMinuteHistory({ now, fetch: bitcoin.fetch })
    expect(bitcoin.asked.join(" ")).toContain("/ohlc/btcusd/")
    expect(bitcoin.asked.join(" ")).toContain("pair=XBTUSD&")

    const ether = exchanges(now)
    const { closes } = await loadMinuteHistory({
      now,
      symbol: "ETH",
      fetch: ether.fetch,
    })
    expect(closes).toHaveLength(2_880)
    const asked = ether.asked.join(" ")
    expect(asked).toContain("/ohlc/ethusd/")
    expect(asked).toContain("pair=ETH/USD&")
    expect(asked).not.toMatch(/btcusd|XBTUSD/)
  })

  it("does not trust a minute that ended a moment ago", async () => {
    const now = T + 4_000
    const { closes } = await loadMinuteHistory({
      now,
      fetch: exchanges(now).fetch,
      minutes: 60,
    })
    expect(closes.at(-1)?.ts).toBe(T - MINUTE)
    expect(closes).toHaveLength(60)
  })

  it("still answers when one exchange fails, and says which one", async () => {
    const now = T + 20_000
    const { fetch } = exchanges(now)
    const { closes, statuses } = await loadMinuteHistory({
      now,
      fetch: (url) =>
        url.includes("bitstamp")
          ? Promise.resolve(new Response("busy", { status: 503 }))
          : fetch(url),
    })
    expect(closes).toHaveLength(720)
    expect(statuses[0]).toMatchObject({
      okTs: null,
      error: "Answered with HTTP 503.",
    })
    expect(statuses[1]?.error).toBeNull()
  })

  it("does not take unreadable rows for a quiet market", async () => {
    const { closes, statuses } = await loadMinuteHistory({
      now: T,
      fetch: (url) =>
        Promise.resolve(
          Response.json(
            url.includes("bitstamp")
              ? { data: { ohlc: [{ time: T, price: 60_000 }] } }
              : { error: [], result: { XXBTZUSD: [{ time: T }], last: T } }
          )
        ),
    })
    expect(closes).toEqual([])
    expect(statuses.map((one) => one.error)).toEqual([
      "The answer has no candles.",
      "The answer has no candles.",
    ])
  })

  it("comes back empty when nobody answers", async () => {
    const { closes, statuses } = await loadMinuteHistory({
      now: T,
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    })
    expect(closes).toEqual([])
    expect(statuses.map((one) => one.error)).toEqual([
      "The connection failed.",
      "The connection failed.",
    ])
  })
})

describe("loadBitstampCandles", () => {
  it("asks for a day of one coin in pages of a thousand", async () => {
    const asked: string[] = []
    const candles = await loadBitstampCandles({
      symbol: "SOL",
      from: T,
      to: T + 1_439 * MINUTE,
      fetch: (url) => {
        asked.push(url)
        const start = Number(new URL(url).searchParams.get("start")) * 1_000
        const ohlc = Array.from({ length: 1_000 }, (_, i) =>
          bitstampCandle(start + (i + 1) * MINUTE, 150 + i / 1_000)
        )
        return Promise.resolve(Response.json({ data: { ohlc } }))
      },
    })
    const page = (first: number) =>
      `https://www.bitstamp.net/api/v2/ohlc/solusd/?step=60&limit=1000&start=${seconds(first)}`
    expect(asked).toEqual([page(T), page(T + 1_000 * MINUTE)])
    expect(candles[0]).toEqual({ ts: T, close: 150, volume: 1 })
    // Pages are whole, so there are more behind the last minute that was asked for.
    expect(candles).toHaveLength(2_000)
  })

  it("fails when Bitstamp does not answer", async () => {
    await expect(
      loadBitstampCandles({
        from: T,
        to: T,
        fetch: () => Promise.resolve(new Response("busy", { status: 503 })),
      })
    ).rejects.toThrow("503")
  })
})
