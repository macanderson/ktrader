import { describe, expect, it } from "vitest"

import { CONTRACT, DOLLAR } from "../units"
import {
  countMarket,
  lookAfter,
  openPaperRecord,
  PAPER_LINES,
  summaryOf,
} from "./paper-record"
import type { PaperRecord } from "./paper-record"

const DAY = 24 * 3_600_000
const START = Date.UTC(2027, 0, 4, 17)
const CENT = DOLLAR / 100

/** One market a day with orders of 100 contracts, which made so many cents for each. */
const add = (
  record: PaperRecord,
  day: number,
  orders: number,
  cents: number
): PaperRecord =>
  countMarket(record, {
    ts: START + day * DAY,
    closeTs: START + day * DAY,
    orders,
    qty: orders * 100 * CONTRACT,
    pnl: Math.round(orders * 100 * cents * CENT),
  })

describe("the record of the paper run", () => {
  it("adds up markets and keeps the margin by days", () => {
    let record = add(openPaperRecord(START), 0, 10, 3)
    expect(summaryOf(record).totals).toEqual({
      orders: 10,
      qty: 1_000 * CONTRACT,
      days: 1,
      pnl: 30 * DOLLAR,
      perContract: 3 * CENT,
      margin: null,
    })
    record = add(record, 1, 10, 1)
    // Two days, one cent above and one below the average: 12.706 × 1 cent.
    expect(summaryOf(record).totals).toMatchObject({
      days: 2,
      perContract: 2 * CENT,
      margin: 127_062,
    })
    // More markets of one day are no more days.
    expect(summaryOf(add(record, 1, 10, 1)).totals.days).toBe(2)
  })

  it("does not count a market on which nothing was bought", () => {
    const record = openPaperRecord(START)
    expect(add(record, 0, 0, 0)).toBe(record)
    expect(summaryOf(record)).toMatchObject({
      nextLook: 1_000,
      totals: { orders: 0, perContract: null, margin: null },
    })
  })

  it("is judged at 1,000, 2,500 and 5,000 orders, and then after every 5,000", () => {
    expect([0, 1, 2, 3, 4, 5].map(lookAfter)).toEqual([
      1_000, 2_500, 5_000, 10_000, 15_000, 20_000,
    ])
  })

  it("goes on after each verdict and never changes one", () => {
    let record = openPaperRecord(START)
    for (let day = 0; day < 10; day++) record = add(record, day, 99, 2)
    expect(record.verdicts).toEqual([])
    // The market that reaches the number counts as a whole.
    record = add(record, 10, 13, 2)
    expect(record.verdicts).toMatchObject([
      { result: "passed", orders: 1_003, days: 11, perContract: 2 * CENT },
    ])
    const [first] = record.verdicts
    // As it comes back from storage.
    record = JSON.parse(JSON.stringify(record)) as PaperRecord
    for (let day = 11; day < 26; day++) record = add(record, day, 100, -1)
    expect(record.verdicts[0]).toEqual(first)
    expect(record.verdicts).toHaveLength(2)
    expect(record.verdicts[1]).toMatchObject({
      result: "missed",
      orders: 2_503,
      // The orders since the first verdict say that it was wrong.
      since: { orders: 1_500, days: 15, perContract: -CENT },
    })
    for (let day = 26; day < 51; day++) record = add(record, day, 100, 4)
    expect(record.verdicts[2]).toMatchObject({
      result: "passed",
      orders: 5_003,
      since: { orders: 2_500, perContract: 4 * CENT },
    })
    expect(summaryOf(record).nextLook).toBe(10_000)
  })

  it("needs more than the line", () => {
    const start = openPaperRecord(START)
    expect(add(start, 0, 1_000, 1).verdicts[0]?.result).toBe("missed")
    expect(add(start, 0, 1_000, 1.01).verdicts[0]?.result).toBe("passed")
  })

  it("writes a deep fall down once, and goes on to the next verdict", () => {
    let record = add(openPaperRecord(START), 0, 100, 10)
    record = add(record, 1, 100, -36)
    expect(record.verdicts).toEqual([])
    record = add(record, 2, 100, -1)
    expect(record.verdicts).toMatchObject([
      { result: "fell", orders: 300, fall: 3_700 * DOLLAR },
    ])
    expect(PAPER_LINES.fall).toBe(3_609 * DOLLAR)
    record = add(record, 3, 100, -5)
    expect(record.verdicts).toHaveLength(1)
    record = add(record, 4, 600, 20)
    expect(record.verdicts[1]).toMatchObject({
      result: "passed",
      orders: 1_000,
      fall: 4_200 * DOLLAR,
      // A fall is no verdict by orders, so this one still looks at all of them.
      since: { orders: 1_000 },
    })
  })
})
