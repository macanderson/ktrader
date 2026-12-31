import { describe, expect, it } from "vitest"

import type { DayRange, PublishedResult } from "./books-check"
import { compareProfit, heldMarkets } from "./books-profit"
import type { RunBooks } from "./books-profit"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** Midnight in New York, the start of 29 December 2026. */
const START = Date.UTC(2026, 11, 29, 5)
const AFTER_MS = 3 * HOUR
const range = (day: string, at: number): DayRange => ({
  day,
  from: START + at * 24 * HOUR,
  to: START + (at + 1) * 24 * HOUR,
})
const TUESDAY = range("2026-12-29", 0)
const WEDNESDAY = range("2026-12-30", 1)
const THURSDAY = range("2026-12-31", 2)
const NOON = START + 12 * HOUR
const CENTS = 10_000

/** 10 contracts of YES at 40 cents, with a fee of 17 cents. A win makes $5.83 and a loss costs $4.17. */
const bought = (
  ticker: string,
  ts: number,
  over: Partial<RunBooks["fills"][number]> = {}
): RunBooks["fills"][number] => ({
  ...{ ticker, ts, book: "bid", price: 4_000, qty: 1_000, fee: 170_000 },
  ...over,
})
const WIN = 583 * CENTS
const LOSS = -417 * CENTS
const FEE = -17 * CENTS

/** A point a minute, at which the run had made what the last step says. */
const curve = (
  steps: readonly (readonly [ts: number, pnl: number])[],
  from = START - 12 * HOUR,
  to = THURSDAY.to + 4 * HOUR
): RunBooks["curve"] =>
  Array.from({ length: (to - from) / MINUTE }, (_, index) => {
    const ts = from + index * MINUTE
    return { ts, pnl: steps.findLast(([at]) => at <= ts)?.[1] ?? 0 }
  })

const run = (over: Partial<RunBooks>): RunBooks => ({
  runId: "p1",
  startedTs: START - 24 * HOUR,
  endedTs: null,
  curve: curve([]),
  fills: [],
  ...over,
})
type Known = Omit<PublishedResult, "ticker">
const ended = (
  closeTs: number,
  result: Known["result"],
  settledTs: number | null = closeTs + MINUTE
): Known => ({ closeTs, settledTs, result })

const compare = (
  one: RunBooks,
  results: Record<string, Known>,
  days = [TUESDAY],
  closes: Record<string, number> = {}
) =>
  compareProfit(days, one, {
    results: new Map(Object.entries(results)),
    closes: new Map(Object.entries(closes)),
    afterMs: AFTER_MS,
  })
const agrees = (day: string) => ({ day, runId: "p1", gap: null, unknown: [] })

/** One market that is bought at noon and closes 15 minutes later. */
const CLOSE = NOON + 15 * MINUTE
const booked = (result: number) =>
  run({
    fills: [bought("M", NOON)],
    curve: curve([
      [NOON, FEE],
      [CLOSE + MINUTE, result],
    ]),
  })

it("needs the results of the markets that a run held to the end, on either side", () => {
  const fills = [
    bought("HELD", NOON),
    bought("NO", NOON, { book: "ask" }),
    bought("SOLD", NOON),
    bought("SOLD", NOON + MINUTE, { book: "ask" }),
  ]
  expect(heldMarkets({ fills })).toEqual(["HELD", "NO"])
})

describe("the profit of a run", () => {
  it("agrees with the results that Kalshi published", () => {
    expect(compare(booked(WIN), { M: ended(CLOSE, "yes") })).toEqual([
      agrees("2026-12-29"),
    ])
    // A quarter of a dollar for each contract, less what they had cost.
    const between = -167 * CENTS
    expect(compare(booked(between), { M: ended(CLOSE, 2_500) })).toEqual([
      agrees("2026-12-29"),
    ])
  })

  it("shows a result that the bot had wrong, with the market", () => {
    expect(compare(booked(WIN), { M: ended(CLOSE, "no") })).toEqual([
      {
        ...agrees("2026-12-29"),
        gap: { ticker: "M", booked: WIN, kalshi: LOSS },
      },
    ])
  })

  it("shows a result that the bot never got, a loss as well", () => {
    for (const [result, made] of [
      ["yes", WIN],
      ["no", LOSS],
    ] as const)
      expect(compare(booked(FEE), { M: ended(CLOSE, result) })).toEqual([
        {
          ...agrees("2026-12-29"),
          gap: { ticker: "M", booked: FEE, kalshi: made },
        },
      ])
  })

  it("shows a result that Kalshi has not published", () => {
    expect(compare(booked(WIN), { M: ended(CLOSE, null) })).toMatchObject([
      { gap: { booked: WIN, kalshi: FEE } },
    ])
  })

  it("blames one day for it and not every later one", () => {
    const wrong = booked(WIN)
    const days = [TUESDAY, WEDNESDAY, THURSDAY]
    const next = WEDNESDAY.from + 12 * HOUR
    const both = {
      ...wrong,
      fills: [...wrong.fills, bought("N", next)],
      curve: curve([
        [NOON, FEE],
        [CLOSE + MINUTE, WIN],
        [next, WIN + FEE],
        [next + 16 * MINUTE, WIN + LOSS],
      ]),
    }
    const results = {
      M: ended(CLOSE, "no"),
      N: ended(next + 15 * MINUTE, "no"),
    }
    expect(compare(both, results, days)).toEqual([
      {
        ...agrees("2026-12-29"),
        gap: { ticker: "M", booked: WIN, kalshi: LOSS },
      },
      agrees("2026-12-30"),
      agrees("2026-12-31"),
    ])
    // Also when the day before is not looked at any more.
    expect(compare(both, results, [WEDNESDAY])).toEqual([agrees("2026-12-30")])
  })

  it("heals once a late result is booked", () => {
    const late = run({
      fills: [bought("M", NOON)],
      curve: curve([
        [NOON, FEE],
        [WEDNESDAY.from + 6 * HOUR, WIN],
      ]),
    })
    const results = { M: ended(CLOSE, "yes") }
    expect(compare(late, results)).toMatchObject([{ gap: { booked: FEE } }])
    expect(compare(late, results, [TUESDAY, WEDNESDAY])).toEqual([
      agrees("2026-12-29"),
      agrees("2026-12-30"),
    ])
  })

  it("is not looked at while the bot may have a result or not", () => {
    // It closes right before the day is looked at, and Kalshi takes two hours to settle it.
    const closeTs = TUESDAY.to + HOUR
    const one = run({
      fills: [bought("M", NOON)],
      curve: curve([
        [NOON, FEE],
        [closeTs + 2 * HOUR + MINUTE, WIN],
      ]),
    })
    const results = { M: ended(closeTs, "yes", closeTs + 2 * HOUR) }
    expect(compare(one, results)).toEqual([agrees("2026-12-29")])
    expect(compare(one, results, [WEDNESDAY])).toEqual([agrees("2026-12-30")])
  })

  it("counts what was sold before the close, and needs no result for it", () => {
    const sold = run({
      fills: [
        bought("M", NOON),
        bought("M", NOON + 5 * MINUTE, { book: "ask", price: 5_000 }),
      ],
      curve: curve([
        [NOON, FEE],
        [NOON + 5 * MINUTE, 66 * CENTS],
      ]),
    })
    expect(compare(sold, {})).toEqual([agrees("2026-12-29")])
  })

  it("waits for a market that nobody could ask about, once it has closed", () => {
    const one = booked(WIN)
    expect(compare(one, {}, [TUESDAY], { M: CLOSE })).toEqual([
      { ...agrees("2026-12-29"), unknown: ["M"] },
    ])
    const later = { M: WEDNESDAY.from + 12 * HOUR }
    const open = { ...one, curve: curve([[NOON, FEE]]) }
    expect(compare(open, {}, [TUESDAY], later)).toEqual([agrees("2026-12-29")])
  })

  it("counts from nothing for a run that began on the day", () => {
    const own = [
      [NOON, FEE],
      [CLOSE + MINUTE, WIN],
    ] as const
    const fresh = {
      ...booked(WIN),
      startedTs: NOON - MINUTE,
      curve: curve(own, NOON),
    }
    expect(compare(fresh, { M: ended(CLOSE, "yes") })).toEqual([
      agrees("2026-12-29"),
    ])
    expect(compare(fresh, { M: ended(CLOSE, "no") })).toMatchObject([
      { gap: { booked: WIN, kalshi: LOSS } },
    ])
  })

  it("is read for a run that has ended, which writes nothing more by itself", () => {
    const over = (points: RunBooks["curve"]) =>
      run({
        endedTs: NOON + MINUTE,
        fills: [bought("M", NOON)],
        curve: points,
      })
    const results = { M: ended(CLOSE, "yes") }
    const before = [
      { ts: START - HOUR, pnl: 0 },
      { ts: NOON + MINUTE, pnl: FEE },
    ]
    expect(
      compare(over([...before, { ts: CLOSE + MINUTE, pnl: WIN }]), results)
    ).toEqual([agrees("2026-12-29")])
    // It never heard of the result.
    expect(compare(over(before), results)).toMatchObject([
      { gap: { ticker: "M", booked: FEE, kalshi: WIN } },
    ])
  })

  it("says nothing about a day without a word of the run", () => {
    const silent = run({ curve: curve([], START, START + HOUR) })
    expect(compare(silent, {}, [WEDNESDAY])).toEqual([])
    expect(compare(run({ curve: [] }), {})).toEqual([])
  })

  it("differs by a cent or more, or not at all", () => {
    const results = { M: ended(CLOSE, "yes") }
    expect(compare(booked(WIN - 9_999), results)).toEqual([
      agrees("2026-12-29"),
    ])
    expect(compare(booked(WIN - 10_000), results)).toMatchObject([
      { gap: { booked: WIN - 10_000, kalshi: WIN } },
    ])
  })
})
