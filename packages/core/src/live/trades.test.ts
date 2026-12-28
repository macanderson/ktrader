import { describe, expect, it } from "vitest"
import { market, OPEN, print } from "../flow/testing"
import type { Print } from "../market"
import { DOLLAR } from "../units"
import { createTrades } from "./trades"

const SECOND = 1_000
const spec = market()
const at = (seconds: number) => OPEN + seconds * SECOND

/** One small order every second from `from` up to `to`. */
const tape = (from: number, to: number): Print[] =>
  Array.from({ length: to - from }, (_, i) =>
    print(at(from + i), "yes", 50, 10, { id: `trade-${from + i}` })
  )

function connected(seconds: number) {
  const trades = createTrades()
  trades.interrupt(at(seconds))
  trades.follow([spec], at(seconds))
  return trades
}

describe("missing trades", () => {
  it("misses none when the connection was there before the open", () => {
    const trades = connected(-90)
    expect(trades.missingBefore(spec)).toBeNull()
    trades.add(tape(3, 60))
    expect(trades.missingBefore(spec)).toBeNull()
  })

  it("misses everything before a page that was opened in mid-window", () => {
    const trades = connected(300)
    expect(trades.missingBefore(spec)).toBe(at(300))
    trades.add(tape(301, 310))
    expect(trades.missingBefore(spec)).toBe(at(300))
  })

  it("believes the sender about how far back its list is complete", () => {
    const trades = connected(300)
    trades.add(tape(200, 300))
    expect(trades.missingBefore(spec)).toBe(at(300))
    trades.add([], { [spec.ticker]: at(200) })
    expect(trades.missingBefore(spec)).toBe(at(200))
    // Trades without a word about them change nothing, however old they are.
    trades.add([...tape(50, 60), ...tape(300, 310)])
    expect(trades.missingBefore(spec)).toBe(at(200))
    trades.add(tape(1, 200), { [spec.ticker]: OPEN, OTHER: at(5) })
    expect(trades.missingBefore(spec)).toBeNull()
  })

  it("joins the trades from before and after a broken connection when they overlap", () => {
    const trades = connected(-10)
    trades.add(tape(1, 100))
    trades.interrupt(at(130))
    expect(trades.missingBefore(spec)).toBe(at(130))
    trades.add(tape(90, 131), { [spec.ticker]: at(90) })
    expect(trades.missingBefore(spec)).toBeNull()
    expect(trades.stats(spec.ticker, 0, at(131))?.tiers.retail).toEqual({
      yes: 130 * 5 * DOLLAR,
      no: 0,
      orders: 130,
    })
  })

  it("shows the hole when they do not overlap", () => {
    const trades = connected(-10)
    trades.add(tape(1, 100))
    trades.interrupt(at(130))
    trades.add(tape(110, 131), { [spec.ticker]: at(110) })
    expect(trades.missingBefore(spec)).toBe(at(110))
  })

  it("goes back to the hole before when only the newer one was filled", () => {
    const trades = connected(50)
    trades.add(tape(51, 100))
    trades.interrupt(at(130))
    trades.add(tape(90, 131), { [spec.ticker]: at(90) })
    expect(trades.missingBefore(spec)).toBe(at(50))
  })

  it("does not take silence for a market without trades", () => {
    const trades = connected(-10)
    const orders = () =>
      trades.stats(spec.ticker, 0, at(60))?.tiers.retail.orders
    expect(orders()).toBeUndefined()
    trades.add([], { OTHER: at(0) })
    expect(orders()).toBeUndefined()
    // Now somebody has looked, and there were none.
    trades.add([], { [spec.ticker]: at(0) })
    expect(orders()).toBe(0)
    trades.interrupt(at(61))
    expect(orders()).toBe(0)
  })

  it("notes a hole that the sender itself has found", () => {
    const trades = connected(-10)
    trades.add(tape(1, 100))
    trades.add(tape(140, 150), { [spec.ticker]: at(140) })
    expect(trades.missingBefore(spec)).toBe(at(140))
  })
})

describe("whether the newest trades are known", () => {
  const { ticker } = spec

  it("waits for word about a contract, but not for ever", () => {
    const trades = connected(100)
    expect(trades.state(ticker, at(101), at(101))).toBe("waiting")
    expect(trades.state(ticker, at(115), at(115))).toBe("waiting")
    expect(trades.state(ticker, at(116), at(116))).toBe("unknown")
    trades.add([], { OTHER: at(0) })
    expect(trades.state(ticker, at(101), at(101))).toBe("waiting")
    trades.add([], { [ticker]: at(100) })
    expect(trades.state(ticker, at(116), at(116))).toBe("known")
  })

  it("does not start to wait before the contract has opened", () => {
    const trades = connected(-600)
    expect(trades.state(ticker, at(-1), at(-1))).toBe("waiting")
    expect(trades.state(ticker, at(15), at(15))).toBe("waiting")
    expect(trades.state(ticker, at(16), at(16))).toBe("unknown")
    // A new connection in between does not start the wait any earlier.
    const again = connected(-600)
    again.interrupt(at(-300))
    expect(again.state(ticker, at(15), at(15))).toBe("waiting")
    again.interrupt(at(10))
    expect(again.state(ticker, at(25), at(25))).toBe("waiting")
    expect(again.state(ticker, at(26), at(26))).toBe("unknown")
  })

  it("trusts a sender that hears of every trade for as long as it gives a sign of life", () => {
    const trades = connected(-10)
    trades.add(tape(1, 5))
    expect(trades.state(ticker, at(60), at(45))).toBe("known")
    expect(trades.state(ticker, at(60), at(44))).toBe("unknown")
  })

  it("trusts a sender that has to ask for trades for as long as it gets answers", () => {
    const trades = connected(-10)
    trades.add([], { [ticker]: OPEN }, { [ticker]: at(4), OTHER: at(50) })
    // Its other signs of life say nothing about the trades.
    expect(trades.state(ticker, at(19), at(0))).toBe("known")
    expect(trades.state(ticker, at(20), at(20))).toBe("unknown")
    trades.add([], {}, { [ticker]: at(8) })
    trades.add([], {}, { [ticker]: at(6) })
    expect(trades.state(ticker, at(23), at(0))).toBe("known")
    expect(trades.state(ticker, at(24), at(0))).toBe("unknown")
  })

  it("takes a read without news as word that nobody traded", () => {
    const trades = connected(300)
    trades.add([], {}, { [ticker]: at(301) })
    expect(trades.state(ticker, at(302), at(0))).toBe("known")
    expect(trades.stats(ticker, 0, at(302))?.tiers.retail.orders).toBe(0)
    // What was traded before the page was opened is still not known.
    expect(trades.missingBefore(spec)).toBe(at(300))
  })

  it("forgets on a new connection that the last one had to ask", () => {
    const trades = connected(-10)
    trades.add([], { [ticker]: OPEN }, { [ticker]: at(4) })
    trades.interrupt(at(30))
    expect(trades.state(ticker, at(60), at(50))).toBe("known")
  })

  it("knows nothing about a contract it does not follow", () => {
    expect(connected(0).state("OTHER", at(1), at(1))).toBe("unknown")
  })
})

describe("completed orders", () => {
  it("hands out each order once, after its parts had time to arrive", () => {
    const trades = connected(-10)
    const [one, two] = [
      print(at(10), "yes", 50, 10, { id: "a" }),
      print(at(10), "yes", 51, 20, { id: "b" }),
    ]
    trades.add([one])
    expect(trades.completed(at(10.4))).toEqual([])
    trades.add([two])
    expect(trades.completed(at(10.5))).toMatchObject([
      { id: "a", qty: 3_000, prints: 2 },
    ])
    expect(trades.completed(at(11))).toEqual([])
  })

  it("does not repeat an order when its trades are sent again", () => {
    const trades = connected(-10)
    const sent = tape(1, 20)
    trades.add(sent)
    expect(trades.completed(at(30))).toHaveLength(19)
    trades.interrupt(at(31))
    trades.add(sent)
    expect(trades.completed(at(32))).toEqual([])
  })

  it("hands an order out again, with the same id, when it turns out to be larger", () => {
    const trades = connected(-10)
    trades.add([print(at(10), "no", 50, 10, { id: "a" })])
    expect(trades.completed(at(11))).toMatchObject([{ id: "a", qty: 1_000 }])
    trades.add([print(at(10), "no", 49, 90, { id: "late" })])
    expect(trades.completed(at(12))).toMatchObject([{ id: "a", qty: 10_000 }])
  })
})
