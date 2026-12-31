import { describe, expect, it } from "vitest"

import { createIndexEstimator, type IndexEstimator } from "./index-estimate"

const T = Date.UTC(2027, 0, 5, 15, 0)
const SECOND = 1_000
const MINUTE = 60 * SECOND

function quote(venue: string, ts: number, price: number, delay = 50) {
  return {
    venue,
    ts,
    seenTs: ts + delay,
    bid: price - 0.5,
    ask: price + 0.5,
    last: null,
  }
}

/** One quote per venue per second over (from, to], as a steady market would send. */
function play(
  estimator: IndexEstimator,
  from: number,
  to: number,
  prices: Record<string, number>
) {
  for (let ts = from + SECOND; ts <= to; ts += SECOND)
    for (const [venue, price] of Object.entries(prices))
      estimator.addQuote(quote(venue, ts, price))
}

describe("estimate", () => {
  it("knows nothing before the first quote", () => {
    expect(createIndexEstimator().read(T)).toBeNull()
  })

  it("averages two exchanges that agree", () => {
    const estimator = createIndexEstimator()
    estimator.addQuote(quote("kraken", T - 400, 60_000))
    estimator.addQuote(quote("bitstamp", T - 100, 60_010))
    expect(estimator.read(T)).toEqual({
      ts: T - 50,
      value: 60_005,
      source: "estimate",
      venues: 2,
      used: ["kraken", "bitstamp"],
      disagreement: 10,
      drift: null,
      confidence: "good",
      note: null,
    })
  })

  it("rounds to the decimals of the coin's index, so a coin under a dollar keeps its price", () => {
    const cheap = (venue: string, ts: number, price: number) => ({
      venue,
      ts,
      seenTs: ts + 50,
      bid: price - 0.00005,
      ask: price + 0.00005,
      last: null,
    })
    const estimator = createIndexEstimator({ decimals: 5 })
    estimator.addQuote(cheap("kraken", T - 400, 0.75141))
    estimator.addQuote(cheap("bitstamp", T - 100, 0.75144))
    expect(estimator.read(T)).toMatchObject({
      value: 0.75143,
      venues: 2,
      disagreement: 0.00003,
      confidence: "good",
    })
    // In whole cents the same prices would read 0.75, a fifth of a percent off.
    const cents = createIndexEstimator()
    cents.addQuote(cheap("kraken", T - 400, 0.75141))
    cents.addQuote(cheap("bitstamp", T - 100, 0.75144))
    expect(cents.read(T)?.value).toBe(0.75)
  })

  it("says how far apart the exchanges are in the coin's own decimals", () => {
    const cheap = (venue: string, price: number) => ({
      venue,
      ts: T - 100,
      seenTs: T - 50,
      bid: price - 0.00005,
      ask: price + 0.00005,
      last: null,
    })
    const estimator = createIndexEstimator({ decimals: 5 })
    estimator.addQuote(cheap("kraken", 0.75))
    estimator.addQuote(cheap("bitstamp", 0.7506))
    expect(estimator.read(T)).toMatchObject({
      confidence: "fair",
      note: "The exchanges are $0.00060 apart.",
    })
  })

  it("starts over when the clock was set back", () => {
    const estimator = createIndexEstimator()
    estimator.addQuote(quote("kraken", T, 60_000))
    estimator.addQuote(quote("bitstamp", T, 60_010))
    estimator.addOfficial({ ts: T, value: 60_004 }, T + 50)
    estimator.clockSetBack()
    expect(estimator.read(T - MINUTE)).toBeNull()
    // Nothing from before holds up what comes now.
    estimator.addQuote(quote("kraken", T - MINUTE, 61_000))
    estimator.addQuote(quote("bitstamp", T - MINUTE, 61_010))
    const reading = estimator.read(T - MINUTE + 100)
    expect(reading).toMatchObject({ source: "estimate", venues: 2 })
    expect(reading?.value).toBeGreaterThan(60_990)
  })

  it("trusts one exchange alone very little", () => {
    const estimator = createIndexEstimator()
    estimator.addQuote(quote("kraken", T, 60_000))
    expect(estimator.read(T)).toMatchObject({
      value: 60_000,
      venues: 1,
      disagreement: null,
      confidence: "poor",
      note: "Only one exchange has a fresh price, so nothing confirms it.",
    })
  })

  it("trusts exchanges less the further apart they are", () => {
    const apart = (dollars: number) => {
      const estimator = createIndexEstimator()
      estimator.addQuote(quote("kraken", T, 60_000))
      estimator.addQuote(quote("bitstamp", T, 60_000 + dollars))
      return estimator.read(T)
    }
    expect(apart(30)).toMatchObject({ confidence: "good", note: null })
    expect(apart(31)).toMatchObject({
      confidence: "fair",
      note: "The exchanges are $31 apart.",
    })
    expect(apart(120)).toMatchObject({ confidence: "fair", venues: 2 })
    // The engine does not act on one exchange alone. Two that contradict each other are no better.
    expect(apart(121)).toMatchObject({ confidence: "poor", venues: 1 })
    // Both are still used: with two, nobody can say which one is wrong.
    expect(apart(600)).toMatchObject({
      value: 60_300,
      venues: 1,
      used: ["kraken", "bitstamp"],
      note: "The exchanges are $600 apart.",
    })
  })

  it("leaves out an outlier once there is a majority against it", () => {
    const estimator = createIndexEstimator()
    estimator.addQuote(quote("a", T, 60_000))
    estimator.addQuote(quote("b", T, 60_010))
    estimator.addQuote(quote("c", T, 60_400))
    expect(estimator.read(T)).toMatchObject({
      value: 60_005,
      used: ["a", "b"],
      confidence: "good",
    })
  })

  it("drops an exchange after ten seconds without a quote", () => {
    const estimator = createIndexEstimator()
    estimator.addQuote(quote("kraken", T, 60_000, 0))
    estimator.addQuote(quote("bitstamp", T + 5_000, 60_010, 0))
    expect(estimator.read(T + 10_000)?.venues).toBe(2)
    expect(estimator.read(T + 10_001)?.used).toEqual(["bitstamp"])
    expect(estimator.read(T + 15_001)).toBeNull()
  })

  it("drops a feed that runs behind, but not because this device's clock is wrong", () => {
    const behind = createIndexEstimator()
    behind.addQuote(quote("kraken", T - 6_000, 60_500, 6_000))
    behind.addQuote(quote("bitstamp", T - 100, 60_000, 100))
    expect(behind.read(T)?.used).toEqual(["bitstamp"])

    const wrongClock = createIndexEstimator()
    wrongClock.addQuote(quote("kraken", T - 40_000, 60_000, 40_000))
    wrongClock.addQuote(quote("bitstamp", T - 40_100, 60_010, 40_100))
    expect(wrongClock.read(T)?.venues).toBe(2)
  })

  it.each([
    ["crossed", { bid: 60_001, ask: 60_000 }],
    ["locked", { bid: 60_000, ask: 60_000 }],
    ["empty on one side", { bid: 0, ask: 60_000 }],
    ["absurdly wide", { bid: 59_000, ask: 61_000 }],
  ])("drops a book that is %s, until it is sound again", (_, prices) => {
    const estimator = createIndexEstimator()
    estimator.addQuote(quote("bitstamp", T, 60_010))
    estimator.addQuote(quote("kraken", T, 60_000))
    estimator.addQuote({ ...quote("kraken", T + 100, 0), ...prices })
    expect(estimator.read(T + 200)?.used).toEqual(["bitstamp"])
    estimator.addQuote(quote("kraken", T + 300, 60_000))
    expect(estimator.read(T + 400)?.used).toEqual(["bitstamp", "kraken"])
  })

  it("ignores a quote that arrives out of order", () => {
    const estimator = createIndexEstimator()
    estimator.addQuote(quote("kraken", T, 60_000))
    estimator.addQuote(quote("kraken", T - 500, 59_000, 600))
    expect(estimator.read(T + 200)?.value).toBe(60_000)
  })

  it("recovers from one timestamp far in the future", () => {
    const estimator = createIndexEstimator()
    estimator.addQuote({ ...quote("kraken", T, 60_000), ts: T + 86_400_000 })
    play(estimator, T, T + 12 * SECOND, { kraken: 60_100 })
    expect(estimator.read(T + 12 * SECOND)?.value).toBe(60_100)
  })
})

describe("learning from settlements", () => {
  it("believes half of the first difference and nearly all of a repeated one", () => {
    const estimator = createIndexEstimator()
    play(estimator, T - MINUTE, T, { kraken: 60_012 })
    estimator.addQuote(quote("kraken", T + SECOND, 60_012))
    estimator.addSettlement(T, 60_000)
    expect(estimator.read(T + SECOND)?.value).toBeCloseTo(60_006, 1)

    for (let close = T + 15 * MINUTE; close <= T + 60 * MINUTE;) {
      play(estimator, close - MINUTE, close + SECOND, { kraken: 60_012 })
      estimator.addSettlement(close, 60_000)
      close += 15 * MINUTE
    }
    const learned = 60_012 - (estimator.read(T + 60 * MINUTE)?.value ?? 0)
    expect(learned).toBeGreaterThan(9)
    expect(learned).toBeLessThan(12)
  })

  it("compares with the 60 readings that settle a contract: after T-60 s, up to and including T", () => {
    const estimator = createIndexEstimator()
    // 60,000 at every second of the minute, and very different on either side of it.
    play(estimator, T - 2 * MINUTE, T - MINUTE, { kraken: 60_050 })
    play(estimator, T - MINUTE, T, { kraken: 60_000 })
    play(estimator, T, T + 5 * SECOND, { kraken: 60_050 })
    estimator.addSettlement(T, 60_000)
    expect(estimator.read(T + 5 * SECOND)?.value).toBe(60_050)
  })

  it("needs a price for at least 50 of the 60 seconds", () => {
    const seconds = (count: number) => {
      const estimator = createIndexEstimator()
      play(estimator, T - count * SECOND, T, { kraken: 60_010 })
      estimator.addQuote(quote("kraken", T + SECOND, 60_010))
      estimator.addSettlement(T, 60_000)
      return estimator.read(T + SECOND)?.value
    }
    expect(seconds(49)).toBe(60_010)
    expect(seconds(50)).toBeCloseTo(60_005, 1)
  })

  it("does not carry a price across a long silence", () => {
    const estimator = createIndexEstimator()
    estimator.addQuote(quote("kraken", T - MINUTE, 60_010))
    estimator.addQuote(quote("kraken", T + SECOND, 60_010))
    estimator.addSettlement(T, 60_000)
    expect(estimator.read(T + SECOND)?.value).toBe(60_010)
  })

  it("counts a settlement once, however many contracts share it", () => {
    const estimator = createIndexEstimator()
    play(estimator, T - MINUTE, T + SECOND, { kraken: 60_010 })
    for (let i = 0; i < 5; i++) estimator.addSettlement(T, 60_000)
    expect(estimator.read(T + SECOND)?.value).toBeCloseTo(60_005, 1)
  })

  it("does not learn a gap that is too large to be a habit", () => {
    const estimator = createIndexEstimator()
    play(estimator, T - MINUTE, T + SECOND, { kraken: 60_100 })
    estimator.addSettlement(T, 60_000)
    expect(estimator.read(T + SECOND)?.value).toBe(60_100)
  })

  it("forgets slowly", () => {
    const estimator = createIndexEstimator()
    play(estimator, T - MINUTE, T + SECOND, { kraken: 60_010 })
    estimator.addSettlement(T, 60_000)
    const later = T + 45 * MINUTE
    estimator.addQuote(quote("kraken", later, 60_010))
    // Half of the evidence is left: 10 * 0.5 / (0.5 + 1).
    expect(estimator.read(later)?.value).toBeCloseTo(60_010 - 10 / 3, 1)
  })
})

describe("with the official index", () => {
  /** The exchanges sit $6 and $10 above the index, second after second. */
  function follow(minutes: number) {
    const estimator = createIndexEstimator()
    const end = T + minutes * MINUTE
    for (let ts = T; ts <= end; ts += SECOND) {
      estimator.addQuote(quote("kraken", ts, 60_006))
      estimator.addQuote(quote("bitstamp", ts, 60_010))
      estimator.addOfficial({ ts, value: 60_000 }, ts + 100)
    }
    return { estimator, end }
  }

  it("uses the official reading as it is", () => {
    const { estimator, end } = follow(10)
    expect(estimator.read(end + 200)).toMatchObject({
      ts: end,
      value: 60_000,
      source: "official",
      used: ["kraken", "bitstamp"],
      confidence: "good",
      note: null,
    })
  })

  it("gives the estimate beside it to whoever keeps the two apart", () => {
    const { estimator, end } = follow(10)
    const beside = estimator.estimate(end + 200)
    expect(beside).toMatchObject({ source: "estimate", venues: 2 })
    // The same one that stands in once the official index is silent.
    expect(estimator.read(end + 3_101)?.value).toBeCloseTo(
      beside?.value ?? NaN,
      1
    )
    expect(estimator.estimate(end + 11_000)).toBeNull()
  })

  it("falls back to an estimate that has learned the difference", () => {
    const { estimator, end } = follow(10)
    expect(estimator.read(end + 3_100)?.source).toBe("official")
    const reading = estimator.read(end + 3_101)
    expect(reading).toMatchObject({ source: "estimate", confidence: "good" })
    // Ten minutes of evidence against one minute of doubt.
    expect(reading?.value).toBeGreaterThan(60_000)
    expect(reading?.value).toBeLessThan(60_001)
    expect(reading?.disagreement).toBeLessThan(1)
  })

  it("works with nothing but the official index", () => {
    const estimator = createIndexEstimator()
    estimator.addOfficial({ ts: T, value: 60_000 }, T + 100)
    expect(estimator.read(T + 200)).toEqual({
      ts: T,
      value: 60_000,
      source: "official",
      used: [],
      disagreement: null,
      drift: null,
      confidence: "good",
      note: null,
    })
  })

  it("says so when the official index stops following the exchanges", () => {
    const { estimator, end } = follow(10)
    expect(Math.abs(estimator.read(end + 200)?.drift ?? NaN)).toBeLessThan(2)
    for (let ts = end + SECOND; ts <= end + 90 * SECOND; ts += SECOND) {
      estimator.addQuote(quote("kraken", ts, 60_106))
      estimator.addQuote(quote("bitstamp", ts, 60_110))
      estimator.addOfficial({ ts, value: 60_000 }, ts + 100)
    }
    const reading = estimator.read(end + 90 * SECOND + 200)
    expect(reading).toMatchObject({
      value: 60_000,
      source: "official",
      confidence: "fair",
    })
    expect(reading?.drift).toBeGreaterThan(90)
    expect(reading?.note).toMatch(
      /^The official index has been \$9\d below the exchanges\.$/
    )
  })

  it("does not raise the alarm over a single jump", () => {
    const { estimator, end } = follow(10)
    estimator.addQuote(quote("kraken", end + SECOND, 60_106))
    estimator.addQuote(quote("bitstamp", end + SECOND, 60_110))
    estimator.addOfficial(
      { ts: end + SECOND, value: 60_000 },
      end + SECOND + 100
    )
    expect(estimator.read(end + SECOND + 200)).toMatchObject({
      confidence: "good",
      note: null,
    })
  })

  it("does not mistake one reading that is repeated for a living index", () => {
    const { estimator, end } = follow(10)
    for (let now = end; now <= end + 4 * SECOND; now += SECOND) {
      estimator.addQuote(quote("kraken", now, 60_106))
      estimator.addQuote(quote("bitstamp", now, 60_110))
      estimator.addOfficial({ ts: end, value: 60_000 }, now + 100)
    }
    const reading = estimator.read(end + 4 * SECOND + 200)
    expect(reading?.source).toBe("estimate")
    expect(reading?.value).toBeGreaterThan(60_099)
  })

  it("does not use an index that arrives long after the exchanges", () => {
    const read = (delay: number) => {
      const { estimator, end } = follow(10)
      for (let now = end; now <= end + 10 * SECOND; now += SECOND) {
        estimator.addQuote(quote("kraken", now, 60_006))
        estimator.addOfficial({ ts: now - delay, value: 60_000 }, now + 50)
      }
      return estimator.read(end + 10 * SECOND + 100)?.source
    }
    expect(read(5 * SECOND)).toBe("official")
    expect(read(5 * SECOND + 1)).toBe("estimate")
  })

  it("keeps the official index when a single exchange's clock runs fast", () => {
    const { estimator, end } = follow(10)
    const next = end + SECOND
    estimator.addQuote(quote("kraken", next + 20 * SECOND, 60_006, -19_950))
    estimator.addOfficial({ ts: next, value: 60_001 }, next + 100)
    expect(estimator.read(next + 200)?.value).toBe(60_001)
  })

  it("ignores an older reading, but not forever", () => {
    const estimator = createIndexEstimator()
    estimator.addOfficial({ ts: T + 86_400_000, value: 61_000 }, T)
    estimator.addOfficial({ ts: T, value: 60_000 }, T + 100)
    expect(estimator.read(T + 200)?.value).toBe(61_000)
    estimator.addOfficial({ ts: T + 4_000, value: 60_000 }, T + 4_000)
    expect(estimator.read(T + 4_000)?.value).toBe(60_000)
  })

  it("survives this device's clock being set back an hour", () => {
    const { estimator, end } = follow(10)
    const back = end - 60 * MINUTE
    estimator.addOfficial({ ts: end + SECOND, value: 60_000 }, back)
    expect(Math.abs(estimator.read(back)?.drift ?? NaN)).toBeLessThan(2)
  })
})
