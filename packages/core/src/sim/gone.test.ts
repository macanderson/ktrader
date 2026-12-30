import { describe, expect, it } from "vitest"

import { CENT } from "../units"
import { offeredAt, priceIsGone } from "./gone"
import { barsFrom } from "./testing"

// Bid and ask of YES at the end of six minutes, in cents. In the last one nobody quotes.
const bars = barsFrom([
  [48, 50],
  [53, 55],
  [53, 55],
  [40, 50],
  [30, 32],
  [0, 0],
])
const cents = (price: number) => price * CENT

describe("offeredAt", () => {
  it("is the ask for an order that buys YES and the bid for one that sells it", () => {
    expect(offeredAt(bars, "bid", 0)).toBe(cents(50))
    expect(offeredAt(bars, "ask", 0)).toBe(cents(48))
    expect(offeredAt(bars, "bid", 3)).toBe(cents(50))
    expect(offeredAt(bars, "ask", 3)).toBe(cents(40))
  })

  it("is nothing where nobody quotes, and for a bar the market does not have", () => {
    expect(offeredAt(bars, "bid", 5)).toBeNull()
    expect(offeredAt(bars, "ask", 5)).toBeNull()
    expect(offeredAt(bars, "bid", 6)).toBeNull()
    expect(offeredAt(bars, "bid", -1)).toBeNull()
  })
})

describe("priceIsGone", () => {
  it("is gone for a buy at the price it saw when YES costs more by the next bar", () => {
    // 50¢ when the rule decided, 55¢ a minute later.
    expect(priceIsGone(bars, "bid", cents(50), 0)).toBe(true)
  })

  it("is still there when the price stayed or came down", () => {
    // 55¢ and 55¢, then 55¢ and 50¢, then 50¢ and 32¢.
    expect(priceIsGone(bars, "bid", cents(55), 1)).toBe(false)
    expect(priceIsGone(bars, "bid", cents(55), 2)).toBe(false)
    expect(priceIsGone(bars, "bid", cents(50), 3)).toBe(false)
  })

  it("is gone when nobody sells any more", () => {
    expect(priceIsGone(bars, "bid", cents(32), 4)).toBe(true)
  })

  it("is never gone for an order with room, however far the price went", () => {
    expect(priceIsGone(bars, "bid", cents(51), 0)).toBe(false)
    expect(priceIsGone(bars, "bid", cents(60), 0)).toBe(false)
    // Nor when nobody is left: the replay knows what that order finds.
    expect(priceIsGone(bars, "bid", cents(42), 4)).toBe(false)
  })

  it("has nothing to say about an order below the price it saw", () => {
    expect(priceIsGone(bars, "bid", cents(49), 0)).toBe(false)
  })

  it("does the same for an order that sells YES, which buys NO", () => {
    // The bid falls from 53¢ to 40¢: NO costs 47¢ when the rule decided and 60¢ a minute later.
    expect(priceIsGone(bars, "ask", cents(53), 2)).toBe(true)
    expect(priceIsGone(bars, "ask", cents(40), 3)).toBe(true)
    // The bid rises from 48¢ to 53¢, and then stays: NO got cheaper, or cost the same.
    expect(priceIsGone(bars, "ask", cents(48), 0)).toBe(false)
    expect(priceIsGone(bars, "ask", cents(53), 1)).toBe(false)
    // Nobody is left to buy YES.
    expect(priceIsGone(bars, "ask", cents(30), 4)).toBe(true)
    // With room for a step: the order may sell YES for less than it saw.
    expect(priceIsGone(bars, "ask", cents(52), 2)).toBe(false)
    // And above the bid it saw it never traded at once.
    expect(priceIsGone(bars, "ask", cents(54), 2)).toBe(false)
  })

  it("has nothing to say where no price was seen, and after the last bar", () => {
    expect(priceIsGone(bars, "bid", 0, 5)).toBe(false)
    expect(priceIsGone(bars, "bid", cents(50), -1)).toBe(false)
    const short = barsFrom([
      [48, 50],
      [53, 55],
    ])
    expect(priceIsGone(short, "bid", cents(55), 1)).toBe(false)
    expect(priceIsGone(short, "ask", cents(53), 1)).toBe(false)
    expect(priceIsGone(short, "bid", cents(55), 7)).toBe(false)
  })
})
