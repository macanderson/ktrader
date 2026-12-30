import { describe, expect, it } from "vitest"

import type { MarketView } from "../engine"
import type { Book } from "../market"
import type { Rule } from "../rule"
import { ruleWith, viewWith } from "../sim/testing"
import { CONTRACT, PRICE_ONE } from "../units"
import { edgeLimit, entrySize } from "./signal"
import { mostFromBook, reachOf, withinBook } from "./within-book"

type Level = [cents: number, contracts: number]
const levels = (all: Level[]): Book["asks"] =>
  all.map(([cents, contracts]) => ({
    price: cents * 100,
    qty: contracts * CONTRACT,
  }))
/** A book in YES prices, best price first on each side. */
const bookWith = (asks: Level[], bids: Level[] = [[60, 5]]): Book => ({
  ticker: "TEST-1",
  ts: 0,
  bids: levels(bids),
  asks: levels(asks),
})

/** YES at 60 to 62 cents, five contracts on each side, and the odds that the rule goes by. */
const seen = (odds: number | null, changes: Partial<MarketView> = {}) =>
  viewWith({
    bid: 6_000,
    ask: 6_200,
    bidQty: 5 * CONTRACT,
    askQty: 5 * CONTRACT,
    model: odds,
    blended: odds,
    ...changes,
  })

/** Wants 50 contracts of the side that the odds put at least 1 cent above its price after the fee, for up to 10 cents more. */
const BY_EDGE = ruleWith({
  every: 60,
  entry: { kind: "edge", minEdge: 1, odds: "model" },
  size: { kind: "contracts", contracts: 50 },
  order: { kind: "take", maxSlippage: 10 },
})
/** Five contracts at the best price of 62 cents, and a hundred one cent higher. */
const THIN_THEN_DEEP = bookWith([
  [62, 5],
  [63, 100],
])

/** How many contracts the order asks for. */
const asked = (
  rule: Rule,
  view: MarketView,
  book: Book | null,
  side: "yes" | "no" = "yes"
): number => {
  const price = side === "yes" ? view.ask : PRICE_ONE - (view.bid ?? 0)
  return withinBook(entrySize, book)(rule, side, price ?? 0, view) / CONTRACT
}

describe("the size of an order that buys at once, against the book", () => {
  it("asks for the 5 contracts at the best price when the edge ends before the next one", () => {
    // Odds of 65%: after the fee, 62 cents leave more than a cent and 63 cents do not.
    const view = seen(0.65)
    expect(edgeLimit(BY_EDGE, "yes", view)).toBe(6_200)
    expect(reachOf(BY_EDGE, "yes", 6_200, view)).toBe(6_200)
    expect(asked(BY_EDGE, view, THIN_THEN_DEEP)).toBe(5)
  })

  it("counts a price that is used up as nothing, and does not ask the quote instead", () => {
    // An order that goes out ahead takes the 5 contracts at 62 cents. The quote still names them.
    const usedUp = bookWith([
      [62, 0],
      [63, 100],
    ])
    // At 65% the rule buys up to 62 cents, and at 70% up to 67.
    expect(asked(BY_EDGE, seen(0.65), usedUp)).toBe(0)
    expect(asked(BY_EDGE, seen(0.7), usedUp)).toBe(50)
  })

  it("asks for all 50 when the edge reaches past the next price", () => {
    // Odds of 70%: the edge is there up to 67 cents, so both prices count.
    const view = seen(0.7)
    expect(edgeLimit(BY_EDGE, "yes", view)).toBe(6_700)
    expect(reachOf(BY_EDGE, "yes", 6_200, view)).toBe(6_700)
    expect(asked(BY_EDGE, view, THIN_THEN_DEEP)).toBe(50)
  })

  it("counts what is offered up to the edge, and nothing beyond it", () => {
    const book = bookWith([
      [62, 5],
      [63, 10],
      [67, 20],
      [68, 100],
    ])
    expect(asked(BY_EDGE, seen(0.7), book)).toBe(35)
  })

  it("stops at the order's limit when the edge reaches further", () => {
    const withRoom = (maxSlippage: number): Rule => ({
      ...BY_EDGE,
      order: { kind: "take", maxSlippage },
    })
    const book = bookWith([
      [62, 5],
      [63, 10],
      [64, 100],
    ])
    const view = seen(0.9)
    expect(reachOf(withRoom(1), "yes", 6_200, view)).toBe(6_300)
    expect(asked(withRoom(1), view, book)).toBe(15)
    expect(asked(withRoom(0), view, book)).toBe(5)
  })

  it("goes up to the edge with an order that pays up to the edge", () => {
    const upToEdge: Rule = {
      ...BY_EDGE,
      order: { kind: "take", maxSlippage: 0, upTo: "edge" },
    }
    expect(asked(upToEdge, seen(0.65), THIN_THEN_DEEP)).toBe(5)
    expect(asked(upToEdge, seen(0.7), THIN_THEN_DEEP)).toBe(50)
  })

  it("does the same for NO, whose offers are the bids for YES", () => {
    // NO costs 62 cents where YES is bid at 38, and 63 cents where YES is bid at 37.
    const book = bookWith(
      [[40, 5]],
      [
        [38, 5],
        [37, 100],
      ]
    )
    const at = (yes: number) => seen(yes, { bid: 3_800, ask: 4_000 })
    expect(edgeLimit(BY_EDGE, "no", at(0.35))).toBe(6_200)
    expect(asked(BY_EDGE, at(0.35), book, "no")).toBe(5)
    expect(asked(BY_EDGE, at(0.3), book, "no")).toBe(50)
  })

  it("goes by the order's limit alone for a rule that has no edge to keep", () => {
    const always = (maxSlippage: number): Rule =>
      ruleWith({
        size: { kind: "contracts", contracts: 50 },
        order: { kind: "take", maxSlippage },
      })
    expect(asked(always(0), seen(null), THIN_THEN_DEEP)).toBe(5)
    expect(asked(always(1), seen(null), THIN_THEN_DEEP)).toBe(50)
  })

  it("goes by the size that the quote names at the best price when there is no book", () => {
    expect(asked(BY_EDGE, seen(0.7), null)).toBe(5)
    expect(
      asked(BY_EDGE, seen(0.3, { bidQty: 7 * CONTRACT }), null, "no")
    ).toBe(7)
  })

  it("goes by the quote too when the book does not show the price that the rule saw", () => {
    const moved = bookWith([
      [61, 100],
      [62, 100],
    ])
    expect(asked(BY_EDGE, seen(0.7), moved)).toBe(5)
    expect(asked(BY_EDGE, seen(0.7), bookWith([]))).toBe(5)
  })

  it("holds nothing back when neither a book nor the quote says what is offered", () => {
    const view = seen(0.7, { askQty: 0 })
    expect(mostFromBook(BY_EDGE, "yes", 6_200, view, null)).toBeNull()
    expect(asked(BY_EDGE, view, null)).toBe(50)
  })

  it("counts what is offered to the hundredth of a contract", () => {
    const half: Book = {
      ...THIN_THEN_DEEP,
      asks: [
        { price: 6_200, qty: 547 },
        { price: 6_300, qty: 100 * CONTRACT },
      ],
    }
    expect(asked(BY_EDGE, seen(0.65), half)).toBe(5.47)
    // Less than one contract is worth buying too.
    const crumb: Book = {
      ...THIN_THEN_DEEP,
      asks: [{ price: 6_200, qty: 3 }],
    }
    expect(asked(BY_EDGE, seen(0.65), crumb)).toBe(0.03)
    // The same from the quote, when there is no book.
    expect(asked(BY_EDGE, seen(0.65, { askQty: 284 }), null)).toBe(2.84)
  })

  it("leaves a part of a contract as it is when the book offers more", () => {
    const part = withinBook(() => 16, THIN_THEN_DEEP)
    expect(part(BY_EDGE, "yes", 6_200, seen(0.65))).toBe(16)
  })

  it("never asks for more than the size wanted, and for nothing when nothing is wanted", () => {
    const two: Rule = { ...BY_EDGE, size: { kind: "contracts", contracts: 2 } }
    expect(asked(two, seen(0.7), THIN_THEN_DEEP)).toBe(2)
    const none = withinBook(() => 0, THIN_THEN_DEEP)
    expect(none(BY_EDGE, "yes", 6_200, seen(0.7))).toBe(0)
  })

  it("holds the size in the rule against the book when nobody else sizes the order", () => {
    const sizer = withinBook(undefined, THIN_THEN_DEEP)
    expect(sizer(BY_EDGE, "yes", 6_200, seen(0.65))).toBe(5 * CONTRACT)
    expect(sizer(BY_EDGE, "yes", 6_200, seen(0.7))).toBe(50 * CONTRACT)
  })

  it("leaves an order that waits as it is: it takes nothing from the book", () => {
    const waits = ruleWith({
      size: { kind: "contracts", contracts: 50 },
      order: { kind: "wait", offset: 0, cancelAfter: 60, cancelOnMove: null },
    })
    const view = seen(null)
    expect(reachOf(waits, "yes", 6_000, view)).toBeNull()
    expect(mostFromBook(waits, "yes", 6_000, view, THIN_THEN_DEEP)).toBeNull()
    expect(
      withinBook(entrySize, THIN_THEN_DEEP)(waits, "yes", 6_000, view)
    ).toBe(50 * CONTRACT)
  })
})
