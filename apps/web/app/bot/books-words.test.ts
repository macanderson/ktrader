import type {
  BooksDay,
  BooksDifference,
} from "@ktrader/core/records/books-check"
import { CENT, CONTRACT, DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import {
  agreementWords,
  amountWords,
  bookDay,
  cashWords,
  dayWords,
  orderWords,
  whereWords,
} from "./books-words"

const NOW = Date.UTC(2026, 11, 30, 8, 18)

describe("up to which day Kalshi agrees", () => {
  const said = (through: string | null, except: string[] = []) =>
    agreementWords({ comparedThrough: "2026-12-29", through, except }, "real")

  it("names the day, and every day that differs", () => {
    expect(agreementWords(null, "real")).toBeNull()
    expect(said("2026-12-29")).toBe(
      "These books agree with the account at Kalshi up to Dec 29."
    )
    expect(said("2026-12-28", ["2026-12-29"])).toBe(
      "These books agree with the account at Kalshi up to Dec 28. Dec 29 differs."
    )
    expect(said("2026-12-29", ["2026-12-25", "2026-12-27"])).toMatch(
      /up to Dec 29\. Dec 25 and Dec 27 differ\.$/
    )
    expect(said(null, ["2026-12-29"])).toBe(
      "No day agrees with Kalshi yet. Dec 29 differs."
    )
  })

  it("names the newest days alone when there are many, and what paper is compared with", () => {
    const except = Array.from({ length: 8 }, (_, n) => `2026-12-1${n}`)
    expect(
      agreementWords(
        { comparedThrough: "2026-12-29", through: "2026-12-29", except },
        "paper"
      )
    ).toBe(
      "These books agree with the results that Kalshi published up to Dec 29. Dec 13, Dec 14, Dec 15, Dec 16, Dec 17 and 3 older days differ."
    )
  })
})

it("names a day of New York by its own date, in summer and in winter", () => {
  expect(bookDay("2026-12-31")).toBe("Dec 31")
  expect(bookDay("2027-07-01")).toBe("Jul 1")
})

it("says what was found on a day, with the differences that found no room", () => {
  const day: BooksDay = {
    ...{ day: "2026-12-29", comparedTs: NOW, orders: 1, markets: 1 },
    ...{ runs: 1, unfollowed: 0 },
    ...{ waiting: 0, totals: null, differences: [], more: 0 },
  }
  const fee: BooksDifference = {
    ...{ kind: "fee", ticker: "T", orderId: "o" },
    ...{ booked: 0, kalshi: DOLLAR },
  }
  expect(dayWords(day)).toBe("Both sides agree")
  expect(dayWords({ ...day, differences: [fee] })).toBe("1 difference")
  expect(dayWords({ ...day, differences: [fee], more: 2, waiting: 1 })).toBe(
    "3 differences, 1 result still missing"
  )
  expect(dayWords({ ...day, unfollowed: 2 })).toBe(
    "Both sides agree, 2 markets checked by the profit alone"
  )
  expect(dayWords({ ...day, runs: 0, unfollowed: 1 })).toBe(
    "Both sides agree, 1 market not checked"
  )
})

it("names both sides of every kind of difference", () => {
  expect(amountWords("contracts", 10 * CONTRACT)).toBe("10 contracts")
  expect(amountWords("contracts", null)).toBe("None")
  expect(amountWords("fee", CENT * CONTRACT)).toBe("$0.01")
  expect(amountWords("payout", null)).toBe("None")
  expect(amountWords("profit", -4 * DOLLAR)).toBe("−$4.00")
  expect(amountWords("result", 100 * CENT)).toBe("YES")
  expect(amountWords("result", 0)).toBe("NO")
  expect(amountWords("result", 25 * CENT)).toBe("25¢")
  expect(amountWords("result", null)).toBe("No result")
})

it("says where a difference is, and which order or run it is about", () => {
  const profit: BooksDifference = {
    ...{ kind: "profit", ticker: null, orderId: null, runId: "r1" },
    ...{ booked: 0, kalshi: DOLLAR },
  }
  expect(whereWords(profit)).toBe("One of several markets")
  expect(whereWords({ ...profit, ticker: "M" })).toBe("M")
  expect(orderWords(profit)).toBe("Run r1")
  const fee: BooksDifference = {
    ...{ kind: "fee", ticker: null, orderId: null, booked: 0, kalshi: DOLLAR },
  }
  expect(whereWords(fee)).toBe("All of the day together")
  expect(orderWords(fee)).toBeNull()
  expect(orderWords({ ...fee, orderId: "o" })).toBe("Order o")
})

it("says whether the cash is the same, and since when", () => {
  const same = { ts: NOW, booked: 5 * DOLLAR, kalshi: 5 * DOLLAR, elsewhere: 0 }
  expect(cashWords(same)).toBe(
    "The cash is the same on both sides: $5.00 on Dec 30, 3:18 AM."
  )
  expect(cashWords({ ...same, kalshi: 4 * DOLLAR })).toBe(
    "The cash differs. On Dec 30, 3:18 AM the bot counted $5.00 and the account at Kalshi held $4.00."
  )
})

it("names all cash of the account as one amount, and none that is only a part of it", () => {
  const same = { ts: NOW, booked: 5 * DOLLAR, kalshi: 5 * DOLLAR }
  const off = { ...same, kalshi: 4 * DOLLAR }
  const elsewhere = 95 * DOLLAR
  expect(cashWords({ ...same, elsewhere })).toBe(
    "The cash is the same on both sides: $100.00 on Dec 30, 3:18 AM."
  )
  expect(cashWords({ ...off, elsewhere })).toBe(
    "The cash differs. On Dec 30, 3:18 AM the bot counted $100.00 and the account at Kalshi held $99.00."
  )
  // The bot was moving cash, so nobody could tell what there was in all.
  expect(cashWords(same)).toBe(
    "The cash is the same on both sides on Dec 30, 3:18 AM."
  )
  expect(cashWords(off)).toBe(
    "The cash differs. On Dec 30, 3:18 AM the bot counted $1.00 more than the account at Kalshi held."
  )
  const part = { of: 4_000, whole: 10_000 }
  expect(cashWords({ ...same, part })).toBe(cashWords(same))
  expect(cashWords({ ...off, booked: 3 * DOLLAR, part })).toBe(
    "The cash differs. On Dec 30, 3:18 AM the bot counted $1.00 less than its part of the account at Kalshi held."
  )
})
