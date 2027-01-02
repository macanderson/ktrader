import { modelOf, modelProblem } from "@ktrader/core/pricing/volatility-coins"
import { describe, expect, it } from "vitest"

import {
  BITCOIN,
  BITCOIN_15M,
  coinOf,
  coinOfTicker,
  COINS,
  seriesOf,
  seriesWith,
  TESTED_SERIES,
  UPDOWN_SERIES,
  upDownOf,
  upDownOfTicker,
} from "./coins"
import { SERIES } from "./tickers"

describe("the coins that are followed", () => {
  it("start with Bitcoin, which is the coin for whoever names none", () => {
    expect(COINS[0]).toBe(BITCOIN)
    expect(UPDOWN_SERIES[0]).toBe(BITCOIN_15M)
    expect(BITCOIN_15M).toMatchObject({
      series: "KXBTC15M",
      coin: BITCOIN,
      minutes: 15,
      dataset: "btc-15m",
    })
  })

  it("have nine coins, each with its own index, its own decimals and its own dataset", () => {
    expect(
      UPDOWN_SERIES.map(({ series, coin, dataset }) => [
        series,
        coin.id,
        coin.index,
        coin.indexDecimals,
        coin.decimals,
        dataset,
      ])
    ).toEqual([
      ["KXBTC15M", "BTC", "BRTI", 2, 2, "btc-15m"],
      ["KXETH15M", "ETH", "ETHUSD_RTI", 2, 2, "eth-15m"],
      ["KXSOL15M", "SOL", "SOLUSD_RTI", 2, 4, "sol-15m"],
      ["KXXRP15M", "XRP", "XRPUSD_RTI", 5, 4, "xrp-15m"],
      ["KXDOGE15M", "DOGE", "DOGEUSD_RTI", 6, 7, "doge-15m"],
      ["KXHYPE15M", "HYPE", "HYPEUSD_RTI", 4, 4, "hype-15m"],
      ["KXBNB15M", "BNB", "BNBUSD_RTI", 3, 2, "bnb-15m"],
      ["KXZEC15M", "ZEC", "ZECUSD_RTI", 4, 4, "zec-15m"],
      ["KXNEAR15M", "NEAR", "NEARUSD_RTI", 4, 4, "near-15m"],
    ])
  })

  it("are all made around the clock and settle in dollars on the average that is read here", () => {
    const facts = COINS.map(
      ({ unit, source, settlesOn, tradingHours, pair, exchanges, ...one }) => [
        one.id,
        one.name,
        one.chart,
        one.estimateChecked ?? false,
        { unit, source, settlesOn, tradingHours, pair, exchanges },
      ]
    )
    const like = (pair: string) => ({
      unit: "dollars",
      source: "cfbenchmarks",
      settlesOn: "average",
      tradingHours: "always",
      pair,
      exchanges: undefined,
    })
    expect(facts).toEqual([
      ["BTC", "Bitcoin", "KXBTCD", true, like("BTC")],
      ["ETH", "Ethereum", "KXETHD", false, like("ETH")],
      ["SOL", "Solana", "KXSOLD", false, like("SOL")],
      ["XRP", "XRP", "KXXRPD", false, like("XRP")],
      ["DOGE", "Dogecoin", "KXDOGED", false, like("DOGE")],
      ["HYPE", "Hyperliquid", "KXHYPED", false, like("HYPE")],
      ["BNB", "BNB", "KXBNBD", false, like("BNB")],
      ["ZEC", "Zcash", "KXZEC15M", false, like("ZEC")],
      ["NEAR", "NEAR", "KXNEAR15M", false, like("NEAR")],
    ])
    expect(SERIES).toEqual([
      "KXBTC15M",
      "KXBTCD",
      "KXBTC",
      "KXETH15M",
      "KXSOL15M",
      "KXXRP15M",
      "KXDOGE15M",
      "KXHYPE15M",
      "KXBNB15M",
      "KXZEC15M",
      "KXNEAR15M",
      // Their tickers are read, and no more: `PACKAGE_SERIES`.
      "KXEURUSD15M",
      "KXUSDJPY15M",
      "KXGBPUSD15M",
      "KXUSDCAD15M",
      "KXAUDUSD15M",
    ])
  })

  it("name the series that a rule was tested on, Bitcoin's first", () => {
    expect(TESTED_SERIES.map(({ series }) => series)).toEqual([
      "KXBTC15M",
      "KXETH15M",
      "KXSOL15M",
      "KXXRP15M",
    ])
    expect(upDownOf("KXDOGE15M")?.tested).toBe(false)
  })

  it("have numbers in the price model for every coin of a tested series", () => {
    for (const { coin } of TESTED_SERIES)
      expect(modelOf(coin.id), coin.id).not.toBeNull()
    // A coin without numbers gets no odds of our own, and the model says so in words that name it.
    const without = COINS.filter(({ id }) => modelOf(id) === null)
    expect(without.map(({ id }) => modelProblem(id)?.includes(id))).toEqual(
      without.map(() => true)
    )
  })

  it("read the index of a coin without hourly contracts from its own 15-minute events", () => {
    const own = COINS.filter(({ chart }) => upDownOf(chart) !== null)
    expect(own.map(({ id, chart }) => [id, chart])).toEqual([
      ["ZEC", "KXZEC15M"],
      ["NEAR", "KXNEAR15M"],
    ])
    for (const { id, chart } of own) expect(upDownOf(chart)?.coin.id).toBe(id)
  })

  it("never give two coins one symbol or one index, nor two series one name or one dataset", () => {
    const once = (values: string[]): boolean =>
      new Set(values).size === values.length
    expect(once(COINS.map(({ id }) => id))).toBe(true)
    expect(once(COINS.map(({ index }) => index))).toBe(true)
    expect(once(UPDOWN_SERIES.map(({ series }) => series))).toBe(true)
    expect(once(UPDOWN_SERIES.map(({ dataset }) => dataset))).toBe(true)
  })

  it("have facts that can be used as they are", () => {
    for (const { id, indexDecimals, decimals, chart } of COINS) {
      expect(id).toMatch(/^[A-Z0-9]+$/)
      expect(Number.isInteger(indexDecimals) && indexDecimals >= 0).toBe(true)
      expect(Number.isInteger(decimals) && decimals >= 0).toBe(true)
      expect(chart).toMatch(/^KX[A-Z0-9]+$/)
    }
    for (const { series, minutes, title } of UPDOWN_SERIES) {
      expect(series).toMatch(/^KX[A-Z0-9]+$/)
      // A contract closes on every multiple of its length, so the lengths have to fill an hour.
      expect(60 % minutes).toBe(0)
      expect(title).not.toBe("")
    }
  })
})

describe("finding a coin and a series", () => {
  it("knows a coin by its symbol and a series by its ticker", () => {
    expect(coinOf("SOL")?.name).toBe("Solana")
    expect(coinOf("sol")).toBeNull()
    expect(coinOf("GOLD")).toBeNull()
    expect(upDownOf("KXXRP15M")?.coin.id).toBe("XRP")
    expect(upDownOf("KXBTCD")).toBeNull()
    expect(upDownOf("KXGOLD15M")).toBeNull()
  })

  it("reads the series off a series, an event or a market ticker", () => {
    expect(seriesOf("KXETH15M")).toBe("KXETH15M")
    expect(seriesOf("KXETH15M-27JAN051530")).toBe("KXETH15M")
    expect(seriesOf("KXBTCD-27JAN0515-T50199.99")).toBe("KXBTCD")
    expect(upDownOfTicker("KXETH15M-27JAN051530-30")?.dataset).toBe("eth-15m")
    expect(upDownOfTicker("KXBTCD-27JAN0515-T50199.99")).toBeNull()
  })

  it("counts Bitcoin's hourly ladders as Bitcoin's", () => {
    expect(coinOfTicker("KXBTCD-27JAN0515-T50199.99")).toBe(BITCOIN)
    expect(coinOfTicker("KXBTC-27JAN0515-B50150")).toBe(BITCOIN)
    expect(coinOfTicker("KXBTC15M-27JAN051530-30")).toBe(BITCOIN)
    expect(coinOfTicker("KXXRP15M-27JAN051530-30")?.id).toBe("XRP")
    // Another coin's hourly series draws its index, but its contracts are not followed.
    expect(coinOfTicker("KXETHD-27JAN0515-T3000")).toBeNull()
    expect(coinOfTicker("KXGOLD15M-27JAN051530-30")).toBeNull()
  })

  it("sends Bitcoin's hourly ladders along with its 15-minute contracts only", () => {
    expect(seriesWith(BITCOIN_15M)).toEqual(["KXBTC15M", "KXBTCD", "KXBTC"])
    const ether = upDownOf("KXETH15M")
    expect(ether && seriesWith(ether)).toEqual(["KXETH15M"])
  })
})
