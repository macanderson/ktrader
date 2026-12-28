import { describe, expect, it } from "vitest"

import { DEFAULT_LIMITS, SIGNAL_GENESIS } from "../bot"
import type { QuoteAfterMs, SignalEntry, SignalLine } from "../bot"
import { errorsFor95 } from "../learning/margins"
import { openAccount } from "../risk/account"
import { checkOrder } from "../risk/limits"
import { market, requestWith } from "../sim/testing"
import { CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import { liveEvidence } from "./evidence"
import { NOW } from "./testing"

const DAY = 24 * 3_600_000

const log = (lines: readonly SignalLine[]): SignalEntry[] =>
  lines.map((line, index) => ({
    seq: index + 1,
    prev: SIGNAL_GENESIS,
    hash: SIGNAL_GENESIS,
    line,
  }))

const signal = (
  ts: number,
  changes: Partial<Extract<SignalLine, { kind: "signal" }>> = {}
): SignalLine => ({
  kind: "signal",
  ts,
  runId: "run-1",
  ticker: "TEST-1",
  closeTs: ts + 600_000,
  side: "yes",
  reason: "An edge",
  quote: { ts: ts - 200, bid: 4_000, bidQty: 500, ask: 4_300, askQty: 700 },
  book: null,
  model: 0.5,
  blended: 0.48,
  index: 50_000,
  order: {
    clientId: "a",
    book: "bid",
    price: 4_400,
    qty: 1_000,
    expiresTs: null,
  },
  refused: null,
  ...changes,
})

const refused = (reason: string): SignalLine =>
  signal(NOW, { order: null, refused: reason })

const fill = (
  of: number,
  price: number,
  contracts: number,
  feeEach = 0
): SignalLine => ({
  kind: "fill",
  ts: NOW,
  signal: of,
  clientId: "a",
  price,
  qty: contracts * CONTRACT,
  // Price units for each contract, times a quantity, is cash.
  fee: feeEach * contracts * CONTRACT,
  maker: false,
  fillTs: NOW,
})

/** A price in the middle of a spread of two cents. */
const later = (
  of: number,
  mid: number | null,
  afterMs: QuoteAfterMs = 180_000
): SignalLine => ({
  kind: "quote",
  ts: NOW + afterMs,
  signal: of,
  ticker: "TEST-1",
  afterMs,
  quote:
    mid === null
      ? null
      : {
          ts: NOW + afterMs,
          bid: mid - 100,
          bidQty: 100,
          ask: mid + 100,
          askQty: 100,
        },
  why: mid === null ? "The market had closed." : null,
})

/** One signal of one contract bought at 43 cents that gained this much, at each of these times. */
const gained = (rows: readonly [ts: number, gain: number][]): SignalEntry[] =>
  log(
    rows.flatMap(([ts, gain], index) => {
      const seq = index * 3 + 1
      return [signal(ts), fill(seq, 4_300, 1), later(seq, 4_300 + gain)]
    })
  )

describe("the evidence in the signal log", () => {
  it("is empty for an empty log, without a number that nobody measured", () => {
    expect(liveEvidence([])).toEqual({
      signals: 0,
      filled: 0,
      tooOld: 0,
      unseen: 0,
      meanCost: null,
      meanGain3m: null,
      gain3mMargin: null,
    })
  })

  it("counts signals, fills, refusals for an old price and prices not seen later", () => {
    const evidence = liveEvidence(
      log([
        signal(NOW), // 1: fills and is seen later
        signal(NOW), // 2: fills, the market closes
        signal(NOW), // 3: fills, no line about it yet
        signal(NOW), // 4: never fills, so nobody misses its price
        refused("The last price is 3.4 seconds old. The limit is 2."),
        refused("There is no live price."),
        refused("The last price carries a time in the future."),
        fill(1, 4_300, 1),
        fill(1, 4_300, 1),
        fill(2, 4_300, 1),
        fill(3, 4_300, 1),
        later(1, 4_500),
        later(2, null),
        later(3, 4_500, 60_000),
        later(4, 4_500),
      ])
    )
    expect(evidence).toMatchObject({
      signals: 7,
      filled: 3,
      tooOld: 1,
      unseen: 2,
    })
  })

  it("knows a price that was too old by the words of the order limits", () => {
    const answer = checkOrder(requestWith({ expiresTs: NOW + 65_000 }), {
      now: NOW + 60_000,
      spec: market(),
      quoteAgeMs: DEFAULT_LIMITS.maxQuoteAgeMs + 1,
      account: openAccount(100 * DOLLAR),
      orders: [],
      sentTimes: [],
      limits: DEFAULT_LIMITS,
    })
    if (answer.ok) throw new Error("The limits let an old price pass.")
    expect(liveEvidence(log([refused(answer.reason)])).tooOld).toBe(1)
  })

  it("puts the cost at paid minus quoted, without the fee", () => {
    const { meanCost, meanGain3m } = liveEvidence(
      log([signal(NOW), fill(1, 4_350, 1, 170), later(1, 4_700)])
    )
    expect(meanCost).toBe(50)
    expect(meanGain3m).toBe(4_700 - 4_350 - 170)
  })

  it("reads a buy of NO in the price of NO", () => {
    const { meanCost, meanGain3m } = liveEvidence(
      log([
        // The best offer of NO is where YES is bid: 60 cents.
        signal(NOW, { side: "no" }),
        fill(1, 3_900, 1),
        later(1, 3_500),
      ])
    )
    expect(meanCost).toBe(100)
    expect(meanGain3m).toBe(400)
  })

  it("counts every contract once in the averages", () => {
    const { meanCost, meanGain3m } = liveEvidence(
      log([
        signal(NOW),
        signal(NOW),
        fill(1, 4_300, 9),
        fill(2, 4_400, 1),
        later(1, 4_400),
        later(2, 4_400),
      ])
    )
    expect(meanCost).toBeCloseTo(10, 9)
    expect(meanGain3m).toBeCloseTo(90, 9)
  })

  it("leaves out of the cost what filled without an offer to compare with", () => {
    const quote = { ts: NOW, bid: 4_000, bidQty: 100, ask: null, askQty: 0 }
    const evidence = liveEvidence(
      log([signal(NOW, { quote }), fill(1, 4_300, 1), later(1, 4_500)])
    )
    expect(evidence).toMatchObject({
      filled: 1,
      meanCost: null,
      meanGain3m: 200,
    })
  })
})

describe("the margin of the gain", () => {
  it("is not known below two days, however many signals there are", () => {
    const rows = Array.from({ length: 50 }, (_, n): [number, number] => [
      NOW + n * 60_000,
      n % 2 === 0 ? 100 : 300,
    ])
    expect(liveEvidence(gained(rows))).toMatchObject({
      filled: 50,
      meanGain3m: 200,
      gain3mMargin: null,
    })
  })

  it("is the 95% margin over days", () => {
    // Three days at 100, 200 and 300: a standard error of 100 / √3, times 4.303 for three days.
    const three = gained([
      [NOW, 100],
      [NOW + DAY, 200],
      [NOW + 2 * DAY, 300],
    ])
    const { meanGain3m, gain3mMargin } = liveEvidence(three)
    expect(meanGain3m).toBeCloseTo(200, 9)
    expect(gain3mMargin).toBeCloseTo((4.30265273 * 100) / Math.sqrt(3), 6)
  })

  it("does not shrink when a day only repeats itself", () => {
    const days: readonly [number, number][] = [
      [NOW, 100],
      [NOW + DAY, 200],
      [NOW + 2 * DAY, 300],
    ]
    const often = days.flatMap(([ts, gain]) =>
      Array.from({ length: 20 }, (_, n): [number, number] => [
        ts + n * 60_000,
        gain,
      ])
    )
    const once = liveEvidence(gained(days)).gain3mMargin
    expect(once).not.toBeNull()
    expect(liveEvidence(gained(often)).gain3mMargin).toBeCloseTo(once ?? 0, 6)
  })

  it("treats one fill of many contracts like as many signals of one", () => {
    const one = liveEvidence(
      log([
        signal(NOW),
        signal(NOW + DAY),
        fill(1, 4_300, 3),
        fill(2, 4_300, 1),
        later(1, 4_310),
        later(2, 4_350),
      ])
    )
    const many = liveEvidence(
      gained([
        [NOW, 10],
        [NOW, 10],
        [NOW, 10],
        [NOW + DAY, 50],
      ])
    )
    expect(one.meanGain3m).toBeCloseTo(20, 9)
    expect(one.gain3mMargin).not.toBeNull()
    expect(one.gain3mMargin).toBeCloseTo(many.gain3mMargin ?? 0, 6)
  })

  it("turns the day over at midnight in New York", () => {
    // 5 AM UTC in winter.
    const midnight = Date.UTC(2026, 11, 29, 5)
    const around = (a: number, b: number): number | null =>
      liveEvidence(
        gained([
          [a, 100],
          [b, 110],
        ])
      ).gain3mMargin
    expect(around(midnight - 1, midnight)).not.toBeNull()
    // Midnight in UTC changes nothing.
    const utc = Date.UTC(2026, 11, 29)
    expect(around(utc - 1, utc)).toBeNull()
  })

  it("counts only days on which the later price was seen", () => {
    const entries = log([
      signal(NOW),
      signal(NOW + DAY),
      fill(1, 4_300, 1),
      fill(2, 4_300, 1),
      later(1, 4_500),
      later(2, null),
    ])
    expect(liveEvidence(entries)).toMatchObject({
      filled: 2,
      unseen: 1,
      meanGain3m: 200,
      gain3mMargin: null,
    })
  })

  it("is never more than a whole contract", () => {
    const { gain3mMargin } = liveEvidence(
      gained([
        [NOW, -4_000],
        [NOW + DAY, 4_000],
      ])
    )
    expect(gain3mMargin).toBe(PRICE_ONE)
  })

  /** Days of one signal each, with this many contracts and this gain. */
  const uneven = (
    days: readonly [contracts: number, gain: number][]
  ): ReturnType<typeof liveEvidence> =>
    liveEvidence(
      log(
        days.flatMap(([contracts, gain], index) => {
          const seq = index * 3 + 1
          return [
            signal(NOW + index * DAY),
            fill(seq, 4_300, contracts),
            later(seq, 4_300 + gain),
          ]
        })
      )
    )

  it("is wide when one day holds nearly all contracts", () => {
    const { meanGain3m, gain3mMargin } = uneven([
      [1_000, 0],
      [1, 1_000],
    ])
    expect(meanGain3m).toBeCloseTo(1, 1)
    // Two days that are 1,000 apart differ by 707 as a rule. With two days that takes 12.7 times as much.
    expect(gain3mMargin).toBeCloseTo((12.70620474 * 1_000) / Math.SQRT2, -2)
  })

  it("does not take many quiet days for as many busy ones", () => {
    const quiet = [100, 200, 300, 400].map((gain): [number, number] => [
      1,
      gain,
    ])
    // The mean is hardly more than the one busy day, so t is the one of two days.
    const all = uneven([[50, 250], ...quiet])
    const spread = Math.sqrt(12_500)
    const weight = Math.sqrt(50 ** 2 + 4) / 54
    expect(all.gain3mMargin).toBeCloseTo(12.70620474 * spread * weight, 3)
  })

  it("goes by the contracts when the busy days are the ones that differ", () => {
    const quiet = Array.from({ length: 40 }, (): [number, number] => [1, 0])
    const busy: [number, number][] = [
      [20, 2_000],
      [20, -2_000],
      [20, 2_000],
      [20, -2_000],
    ]
    const { meanGain3m, gain3mMargin } = uneven([...busy, ...quiet])
    expect(meanGain3m).toBeCloseTo(0, 6)
    // 120² / 1,640: 8.78 days stand behind the mean, and t goes by eight of them.
    const days = 120 ** 2 / 1_640
    const error = Math.sqrt((4 * 40_000 ** 2 * days) / (days - 1)) / 120
    expect(gain3mMargin).toBeCloseTo(errorsFor95(8) * error, 6)
  })

  it("is known for two days of exactly the same weight", () => {
    for (const contracts of [1, 3, 7, 333])
      expect(
        uneven([
          [contracts, 100],
          [contracts, 120],
        ]).gain3mMargin,
        `${contracts}`
      ).toBeCloseTo(12.70620474 * 10, 6)
  })

  it("is not known when all days gained the same", () => {
    expect(
      uneven([
        [3, 100],
        [7, 100],
        [1, 100],
      ])
    ).toMatchObject({ meanGain3m: 100, gain3mMargin: null })
  })
})
