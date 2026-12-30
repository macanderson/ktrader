import type {
  BooksCheck,
  DifferenceKind,
} from "@ktrader/core/records/books-check"
import { describe, expect, it } from "vitest"

import { booksNews } from "./books-news"

const DAY = 24 * 60 * 60_000
const TODAY = "2027-01-05"
/** 3:18 AM in New York on the day after it: the first run that compares it. */
const AFTER = Date.UTC(2027, 0, 6, 8, 18)

describe("what the owner hears", () => {
  const check = (over: Partial<BooksCheck>): BooksCheck => ({
    days: [],
    cash: null,
    problem: null,
    ...over,
  })
  const bad = (
    day: string,
    comparedTs = AFTER,
    kind: DifferenceKind = "fee"
  ): BooksCheck["days"][number] => ({
    ...{ day, comparedTs, orders: 1, markets: 0, runs: 0, unfollowed: 0 },
    ...{ waiting: 0, totals: null, more: 0 },
    differences: [
      { kind, ticker: "M", orderId: "o", booked: 0, kalshi: 12_345_678 },
    ],
  })
  const cash = { ts: AFTER, booked: 0, kalshi: 12_345_678 }

  it("is one thing for each bot and day, by a name that stays, and no amount", () => {
    const news = booksNews(
      {
        real: check({
          days: [bad("2027-01-04"), bad(TODAY)],
          cash: { ...cash, offSince: AFTER - DAY },
        }),
        paper: check({ days: [bad(TODAY, AFTER, "profit")] }),
      },
      AFTER
    )
    expect(news.map(({ id }) => id)).toEqual([
      "books-real-2027-01-04",
      `books-real-${TODAY}`,
      `books-real-cash-${AFTER - DAY}`,
      `books-paper-${TODAY}`,
    ])
    expect(news[1]?.title).toBe(
      "the books of the bot with real money differ from Kalshi's"
    )
    expect(news[1]?.text).toContain(`on ${TODAY}`)
    expect(news[1]?.text).toContain("the fees")
    expect(news[2]?.title).toContain("the cash of the bot with real money")
    expect(news[3]?.text).toContain("the profit that the bot booked")
    expect(JSON.stringify(news)).not.toMatch(/12\.34|12345/)
    // The server writes the id into a file name.
    for (const { id } of news) expect(id).toMatch(/^[\w.-]+$/)
  })

  it("is nothing while both sides agree, and once nobody has looked for days", () => {
    const good = check({
      days: [{ ...bad(TODAY), differences: [] }],
      cash: { ts: AFTER, booked: 9_999, kalshi: 0 },
    })
    expect(booksNews({ real: good, paper: null }, AFTER)).toEqual([])
    const old = check({ days: [bad(TODAY)], cash })
    const later = (days: number) =>
      booksNews({ real: null, paper: old }, AFTER + days * DAY)
    expect(later(3)).toHaveLength(2)
    expect(later(5)).toEqual([])
  })

  it("is also a day that was compared for the first time long after it ended", () => {
    const found = check({ days: [bad("2026-12-30", AFTER)] })
    expect(booksNews({ real: found, paper: null }, AFTER)).toHaveLength(1)
  })
})
