import { describe, expect, it } from "vitest"
import type { Book, BookLevel } from "../market"
import { BOOK_LEVELS_SENT } from "../stream"
import { shortenBook } from "./book"

/** `count` prices one cent apart, away from `from`, with 1, 2, 3... contracts. */
const side = (from: number, step: number, count: number): BookLevel[] =>
  Array.from({ length: count }, (_, i) => ({
    price: from + i * step,
    qty: (i + 1) * 100,
  }))

const book = (bids: number, asks: number): Book => ({
  ticker: "A",
  ts: 1,
  bids: side(5_000, -100, bids),
  asks: side(5_100, 100, asks),
})

describe("shortenBook", () => {
  it("keeps the best prices of each side and says what it left out", () => {
    const full = book(40, 3)
    const short = shortenBook(full, 25)
    expect(short.bids).toEqual(full.bids.slice(0, 25))
    expect(short.asks).toEqual(full.asks)
    // 26 + 27 + ... + 40 contracts wait at the 15 prices that are not listed.
    expect(short.rest).toEqual({
      bids: { levels: 15, qty: 49_500 },
      asks: { levels: 0, qty: 0 },
    })
    expect(short).toMatchObject({ ticker: "A", ts: 1 })
  })

  it("hands back a book that fits, without a word about a rest", () => {
    const full = book(25, 25)
    expect(shortenBook(full, 25)).toBe(full)
    expect(full).not.toHaveProperty("rest")
    const empty = book(0, 0)
    expect(shortenBook(empty, 25)).toBe(empty)
  })

  it("does not change the book it was given", () => {
    const full = book(30, 30)
    const before = JSON.stringify(full)
    shortenBook(full, 5)
    expect(JSON.stringify(full)).toBe(before)
  })

  it("adds up what two cuts left out", () => {
    const twice = shortenBook(shortenBook(book(40, 40), 30), 25)
    expect(twice).toEqual(shortenBook(book(40, 40), 25))
    // A book that was cut before and fits now still says what is missing.
    const once = shortenBook(book(40, 3), 30)
    expect(shortenBook(once, 30)).toBe(once)
  })

  it("leaves a browser enough to draw a ladder, and little enough to send often", () => {
    const short = shortenBook(book(300, 300), BOOK_LEVELS_SENT)
    expect(short.bids).toHaveLength(25)
    expect(short.asks).toHaveLength(25)
    expect(JSON.stringify(short).length).toBeLessThan(2_000)
  })
})
