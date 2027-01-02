import type { SignalEntry, SignalLine } from "@ktrader/core"
import { WAITING_AT_TARGET } from "@ktrader/core/orders"
import { describe, expect, it } from "vitest"

import { checkFills, filledOrders, sumFills } from "./fills"
import type { FilledOrder } from "./fills"
import type { Line } from "./format"
import {
  A,
  B,
  book,
  change,
  check,
  gap,
  order,
  took,
  trade,
  waitedFor,
} from "./testing/fills"

/** Offers of 5 contracts at 60¢ and 5 at 62¢, and a bid for 4 at 50¢. */
const OPEN = book(
  1_000,
  [["0.5000", "4.00"]],
  [
    ["0.6000", "5.00"],
    ["0.6200", "5.00"],
  ]
)

describe("what an order took at once", () => {
  it("is borne out when the book had as much at the same prices", () => {
    const [one] = check(
      [OPEN],
      [order({ fills: [took(6_200, 300), took(6_000, 500)] })]
    )
    expect(one).toMatchObject({
      unknown: null,
      taken: { qty: 800, there: 800, over: 0 },
      waited: null,
    })
  })

  it("is dear when the book had it for less", () => {
    const lines = [OPEN, change(9_000, "no", "0.5800", "10.00")]
    const [one] = check(lines, [order({ fills: [took(6_000, 500)] })])
    expect(one?.taken).toEqual({ qty: 500, there: 500, over: 200 })
  })

  it("is not all there when the book had less up to the limit, and the price is that of the part that was", () => {
    const lines = [OPEN, change(9_000, "no", "0.6000", "-4.00")]
    const fills = [took(6_000, 500)]
    const [one] = check(lines, [order({ limit: 6_100, fills })])
    expect(one?.taken).toEqual({ qty: 500, there: 100, over: 0 })
    const [none] = check(lines, [order({ limit: 5_900, fills })])
    expect(none?.taken).toEqual({ qty: 500, there: 0, over: null })
  })

  it("goes by the bids for an order that buys NO, where a lower price of YES is the dear one", () => {
    const fills = [took(4_900, 200)]
    const [one] = check([OPEN], [order({ book: "ask", limit: 4_500, fills })])
    expect(one?.taken).toEqual({ qty: 200, there: 200, over: 100 })
  })

  it("meets the book right before it, so an order with real money does not meet itself", () => {
    const lines = [OPEN, change(10_000, "no", "0.6000", "-5.00")]
    const fills = [took(6_000, 500)]
    expect(check(lines, [order({ fills })], false)[0]?.taken?.there).toBe(500)
    const later = [took(6_000, 500, 10_001)]
    expect(
      check(lines, [order({ fills: later })], false)[0]?.taken?.there
    ).toBe(500)
    expect(
      check(
        lines,
        [order({ arrivedTs: null, limit: 6_000, fills: later })],
        false
      )[0]?.taken?.there
    ).toBe(0)
  })

  it("counts an offer once for all orders on paper, until its price was gone", () => {
    const orders = [10_000, 11_000, 13_000].map((ts, n) =>
      order({
        ...{ clientId: `${n}`, arrivedTs: ts, limit: 6_000 },
        fills: [took(6_000, 400, ts)],
      })
    )
    const lines = [
      OPEN,
      change(12_000, "no", "0.6000", "-5.00"),
      change(12_500, "no", "0.6000", "5.00"),
    ]
    const there = (isPaper: boolean) =>
      check(lines, orders, isPaper).map(({ taken }) => taken?.there)
    expect(there(true)).toEqual([400, 100, 400])
    // Real orders are in the recorded book themselves.
    expect(there(false)).toEqual([400, 400, 400])
  })
})

describe("what an order got by waiting", () => {
  /** It bids 50¢ behind 4 contracts of others, and filled 2 at 20,000. */
  const bid = order({
    limit: 5_000,
    fills: [waitedFor(5_000, 200, 20_000)],
  })
  const verdict = (...lines: Line[]) =>
    check([OPEN, ...lines], [bid])[0]?.waited

  it("is sure once as much was traded as stood before it and it got", () => {
    expect(verdict(trade(15_000, "no", "0.5000", "6.00"))).toEqual({
      ...{ qty: 200, ahead: 400, verdict: "sure" },
    })
    expect(
      verdict(
        trade(15_000, "no", "0.5000", "4.00"),
        trade(20_000, "no", "0.5000", "2.00")
      )?.verdict
    ).toBe("sure")
  })

  it("is open when fewer were traded: others can have left the line", () => {
    expect(verdict(trade(15_000, "no", "0.5000", "5.00"))?.verdict).toBe(
      "maybe"
    )
    const same = trade(15_000, "no", "0.5000", "5.00", "same")
    expect(verdict(same, same)?.verdict).toBe("maybe")
  })

  it("is sure when somebody traded or offered past its price", () => {
    expect(verdict(trade(15_000, "no", "0.4900", "2.00"))?.verdict).toBe("sure")
    expect(verdict(trade(15_000, "no", "0.4900", "1.00"))?.verdict).toBe(
      "maybe"
    )
    expect(verdict(change(15_000, "no", "0.5000", "2.00"))?.verdict).toBe(
      "sure"
    )
  })

  it("is not borne out when nobody traded there from its arrival to its fill", () => {
    expect(
      verdict(
        trade(9_999, "no", "0.5000", "9.00"),
        trade(12_000, "no", "0.5100", "9.00"),
        trade(13_000, "yes", "0.5000", "9.00"),
        trade(20_001, "no", "0.5000", "9.00")
      )
    ).toEqual({ qty: 200, ahead: 400, verdict: "never" })
  })

  it("gives one trade to one order on paper", () => {
    const fills = [waitedFor(5_000, 200, 20_000)]
    const two = [
      bid,
      order({ ...bid, clientId: "two", arrivedTs: 11_000, fills }),
    ]
    const verdicts = (qty: string, isPaper = true) =>
      check([OPEN, trade(15_000, "no", "0.5000", qty)], two, isPaper).map(
        ({ waited }) => waited?.verdict
      )
    expect(verdicts("6.00")).toEqual(["sure", "maybe"])
    expect(verdicts("8.00")).toEqual(["sure", "sure"])
    expect(verdicts("6.00", false)).toEqual(["sure", "sure"])
  })

  it("does not take for an offer what the same order took on paper", () => {
    const both = order({
      limit: 6_000,
      fills: [took(6_000, 500), waitedFor(6_000, 100, 20_000)],
    })
    const [one] = check([OPEN], [both])
    expect(one).toMatchObject({
      taken: { there: 500 },
      waited: { ahead: 0, verdict: "never" },
    })
    const more = change(15_000, "no", "0.6000", "1.00")
    expect(check([OPEN, more], [both])[0]?.waited?.verdict).toBe("sure")
  })

  it("is not judged without the time of its arrival", () => {
    expect(check([OPEN], [{ ...bid, arrivedTs: null }])[0]).toMatchObject({
      ...{ unknown: "no_arrival", taken: null, waited: null },
    })
  })
})

describe("a book in doubt", () => {
  const fills = [took(6_000, 500)]
  const unknown = (lines: Line[], given: Partial<FilledOrder> = { fills }) =>
    check(lines, [order(given)])[0]?.unknown

  it("is no book: in a gap, before the first whole one, and after a change that does not fit", () => {
    expect(unknown([OPEN, gap(9_000, 8_000)])).toBe("no_book")
    expect(unknown([])).toBe("no_book")
    expect(unknown([OPEN, change(9_000, "no", "0.6000", "-6.00")])).toBe(
      "no_book"
    )
    expect(unknown([OPEN, gap(9_000, 8_000, B)])).toBeNull()
  })

  it("is one again after the next whole book", () => {
    const again = book(9_500, [], [["0.6000", "5.00"]])
    expect(unknown([OPEN, gap(9_000, 8_000), again])).toBeNull()
  })

  it("is found out later as well, and spares what was before the gap", () => {
    expect(unknown([OPEN, gap(40_000, 9_500)])).toBe("no_book")
    expect(unknown([OPEN, gap(40_000, 30_000)])).toBeNull()
    const one = checkFills([order({ fills })], true)
    one.apply(OPEN)
    expect(one.end([{ fromTs: 9_000 }])[0]?.unknown).toBe("no_book")
  })

  it("leaves no verdict on an order that waited through it", () => {
    const bid = {
      limit: 5_000,
      fills: [waitedFor(5_000, 200, 20_000)],
    }
    const again = book(16_000, [["0.5000", "4.00"]], [])
    const lines = [OPEN, gap(15_500, 15_000), again]
    expect(unknown(lines, bid)).toBe("no_book")
    expect(unknown([...lines, gap(15_500, null)], bid)).toBe("no_book")
  })
})

/** One log: each line names the one before. */
const logOf = (name: string, ...lines: SignalLine[]): SignalEntry[] =>
  lines.map((line, i) => ({
    ...{ seq: i + 1, hash: `${name}${i + 1}`, line },
    prev: i === 0 ? "none" : `${name}${i}`,
  }))
const signal = (
  clientId: string,
  reason = "Cheap.",
  price = 6_200
): SignalLine => ({
  ...{ kind: "signal", ts: 9_000, runId: "r", ticker: A, closeTs: 900_000 },
  ...{ side: "yes", reason, book: null, model: null, blended: null },
  quote: { ts: 9_000, bid: 5_000, bidQty: 400, ask: 6_000, askQty: 500 },
  index: null,
  order: { clientId, book: "bid", price, qty: 800, expiresTs: null },
  refused: null,
})
const fill = (clientId: string, fillTs: number, maker = false): SignalLine => ({
  ...{ kind: "fill", ts: fillTs + 50, signal: 1, clientId, maker, fillTs },
  ...{ price: 6_000, qty: 100, fee: 0 },
})

const over = (
  clientId: string,
  times: { exchangeTs?: number; answeredTs?: number }
): SignalLine => ({
  ...{ kind: "order", ts: 30_000, signal: 1, clientId },
  ...{ status: "filled", filledQty: 200, error: null },
  times: { sentTs: 9_100, ...times },
})

describe("the orders of a signal log", () => {
  const log = (times: object, isPaper = true) =>
    filledOrders(
      logOf(
        "log",
        ...[signal("a"), signal("b"), signal("c", WAITING_AT_TARGET)],
        ...[fill("a", 20_000, true), fill("a", 10_000), fill("c", 11_000)],
        over("a", times)
      ),
      isPaper
    )

  it("are those that filled, each with its fills in order and its arrival", () => {
    expect(log({ exchangeTs: 9_200, answeredTs: 9_300 })).toEqual([
      order({
        ...{ clientId: "a", arrivedTs: 9_200 },
        fills: [took(6_000, 100, 10_000), waitedFor(6_000, 100, 20_000)],
      }),
      order({
        ...{ clientId: "c", arrivedTs: null, isSale: true },
        fills: [took(6_000, 100, 11_000)],
      }),
    ])
  })

  it("arrived on paper with the answer, and with real money only when the exchange said so", () => {
    const arrival = (times: object, isPaper: boolean) =>
      log(times, isPaper)[0]?.arrivedTs
    expect(arrival({ answeredTs: 9_300 }, true)).toBe(9_300)
    expect(arrival({ answeredTs: 9_300 }, false)).toBeNull()
    expect(arrival({ exchangeTs: 9_200, answeredTs: 9_300 }, false)).toBe(9_200)
    expect(arrival({}, true)).toBeNull()
  })

  it("are not judged with real money by the moment of the answer, when the order stands in the book itself", () => {
    const verdict = (times: object) => {
      const lines = logOf(
        "log",
        ...[signal("a", "Cheap.", 5_000), fill("a", 10_050, true)],
        over("a", times)
      )
      const orders = filledOrders(lines, false)
      // It stands behind 4 contracts at 50¢ from 10,000 on, and the trade at 10,050 fills it before the bot has heard the answer.
      const book = [
        OPEN,
        change(10_000, "yes", "0.5000", "1.00"),
        trade(10_050, "no", "0.5000", "5.00"),
      ]
      return check(book, orders, false)[0]
    }
    expect(verdict({ exchangeTs: 10_000, answeredTs: 10_120 })).toMatchObject({
      ...{ unknown: null, waited: { ahead: 400, verdict: "sure" } },
    })
    expect(verdict({ answeredTs: 10_120 })).toMatchObject({
      ...{ unknown: "no_arrival", waited: null },
    })
  })

  const fillsIn = (entries: SignalEntry[]) =>
    filledOrders(entries, true).map(({ clientId, fills }) => [
      clientId,
      fills.length,
    ])

  it("count once when the same lines come twice", () => {
    const twice = logOf("log", signal("a"), fill("a", 10_000))
    expect(fillsIn([...twice, ...twice])).toEqual([["a", 1]])
  })

  it("are all there when the log was changed under the bot and a new one began at line 1", () => {
    const old = logOf(
      "old",
      ...[signal("old1"), fill("old1", 10_000)],
      ...[signal("old2"), fill("old2", 11_000)]
    )
    const fresh = logOf("new", signal("new1"), fill("new1", 12_000))
    const all = [...old, ...fresh].sort((a, b) => a.seq - b.seq)
    for (const entries of [[...old, ...fresh], [...fresh, ...old], all])
      expect(fillsIn(entries).sort()).toEqual([
        ["new1", 1],
        ["old1", 1],
        ["old2", 1],
      ])
  })

  it("have a fill once that stands in the old log and in the new one, and twice when one log has it twice", () => {
    const old = logOf(
      "old",
      ...[signal("b"), signal("a"), fill("a", 10_000), fill("a", 10_000)]
    )
    // Its signal is no line of the new log, so the number is another.
    const again = { ...fill("a", 10_000), signal: 0 } as SignalLine
    const fresh = logOf("new", again, again, fill("a", 12_000))
    expect(fillsIn([...old, ...fresh])).toEqual([["a", 3]])
  })
})

describe("the sums", () => {
  const DAY = 86_400_000
  it("weigh by contracts, take a New York day as one observation, and count what is not known", () => {
    const one = (day: number, qty: number, over: number | null) => ({
      order: order({ closeTs: Date.UTC(2030, 0, 2, 18) + day * DAY }),
      ...{ unknown: null, waited: null },
      taken: { qty: 300, there: qty, over },
    })
    const waited = { qty: 100, ahead: 0, verdict: "maybe" } as const
    const sums = sumFills([
      ...[one(0, 300, 0), one(1, 100, 400), one(1, 0, null)],
      { order: order({}), unknown: null, taken: null, waited },
      { order: order({}), unknown: "no_book", taken: null, waited: null },
    ])
    expect(sums).toMatchObject({
      orders: 5,
      unknown: { no_book: 1, no_arrival: 0 },
      taken: {
        ...{ orders: 3, qty: 900, there: 400 },
        over: { average: 100, count: 2, days: 2 },
      },
      waited: {
        sure: { orders: 0, qty: 0 },
        maybe: { orders: 1, qty: 100 },
        never: { orders: 0, qty: 0 },
      },
    })
  })
})
