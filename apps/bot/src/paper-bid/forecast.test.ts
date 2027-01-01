import { readFileSync } from "node:fs"

import { opposite, PRICE_ONE } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import {
  chanceAbove,
  LOOK_BACK,
  MINUTE,
  modelFrom,
  QUARTER,
  swingAt,
} from "./forecast"
import { bidFor, isBidTime, nextClose } from "./rule"

interface Golden {
  models: unknown
  cases: {
    walk: number
    coin: string
    first: number
    closeTs: number
    minuteTs: number
    strike: number
    value: number
    bid: number
    ask: number
    yes: number | null
    no: number | null
  }[]
}

/** Made by `live.py golden` beside the study's program in macanderson/ktrader-data. BOT_PAPER_BID_GOLDEN names another file, such as one with the real numbers. */
const golden = JSON.parse(
  readFileSync(
    process.env.BOT_PAPER_BID_GOLDEN ??
      new URL("./forecast-golden.json", import.meta.url),
    "utf8"
  )
) as Golden

/** The prices of `walk` in live.py: whole numbers alone, so both languages make the same. */
function walk(
  seed: number,
  first: number,
  fromTs: number,
  toTs: number,
  step: number
): Map<number, number> {
  const out = new Map<number, number>()
  let [x, cents] = [seed, first]
  for (let ts = fromTs; ts <= toTs; ts += step) {
    x = (x * 48271) % 2147483647
    cents = Math.max(
      Math.floor(first / 2),
      cents + ((x % 201) - 100) * (Math.floor(first / 50000) + 1)
    )
    out.set(ts, cents / 100)
  }
  return out
}

const DAY = 96 * QUARTER
const pricesOf = ({ walk: n, first, closeTs }: Golden["cases"][number]) => ({
  quarters: walk(n + 1, first, closeTs - 32 * DAY, closeTs, QUARTER),
  minutes: walk(n + 11, first, closeTs - DAY, closeTs, MINUTE),
})

describe("the forecast and the rule", () => {
  it("give the value and the bids of ownbid.py on the same inputs", () => {
    expect(golden.cases.length).toBeGreaterThan(200)
    for (const one of golden.cases) {
      const { quarters, minutes } = pricesOf(one)
      const { minuteTs, closeTs, strike, bid, ask } = one
      const swing = swingAt(
        modelFrom(golden.models, one.coin),
        quarters,
        minuteTs,
        closeTs
      )
      if (!swing) throw new Error("no forecast")
      const chance = chanceAbove(minutes.get(minuteTs) ?? NaN, strike, swing)
      expect(Math.abs(chance - one.value)).toBeLessThan(1e-9)
      const quote = { bid: bid || null, ask: ask < PRICE_ONE ? ask : null }
      for (const side of ["yes", "no"] as const) {
        const ours = bidFor(side, quote, chance)
        expect(typeof ours === "string" ? null : ours.price).toBe(one[side])
      }
    }
  })

  it("uses nothing from after the minute", () => {
    for (const one of golden.cases) {
      const { quarters } = pricesOf(one)
      const model = modelFrom(golden.models, one.coin)
      const known = new Map([...quarters].filter(([ts]) => ts <= one.minuteTs))
      expect(swingAt(model, known, one.minuteTs, one.closeTs)).toEqual(
        swingAt(model, quarters, one.minuteTs, one.closeTs)
      )
    }
  })

  it("has no answer when a close is missing", () => {
    const [one] = golden.cases
    if (!one) throw new Error("no case")
    const { quarters } = pricesOf(one)
    quarters.delete(one.minuteTs - LOOK_BACK)
    const model = modelFrom(golden.models, one.coin)
    expect(swingAt(model, quarters, one.minuteTs, one.closeTs)).toBeNull()
  })

  it("refuses a file without a whole model", () => {
    expect(() => modelFrom(golden.models, "BTC")).toThrow("BTC")
    expect(() => modelFrom({ ETH: { hours: [], looks: [] } }, "ETH")).toThrow()
  })
})

describe("bidFor", () => {
  it("bids one cent in front, from 3 cents under our value on", () => {
    const quote = { bid: 4000, ask: 4600 }
    expect(bidFor("yes", quote, 0.44)).toEqual({ price: 4100, value: 0.44 })
    expect(bidFor("yes", quote, 0.4399)).toBe("forecast")
    expect(bidFor("no", quote, 0.42)).toMatchObject({
      price: opposite(4600) + 100,
    })
  })

  it("needs more than 5 cents between two prices", () => {
    expect(bidFor("yes", { bid: 4000, ask: 4500 }, 0.9)).toBe("narrow")
    expect(bidFor("yes", { bid: null, ask: 4500 }, 0.9)).toBe("no_book")
  })
})

describe("the time of the bids", () => {
  it("is 24 hours to 1 hour before 5 PM in New York, in summer and winter", () => {
    for (const close of ["2026-08-19T21:00:00Z", "2027-01-05T22:00:00Z"]) {
      const closeTs = Date.parse(close)
      const last = closeTs - 60 * MINUTE
      expect(nextClose(last - 1)).toBe(closeTs)
      expect(nextClose(last)).toBe(closeTs + DAY)
      expect(isBidTime(last - 1, closeTs)).toBe(true)
      expect(isBidTime(last, closeTs)).toBe(false)
      expect(isBidTime(closeTs - DAY - 1, closeTs)).toBe(false)
    }
  })
})
