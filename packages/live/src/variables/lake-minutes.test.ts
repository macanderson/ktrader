import { describe, expect, it } from "vitest"

import { arrivedNs, createLakeReader } from "./lake-events"
import type { LakeRow } from "./lake-events"
import { MINUTE_KNOWN_AFTER_MS } from "./lake-minutes"
import { candleRowsOf, candlesOf, minuteHeard } from "./made-up-news"

const TICKER = "KXETH15M-30JAN021215-15"
const FROM = Date.UTC(2030, 0, 2, 17)
const read = (row: LakeRow) => createLakeReader()(row)

describe("a minute bar out of the lake", () => {
  const candles = candlesOf(TICKER, FROM, 6)
  const rows = candleRowsOf(candles)

  it("is what a bot makes of the same candle, at the time at which it could know it", () => {
    expect(rows.flatMap(read)).toEqual(
      candles.map((one) => minuteHeard(one, MINUTE_KNOWN_AFTER_MS))
    )
    expect(rows.flatMap(read).slice(2, 5)).toMatchObject([
      { bar: { price: null, qty: 0, openInterest: 10_200 } },
      { bar: { bid: 4_600, ask: 5_000, price: { high: 4_700, low: 4_600 } } },
      { bar: { bid: null, ask: 5_100 } },
    ])
  })

  it("does not go by the time at which the walk fetched it", () => {
    const [row] = rows
    if (!row) throw new Error("There is no row.")
    const knownNs = `${FROM + 60_000 + 10_000}000000`
    expect(arrivedNs(row)).toBe(knownNs)
    expect(arrivedNs({ ...row, recv_ns: "7" })).toBe(knownNs)
  })

  it("takes from `extra` what a column could not hold", () => {
    const [row] = rows
    if (!row) throw new Error("There is no row.")
    const [event] = read({
      ...{ ...row, ask_high: null, volume: null },
      extra: `{"yes_ask":{"open":"0.4400","low":"0.4500","high":"0.4600","close":"0.4800","new":1},"volume":"7.5"}`,
    })
    expect(event).toMatchObject({ bar: { ask: 4_800, qty: 750, bid: 4_300 } })
  })

  it("is refused without an end", () => {
    const [row] = rows
    expect(() => row && read({ ...row, end_ts: null })).toThrow("end_ts")
  })
})
