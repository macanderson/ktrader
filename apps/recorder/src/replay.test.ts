import { describe, expect, it } from "vitest"

import type { Line } from "./format"
import { bookAt, replayBooks } from "./replay"
import { clockLine } from "./testing/clock"

const A = "KXBTC15M-A"
const B = "KXBTC15M-B"
const kalshi = (seenTs: number) => ({
  ts: seenTs - 3,
  seenTs,
  sentTs: seenTs - 1,
  seq: 1,
})

const header: Line = {
  t: "header",
  ts: null,
  seenTs: 0,
  format: 1,
  stream: "KXBTC15M",
  hour: "2026-12-28T15",
  recorder: "0.1.0",
  bookPrices: "yes",
  sealedUntilTs: 0,
}
const snapshot = (
  seenTs: number,
  ticker: string,
  yes: string[][],
  no: string[][] = []
): Line => ({
  t: "snapshot",
  ...kalshi(seenTs),
  msg: { market_ticker: ticker, yes_dollars_fp: yes, no_dollars_fp: no },
  src: "kalshi",
})
const delta = (
  seenTs: number,
  ticker: string,
  side: "yes" | "no",
  price: string,
  by: string
): Line => ({
  t: "delta",
  ...kalshi(seenTs),
  msg: { market_ticker: ticker, side, price_dollars: price, delta_fp: by },
})
const gap = (seenTs: number, fromTs: number | null, scope?: string): Line => ({
  t: "gap",
  ts: null,
  seenTs,
  id: `g${seenTs}`,
  cause: "lost connection",
  fromTs,
  ...(scope !== undefined && { scope }),
})

const HOUR: Line[] = [
  header,
  snapshot(100, A, [["0.4000", "10.00"]], [["0.6000", "5.00"]]),
  snapshot(110, B, [["0.2000", "1.00"]]),
  delta(200, A, "yes", "0.4100", "2.00"),
  delta(300, A, "no", "0.6000", "-5.00"),
  delta(400, A, "yes", "0.4000", "-4.00"),
  // The connection was lost at 450, which was noticed at 500.
  gap(500, 450),
  delta(520, A, "yes", "0.4100", "1.00"),
  snapshot(600, A, [["0.4500", "7.00"]]),
  snapshot(610, B, [["0.2000", "1.00"]]),
  { t: "resume", ts: null, seenTs: 610, id: "g500", toTs: 610 },
  delta(700, A, "yes", "0.4500", "1.00"),
  // A change that cannot be: B's book was wrong since its last whole book.
  delta(800, B, "yes", "0.9000", "-1.00"),
  gap(800, 610, B),
  snapshot(900, B, [["0.3000", "2.00"]]),
  { t: "resume", ts: null, seenTs: 900, id: "g800", toTs: 900 },
  { t: "unfollow", ts: null, seenTs: 950, ticker: A },
]

const levels = async (ticker: string, seenTs: number) => {
  const book = await bookAt(HOUR, ticker, seenTs)
  return (
    book && {
      bids: book.bids.map(({ price, qty }) => [price, qty]),
      asks: book.asks.map(({ price, qty }) => [price, qty]),
    }
  )
}

describe("rebuilding order books from a recorded hour", () => {
  it("knows nothing before the first whole book", async () => {
    expect(await levels(A, 99)).toBeNull()
  })

  it("starts from the whole book and applies every change in order", async () => {
    expect(await levels(A, 100)).toEqual({
      bids: [[4_000, 1_000]],
      asks: [[6_000, 500]],
    })
    expect(await levels(A, 250)).toEqual({
      bids: [
        [4_100, 200],
        [4_000, 1_000],
      ],
      asks: [[6_000, 500]],
    })
    expect(await levels(A, 400)).toEqual({
      bids: [
        [4_100, 200],
        [4_000, 600],
      ],
      asks: [],
    })
  })

  it("keeps the books of different markets apart", async () => {
    expect(await levels(B, 400)).toEqual({ bids: [[2_000, 100]], asks: [] })
  })

  it("does not guess inside a gap, from the moment the data was last whole", async () => {
    // Before the loss the book is known.
    expect(await levels(A, 450)).not.toBeNull()
    // From then on it is in doubt, though the gap was only noticed later.
    expect(await levels(A, 451)).toBeNull()
    expect(await levels(A, 520)).toBeNull()
    expect(await levels(B, 599)).toBeNull()
  })

  it("is exact again from the next whole book on", async () => {
    expect(await levels(A, 600)).toEqual({ bids: [[4_500, 700]], asks: [] })
    expect(await levels(A, 700)).toEqual({ bids: [[4_500, 800]], asks: [] })
    expect(await levels(B, 609)).toBeNull()
    expect(await levels(B, 610)).toEqual({ bids: [[2_000, 100]], asks: [] })
  })

  it("puts one market in doubt without touching the others", async () => {
    // In doubt since its last whole book, though that was only found out at 800.
    expect(await levels(B, 611)).toBeNull()
    expect(await levels(B, 850)).toBeNull()
    expect(await levels(A, 850)).not.toBeNull()
    expect(await levels(B, 900)).toEqual({ bids: [[3_000, 200]], asks: [] })
  })

  it("knows nothing about a market that is no longer recorded", async () => {
    expect(await levels(A, 949)).not.toBeNull()
    expect(await levels(A, 950)).toBeNull()
  })

  it("takes a doubt that was only found in the next hour into account", async () => {
    const later = [{ fromTs: 650 }]
    expect(await bookAt(HOUR, A, 700, later)).toBeNull()
    expect(await bookAt(HOUR, A, 640, later)).not.toBeNull()
    const elsewhere = [{ fromTs: 650, scope: B }]
    expect(await bookAt(HOUR, A, 700, elsewhere)).not.toBeNull()
    expect(await bookAt(HOUR, A, 700, [{ fromTs: null }])).not.toBeNull()
  })

  it("reads lines that arrive one by one as well", async () => {
    async function* slowly(): AsyncGenerator<Line> {
      for (const line of HOUR) {
        await Promise.resolve()
        yield line
      }
    }
    const book = await bookAt(slowly(), A, 250)
    expect(book?.bids).toHaveLength(2)
  })
})

describe("replaying line by line", () => {
  it("drops every book at a gap of the whole stream", () => {
    const replay = replayBooks()
    for (const line of HOUR.slice(0, 7)) replay.apply(line)
    expect(replay.tickers()).toEqual([])
  })

  it("drops a book when a change does not fit it", () => {
    const replay = replayBooks()
    replay.apply(snapshot(1, A, [["0.4000", "1.00"]]))
    replay.apply(delta(2, A, "yes", "0.4000", "-2.00"))
    expect(replay.book(A)).toBeNull()
  })

  it("passes over the lines about the clock", async () => {
    const lines = HOUR.flatMap((line) => [line, clockLine(line.seenTs)])
    for (const seenTs of [100, 250, 400, 550, 700])
      expect(await bookAt(lines, A, seenTs)).toEqual(
        await bookAt(HOUR, A, seenTs)
      )
  })

  it("counts no change twice that the whole book before it holds", () => {
    const at = (line: Line, clock: number): Line =>
      "msg" in line ? { ...line, msg: { ...line.msg, clock } } : line
    const replay = replayBooks()
    replay.apply(at(snapshot(100, A, [["0.4000", "10.00"]]), 7))
    replay.apply(at(delta(101, A, "yes", "0.4000", "2.00"), 7))
    replay.apply(at(delta(102, A, "yes", "0.4000", "1.00"), 8))
    // Two changes of one action share a clock.
    replay.apply(at(delta(103, A, "yes", "0.4000", "1.00"), 8))
    expect(replay.book(A)?.bids).toEqual([{ price: 4_000, qty: 1_200 }])
  })

  it("counts a change with a lower clock that was made after the whole book was sent", () => {
    const at = (line: Line, clock: number): Line =>
      "msg" in line ? { ...line, msg: { ...line.msg, clock } } : line
    const replay = replayBooks()
    replay.apply(at(snapshot(100, A, [["0.4000", "10.00"]]), 5_000))
    expect(replay.whole(A)?.clock).toBe(5_000)
    replay.apply(at(delta(60_100, A, "yes", "0.4000", "5.00"), 10))
    replay.apply(at(delta(60_200, A, "yes", "0.4000", "1.00"), 11))
    expect(replay.book(A)?.bids).toEqual([{ price: 4_000, qty: 1_600 }])
    expect(replay.whole(A)).toBeNull()
  })

  it("drops a book when a whole book or a change cannot be read", () => {
    const replay = replayBooks()
    replay.apply(snapshot(1, A, [["0.4000", "1.00"]]))
    replay.apply(delta(2, A, "yes", "a lot", "1.00"))
    expect(replay.book(A)).toBeNull()
    replay.apply(snapshot(3, A, [["0.4000", "1.00"]]))
    replay.apply(snapshot(4, A, [["nonsense"]]))
    expect(replay.book(A)).toBeNull()
  })

  it("refuses a file of a format it does not know", () => {
    const replay = replayBooks()
    expect(() => {
      replay.apply({ ...header, format: 2 })
    }).toThrow("format 2")
  })
})
