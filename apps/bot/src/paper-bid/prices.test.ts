import { expect, it } from "vitest"

import { MINUTE, QUARTER } from "./forecast"
import { BitstampPrices } from "./prices"

const AT = Date.parse("2027-01-05T15:20:00Z")
const LAST = Date.parse("2027-01-05T15:15:00Z")

/** Bitstamp, with candles named by their first second. The close is the quarter's number. */
function bitstamp(without: readonly number[] = []) {
  let reads = 0
  const prices = new BitstampPrices("ethusd", (input) => {
    reads++
    const query = new URL(input as string).searchParams
    const step = Number(query.get("step")) * 1_000
    const limit = Number(query.get("limit"))
    const start = query.get("start")
    const from =
      start === null ? AT - (limit - 1) * step : Number(start) * 1_000
    const ohlc = Array.from({ length: limit }, (_, i) => from + i * step)
      .filter((ts) => ts <= AT && !without.includes(ts + step))
      .map((ts) => ({
        timestamp: String(ts / 1_000),
        close: String((ts + step) / step),
      }))
    return Promise.resolve(Response.json({ data: { ohlc } }))
  })
  return { prices, reads: () => reads }
}

it("reads the finished minute and 30 days of quarter hours, and no running one", async () => {
  const { prices, reads } = bitstamp()
  const at = await prices.at(AT)
  expect(at?.price).toBe(AT / MINUTE)
  expect(at?.quarters.get(LAST)).toBe(LAST / QUARTER)
  expect(at?.quarters.has(LAST - 2_880 * QUARTER)).toBe(true)
  expect(Math.max(...(at?.quarters.keys() ?? []))).toBe(LAST)
  const before = reads()
  await prices.at(AT)
  expect(reads()).toBe(before + 1)
})

it("keeps the last price over a quarter hour without a candle", async () => {
  const hole = LAST - 40 * QUARTER
  const at = await bitstamp([hole]).prices.at(AT)
  expect(at?.quarters.get(hole)).toBe((hole - QUARTER) / QUARTER)
})

it("has no answer before the minute's candle or the quarter's is there", async () => {
  expect(await bitstamp([AT]).prices.at(AT)).toBeNull()
  expect(await bitstamp([LAST]).prices.at(AT)).toBeNull()
})
